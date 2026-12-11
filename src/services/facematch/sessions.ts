import { cleanupSessions, initSessions } from "modules/facematch"
import { faceMatchModelsOnDisk, FaceMatchModelPaths } from "./models"

// There is only one pair of native sessions, so opens and closes must not overlap
let queue: Promise<void> = Promise.resolve()
let isOpen = false

function enqueue(task: () => Promise<void>): Promise<void> {
  const run = queue.then(task)
  queue = run.catch(() => {})
  return run
}

/** Opens both model sessions once. A caller that arrives during a run waits for that run. */
export function openFaceMatchSessions(paths: FaceMatchModelPaths): Promise<void> {
  return enqueue(async () => {
    if (isOpen) return
    // Opening refuses to run while older sessions are still held
    await cleanupSessions()
    const startedAt = Date.now()
    const { error } = JSON.parse((await initSessions(paths.detector, paths.recognition)) || "{}")
    if (error) throw new Error(error)
    isOpen = true
    console.log(`[FaceMatch] Sessions initialized successfully in ${Date.now() - startedAt}ms`)
  })
}

/** Frees the models. A run that is still opening finishes first, so nothing stays held. */
export function closeFaceMatchSessions(): Promise<void> {
  return enqueue(async () => {
    if (!isOpen) return
    await cleanupSessions()
    isOpen = false
  })
}

/**
 * Opens the sessions on the screen before the camera, so the user waits less after tapping.
 * Call the returned function when that screen goes away. A failure is left alone: the face
 * screen does the same work and shows the error.
 */
export function prefetchFaceMatchSessions(): () => void {
  let cancelled = false
  faceMatchModelsOnDisk()
    .then((paths) => (paths && !cancelled ? openFaceMatchSessions(paths) : undefined))
    .catch(() => {})
  return () => {
    cancelled = true
  }
}
