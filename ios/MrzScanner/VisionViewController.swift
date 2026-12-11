/*
 Vision view controller.
 Recognizes text using a Vision VNRecognizeTextRequest request handler in pixel buffers from an AVCaptureOutput.
 Displays bounding boxes around recognized text results in real time.
 */

import AVFoundation
import Foundation
import SwiftUI
import UIKit
import Vision

// MARK: - Localization Extension
extension String {
    func localized(withComment: String) -> String {
        // Try to find the bundle for PassportReader module (which contains our Localizable.strings)
        if let passportReaderBundle = Bundle(identifier: "org.cocoapods.PassportReader") {
            return NSLocalizedString(self, tableName: nil, bundle: passportReaderBundle, value: self, comment: withComment)
        }
        // Fallback to main bundle
        return NSLocalizedString(self, tableName: nil, bundle: Bundle.main, value: self, comment: withComment)
    }
}

// Enum to represent different scanner results
public enum MRZScanResult {
    case success(String)
    case cancelled
    case timeout
    case cameraUnavailable
    case manualEntry
}

// Enum to represent scanner status states
public enum ScanStatus {
    case initial        // Searching for MRZ
    case detecting      // MRZ detected, soft pulsing vibration
    case holdStill      // Position found, verifying
}

// ID Type enum to match different document types
public enum IDType: String {
    case passport = "passport"
    case idCard = "id-card"
    case residencePermit = "residence-permit"
}

public func getContentConfig(idType: IDType) -> (highlighted: String, normal: String, wireframe: String, wireframeWidth: CGFloat, wireframeHeight: CGFloat, scanBoxBottom: CGFloat, scanBoxWidth: CGFloat, scanBoxHeight: CGFloat, scanBoxLeftPadding: CGFloat, scanLineWidth: CGFloat, scanLineHeight: CGFloat, scanLineBottom: CGFloat, bracketHorizontal: CGFloat, bracketVertical: CGFloat) {
    switch idType {
    case .passport:
        // Passport: Lower position, wider scan box, taller scan line, larger wireframe
        return ("Photo Page".localized(withComment: "MRZ Scanner"), " of the Passport".localized(withComment: "MRZ Scanner"), "PassportWireframe", 380, 480, 10, 0.93, 60, 25, 280, 240, 0, 80, 20)
    case .idCard:
        // ID Card: Wider scan box positioned lower on screen
        return ("Backside".localized(withComment: "MRZ Scanner"), " of National ID".localized(withComment: "MRZ Scanner"), "IDWireframe", 360, 227, 10, 0.97, 76, 10, 270, 200, 100, 80, 20)
    case .residencePermit:
        // Residence Permit: Same as ID Card
        return ("Backside".localized(withComment: "MRZ Scanner"), " of Residence Permit".localized(withComment: "MRZ Scanner"), "IDWireframe", 360, 227, 10, 0.97, 76, 10, 270, 200, 100, 80, 20)

    }
}

// MARK: - Corner Bracket View (UIKit) and SwiftUI wrapper

// A lightweight UIView that draws four L-shaped corner brackets around its bounds with rounded corners.
final class CornerBracketView: UIView {
    private var horizontalLength: CGFloat = 60
    private var verticalLength: CGFloat = 20
    private var horizontalOffset: CGFloat = 0
    private let lineWidth: CGFloat = 3
    private let strokeColor: UIColor = .white
    private let cornerRadius: CGFloat = 8

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isUserInteractionEnabled = false
        contentMode = .redraw
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        backgroundColor = .clear
        isUserInteractionEnabled = false
        contentMode = .redraw
    }

    // Configure the bracket dimensions. Call setNeedsDisplay to redraw.
    func setBracketDimensions(horizontal: CGFloat, vertical: CGFloat, offset: CGFloat) {
        self.horizontalLength = max(0, horizontal)
        self.verticalLength = max(0, vertical)
        self.horizontalOffset = offset
        setNeedsLayout()
        setNeedsDisplay()
    }

    override func draw(_ rect: CGRect) {
        super.draw(rect)

        guard rect.width > 0, rect.height > 0 else { return }
        guard let context = UIGraphicsGetCurrentContext() else { return }

        let minX = rect.minX + lineWidth / 2 + horizontalOffset
        let maxX = rect.maxX - lineWidth / 2
        let minY = rect.minY + lineWidth / 2
        let maxY = rect.maxY - lineWidth / 2

        let h = min(horizontalLength, max(0, maxX - minX))
        let v = min(verticalLength, max(0, maxY - minY))

        // Configure paint
        context.setStrokeColor(strokeColor.cgColor)
        context.setLineWidth(lineWidth)
        context.setLineCap(.round)
        context.setLineJoin(.round)

        // Top-left corner with rounded arc
        context.move(to: CGPoint(x: minX, y: minY + v))
        context.addLine(to: CGPoint(x: minX, y: minY + cornerRadius))
        context.addArc(center: CGPoint(x: minX + cornerRadius, y: minY + cornerRadius),
                       radius: cornerRadius,
                       startAngle: .pi,
                       endAngle: 3 * .pi / 2,
                       clockwise: false)
        context.addLine(to: CGPoint(x: minX + h, y: minY))
        context.strokePath()

        // Top-right corner with rounded arc
        context.move(to: CGPoint(x: maxX - h, y: minY))
        context.addLine(to: CGPoint(x: maxX - cornerRadius, y: minY))
        context.addArc(center: CGPoint(x: maxX - cornerRadius, y: minY + cornerRadius),
                       radius: cornerRadius,
                       startAngle: 3 * .pi / 2,
                       endAngle: 0,
                       clockwise: false)
        context.addLine(to: CGPoint(x: maxX, y: minY + v))
        context.strokePath()

        // Bottom-left corner with rounded arc
        context.move(to: CGPoint(x: minX, y: maxY - v))
        context.addLine(to: CGPoint(x: minX, y: maxY - cornerRadius))
        context.addArc(center: CGPoint(x: minX + cornerRadius, y: maxY - cornerRadius),
                       radius: cornerRadius,
                       startAngle: .pi,
                       endAngle: .pi / 2,
                       clockwise: true)
        context.addLine(to: CGPoint(x: minX + h, y: maxY))
        context.strokePath()

        // Bottom-right corner with rounded arc
        context.move(to: CGPoint(x: maxX - h, y: maxY))
        context.addLine(to: CGPoint(x: maxX - cornerRadius, y: maxY))
        context.addArc(center: CGPoint(x: maxX - cornerRadius, y: maxY - cornerRadius),
                       radius: cornerRadius,
                       startAngle: .pi / 2,
                       endAngle: 0,
                       clockwise: true)
        context.addLine(to: CGPoint(x: maxX, y: maxY - v))
        context.strokePath()
    }
}

