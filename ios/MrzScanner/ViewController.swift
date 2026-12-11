/*
Main view controller: handles camera and preview.
*/

import AVFoundation
import UIKit
import Vision

public class ViewController: UIViewController {
  // MARK: - UI objects
  var previewView: PreviewView!
  var numberView: UILabel!

  // Device orientation. Updated whenever the orientation changes to a
  // different supported orientation.
  var currentOrientation = UIDeviceOrientation.portrait

  // MARK: - Capture related objects
  let captureSession = AVCaptureSession()
  let captureSessionQueue = DispatchQueue(label: "com.example.apple-samplecode.CaptureSessionQueue")

  var captureDevice: AVCaptureDevice?

  var videoDataOutput = AVCaptureVideoDataOutput()
  let videoDataOutputQueue = DispatchQueue(
    label: "com.example.apple-samplecode.VideoDataOutputQueue")

  // MARK: - Region of interest (ROI) and text orientation
  // Region of video data output buffer that recognition should be run on.
  // Gets recalculated once the bounds of the preview layer are known.
  var regionOfInterest = CGRect(x: 0, y: 0, width: 1, height: 1)
  // Orientation of text to search for in the region of interest.
  var textOrientation = CGImagePropertyOrientation.up

  // Defaults to the 1080p ratio so the region of interest is always computable,
  // even when the camera could not be set up.
  var bufferAspectRatio = 1920.0 / 1080.0

  // MARK: - View controller methods

  public override func viewDidLoad() {
    super.viewDidLoad()

    // Create views
    previewView = PreviewView()
    numberView = UILabel()
    previewView.translatesAutoresizingMaskIntoConstraints = false
    numberView.translatesAutoresizingMaskIntoConstraints = false

    self.view.addSubview(previewView)
    self.view.addSubview(numberView)
    previewView.centerXAnchor.constraint(equalTo: view.centerXAnchor).isActive = true
    previewView.trailingAnchor.constraint(equalTo: view.trailingAnchor).isActive = true
    previewView.centerYAnchor.constraint(equalTo: view.centerYAnchor).isActive = true
    previewView.bottomAnchor.constraint(equalTo: view.bottomAnchor).isActive = true

    numberView.centerXAnchor.constraint(equalTo: view.centerXAnchor).isActive = true
    numberView.centerYAnchor.constraint(equalTo: view.centerYAnchor).isActive = true

    let tgr = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
    self.view.addGestureRecognizer(tgr)
    tgr.cancelsTouchesInView = true
    tgr.delaysTouchesEnded = true
    tgr.requiresExclusiveTouchType = true

    // Set up preview view.
    previewView.session = captureSession

    // Starting the capture session is a blocking call. Perform setup using
    // a dedicated serial dispatch queue to prevent blocking the main thread.
    captureSessionQueue.async {
      let cameraIsRunning = self.setupCamera()

      // Calculate region of interest now that the camera is setup.
      DispatchQueue.main.async {
        // Figure out initial ROI.
        self.calculateRegionOfInterest()
        if !cameraIsRunning {
          self.cameraSetupDidFail()
        }
      }
    }
  }

 public override func viewWillTransition(
   to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator
 ) {
   super.viewWillTransition(to: size, with: coordinator)

   // Only change the current orientation if the new one is landscape or
   // portrait. You can't really do anything about flat or unknown.
   let deviceOrientation = UIDevice.current.orientation
   if deviceOrientation.isPortrait || deviceOrientation.isLandscape {
     currentOrientation = deviceOrientation
   }

   // Handle device orientation in the preview layer.
   if let videoPreviewLayerConnection = previewView.videoPreviewLayer.connection {
     if let newVideoOrientation = AVCaptureVideoOrientation(deviceOrientation: deviceOrientation) {
       videoPreviewLayerConnection.videoOrientation = newVideoOrientation
     }
   }

   // Orientation changed: figure out new region of interest (ROI).
   calculateRegionOfInterest()
 }

  // MARK: - Setup

  func calculateRegionOfInterest() {
    // In landscape orientation the desired ROI is specified as the ratio of
    // buffer width to height. When the UI is rotated to portrait, keep the
    // vertical size the same (in buffer pixels). Also try to keep the
    // horizontal size the same up to a maximum ratio.
    let desiredHeightRatio = 0.2
    let desiredWidthRatio = 0.8
    let maxPortraitWidth = 0.9
    // Figure out size of ROI.
    let size: CGSize
    if currentOrientation.isPortrait || currentOrientation == .unknown {
      size = CGSize(
        width: min(desiredWidthRatio * bufferAspectRatio, maxPortraitWidth),
        height: desiredHeightRatio / bufferAspectRatio)
    } else {
      size = CGSize(width: desiredWidthRatio, height: desiredHeightRatio)
    }
    // Make it centered.
    regionOfInterest.origin = CGPoint(x: (1 - size.width) / 2, y: (1 - size.height) / 2)
    regionOfInterest.size = size

    updateTextOrientation()
  }

