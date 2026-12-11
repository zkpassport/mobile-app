import AVFoundation
import SwiftUI
import UIKit

/// Manual QR fallback for when the clip opens without an invocation URL (e.g. it
/// was launched through the default experience, or the invocation activity was
/// missed). Reuses AVFoundation (already linked) and pure-SwiftUI overlay shapes,
/// so it adds no assets and no bundle-size cost.
struct QRScanScreen: View {
    var prompt = "Scan the verification QR code"
    /// A QR code with small modules, such as Aadhaar's: read at full resolution, close up
    var dense = false
    /// Which QR codes to report; any other is ignored. A zkpassport request URL by default.
    var accepts: (String) -> Bool = { VerificationRequest.from(url: URL(string: $0)) != nil }
    /// Called with the text of an accepted QR code.
    let onScan: (String) -> Void
    let onCancel: () -> Void

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            QRCameraView(dense: dense, accepts: accepts, onFound: onScan).ignoresSafeArea()

            GeometryReader { geo in
                let side = min(geo.size.width, geo.size.height) * 0.68
                let center = CGPoint(x: geo.size.width / 2, y: geo.size.height * 0.44)
                ZStack {
                    // Dimmed surround with a clear square window punched out.
                    Color.black.opacity(0.45)
                        .mask(
                            Rectangle()
                                .overlay(
                                    RoundedRectangle(cornerRadius: 16)
                                        .frame(width: side, height: side)
                                        .position(center)
                                        .blendMode(.destinationOut)
                                )
                                .compositingGroup()
                        )

                    CornerBrackets()
                        .stroke(ZK.gold, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                        .frame(width: side, height: side)
                        .position(center)

                    VStack(spacing: 4) {
                        Text(prompt)
                            .font(.system(size: 15, weight: .medium))
                            .foregroundColor(.white)
                        if dense {
                            Text("Tap the code to focus")
                                .font(.system(size: 13))
                                .foregroundColor(.white.opacity(0.7))
                        }
                    }
                        .multilineTextAlignment(.center)
                        .padding(12)
                        .background(.black.opacity(0.55))
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                        .padding(.horizontal, 28)
                        .position(x: geo.size.width / 2, y: center.y + side / 2 + 44)
                }
            }
            // The whole overlay, so the window and the corner marks share one coordinate space
            .ignoresSafeArea()
            // Taps reach the camera, which focuses where the user taps
            .allowsHitTesting(false)

            VStack {
                HStack {
                    Spacer()
                    Button(action: onCancel) {
                        Image(systemName: "xmark")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundColor(.white)
                            .frame(width: 40, height: 40)
                            .background(.black.opacity(0.4))
                            .clipShape(Circle())
                    }
                    .padding(.trailing, 20)
                    .padding(.top, 16)
                }
                Spacer()
            }
        }
    }
}

/// Camera preview that reports the first accepted QR code it sees.
struct QRCameraView: UIViewControllerRepresentable {
    var dense = false
    let accepts: (String) -> Bool
    let onFound: (String) -> Void

    func makeUIViewController(context: Context) -> QRCameraViewController {
        let controller = QRCameraViewController()
        controller.accepts = accepts
        controller.dense = dense
        controller.onFound = onFound
        return controller
    }

    func updateUIViewController(_ uiViewController: QRCameraViewController, context: Context) {}
}