// SwiftUI wrapper for CornerBracketView
struct CornerBrackets: UIViewRepresentable {
    let horizontalLength: CGFloat
    let verticalLength: CGFloat
    let horizontalOffset: CGFloat

    func makeUIView(context: Context) -> CornerBracketView {
        let view = CornerBracketView()
        view.setBracketDimensions(horizontal: horizontalLength, vertical: verticalLength, offset: horizontalOffset)
        return view
    }

    func updateUIView(_ uiView: CornerBracketView, context: Context) {
        uiView.setBracketDimensions(horizontal: horizontalLength, vertical: verticalLength, offset: horizontalOffset)
    }
}

// SwiftUI wrapper that adds the close button and dynamic passport/ID overlay
public struct MRZScannerView: View {
    let completionHandler: (MRZScanResult) -> Void
    let idType: IDType
    @State private var scanStatus: ScanStatus = .initial
    @State private var progress: CGFloat = 0.0
    @State private var isTorchOn: Bool = false
    @State private var showManualEntryLink = false

    // Users in bad light think the app is stuck, so offer manual entry long before the scan timeout
    private let manualEntryLinkDelay: Duration = .seconds(10)

    // Scan line animation states
    @State private var scanLineOffset: CGFloat = 0
    @State private var scanLineRotation: Double = 0
    @State private var scanLineTimer: Timer?

    // Content configuration based on ID type
    private var contentConfig = getContentConfig(idType: .passport)

    public init(completionHandler: @escaping (MRZScanResult) -> Void, idType: IDType = .passport) {
        self.completionHandler = completionHandler
        self.idType = idType
        self.contentConfig = getContentConfig(idType: idType)
    }

