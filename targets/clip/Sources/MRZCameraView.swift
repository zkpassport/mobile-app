import AVFoundation
import SwiftUI
import UIKit
import Vision

struct MRZCameraView: UIViewControllerRepresentable {
    let onResult: (MRZScanOutput) -> Void

    func makeUIViewController(context: Context) -> MRZCameraViewController {
        let controller = MRZCameraViewController()
        controller.onResult = onResult
        return controller
    }

    func updateUIViewController(_ uiViewController: MRZCameraViewController, context: Context) {}
}

final class MRZCameraViewController: UIViewController, AVCaptureVideoDataOutputSampleBufferDelegate {
    var onResult: ((MRZScanOutput) -> Void)?

    private let session = AVCaptureSession()
    private let videoQueue = DispatchQueue(label: "mrz.camera")
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var isProcessingFrame = false
    private var hasDelivered = false
    private let statusLabel = UILabel()
    private let consensus = MRZConsensus()
    private var captureDevice: AVCaptureDevice?
    private let torchButton = UIButton(type: .system)

    /// Vision region of interest, normalised. A *speed* optimisation only -
    /// correctness never depends on it (the check digits reject anything picked
    /// up outside the MRZ). A symmetric 10% inset on all sides: it drops ~36% of
    /// the pixels to OCR (faster) yet is orientation-agnostic and can't exclude
    /// an MRZ the user has centred in the overlay. After an on-device pass this
    /// can be tightened toward the overlay band (a shorter height) for even
    /// faster lock-on, once the exact `.right`-orientation mapping is confirmed.
    private static let scanROI = CGRect(x: 0.10, y: 0.10, width: 0.80, height: 0.80)

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        // The overlay above already says what to point at; this label only reports progress
        statusLabel.text = ""
        statusLabel.textColor = .white
        statusLabel.font = .preferredFont(forTextStyle: .footnote)
        statusLabel.numberOfLines = 0
        statusLabel.textAlignment = .center
        statusLabel.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(statusLabel)
        NSLayoutConstraint.activate([
            statusLabel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            statusLabel.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
            statusLabel.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -24),
        ])

        torchButton.setImage(UIImage(systemName: "bolt.fill"), for: .normal)
        torchButton.tintColor = .white
        torchButton.backgroundColor = UIColor.black.withAlphaComponent(0.4)
        torchButton.layer.cornerRadius = 22
        torchButton.isHidden = true
        torchButton.translatesAutoresizingMaskIntoConstraints = false
        torchButton.addTarget(self, action: #selector(toggleTorch), for: .touchUpInside)
        view.addSubview(torchButton)
        NSLayoutConstraint.activate([
            torchButton.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -20),
            torchButton.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 16),
            torchButton.widthAnchor.constraint(equalToConstant: 44),
            torchButton.heightAnchor.constraint(equalToConstant: 44),
        ])

        AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
            DispatchQueue.main.async {
                granted ? self?.configureSession() : (self?.statusLabel.text = "Camera access is off. Allow it for this App Clip in Settings, then come back and try again.")
            }
        }
    }

    private func configureSession() {
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
              let input = try? AVCaptureDeviceInput(device: device) else {
            statusLabel.text = "No camera available"
            return
        }
        captureDevice = device
        torchButton.isHidden = !device.hasTorch

        session.beginConfiguration()
        session.sessionPreset = .hd1920x1080
        if session.canAddInput(input) { session.addInput(input) }

        let output = AVCaptureVideoDataOutput()
        output.alwaysDiscardsLateVideoFrames = true
        output.setSampleBufferDelegate(self, queue: videoQueue)
        if session.canAddOutput(output) { session.addOutput(output) }
        session.commitConfiguration()

        let preview = AVCaptureVideoPreviewLayer(session: session)
        preview.videoGravity = .resizeAspectFill
        preview.frame = view.bounds
        view.layer.insertSublayer(preview, at: 0)
        previewLayer = preview

        videoQueue.async { [session] in session.startRunning() }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        videoQueue.async { [session] in session.stopRunning() }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard !isProcessingFrame, !hasDelivered,
              let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        isProcessingFrame = true
        defer { isProcessingFrame = false }

        let request = VNRecognizeTextRequest { [weak self] request, _ in
            guard let self, !self.hasDelivered else { return }
            let lines = (request.results as? [VNRecognizedTextObservation])?
                .compactMap { $0.topCandidates(1).first?.string } ?? []
            // Vote across frames: rescues low-light reads where no single frame
            // is clean. A clean frame still returns on the spot (fast path).
            guard let result = self.consensus.offer(ocrLines: lines) else { return }
            self.hasDelivered = true
            // Freeze on the captured frame + confirm, then hand off.
            self.videoQueue.async { self.session.stopRunning() }
            DispatchQueue.main.async {
                self.showCaptured()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.onResult?(result) }
            }
        }
        // .accurate: fewer per-frame misreads on a stationary MRZ → the right
        // BAC key first try (a misread key triggers the multi-session retry loop).
        // Consensus still rescues low-light; a clean frame returns immediately.
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        request.regionOfInterest = Self.scanROI

        // Buffers arrive landscape-right while we capture in portrait
        try? VNImageRequestHandler(cvPixelBuffer: pixelBuffer, orientation: .right).perform([request])
    }

    @objc private func toggleTorch() {
        guard let device = captureDevice, device.hasTorch, (try? device.lockForConfiguration()) != nil else { return }
        let turningOn = device.torchMode != .on
        device.torchMode = turningOn ? .on : .off
        device.unlockForConfiguration()
        torchButton.setImage(UIImage(systemName: turningOn ? "bolt.slash.fill" : "bolt.fill"), for: .normal)
    }

    private func showCaptured() {
        torchButton.isHidden = true
        statusLabel.text = "Captured ✓"
        statusLabel.textColor = .systemGreen
    }
}

