import * as FileSystem from "expo-file-system/legacy"
import { AppState, Platform } from "react-native"
import { ensureRemoteFile, restartDownload } from "@/lib/remoteFile"

jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  getInfoAsync: jest.fn(),
  deleteAsync: jest.fn().mockResolvedValue(undefined),
  moveAsync: jest.fn().mockResolvedValue(undefined),
  getFreeDiskStorageAsync: jest.fn().mockResolvedValue(1_000_000),
  createDownloadResumable: jest.fn(),
}))

const fs = FileSystem as jest.Mocked<typeof FileSystem>

const file = { url: "https://cdn.test/model.ort", fileName: "model.ort", bytes: 100 }

/** Fakes a download that reports `progressSteps` bytes and leaves `writtenBytes` in the part file. */
function mockDownload(writtenBytes: number, progressSteps = [writtenBytes], status = 200) {
  const cancelAsync = jest.fn()
  fs.createDownloadResumable.mockImplementation(
    (_url, _path, _options, onProgress) =>
      ({
        cancelAsync,
        downloadAsync: async () => {
          for (const totalBytesWritten of progressSteps) {
            onProgress?.({ totalBytesWritten, totalBytesExpectedToWrite: writtenBytes })
          }
          fs.getInfoAsync.mockResolvedValue({ exists: true, size: writtenBytes } as any)
          return { status } as any
        },
      }) as any,
  )
  return cancelAsync
}

beforeEach(() => {
  jest.clearAllMocks()
  fs.getInfoAsync.mockResolvedValue({ exists: false } as any)
  fs.getFreeDiskStorageAsync.mockResolvedValue(1_000_000)
})

test("returns the cached file as a plain path without downloading when its size matches", async () => {
  fs.getInfoAsync.mockResolvedValue({ exists: true, size: 100 } as any)

  const path = await ensureRemoteFile(file)

  expect(fs.getInfoAsync).toHaveBeenCalledWith("file:///cache/model.ort")
  expect(path).toBe("/cache/model.ort")
  expect(fs.createDownloadResumable).not.toHaveBeenCalled()
})

test("downloads a missing file, checks its size and moves it into place", async () => {
  mockDownload(100)
  const progress = jest.fn()

  const path = await ensureRemoteFile(file, progress)

  expect(path).toBe("/cache/model.ort")
  expect(fs.createDownloadResumable).toHaveBeenCalledWith(
    file.url,
    "file:///cache/model.ort.part",
    {},
    expect.any(Function),
  )
  expect(fs.moveAsync).toHaveBeenCalledWith({
    from: "file:///cache/model.ort.part",
    to: "file:///cache/model.ort",
  })
  expect(progress).toHaveBeenLastCalledWith(1)
})

test("sends the file's request headers with the download", async () => {
  mockDownload(100)

  await ensureRemoteFile({ ...file, headers: { Range: "bytes=0-99" } })

  expect(fs.createDownloadResumable).toHaveBeenCalledWith(
    file.url,
    "file:///cache/model.ort.part",
    { headers: { Range: "bytes=0-99" } },
    expect.any(Function),
  )
})

test("stops a download that sends more than the expected size", async () => {
  const cancelAsync = mockDownload(5000, [50, 5000])

  await expect(ensureRemoteFile(file)).rejects.toMatchObject({ code: "size_mismatch" })

  expect(cancelAsync).toHaveBeenCalled()
  expect(fs.moveAsync).not.toHaveBeenCalled()
})

test("rejects a download whose size does not match and removes the partial file", async () => {
  mockDownload(42)

  await expect(ensureRemoteFile(file)).rejects.toMatchObject({ code: "size_mismatch" })
  expect(fs.moveAsync).not.toHaveBeenCalled()
  expect(fs.deleteAsync).toHaveBeenLastCalledWith("file:///cache/model.ort.part", {
    idempotent: true,
  })
})

test("rejects a failed HTTP response and removes the partial file", async () => {
  mockDownload(100, [100], 404)

  await expect(ensureRemoteFile(file)).rejects.toMatchObject({ code: "download_failed" })
  expect(fs.moveAsync).not.toHaveBeenCalled()
  expect(fs.deleteAsync).toHaveBeenLastCalledWith("file:///cache/model.ort.part", {
    idempotent: true,
  })
})

test("passes on progress only when it moved by a visible step", async () => {
  mockDownload(100, [1, 1.5, 3, 50, 100])
  const progress = jest.fn()

  await ensureRemoteFile(file, progress)

  expect(progress.mock.calls.map(([fraction]) => fraction)).toEqual([0.01, 0.03, 0.5, 1])
})

test("concurrent callers share one download and both get progress", async () => {
  mockDownload(100)
  const progressA = jest.fn()
  const progressB = jest.fn()

  await Promise.all([ensureRemoteFile(file, progressA), ensureRemoteFile(file, progressB)])

  expect(fs.createDownloadResumable).toHaveBeenCalledTimes(1)
  expect(progressA).toHaveBeenCalledWith(1)
  expect(progressB).toHaveBeenCalledWith(1)
})

const flushPromises = () => new Promise((resolve) => setImmediate(resolve))

test("on iOS, a download started in the background waits until the app is active", async () => {
  mockDownload(100)
  jest.replaceProperty(Platform, "OS", "ios")
  const originalAppState = Object.getOwnPropertyDescriptor(AppState, "currentState")!
  Object.defineProperty(AppState, "currentState", { value: "background", configurable: true })
  let onAppStateChange: (appState: string) => void = () => {}
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener: any) => {
    onAppStateChange = listener
    return { remove: jest.fn() } as any
  })

  const path = ensureRemoteFile(file)
  await flushPromises()
  expect(fs.createDownloadResumable).not.toHaveBeenCalled()

  onAppStateChange("active")
  await expect(path).resolves.toBe("/cache/model.ort")
  expect(fs.createDownloadResumable).toHaveBeenCalledTimes(1)
  Object.defineProperty(AppState, "currentState", originalAppState)
  jest.restoreAllMocks()
})

test("a restart downloads the file again while its caller keeps waiting", async () => {
  let resolveCancelled = () => {}
  fs.createDownloadResumable
    .mockImplementationOnce(
      () =>
        ({
          cancelAsync: () => resolveCancelled(),
          downloadAsync: () =>
            new Promise((resolve) => (resolveCancelled = () => resolve(undefined))),
        }) as any,
    )
    .mockImplementationOnce(
      (_url, _path, _options, onProgress) =>
        ({
          cancelAsync: jest.fn(),
          downloadAsync: async () => {
            onProgress?.({ totalBytesWritten: 100, totalBytesExpectedToWrite: 100 })
            fs.getInfoAsync.mockResolvedValue({ exists: true, size: 100 } as any)
            return { status: 200 }
          },
        }) as any,
    )

  const path = ensureRemoteFile(file)
  await flushPromises()
  restartDownload(file)

  await expect(path).resolves.toBe("/cache/model.ort")
  expect(fs.createDownloadResumable).toHaveBeenCalledTimes(2)
})

test("reports an unexpected filesystem failure as a download error", async () => {
  fs.getFreeDiskStorageAsync.mockRejectedValue(new Error("storage unavailable"))

  await expect(ensureRemoteFile(file)).rejects.toMatchObject({
    name: "RemoteFileError",
    code: "download_failed",
  })
})