    public var body: some View {
        ZStack {
            MRZScanner(completionHandler: completionHandler, idType: idType, scanStatus: $scanStatus, progress: $progress, isTorchOn: $isTorchOn)
                .edgesIgnoringSafeArea(.all)
            
            // Full-screen translucent overlay with clear cutout for MRZ scan area
            GeometryReader { screenGeometry in
                let screenWidth = screenGeometry.size.width
                let screenHeight = screenGeometry.size.height
                let wireframeWidth = contentConfig.wireframeWidth
                let wireframeHeight = contentConfig.wireframeHeight
                
                // Calculate wireframe position (matching the VStack layout below)
                // Both this GeometryReader and VStack are in the same coordinate space
                // (safe area), even though the overlay extends to full screen
                let fixedSpaceBelow: CGFloat = 40 + 100
                let wireframeTop = (screenHeight - wireframeHeight - fixedSpaceBelow) / 2
                
                // Calculate MRZ box position
                let mrzWidth = wireframeWidth * contentConfig.scanBoxWidth - contentConfig.scanBoxLeftPadding
                let mrzHeight = contentConfig.scanBoxHeight
                let wireframeLeft = (screenWidth - wireframeWidth) / 2
                let mrzRelativeY = wireframeHeight - contentConfig.scanBoxBottom - mrzHeight
                
                // MRZ box position (same coordinate space as VStack)
                let mrzScreenX = wireframeLeft + contentConfig.scanBoxLeftPadding + mrzWidth / 2
                let mrzScreenY = wireframeTop + mrzRelativeY + mrzHeight / 2
                
                Color.black.opacity(0.25)
                    .edgesIgnoringSafeArea(.all)
                    .mask(
                        ZStack {
                            Rectangle()
                                .fill(Color.white)
                            
                            RoundedRectangle(cornerRadius: 8)
                                .frame(width: mrzWidth, height: mrzHeight)
                                .position(x: mrzScreenX, y: mrzScreenY)
                                .blendMode(.destinationOut)
                        }
                        .compositingGroup()
                    )
            }

            // Wireframe overlay
            VStack {
                Spacer()

                // Wireframe image
                if let image = UIImage(named: contentConfig.wireframe) {
                    Image(uiImage: image)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(width: contentConfig.wireframeWidth, height: contentConfig.wireframeHeight)
                        .overlay(
                            ZStack {
                                // MRZ scanning box positioned on wireframe
                                GeometryReader { geometry in
                                    let mrzWidth = geometry.size.width * contentConfig.scanBoxWidth - contentConfig.scanBoxLeftPadding
                                    let mrzHeight = contentConfig.scanBoxHeight
                                    let mrzY = geometry.size.height - contentConfig.scanBoxBottom - mrzHeight
                                    
                                    // MRZ box left edge is at scanBoxLeftPadding
                                    let mrzCenterX = contentConfig.scanBoxLeftPadding + mrzWidth / 2
                                    let mrzCenterY = mrzY + mrzHeight / 2
                                    
                                    ZStack {
                                        // White stroke border around the clear MRZ area
                                        RoundedRectangle(cornerRadius: 8)
                                            .stroke(Color.white.opacity(0.35), lineWidth: 1)
                                            .frame(width: mrzWidth, height: mrzHeight)
                                            .position(x: mrzCenterX, y: mrzCenterY)
                                        
                                        // Corner brackets overlay
                                        CornerBrackets(
                                            horizontalLength: contentConfig.bracketHorizontal,
                                            verticalLength: contentConfig.bracketVertical,
                                            horizontalOffset: 0
                                        )
                                        .frame(width: mrzWidth, height: mrzHeight)
                                        .position(x: mrzCenterX, y: mrzCenterY)
                                    }
                                }

                                // Animated scan line (visible only when MRZ is detected)
                                if scanStatus == .detecting || scanStatus == .holdStill {
                                    GeometryReader { geometry in
                                        VStack {
                                            Spacer()

                                            if let scanLineImage = UIImage(named: "ScanLine") {
                                                Image(uiImage: scanLineImage)
                                                    .resizable()
                                                    .aspectRatio(contentMode: .fit)
                                                    .frame(width: contentConfig.scanLineWidth, height: contentConfig.scanLineHeight)
                                                    .rotationEffect(.degrees(scanLineRotation))
                                                    .offset(x: scanLineOffset)
                                                    .padding(.bottom, contentConfig.scanLineBottom)
                                                    .zIndex(1)
                                            }
                                        }
                                    }
                                    .onAppear {
                                        startScanLineAnimation()
                                    }
                                    .onDisappear {
                                        stopScanLineAnimation()
                                    }
                                }
                            }
                        )
                }

                Spacer().frame(height: 40)

                // Status-dependent UI (fixed height to prevent layout shifts)
                Group {
                    if scanStatus == .initial || scanStatus == .detecting {
                        // Initial scanning instruction
                        HStack(spacing: 0) {
                            Text(contentConfig.highlighted)
                                .font(.system(size: 24, weight: .semibold))
                                .foregroundStyle(
                                    LinearGradient(
                                        colors: [Color(red: 0.95, green: 0.86, blue: 0.69), Color(red: 0.96, green: 0.83, blue: 0.56)],
                                        startPoint: .leading,
                                        endPoint: .trailing
                                    )
                                )
                            Text(contentConfig.normal)
                                .font(.system(size: 24, weight: .semibold))
                                .foregroundColor(.white)
                        }
                    } else if scanStatus == .holdStill {
                        // Scanning in progress with progress bar
                        VStack(spacing: 12) {
                            Text("Scanning in progress".localized(withComment: "MRZ Scanner"))
                                .font(.system(size: 24, weight: .semibold))
                                .foregroundStyle(
                                    LinearGradient(
                                        colors: [Color(red: 0.95, green: 0.86, blue: 0.69), Color(red: 0.96, green: 0.83, blue: 0.56)],
                                        startPoint: .leading,
                                        endPoint: .trailing
                                    )
                                )

                            // Progress bar
                            ZStack(alignment: .leading) {
                                RoundedRectangle(cornerRadius: 2)
                                    .fill(Color(red: 0.25, green: 0.25, blue: 0.25))
                                    .frame(width: 240, height: 4)

                                RoundedRectangle(cornerRadius: 2)
                                    .fill(Color(red: 0.96, green: 0.83, blue: 0.56))
                                    .frame(width: 240 * progress, height: 4)
                            }

                            Spacer().frame(height: 12)

                            // Status indicator
                            HStack(spacing: 12) {
                                Image(systemName: "checkmark.circle.fill")
                                    .foregroundColor(.green)
                                    .font(.system(size: 32))
                                Text("Hold still".localized(withComment: "MRZ Scanner"))
                                    .font(.system(size: 16, weight: .medium))
                                    .foregroundColor(.white)
                            }
                        }
                    }
                }
                .frame(height: 0, alignment: .top) // Fixed height to prevent layout shifts

                Spacer().frame(height: 100)
                Spacer()
            }

            // Top buttons overlay (close on left, flash on right)
            VStack {
                HStack {
                    // Close button (top left)
                    Button(action: {
                        completionHandler(.cancelled)
                    }) {
                        ZStack {
                            Circle()
                                .fill(Color.white.opacity(0.2))
                                .frame(width: 44, height: 44)
                                .shadow(color: Color.black.opacity(0.3), radius: 4, x: 0, y: 2)

                            Image(systemName: "xmark")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundColor(.white)
                        }
                    }
                    .padding(.leading, 16)
                    .padding(.top, 32)

                    Spacer()

                    // Flash button (top right)
                    Button(action: {
                        isTorchOn.toggle()
                    }) {
                        ZStack {
                            Circle()
                                .fill(Color.white.opacity(0.2))
                                .frame(width: 44, height: 44)
                                .shadow(color: Color.black.opacity(0.3), radius: 4, x: 0, y: 2)

                            Image(systemName: isTorchOn ? "bolt.slash.fill" : "bolt.fill")
                                .font(.system(size: 18, weight: .semibold))
                                .foregroundColor(isTorchOn ? .white : Color(red: 0.96, green: 0.83, blue: 0.56))
                        }
                    }
                    .padding(.trailing, 16)
                    .padding(.top, 32)
                }

                if showManualEntryLink {
                    Button(action: {
                        completionHandler(.manualEntry)
                    }) {
                        Text("Can't scan? Enter details manually".localized(withComment: "MRZ Scanner"))
                            .font(.system(size: 14, weight: .medium))
                            .underline()
                            .foregroundColor(Color.white.opacity(0.9))
                            .shadow(color: Color.black.opacity(0.5), radius: 2, x: 1, y: 1)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 12)
                    }
                    // Starts below the tallest (two-line) positioning hint, so the two never overlap
                    .padding(.top, 40)
                    .transition(.opacity)
                }

                Spacer()
            }
        }
        .task {
            do { try await Task.sleep(for: manualEntryLinkDelay) } catch { return }
            withAnimation(.easeIn(duration: 0.3)) { showManualEntryLink = true }
        }
    }

    // MARK: - Scan Line Animation
    private func startScanLineAnimation() {
        // Calculate dynamic scan range based on scan box width
        let scanBoxWidth = contentConfig.scanBoxWidth * contentConfig.wireframeWidth
        let effectiveScanWidth = scanBoxWidth - contentConfig.scanBoxLeftPadding

        // Adjust boundaries: shift right and expand range
        let horizontalShift: CGFloat = 20  // Shift everything right by 10 points
        let leftBoundary = -(effectiveScanWidth / 2) + (contentConfig.scanBoxLeftPadding / 2) + horizontalShift
        let rightBoundary = (effectiveScanWidth / 2) + (contentConfig.scanBoxLeftPadding / 2) + horizontalShift + 20  // Extend right boundary

        scanLineOffset = leftBoundary // Start at left edge of scan box
        scanLineRotation = 0
        scanLineTimer?.invalidate()

        // Animation parameters
        let animationSpeed: CGFloat = 3.5 // Pixels per frame
        var movingRight = true

        scanLineTimer = Timer.scheduledTimer(withTimeInterval: 0.016, repeats: true) { _ in
            if movingRight {
                scanLineOffset += animationSpeed
                if scanLineOffset >= rightBoundary {
                    // Reached right boundary - instantly rotate 180 degrees and reverse direction
                    movingRight = false
                    scanLineRotation = 180
                }
            } else {
                scanLineOffset -= animationSpeed
                if scanLineOffset <= leftBoundary {
                    // Reached left boundary - instantly rotate back to 0 degrees and reverse direction
                    movingRight = true
                    scanLineRotation = 0
                }
            }
        }
    }

    private func stopScanLineAnimation() {
        scanLineTimer?.invalidate()
        scanLineTimer = nil
    }
}

