import { Platform } from "react-native"
import * as FileSystem from "expo-file-system/legacy"
import { CDN_URL } from "@/lib/constants"
import {
  DownloadProgress,
  ensureRemoteFile,
  isRemoteFileOnDisk,
  remoteFilePath,
  RemoteFile,
  restartDownload,
} from "@/lib/remoteFile"
import { canAttest } from "./attestation"

const DETECTOR_MODEL: RemoteFile = {
  url: `${CDN_URL}/models/scrfd_2.5g_bnkps.ort`,
  fileName: "scrfd_2.5g_bnkps.ort",
  bytes: 3_368_160,
}

// The same ArcFace model with its weights stored in 8 bits, a quarter of the full size. ONNX
// Runtime turns them back into 32-bit weights when it loads the model, so it runs as before; the
// rounding moves match scores by less than 0.01.
const RECOGNITION_MODEL: RemoteFile = {
  url: `${CDN_URL}/models/arcface_int8.onnx`,
  fileName: "arcface_int8.onnx",
  bytes: 43_807_506,
}

const TOTAL_BYTES = DETECTOR_MODEL.bytes + RECOGNITION_MODEL.bytes

export const FACEMATCH_MODELS_MB = Math.round(TOTAL_BYTES / 1_000_000)

export type FaceMatchModelPaths = { detector: string; recognition: string }

/** Local paths of both face models, downloading them on first use. Progress is weighted by size. */
export async function ensureFaceMatchModels(
  onProgress?: DownloadProgress,
): Promise<FaceMatchModelPaths> {
  // Older versions downloaded the full-size model. Free its space on upgraded installs.
  FileSystem.deleteAsync(FileSystem.cacheDirectory + "arcface.ort", { idempotent: true }).catch(
    () => {},
  )

  const downloaded = { detector: 0, recognition: 0 }
  const report = () => onProgress?.((downloaded.detector + downloaded.recognition) / TOTAL_BYTES)

  const [detector, recognition] = await Promise.all([
    ensureRemoteFile(DETECTOR_MODEL, (fraction) => {
      downloaded.detector = fraction * DETECTOR_MODEL.bytes
      report()
    }),
    ensureRemoteFile(RECOGNITION_MODEL, (fraction) => {
      downloaded.recognition = fraction * RECOGNITION_MODEL.bytes
      report()
    }),
  ])
  return { detector, recognition }
}

// Fixed names from older Android builds, which unpacked the models next to the app data.
// They stay the same even when the models we download are replaced.
const UNPACKED_MODEL_FILES = ["scrfd_2.5g_bnkps.ort", "arcface.ort"]

export function deleteUnpackedFaceMatchModels(): void {
  if (Platform.OS !== "android") return
  for (const fileName of UNPACKED_MODEL_FILES) {
    const unpackedPath = FileSystem.documentDirectory + fileName
    FileSystem.deleteAsync(unpackedPath, { idempotent: true }).catch(() => {})
  }
}

/** Local paths of both models when they are already complete on disk, otherwise null. */
export async function faceMatchModelsOnDisk(): Promise<FaceMatchModelPaths | null> {
  const filesOnDisk = await Promise.all([
    isRemoteFileOnDisk(DETECTOR_MODEL),
    isRemoteFileOnDisk(RECOGNITION_MODEL),
  ])
  if (!filesOnDisk.every(Boolean)) return null
  return {
    detector: remoteFilePath(DETECTOR_MODEL),
    recognition: remoteFilePath(RECOGNITION_MODEL),
  }
}

export function restartFaceMatchModelsDownload(): void {
  restartDownload(DETECTOR_MODEL)
  restartDownload(RECOGNITION_MODEL)
}

/**
 * Starts the download early so the face screen has less to wait for. Errors surface there.
 * Skipped on devices that cannot attest, as they never use the models.
 */
export function prefetchFaceMatchModels(): void {
  canAttest()
    .then((isSupported) => (isSupported ? ensureFaceMatchModels() : undefined))
    .catch((e) => console.warn("Face model prefetch failed:", e instanceof Error ? e.message : e))
}
