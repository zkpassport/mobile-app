package expo.modules.facematch

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise
import java.io.File
import android.util.Log

class FaceMatch : Module() {
  companion object {
    private const val TAG = "FaceMatch"
  }

  // Each module class must implement the definition function. The definition consists of components
  // that describes the module's functionality and behavior.
  // See https://docs.expo.dev/modules/module-api for more details about available components.
  override fun definition() = ModuleDefinition {
    // Sets the name of the module that JavaScript code will use to refer to the module. Takes a string as an argument.
    // Can be inferred from module's class name, but it's recommended to set it explicitly for clarity.
    // The module will be accessible from `requireNativeModule('FaceMatch')` in JavaScript.
    Name("FaceMatch")

    // Initialize both detection and recognition sessions
    AsyncFunction("initSessions") { detectorPath: String, recognitionPath: String, promise: Promise ->
      try {
        Log.d(TAG, "initSessions: detector='$detectorPath' recognition='$recognitionPath'")

        // Validate inputs
        if (!File(detectorPath).exists()) {
          val error = "{\"error\":\"detector_not_found\",\"path\":\"$detectorPath\"}"
          Log.e(TAG, "Error: $error")
          promise.resolve(error)
          return@AsyncFunction
        }
        if (!File(recognitionPath).exists()) {
          val error = "{\"error\":\"recognition_not_found\",\"path\":\"$recognitionPath\"}"
          Log.e(TAG, "Error: $error")
          promise.resolve(error)
          return@AsyncFunction
        }

        // Call the native method via JNI
        Log.d(TAG, "Calling initSessions()")
        val result = FaceMatchJNI.initSessions(detectorPath, recognitionPath)
        Log.d(TAG, "initSessions() returned $result")

        promise.resolve(result)
      } catch (e: Exception) {
        Log.e(TAG, "Error in initSessions", e)
        promise.resolve("{\"error\":\"${escapeJson(e.message ?: "Unknown error")}\"}")
      }
    }

    // Cleanup sessions and free memory
    AsyncFunction("cleanupSessions") { promise: Promise ->
      try {
        Log.d(TAG, "Calling cleanupSessions()")
        val result = FaceMatchJNI.cleanupSessions()
        Log.d(TAG, "cleanupSessions() returned $result")
        promise.resolve(result)
      } catch (e: Exception) {
        Log.e(TAG, "Error in cleanupSessions", e)
        promise.resolve("{\"error\":\"${escapeJson(e.message ?: "Unknown error")}\"}")
      }
    }

    // Analyze face detection only (fast path) - returns landmarks, pose, gaze
    AsyncFunction("analyzeFaceDetection") { bytes: List<Int>, scrfdModelPath: String, promise: Promise ->
      try {
        // Convert List<Int> to ByteArray
        val byteArray = ByteArray(bytes.size)
        for (i in bytes.indices) {
          byteArray[i] = bytes[i].toByte()
        }

        Log.d(TAG, "analyzeFaceDetection: bytes=${byteArray.size} scrfd='$scrfdModelPath'")

        // Validate inputs
        if (byteArray.isEmpty()) {
          val error = "{\"error\":\"empty_image_bytes\"}"
          Log.e(TAG, "Error: $error")
          promise.resolve(error)
          return@AsyncFunction
        }
        if (!File(scrfdModelPath).exists()) {
          val error = "{\"error\":\"scrfd_not_found\",\"path\":\"$scrfdModelPath\"}"
          Log.e(TAG, "Error: $error")
          promise.resolve(error)
          return@AsyncFunction
        }

        // Call the native method via JNI
        Log.d(TAG, "Calling analyzeFaceDetection()")
        val result = FaceMatchJNI.analyzeFaceDetection(byteArray, scrfdModelPath)
        Log.d(TAG, "analyzeFaceDetection() returned ${result.take(200)}")

        promise.resolve(result)
      } catch (e: Exception) {
        Log.e(TAG, "Error in analyzeFaceDetection", e)
        promise.resolve("{\"error\":\"${escapeJson(e.message ?: "Unknown error")}\"}")
      }
    }

    // Generate face embedding only - requires pre-detected landmarks
    AsyncFunction("analyzeFaceEmbedding") { bytes: List<Int>, arcfaceModelPath: String, landmarksJson: String, promise: Promise ->
      try {
        // Convert List<Int> to ByteArray
        val byteArray = ByteArray(bytes.size)
        for (i in bytes.indices) {
          byteArray[i] = bytes[i].toByte()
        }

        Log.d(TAG, "analyzeFaceEmbedding: bytes=${byteArray.size} arc='$arcfaceModelPath'")

        // Validate inputs
        if (byteArray.isEmpty()) {
          val error = "{\"error\":\"empty_image_bytes\"}"
          Log.e(TAG, "Error: $error")
          promise.resolve(error)
          return@AsyncFunction
        }
        if (!File(arcfaceModelPath).exists()) {
          val error = "{\"error\":\"arcface_not_found\",\"path\":\"$arcfaceModelPath\"}"
          Log.e(TAG, "Error: $error")
          promise.resolve(error)
          return@AsyncFunction
        }

        // Call the native method via JNI
        Log.d(TAG, "Calling analyzeFaceEmbedding()")
        val result = FaceMatchJNI.analyzeFaceEmbedding(byteArray, arcfaceModelPath, landmarksJson)
        Log.d(TAG, "analyzeFaceEmbedding() returned ${result.take(200)}")

        promise.resolve(result)
      } catch (e: Exception) {
        Log.e(TAG, "Error in analyzeFaceEmbedding", e)
        promise.resolve("{\"error\":\"${escapeJson(e.message ?: "Unknown error")}\"}")
      }
    }
  }

  private fun escapeJson(s: String): String {
    return s.replace("\\", "\\\\").replace("\"", "\\\"")
  }
}