// SwiftUI wrapper that hosts VisionViewController
struct MRZScanner: UIViewControllerRepresentable {
    let completionHandler: (MRZScanResult) -> Void
    let idType: IDType
    @Binding var scanStatus: ScanStatus
    @Binding var progress: CGFloat
    @Binding var isTorchOn: Bool

    func makeUIViewController(context: Context) -> VisionViewController {
        let vc = VisionViewController()
        vc.completionHandler = { result in
            completionHandler(result)
        }
        vc.statusCallback = { status in
            // keep SwiftUI state in sync on main thread
            DispatchQueue.main.async {
                self.scanStatus = status
            }
        }
        vc.progressCallback = { currentFrames, requiredFrames in
            // Update progress based on frame count
            DispatchQueue.main.async {
                self.progress = CGFloat(currentFrames) / CGFloat(max(requiredFrames, 1))
            }
        }
        vc.idType = idType
        return vc
    }

    func updateUIViewController(_ uiViewController: VisionViewController, context: Context) {
        // Keep properties updated if they change
        uiViewController.completionHandler = { result in
            completionHandler(result)
        }
        uiViewController.statusCallback = { status in
            DispatchQueue.main.async {
                self.scanStatus = status
            }
        }
        uiViewController.progressCallback = { currentFrames, requiredFrames in
            DispatchQueue.main.async {
                self.progress = CGFloat(currentFrames) / CGFloat(max(requiredFrames, 1))
            }
        }
        uiViewController.idType = idType
        
        // Update torch state
        uiViewController.setTorch(on: isTorchOn)
    }
}

