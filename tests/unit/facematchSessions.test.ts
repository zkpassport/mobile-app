import {
  closeFaceMatchSessions,
  openFaceMatchSessions,
  prefetchFaceMatchSessions,
} from "@/services/facematch/sessions"

const mockInitSessions = jest.fn()
const mockCleanupSessions = jest.fn()
const mockModelsOnDisk = jest.fn()

jest.mock("modules/facematch", () => ({
  initSessions: (detector: string, recognition: string) => mockInitSessions(detector, recognition),
  cleanupSessions: () => mockCleanupSessions(),
}))

jest.mock("@/services/facematch/models", () => ({
  faceMatchModelsOnDisk: () => mockModelsOnDisk(),
}))

const modelPaths = { detector: "detector.ort", recognition: "recognition.ort" }

const flushPromises = () => new Promise((resolve) => setImmediate(resolve))

beforeEach(() => {
  jest.clearAllMocks()
  mockInitSessions.mockResolvedValue('{"success":true}')
  mockCleanupSessions.mockResolvedValue('{"success":true}')
  mockModelsOnDisk.mockResolvedValue(modelPaths)
})

afterEach(() => closeFaceMatchSessions())

it("opens the sessions ahead of the camera screen", async () => {
  prefetchFaceMatchSessions()
  await flushPromises()

  expect(mockInitSessions).toHaveBeenCalledWith(modelPaths.detector, modelPaths.recognition)
})

it("leaves nothing open when the screen goes away before the models are found", async () => {
  const cancelPrefetch = prefetchFaceMatchSessions()
  cancelPrefetch()
  await flushPromises()

  expect(mockInitSessions).not.toHaveBeenCalled()
})

it("keeps the sessions of a screen that reopened while the old one was closing", async () => {
  let finishFirstOpen = () => {}
  mockInitSessions.mockReturnValueOnce(
    new Promise((resolve) => {
      finishFirstOpen = () => resolve('{"success":true}')
    }),
  )

  const firstOpen = openFaceMatchSessions(modelPaths)
  const close = closeFaceMatchSessions()
  const secondOpen = openFaceMatchSessions(modelPaths)
  finishFirstOpen()
  await Promise.all([firstOpen, close, secondOpen])

  const lastInit = mockInitSessions.mock.invocationCallOrder.at(-1)!
  const lastCleanup = mockCleanupSessions.mock.invocationCallOrder.at(-1)!

  expect(mockInitSessions).toHaveBeenCalledTimes(2)
  expect(lastInit).toBeGreaterThan(lastCleanup)
})
