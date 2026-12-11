import { FaceLandmarks } from "@/services/facematch/types"
import FaceMatchModule from "./src/FaceMatchModule"
export { default } from "./src/FaceMatchModule"

/**
 * Initialize both detection and recognition sessions
 * Must be called once before using analyzeFaceDetection or analyzeFaceEmbedding
 * Call when component mounts or app starts
 */
export async function initSessions(detectorPath: string, recognitionPath: string) {
  return await FaceMatchModule.initSessions(detectorPath, recognitionPath)
}

/**
 * Cleanup both sessions and free memory
 * Call when component unmounts or app goes to background
 */
export async function cleanupSessions() {
  return await FaceMatchModule.cleanupSessions()
}

/** Reads an image into bytes, from a base64 string or from a file or http URI. */
async function imageBytesFromUri(photoUri: string): Promise<Uint8Array> {
  if (!photoUri) {
    throw new Error("photoUri is required")
  }

  // Check if it's a base64 string (with or without data URI prefix)
  // A JPEG in base64 starts with "/9j/", which must not be read as a file path
  if (
    photoUri.includes("base64,") ||
    photoUri.startsWith("/9j/") ||
    (!photoUri.startsWith("http") && !photoUri.startsWith("file") && !photoUri.startsWith("/"))
  ) {
    let base64String = photoUri

    // Remove data URI prefix if present
    if (photoUri.includes("base64,")) {
      const base64Index = photoUri.indexOf("base64,")
      base64String = photoUri.substring(base64Index + 7)
    }

    try {
      return new Uint8Array(Buffer.from(base64String, "base64"))
    } catch (error: any) {
      throw new Error(`Failed to decode base64 image: ${error.message}`)
    }
  }

  try {
    const res = await fetch(photoUri)
    let arrayBuffer: ArrayBuffer
    // Some RN/Expo environments expose arrayBuffer on Response; others require going through Blob first
    if (typeof (res as any).arrayBuffer === "function") {
      arrayBuffer = await (res as any).arrayBuffer()
    } else {
      const blob = await res.blob()
      if (blob && typeof (blob as any).arrayBuffer === "function") {
        arrayBuffer = await (blob as any).arrayBuffer()
      } else {
        throw new Error("arrayBuffer not supported by Blob/Response")
      }
    }
    return new Uint8Array(arrayBuffer)
  } catch (error: any) {
    throw new Error(`Failed to fetch image: ${error.message}`)
  }
}

/**
 * NEW: Fast face detection only - returns landmarks, pose, gaze
 * Runs only SCRFD model for quick UI updates
 */
export async function analyzeFaceDetection(bytes: Uint8Array | number[], scrfdModelPath: string) {
  const arr = bytes instanceof Uint8Array ? Array.from(bytes) : bytes
  return await FaceMatchModule.analyzeFaceDetection(arr, scrfdModelPath)
}

/**
 * NEW: Convenience helper to analyze face detection from an image URI
 * - Fetches bytes from the given `photoUri`
 * - Returns: { landmarks, pose, gaze, bbox, score }
 */
export async function analyzeFaceDetectionFromUri(photoUri: string, scrfdModelPath: string) {
  const bytes = await imageBytesFromUri(photoUri)
  return await analyzeFaceDetection(bytes, scrfdModelPath)
}

/**
 * NEW: Generate face embedding only - requires pre-detected landmarks
 * Runs only ArcFace model with provided landmarks
 */
export async function analyzeFaceEmbedding(
  bytes: Uint8Array | number[],
  arcfaceModelPath: string,
  landmarks: FaceLandmarks,
) {
  const arr = bytes instanceof Uint8Array ? Array.from(bytes) : bytes
  const landmarksJson = JSON.stringify(landmarks)
  return await FaceMatchModule.analyzeFaceEmbedding(arr, arcfaceModelPath, landmarksJson)
}

/**
 * NEW: Convenience helper to analyze face embedding from an image URI
 * - Fetches bytes from the given `photoUri`
 * - Requires landmarks from a previous detection call
 * - Returns: { embedding }
 */
export async function analyzeFaceEmbeddingFromUri(
  photoUri: string,
  landmarks: FaceLandmarks,
  arcfaceModelPath: string,
) {
  const bytes = await imageBytesFromUri(photoUri)
  return await analyzeFaceEmbedding(bytes, arcfaceModelPath, landmarks)
}