public class VisionViewController: ViewController {
    // Only used on the camera frame queue
    private let consensus = MRZConsensus()
    private var mrzFound = false
    private var framesWithoutMRZ = 0

    // Hint system for guiding user camera positioning
    private var hintLabel: UILabel?
    private var hintContainerView: UIView?
    private var scanStartTime: TimeInterval = 0
    private var lastHintUpdateTime: TimeInterval = 0
    private let hintDelaySeconds: TimeInterval = 5.0  // Wait before showing hints
    private let hintUpdateIntervalSeconds: TimeInterval = 1.5  // Minimum time between hint changes

    // MRZ text overlay
    private var mrzTextOverlay: MRZTextOverlayView?

    var completionHandler: ((MRZScanResult) -> (Void))?
    var statusCallback: ((ScanStatus) -> Void)?
    var progressCallback: ((Int, Int) -> Void)?
    var idType: IDType = .passport // Default to passport

    // MARK: - Scan State Management
    private var scanStatus: ScanStatus = .initial {
        didSet {
            handleStatusChange(from: oldValue, to: scanStatus)
            statusCallback?(scanStatus)
        }
    }

    // MARK: - Haptic Feedback
    private var hapticTimer: Timer?
    private let feedbackGenerator = UIImpactFeedbackGenerator(style: .light)

    // MARK: - Scan Timeout
    private var scanTimeoutTimer: Timer?
    private let scanTimeoutDuration: TimeInterval = 60.0 // 60 seconds

    public override func viewDidLoad() {
        super.viewDidLoad()

        // Setup MRZ text overlay
        setupMRZTextOverlay()

        // Start 60-second timeout timer
        startScanTimeout()
    }

    override func cameraSetupDidFail() {
        cancelScanTimeout()
        stopHapticFeedback()
        completionHandler?(.cameraUnavailable)
    }

    // MARK: - Scan Timeout Methods
    private func startScanTimeout() {
        scanTimeoutTimer = Timer.scheduledTimer(withTimeInterval: scanTimeoutDuration, repeats: false) { [weak self] _ in
            self?.handleScanTimeout()
        }
    }

    private func cancelScanTimeout() {
        scanTimeoutTimer?.invalidate()
        scanTimeoutTimer = nil
    }

    private func handleScanTimeout() {
        // Stop the camera
        captureSessionQueue.sync {
            self.captureSession.stopRunning()
        }

        // Stop haptic feedback
        stopHapticFeedback()

        // Clear MRZ overlay
        mrzTextOverlay?.clearOverlay()

        // Cancel timeout timer
        cancelScanTimeout()

        // Call completion handler with timeout result
        DispatchQueue.main.async {
            self.completionHandler?(.timeout)
        }
    }

    // MARK: - Region of Interest Override
    override func calculateRegionOfInterest() {
        // Position ROI inside the corner brackets (no visual cutout, only used for the hints)
        let desiredHeightRatio: CGFloat
        let desiredWidthRatio: CGFloat
        let maxPortraitWidth: CGFloat
        let verticalOffset: CGFloat // Offset from center (negative = higher, positive = lower)

        switch idType {
        case .passport:
            // Passport: Lower position, wider region
            desiredHeightRatio = 0.15  // Shorter height (was 0.2)
            desiredWidthRatio = 0.69   // Wider (was 0.8)
            maxPortraitWidth = 0.69
            verticalOffset = -0.20     // Move down significantly (positive = lower on screen)

        case .idCard, .residencePermit:
            // ID/Residence: Narrower region, centered
            desiredHeightRatio = 0.17  // Shorter height
            desiredWidthRatio = 0.70   // Narrower (was 0.8)
            maxPortraitWidth = 0.70
            verticalOffset = 0.0       // Keep centered
        }

        // Figure out size of ROI
        let size: CGSize
        if currentOrientation.isPortrait || currentOrientation == .unknown {
            size = CGSize(
                width: min(desiredWidthRatio * bufferAspectRatio, maxPortraitWidth),
                height: desiredHeightRatio / bufferAspectRatio)
        } else {
            size = CGSize(width: desiredWidthRatio, height: desiredHeightRatio)
        }

        // Position with vertical offset
        let yPosition = ((1 - size.height) / 2) + verticalOffset
        regionOfInterest.origin = CGPoint(x: (1 - size.width) / 2, y: yPosition)
        regionOfInterest.size = size

        updateTextOrientation()

        // Update MRZ overlay guide rect with new ROI
        updateMRZOverlayGuideRect()
    }