/// Alignment guidance drawn over the camera preview - the clip analogue of the
/// main app's wireframe/scan-box. Pure SwiftUI shapes (no image assets, so no
/// bundle-size cost): a dimmed surround with a clear MRZ window, corner
/// brackets, and a sweeping scan line. Purely cosmetic - it steers the user;
/// it does not gate or validate the scan.
struct MRZScanOverlay: View {
    /// Sample rows drawn faintly in the window, so the user sees what to line up. Text, not an
    /// image, so it adds nothing to the clip's size
    var template: [String] = MRZScanOverlay.passportRows
    var hint: String = "Line up the two rows at the bottom of the passport photo page"

    /// ICAO 9303's specimen passport
    static let passportRows = ["P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<",
                               "L898902C36UTO7408122F1204159ZE184226B<<<<<10"]
    /// ICAO 9303's specimen ID card
    static let idCardRows = ["I<UTOD231458907<<<<<<<<<<<<<<<",
                             "7408122F1204159UTO<<<<<<<<<<<6",
                             "ERIKSSON<<ANNA<MARIA<<<<<<<<<<"]

    // MRZ band aspect: the two-line zone is a wide, short strip.
    private let boxWidthRatio: CGFloat = 0.86
    private let boxAspect: CGFloat = 4.2   // width : height
    @State private var sweep = false

    var body: some View {
        GeometryReader { geo in
            let boxW = geo.size.width * boxWidthRatio
            let boxH = boxW / boxAspect
            let box = CGRect(
                x: (geo.size.width - boxW) / 2,
                y: geo.size.height * 0.60 - boxH / 2,
                width: boxW, height: boxH
            )

            ZStack {
                // Dimmed surround with the MRZ window punched out.
                Color.black.opacity(0.45)
                    .mask(
                        Rectangle()
                            .overlay(
                                RoundedRectangle(cornerRadius: 12)
                                    .frame(width: box.width, height: box.height)
                                    .position(x: box.midX, y: box.midY)
                                    .blendMode(.destinationOut)
                            )
                            .compositingGroup()
                    )

                VStack(spacing: 2) {
                    ForEach(template, id: \.self) { row in
                        Text(row)
                            .font(.system(size: 16, weight: .medium, design: .monospaced))
                            .lineLimit(1).minimumScaleFactor(0.3)
                    }
                }
                .foregroundColor(.white.opacity(0.35))
                .frame(width: box.width - 24, height: box.height - 12)
                .position(x: box.midX, y: box.midY)

                CornerBrackets()
                    .stroke(ZK.gold, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                    .frame(width: box.width, height: box.height)
                    .position(x: box.midX, y: box.midY)

                // Sweeping scan line inside the window.
                Rectangle()
                    .fill(ZK.goldSolid.opacity(0.9))
                    .frame(width: box.width - 16, height: 2)
                    .shadow(color: ZK.goldSolid, radius: 4)
                    .position(x: box.midX,
                              y: box.minY + 10 + (sweep ? box.height - 20 : 0))
                    .animation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true), value: sweep)

                Text(hint)
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(.white)
                    .multilineTextAlignment(.center)
                    .padding(14)
                    .background(.black.opacity(0.55))
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .padding(.horizontal, 28)
                    .position(x: geo.size.width / 2, y: box.maxY + 48)
            }
            .onAppear { sweep = true }
        }
        // The whole overlay, so the clear window and the brackets share one coordinate space
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }
}

/// Four L-shaped corner brackets sized to the frame the shape is given.
struct CornerBrackets: Shape {
    var arm: CGFloat = 22
    func path(in rect: CGRect) -> Path {
        var p = Path()
        // top-left
        p.move(to: CGPoint(x: rect.minX, y: rect.minY + arm)); p.addLine(to: CGPoint(x: rect.minX, y: rect.minY)); p.addLine(to: CGPoint(x: rect.minX + arm, y: rect.minY))
        // top-right
        p.move(to: CGPoint(x: rect.maxX - arm, y: rect.minY)); p.addLine(to: CGPoint(x: rect.maxX, y: rect.minY)); p.addLine(to: CGPoint(x: rect.maxX, y: rect.minY + arm))
        // bottom-right
        p.move(to: CGPoint(x: rect.maxX, y: rect.maxY - arm)); p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY)); p.addLine(to: CGPoint(x: rect.maxX - arm, y: rect.maxY))
        // bottom-left
        p.move(to: CGPoint(x: rect.minX + arm, y: rect.maxY)); p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY)); p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY - arm))
        return p
    }
}
