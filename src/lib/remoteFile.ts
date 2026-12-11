import { AppState, Platform } from "react-native"
import * as FileSystem from "expo-file-system/legacy"

export type RemoteFile = {
  url: string
  fileName: string
  bytes: number
  headers?: Record<string, string>
}

/** Fraction of the file already on disk, from 0 to 1. */
export type DownloadProgress = (fraction: number) => void

export type RemoteFileErrorCode = "no_space" | "size_mismatch" | "download_failed"

export class RemoteFileError extends Error {
  constructor(
    public readonly code: RemoteFileErrorCode,
    message: string,
  ) {
    super(message)
    this.name = "RemoteFileError"
  }
}

// A download failure must not look like a proving failure: callers tell the two apart by
// this type, and a proving failure is retried in a way that drops the saved base proofs.
function rethrowAsRemoteFileError(e: unknown): never {
  if (e instanceof RemoteFileError) throw e
  throw new RemoteFileError("download_failed", e instanceof Error ? e.message : String(e))
}

type DownloadState = { lastFraction: number; restart?: () => void }

type InFlightTask = {
  promise: Promise<string>
  listeners: Set<DownloadProgress>
  state: DownloadState
}

const inFlight = new Map<string, InFlightTask>()

// iOS forwards every received chunk as a progress event, hundreds per second for a
// large file, and each call re-renders the caller. Pass on only visible changes.
const PROGRESS_STEP = 0.01
// Still one update per second while bytes arrive, so a stalled download can be told apart
const PROGRESS_INTERVAL_MS = 1000

function onlyVisibleChanges(notify: DownloadProgress): DownloadProgress {
  let last = -1
  let lastNotifiedAtMs = 0
  return (fraction) => {
    const now = Date.now()
    const isSmallChange = fraction < 1 && Math.abs(fraction - last) < PROGRESS_STEP
    if (fraction === last || (isSmallChange && now - lastNotifiedAtMs < PROGRESS_INTERVAL_MS)) {
      return
    }
    last = fraction
    lastNotifiedAtMs = now
    notify(fraction)
  }
}

// expo-file-system works with file:// URIs, but the native modules that read the
// files expect plain filesystem paths.
function toPlainPath(uri: string): string {
  return decodeURI(uri.replace(/^file:\/\//, ""))
}

// iOS may hold back a download started in the background until the phone is charging on Wi-Fi
function untilInForeground(): Promise<void> {
  if (Platform.OS !== "ios" || AppState.currentState !== "background") return Promise.resolve()
  return new Promise((resolve) => {
    const subscription = AppState.addEventListener("change", (appState) => {
      if (appState !== "active") return
      subscription.remove()
      resolve()
    })
  })
}

/**
 * Local filesystem path of a large file, downloaded first when missing or damaged.
 * Concurrent callers share one task and each still receives progress.
 */
export async function ensureRemoteFile(
  file: RemoteFile,
  onProgress?: DownloadProgress,
): Promise<string> {
  let task = inFlight.get(file.fileName)
  if (!task) {
    const listeners = new Set<DownloadProgress>()
    const state: DownloadState = { lastFraction: 0 }
    const notifyListeners = onlyVisibleChanges((fraction) => {
      state.lastFraction = fraction
      listeners.forEach((listener) => listener(fraction))
    })
    const promise = ensureOnDisk(file, notifyListeners, state)
      .catch(rethrowAsRemoteFileError)
      .finally(() => inFlight.delete(file.fileName))
    task = { promise, listeners, state }
    inFlight.set(file.fileName, task)
  }

  if (!onProgress) return task.promise

  task.listeners.add(onProgress)
  if (task.state.lastFraction > 0) onProgress(task.state.lastFraction)
  try {
    return await task.promise
  } finally {
    task.listeners.delete(onProgress)
  }
}

/** Starts a running download again from zero. Its callers keep waiting for the same file. */
export function restartDownload(file: RemoteFile): void {
  inFlight.get(file.fileName)?.state.restart?.()
}

function localUri(file: RemoteFile): string {
  return FileSystem.cacheDirectory + file.fileName
}

/** Where the file sits once it is on disk. */
export function remoteFilePath(file: RemoteFile): string {
  return toPlainPath(localUri(file))
}

/** Whether the complete file is already on disk. Never starts a download. */
export async function isRemoteFileOnDisk(file: RemoteFile): Promise<boolean> {
  const info = await FileSystem.getInfoAsync(localUri(file))
  return info.exists && info.size === file.bytes
}

async function ensureOnDisk(
  file: RemoteFile,
  onProgress: DownloadProgress,
  state: DownloadState,
): Promise<string> {
  // Big files belong in the cache folder: Apple does not allow anything the app can
  // fetch again in the backed-up area. So "Clear cache" in Settings drops them as
  // well, and the next use downloads them again.
  const uri = localUri(file)
  if (await isRemoteFileOnDisk(file)) {
    onProgress(1)
    return remoteFilePath(file)
  }
  return download(file, uri, onProgress, state)
}

async function download(
  file: RemoteFile,
  uri: string,
  onProgress: DownloadProgress,
  state: DownloadState,
): Promise<string> {
  // Download next to the final file and rename at the end, so a half-written
  // file is never mistaken for a finished one.
  const partUri = uri + ".part"
  await FileSystem.deleteAsync(uri, { idempotent: true })
  await FileSystem.deleteAsync(partUri, { idempotent: true })

  const free = await FileSystem.getFreeDiskStorageAsync()
  if (free < file.bytes) {
    throw new RemoteFileError("no_space", `need ${file.bytes} bytes, ${free} free`)
  }

  await untilInForeground()

  try {
    // A server that ignores the range request would otherwise fill up the disk.
    let sentTooMuch = false
    let restartRequested = false
    const downloadTask = FileSystem.createDownloadResumable(
      file.url,
      partUri,
      file.headers ? { headers: file.headers } : {},
      (progress) => {
        if (progress.totalBytesWritten > file.bytes) {
          sentTooMuch = true
          downloadTask.cancelAsync()
          return
        }
        onProgress(Math.min(progress.totalBytesWritten / file.bytes, 1))
      },
    )
    state.restart = () => {
      restartRequested = true
      downloadTask.cancelAsync()
    }
    const result = await downloadTask.downloadAsync()
    state.restart = undefined
    if (restartRequested) {
      onProgress(0)
      return await download(file, uri, onProgress, state)
    }
    if (sentTooMuch) {
      throw new RemoteFileError("size_mismatch", `more than ${file.bytes} bytes from ${file.url}`)
    }
    if (!result || result.status < 200 || result.status >= 300) {
      throw new RemoteFileError(
        "download_failed",
        `HTTP ${result?.status ?? "no response"} for ${file.url}`,
      )
    }

    const written = await FileSystem.getInfoAsync(partUri)
    if (!written.exists || written.size !== file.bytes) {
      throw new RemoteFileError(
        "size_mismatch",
        `expected ${file.bytes} bytes, got ${written.exists ? written.size : "nothing"}`,
      )
    }

    await FileSystem.moveAsync({ from: partUri, to: uri })
    onProgress(1)
    return toPlainPath(uri)
  } catch (e) {
    state.restart = undefined
    await FileSystem.deleteAsync(partUri, { idempotent: true })
    throw e
  }
}