    public override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        stopHapticFeedback()
        cancelScanTimeout()
        // Turn off torch when leaving
        setTorch(on: false)
    }

    // MARK: - Torch Control
    
    /// Toggle the device torch/flashlight
    func setTorch(on: Bool) {
        guard let device = captureDevice, device.hasTorch else { return }
        
        do {
            try device.lockForConfiguration()
            device.torchMode = on ? .on : .off
            device.unlockForConfiguration()
        } catch {
            print("Error setting torch: \(error)")
        }
    }

    public override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        // Update overlay guide rect when layout changes
        updateMRZOverlayGuideRect()
    }

    // MARK: - Haptic Feedback Methods

    private func startDetectingHaptics() {
        // Soft pulsing vibration every 1 second while detecting
        stopHapticFeedback()
        hapticTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            self?.feedbackGenerator.impactOccurred(intensity: 0.5)
        }
    }

    private func triggerHoldStillHaptic() {
        // Short vibration when transitioning to "hold still"
        feedbackGenerator.impactOccurred(intensity: 0.7)
    }

    private func stopHapticFeedback() {
        hapticTimer?.invalidate()
        hapticTimer = nil
    }

    // MARK: - State Change Handler

    private func handleStatusChange(from oldStatus: ScanStatus, to newStatus: ScanStatus) {
        switch newStatus {
        case .initial:
            stopHapticFeedback()

        case .detecting:
            if oldStatus != .detecting {
                startDetectingHaptics()
            }

        case .holdStill:
            if oldStatus != .holdStill {
                stopHapticFeedback()
                triggerHoldStillHaptic()
            }
        }

        // Setup hint label
        setupHintLabel()

        // Record scan start time
        scanStartTime = CACurrentMediaTime()
    }

    // MARK: - MRZ Text Overlay

    private func setupMRZTextOverlay() {
        guard MRZScanConfig.enableMRZOverlay else { return }

        let overlay = MRZTextOverlayView()
        overlay.translatesAutoresizingMaskIntoConstraints = false
        overlay.backgroundColor = .clear
        view.addSubview(overlay)

        // Position overlay to cover the entire preview area
        NSLayoutConstraint.activate([
            overlay.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            overlay.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            overlay.topAnchor.constraint(equalTo: view.topAnchor),
            overlay.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])

        self.mrzTextOverlay = overlay

        // Set initial guide rect based on region of interest
        updateMRZOverlayGuideRect()

        // Set placeholder document type based on scanner ID type
        let docTypeString: String
        switch idType {
        case .passport:
            docTypeString = "passport"
        case .idCard:
            docTypeString = "id-card"
        case .residencePermit:
            docTypeString = "residence-permit"
        }
        overlay.setPlaceholderDocumentType(docTypeString)

        if MRZScanConfig.enableDebugLogging {
            print("VisionViewController: MRZ text overlay setup complete")
        }
    }

    private func updateMRZOverlayGuideRect() {
        guard let overlay = mrzTextOverlay else { return }

        // Calculate guide rect to match the SwiftUI MRZ guide box position
        // This uses the same contentConfig values as MrzScannerHostView
        
        let screenWidth = view.bounds.width
        let screenHeight = view.bounds.height

        let contentConfig = getContentConfig(idType: idType)
        
        let wireframeWidth: CGFloat = contentConfig.wireframeWidth
        let wireframeHeight: CGFloat = contentConfig.wireframeHeight
        let scanBoxBottom: CGFloat = contentConfig.scanBoxBottom
        let scanBoxWidth: CGFloat = contentConfig.scanBoxWidth
        let scanBoxHeight: CGFloat = contentConfig.scanBoxHeight
        let scanBoxLeftPadding: CGFloat = contentConfig.scanBoxLeftPadding

        let safeAreaTop = view.safeAreaInsets.top
        let safeAreaBottom = view.safeAreaInsets.bottom
        let availableHeight = screenHeight - safeAreaTop - safeAreaBottom
        
        // Calculate wireframe position (matching SwiftUI VStack layout)
        // VStack: Spacer(), wireframe, Spacer(40), Group(height:0), Spacer(100), Spacer()
        let fixedSpaceBelow: CGFloat = 40 + 100
        let wireframeTopWithinSafeArea = (availableHeight - wireframeHeight - fixedSpaceBelow) / 2
        let wireframeTop = safeAreaTop + wireframeTopWithinSafeArea
        let wireframeLeft = (screenWidth - wireframeWidth) / 2
        
        // Calculate MRZ box position within wireframe
        let mrzWidth = wireframeWidth * scanBoxWidth - scanBoxLeftPadding
        let mrzHeight = scanBoxHeight
        let mrzRelativeY = wireframeHeight - scanBoxBottom - mrzHeight
        
        // MRZ box position in screen coordinates
        let mrzX = wireframeLeft + scanBoxLeftPadding
        let mrzY = wireframeTop + mrzRelativeY
        
        let guideRect = CGRect(x: mrzX, y: mrzY, width: mrzWidth, height: mrzHeight)
        overlay.setGuideRect(guideRect)

        if MRZScanConfig.enableDebugLogging {
            print("VisionViewController: MRZ overlay guide rect updated")
            print("  - Guide rect: \(guideRect)")
            print("  - View bounds: \(view.bounds)")
            print("  - Safe area: top=\(safeAreaTop), bottom=\(safeAreaBottom)")
        }
    }

    // MARK: - Hint System

    private func setupHintLabel() {
        // Create container with semi-transparent background
        let container = UIView()
        container.backgroundColor = UIColor.black.withAlphaComponent(0.7)
        container.layer.cornerRadius = 10
        container.translatesAutoresizingMaskIntoConstraints = false
        container.alpha = 0  // Start hidden

        // Create hint label
        let label = UILabel()
        label.textColor = UIColor.orange
        label.font = .systemFont(ofSize: 14, weight: .medium)
        label.textAlignment = .center
        label.numberOfLines = 2
        label.text = ""
        label.translatesAutoresizingMaskIntoConstraints = false

        container.addSubview(label)
        view.addSubview(container)

        // Constraints for container (top center, below safe area)
        NSLayoutConstraint.activate([
            container.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            container.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 60),
            container.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, multiplier: 0.9),
            container.heightAnchor.constraint(greaterThanOrEqualToConstant: 36)
        ])

        // Constraints for label
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 16),
            label.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -16),
            label.topAnchor.constraint(equalTo: container.topAnchor, constant: 8),
            label.bottomAnchor.constraint(equalTo: container.bottomAnchor, constant: -8)
        ])

        self.hintLabel = label
        self.hintContainerView = container
    }

    private func analyzeBoxPositionsAndShowHint(greenBoxes: [CGRect], redBoxes: [CGRect]) {
        let currentTime = CACurrentMediaTime()

        // Don't show hints until after delay
        guard currentTime - scanStartTime >= hintDelaySeconds else { return }

        // Don't update hints too frequently
        guard currentTime - lastHintUpdateTime >= hintUpdateIntervalSeconds else { return }

        // Determine which boxes are "noise" (would have been filtered out)
        let roiWidth = regionOfInterest.width

        // Find boxes that are too narrow to be MRZ (less than 50% of ROI width)
        let noiseRedBoxes = redBoxes.filter { $0.width < roiWidth * 0.5 }

        // Find green boxes that have inconsistent widths
        let maxGreenWidth = greenBoxes.map { $0.width }.max() ?? 0
        let noiseGreenBoxes = greenBoxes.filter { $0.width < maxGreenWidth * 0.85 }

        // Combine all noise boxes
        let allNoiseBoxes = noiseRedBoxes + noiseGreenBoxes

        // If no noise boxes, hide hint
        guard !allNoiseBoxes.isEmpty else {
            hideHint()
            return
        }

        // Get the MRZ boxes (proper width green boxes)
        let mrzBoxes = greenBoxes.filter { $0.width >= maxGreenWidth * 0.85 }

        // If no MRZ boxes detected yet, just show generic hint
        guard !mrzBoxes.isEmpty else {
            showHint("Position MRZ in the frame".localized(withComment: "MRZ Scanner"))
            return
        }

        // Calculate average Y position of MRZ boxes and noise boxes
        // Note: In Vision coordinates, Y increases upward (bottom = 0, top = 1)
        let avgMrzY = mrzBoxes.map { $0.midY }.reduce(0, +) / CGFloat(mrzBoxes.count)
        let avgNoiseY = allNoiseBoxes.map { $0.midY }.reduce(0, +) / CGFloat(allNoiseBoxes.count)

        // Calculate average X position to detect if noise is on the sides
        let avgMrzX = mrzBoxes.map { $0.midX }.reduce(0, +) / CGFloat(mrzBoxes.count)
        let avgNoiseX = allNoiseBoxes.map { $0.midX }.reduce(0, +) / CGFloat(allNoiseBoxes.count)

        // Determine the hint based on noise position relative to MRZ
        let yDifference = avgNoiseY - avgMrzY
        let xDifference = abs(avgNoiseX - avgMrzX)

        // Check if noise is roughly at the same Y level as MRZ (within 10% of frame height)
        let isSameYLevel = abs(yDifference) < 0.1

        // Check if noise is significantly to the side
        let isOnSide = xDifference > 0.15

        if isSameYLevel && !isOnSide {
            // Noise is among the MRZ lines - user should move closer
            showHint("Move slightly closer to the ID".localized(withComment: "MRZ Scanner"))
        } else if yDifference > 0.15 {
            // Noise is above MRZ (higher Y in Vision coords)
            // In camera view (which is flipped), this means noise appears below
            // User should move camera down to exclude noise
            showHint("Move camera slightly down".localized(withComment: "MRZ Scanner"))
        } else if yDifference < -0.15 {
            // Noise is below MRZ (lower Y in Vision coords)
            // In camera view, this means noise appears above
            // User should move camera up to exclude noise
            showHint("Move camera slightly up".localized(withComment: "MRZ Scanner"))
        } else if isOnSide {
            // Noise is on the sides
            if avgNoiseX < avgMrzX {
                showHint("Move camera slightly right".localized(withComment: "MRZ Scanner"))
            } else {
                showHint("Move camera slightly left".localized(withComment: "MRZ Scanner"))
            }
        } else {
            // Generic hint
            showHint("Center the MRZ in the frame".localized(withComment: "MRZ Scanner"))
        }

        lastHintUpdateTime = currentTime
    }

    private func showHint(_ text: String) {
        guard let label = hintLabel, let container = hintContainerView else { return }

        DispatchQueue.main.async {
            label.text = text

            if container.alpha == 0 {
                UIView.animate(withDuration: 0.3) {
                    container.alpha = 1
                }
            }
        }
    }

    private func hideHint() {
        guard let container = hintContainerView else { return }

        DispatchQueue.main.async {
            if container.alpha == 1 {
                UIView.animate(withDuration: 0.3) {
                    container.alpha = 0
                }
            }
        }
    }

    /// Check if a text line looks like MRZ
    private func isMRZLikeLine(_ text: String) -> Bool {
        // MRZ lines are 30 chars (TD1) or 44 chars (TD3)
        guard text.count >= 28 && text.count <= 46 else { return false }

        // Check for high proportion of MRZ characters
        let mrzChars = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<")
        let mrzCharCount = text.filter { mrzChars.contains($0) }.count
        let mrzRatio = Float(mrzCharCount) / Float(text.count)

        // Should be mostly MRZ characters
        guard mrzRatio > 0.85 else { return false }

        // Should contain '<' (filler character)
        guard text.contains("<") else { return false }

        // Check for MRZ-like patterns
        let hasDocType = text.hasPrefix("P") || text.hasPrefix("I") || text.hasPrefix("A") || text.hasPrefix("C")
        let hasFillers = text.filter { $0 == "<" }.count >= 2

        return hasDocType || hasFillers
    }

    // MARK: - Text recognition

    public override func captureOutput(
        _ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer,
        from connection: AVCaptureConnection
    ) {
        guard !mrzFound, let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }

        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        try? VNImageRequestHandler(cvPixelBuffer: pixelBuffer, orientation: textOrientation, options: [:]).perform([request])
        readMRZ(from: request.results ?? [])
    }

    private func readMRZ(from observations: [VNRecognizedTextObservation]) {
        // Vision measures from the bottom, so the top line has the highest position
        let readLines = observations
            .sorted { $0.boundingBox.midY > $1.boundingBox.midY }
            .compactMap { observation in observation.topCandidates(1).first.map { (text: $0.string, box: observation.boundingBox) } }

        var mrzLines: [String] = [], mrzBoxes: [CGRect] = [], otherBoxes: [CGRect] = []
        for line in readLines {
            let text = line.text.uppercased().replacingOccurrences(of: " ", with: "")
            if isMRZLikeLine(text) {
                mrzLines.append(text)
                mrzBoxes.append(line.box)
            } else {
                otherBoxes.append(line.box)
            }
        }
        analyzeBoxPositionsAndShowHint(greenBoxes: mrzBoxes, redBoxes: otherBoxes)

        guard !mrzLines.isEmpty else {
            // Reads of a document that is gone must not be voted with the next document
            framesWithoutMRZ += 1
            if framesWithoutMRZ == 3 { consensus.reset() }
            return
        }
        framesWithoutMRZ = 0

        let texts = readLines.map(\.text)
        if let mrz = consensus.offer(texts) {
            mrzFound = true
            onMRZExtracted(mrz)
        } else {
            onMRZLinesDetected(mrzLines)
            // The bar fills up only on a read that passes
            let votedReads = min(consensus.dateLineReads, MRZConsensus.minReads - 1)
            onProgressUpdate(currentFrames: votedReads, requiredFrames: MRZConsensus.minReads)
        }
    }

}

