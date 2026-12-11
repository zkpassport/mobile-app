import { useEffect, useState } from "react"
import { AppState } from "react-native"

const STALL_TIMEOUT_MS = 20_000

/**
 * True once a running download has received no bytes for a while, plus a retry
 * that restarts the download and the wait together.
 */
export function useDownloadStalled(
  progress: number,
  isDownloading: boolean,
  restartDownload: () => void,
): [boolean, () => void] {
  const [isStalled, setIsStalled] = useState(false)
  // Starts the wait again when the progress alone would not, for example when it stays at zero
  const [waitCount, setWaitCount] = useState(0)

  // No progress arrives while the app is in the background, so count again after it returns
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (appState) => {
      if (appState === "active") setWaitCount((count) => count + 1)
    })
    return () => subscription.remove()
  }, [])

  useEffect(() => {
    setIsStalled(false)
    if (!isDownloading) return
    const timer = setTimeout(() => setIsStalled(true), STALL_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [progress, isDownloading, waitCount])

  const retryDownload = () => {
    setWaitCount((count) => count + 1)
    restartDownload()
  }

  return [isStalled, retryDownload]
}