  func updateTextOrientation() {
    // Compensate for orientation (buffers always come in the same orientation).
    switch currentOrientation {
    case .landscapeLeft:
      textOrientation = CGImagePropertyOrientation.up
    case .landscapeRight:
      textOrientation = CGImagePropertyOrientation.down
    case .portraitUpsideDown:
      textOrientation = CGImagePropertyOrientation.left
    default:  // We default everything else to .portraitUp
      textOrientation = CGImagePropertyOrientation.right
    }
  }

  /// Called on the main queue when the capture session could not be started.
  /// Subclasses report the failure to their caller.
  func cameraSetupDidFail() {}

  /// Returns true when the capture session is running.
  func setupCamera() -> Bool {
    guard
      let captureDevice = AVCaptureDevice.default(
        .builtInWideAngleCamera, for: AVMediaType.video, position: .back)
    else {
      print("Could not create capture device.")
      return false
    }
    self.captureDevice = captureDevice

    // Large enough for one accurate text pass per frame; 4K frames only make each pass slower
    captureSession.sessionPreset = AVCaptureSession.Preset.hd1920x1080
    bufferAspectRatio = 1920.0 / 1080.0

    guard let deviceInput = try? AVCaptureDeviceInput(device: captureDevice) else {
      print("Could not create device input.")
      return false
    }
    if captureSession.canAddInput(deviceInput) {
      captureSession.addInput(deviceInput)
    } else {
      print("Could not add device input.")
      return false
    }

    // Configure video data output.
    videoDataOutput.alwaysDiscardsLateVideoFrames = true
    videoDataOutput.setSampleBufferDelegate(self, queue: videoDataOutputQueue)
    videoDataOutput.videoSettings = [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
    ]
    if captureSession.canAddOutput(videoDataOutput) {
      captureSession.addOutput(videoDataOutput)
      // NOTE:
      // There is a trade-off to be made here. Enabling stabilization will
      // give temporally more stable results and should help the recognizer
      // converge. But if it's enabled the VideoDataOutput buffers don't
      // match what's displayed on screen, which makes drawing bounding
      // boxes very hard. Disable it in this app to allow drawing detected
      // bounding boxes on screen.
        videoDataOutput.connection(with: AVMediaType.video)?.preferredVideoStabilizationMode = .off
    } else {
      print("Could not add VDO output")
      return false
    }

    // Set zoom and autofocus to help focus on very small text.
    do {
      try captureDevice.lockForConfiguration()
      captureDevice.videoZoomFactor = 1.5
      captureDevice.autoFocusRangeRestriction = .near
      captureDevice.unlockForConfiguration()
    } catch {
      print("Could not set zoom level due to error: \(error)")
      return false
    }

    captureSession.startRunning()
    return true
  }

  // MARK: - UI drawing and interaction

  func showString(string: String) {
    // Found a definite number.
    // Stop the camera synchronously to ensure that no further buffers are
    // received. Then update the number view asynchronously.
    captureSessionQueue.sync {
      self.captureSession.stopRunning()
      DispatchQueue.main.async {
        self.numberView.text = string
        self.numberView.isHidden = false
      }
    }
  }

  @IBAction func handleTap(_ sender: UITapGestureRecognizer) {
    captureSessionQueue.async {
      if !self.captureSession.isRunning {
        self.captureSession.startRunning()
      }
      DispatchQueue.main.async {
        self.numberView.isHidden = true
      }
    }
  }
}

// MARK: - AVCaptureVideoDataOutputSampleBufferDelegate

extension ViewController: AVCaptureVideoDataOutputSampleBufferDelegate {

  public func captureOutput(
    _ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer,
    from connection: AVCaptureConnection
  ) {
    // This is implemented in VisionViewController.
  }
}

// MARK: - Utility extensions

extension AVCaptureVideoOrientation {
  init?(deviceOrientation: UIDeviceOrientation) {
    switch deviceOrientation {
    case .portrait: self = .portrait
    case .portraitUpsideDown: self = .portraitUpsideDown
    case .landscapeLeft: self = .landscapeRight
    case .landscapeRight: self = .landscapeLeft
    default: return nil
    }
  }
}