final class QRCameraViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onFound: ((String) -> Void)?
    var accepts: (String) -> Bool = { _ in true }
    var dense = false

    private let session = AVCaptureSession()
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var device: AVCaptureDevice?
    private var zoomAtPinchStart: CGFloat = 1
    private let focusRing = UIView()
    private var delivered = false
    private let statusLabel = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        statusLabel.textColor = .white
        statusLabel.font = .preferredFont(forTextStyle: .footnote)
        statusLabel.numberOfLines = 0
        statusLabel.textAlignment = .center
        statusLabel.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(statusLabel)
        NSLayoutConstraint.activate([
            statusLabel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            statusLabel.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
            statusLabel.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])

        AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
            DispatchQueue.main.async {
                granted
                    ? self?.configureSession()
                    : (self?.statusLabel.text = "Camera access denied — enable it in Settings")
            }
        }
    }

    private func configureSession() {
        // The multi-camera device switches to its close-up lens by itself
        let closeUp = dense ? AVCaptureDevice.default(.builtInTripleCamera, for: .video, position: .back) : nil
        guard let device = closeUp ?? AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
              let input = try? AVCaptureDeviceInput(device: device) else {
            statusLabel.text = "No camera available"
            return
        }

        session.beginConfiguration()
        if dense, session.canSetSessionPreset(.hd4K3840x2160) { session.sessionPreset = .hd4K3840x2160 }
        if session.canAddInput(input) { session.addInput(input) }
        self.device = device
        if (try? device.lockForConfiguration()) != nil {
            // A multi-camera device starts on its ultra-wide lens (zoom 1); the first switch-over
            // factor is the main lens's 1x, where a code fills enough of the frame to read
            if let mainLens = device.virtualDeviceSwitchOverVideoZoomFactors.first {
                device.videoZoomFactor = CGFloat(truncating: mainLens)
            }
            if device.isFocusModeSupported(.continuousAutoFocus) { device.focusMode = .continuousAutoFocus }
            if dense, device.isAutoFocusRangeRestrictionSupported { device.autoFocusRangeRestriction = .near }
            device.unlockForConfiguration()
        }

        let output = AVCaptureMetadataOutput()
        if session.canAddOutput(output) { session.addOutput(output) }
        // metadataObjectTypes must be set AFTER the output is added to the session.
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = output.availableMetadataObjectTypes.contains(.qr) ? [.qr] : []
        session.commitConfiguration()

        let preview = AVCaptureVideoPreviewLayer(session: session)
        preview.videoGravity = .resizeAspectFill
        preview.frame = view.bounds
        view.layer.insertSublayer(preview, at: 0)
        previewLayer = preview

        focusRing.frame = CGRect(x: 0, y: 0, width: 72, height: 72)
        focusRing.layer.cornerRadius = 36
        focusRing.layer.borderWidth = 2
        focusRing.layer.borderColor = UIColor.white.cgColor
        focusRing.alpha = 0
        focusRing.isUserInteractionEnabled = false
        view.addSubview(focusRing)
        view.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(focus(_:))))
        view.addGestureRecognizer(UIPinchGestureRecognizer(target: self, action: #selector(zoom(_:))))

        DispatchQueue.global(qos: .userInitiated).async { [session] in session.startRunning() }
    }

    @objc private func focus(_ tap: UITapGestureRecognizer) {
        guard let device, let previewLayer else { return }
        let point = tap.location(in: view)
        let devicePoint = previewLayer.captureDevicePointConverted(fromLayerPoint: point)
        if (try? device.lockForConfiguration()) != nil {
            if device.isFocusPointOfInterestSupported, device.isFocusModeSupported(.autoFocus) {
                device.focusPointOfInterest = devicePoint
                device.focusMode = .autoFocus
            }
            if device.isExposurePointOfInterestSupported, device.isExposureModeSupported(.continuousAutoExposure) {
                device.exposurePointOfInterest = devicePoint
                device.exposureMode = .continuousAutoExposure
            }
            device.unlockForConfiguration()
        }
        focusRing.center = point
        focusRing.alpha = 1
        focusRing.transform = CGAffineTransform(scaleX: 1.3, y: 1.3)
        UIView.animate(withDuration: 0.2) { self.focusRing.transform = .identity }
        UIView.animate(withDuration: 0.4, delay: 0.6) { self.focusRing.alpha = 0 }
    }

    @objc private func zoom(_ pinch: UIPinchGestureRecognizer) {
        guard let device else { return }
        if pinch.state == .began { zoomAtPinchStart = device.videoZoomFactor }
        let factor = min(max(zoomAtPinchStart * pinch.scale, device.minAvailableVideoZoomFactor),
                         min(device.maxAvailableVideoZoomFactor, 12))
        if (try? device.lockForConfiguration()) != nil {
            device.videoZoomFactor = factor
            device.unlockForConfiguration()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        if session.isRunning { DispatchQueue.global(qos: .userInitiated).async { [session] in session.stopRunning() } }
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard !delivered,
              let code = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              code.type == .qr,
              let value = code.stringValue, accepts(value) else { return }
        delivered = true
        DispatchQueue.global(qos: .userInitiated).async { [session] in session.stopRunning() }
        onFound?(value)
    }
}