extension VisionViewController {
    func onMRZExtracted(_ mrz: String) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }

            self.hideHint()

            self.mrzTextOverlay?.updateMrzLines(mrz.components(separatedBy: "\n"))
            self.mrzTextOverlay?.setConfirmationMode(true)
            self.showString(string: mrz)
            self.completionHandler?(.success(mrz))
        }
    }

    func onMRZLinesDetected(_ lines: [String]) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }

            // Transition to detecting state when MRZ is first detected
            if self.scanStatus == .initial {
                self.scanStatus = .detecting
            }

            // Update MRZ text overlay with detected lines
            self.mrzTextOverlay?.updateMrzLines(lines)

            if MRZScanConfig.enableDebugLogging {
                print("Detected MRZ lines: \(lines.joined(separator: " | "))")
            }
        }
    }

    func onProgressUpdate(currentFrames: Int, requiredFrames: Int) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }

            // Ensure we're in holdStill state when showing progress
            if currentFrames > 0 && self.scanStatus != .holdStill {
                self.scanStatus = .holdStill
            }

            // Update SwiftUI progress bar
            self.progressCallback?(currentFrames, requiredFrames)

            if MRZScanConfig.enableDebugLogging {
                print("Progress: \(currentFrames)/\(requiredFrames) valid frames")
            }
        }
    }
}

