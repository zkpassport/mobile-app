import ExpoModulesCore

public class FaceMatchModule: Module {
  public func definition() -> ModuleDefinition {
    Name("FaceMatch")

    // Initialize both detection and recognition sessions
    AsyncFunction("initSessions") { (
      detectorPath: String,
      recognitionPath: String
    ) -> String in
      #if targetEnvironment(simulator)
      return "{\"success\":true}"
      #endif
      var json = ""

      // Validate inputs before calling into Rust
      if !FileManager.default.fileExists(atPath: detectorPath) {
        let err = "{\"error\":\"detector_not_found\",\"path\":\"\(detectorPath)\"}"
        print("[FaceMatch] Error: \(err)")
        return err
      }
      if !FileManager.default.fileExists(atPath: recognitionPath) {
        let err = "{\"error\":\"recognition_not_found\",\"path\":\"\(recognitionPath)\"}"
        print("[FaceMatch] Error: \(err)")
        return err
      }

      detectorPath.withCString { detectorC in
        recognitionPath.withCString { recognitionC in
          let ptr = facematch_init_sessions(detectorC, recognitionC)
          if let ptr = ptr {
            defer { rust_string_free(ptr) }
            json = String(cString: ptr)
            print("[FaceMatch] facematch_init_sessions() returned \(json)")
          } else {
            print("[FaceMatch] Error: facematch_init_sessions() returned null")
            json = "{\"error\":\"init_failed\"}"
          }
        }
      }
      return json
    }

    // Cleanup sessions and free memory
    AsyncFunction("cleanupSessions") { () -> String in
      #if targetEnvironment(simulator)
      print("[FaceMatch] Running on Simulator — returning success")
      return "{\"success\":true}"
      #endif
      var json = ""
      let ptr = facematch_cleanup_sessions()
      if let ptr = ptr {
        defer { rust_string_free(ptr) }
        json = String(cString: ptr)
        print("[FaceMatch] facematch_cleanup_sessions() returned \(json)")
      } else {
        print("[FaceMatch] Error: facematch_cleanup_sessions() returned null")
        json = "{\"error\":\"cleanup_failed\"}"
      }
      return json
    }

    // Analyze face detection only - returns landmarks, pose, gaze
    AsyncFunction("analyzeFaceDetection") { (
      bytes: [UInt8],
      scrfdModelPath: String
    ) -> String in
      #if targetEnvironment(simulator)
      return "{}"
      #endif
      var json = ""

      // Validate inputs before calling into Rust
      if bytes.isEmpty {
        let err = "{\"error\":\"empty_image_bytes\"}"
        print("[FaceMatch] Error: \(err)")
        return err
      }
      if !FileManager.default.fileExists(atPath: scrfdModelPath) {
        let err = "{\"error\":\"scrfd_not_found\",\"path\":\"\(scrfdModelPath)\"}"
        print("[FaceMatch] Error: \(err)")
        return err
      }

      bytes.withUnsafeBufferPointer { buf in
        guard let base = buf.baseAddress else {
          print("[FaceMatch] Error: baseAddress nil")
          json = ""
          return
        }
        scrfdModelPath.withCString { scrfdC in
          let ptr = analyze_face_detection(base, UInt(buf.count), scrfdC)
          if let ptr = ptr {
            defer { rust_string_free(ptr) }
            json = String(cString: ptr)
            print("[FaceMatch] analyze_face_detection() returned \(json.prefix(200))")
          } else {
            print("[FaceMatch] Error: analyze_face_detection() returned null")
            json = ""
          }
        }
      }
      return json
    }

    // Generate face embedding only - requires pre-detected landmarks
    AsyncFunction("analyzeFaceEmbedding") { (
      bytes: [UInt8],
      arcfaceModelPath: String,
      landmarksJson: String
    ) -> String in
      #if targetEnvironment(simulator)
      print("[FaceMatch] Running on Simulator — returning {}")
      return "{}"
      #endif
      var json = ""
      print("[FaceMatch] analyzeFaceEmbedding: bytes=\(bytes.count) arc='\(arcfaceModelPath)'")

      // Validate inputs before calling into Rust
      if bytes.isEmpty {
        let err = "{\"error\":\"empty_image_bytes\"}"
        print("[FaceMatch] Error: \(err)")
        return err
      }
      if !FileManager.default.fileExists(atPath: arcfaceModelPath) {
        let err = "{\"error\":\"arcface_not_found\",\"path\":\"\(arcfaceModelPath)\"}"
        print("[FaceMatch] Error: \(err)")
        return err
      }

      bytes.withUnsafeBufferPointer { buf in
        guard let base = buf.baseAddress else {
          print("[FaceMatch] Error: baseAddress nil")
          json = ""
          return
        }
        arcfaceModelPath.withCString { arcfaceC in
          landmarksJson.withCString { landmarksC in
            print("[FaceMatch] Calling analyze_face_embedding()")
            let ptr = analyze_face_embedding(base, UInt(buf.count), arcfaceC, landmarksC)
            if let ptr = ptr {
              defer { rust_string_free(ptr) }
              json = String(cString: ptr)
              print("[FaceMatch] analyze_face_embedding() returned \(json.prefix(200))")
            } else {
              print("[FaceMatch] Error: analyze_face_embedding() returned null")
              json = ""
            }
          }
        }
      }
      return json
    }
  }
}
