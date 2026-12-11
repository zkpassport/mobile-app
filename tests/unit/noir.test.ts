import { NativeModules } from "react-native"

jest.mock("@/lib/remoteFile", () => ({
  ...jest.requireActual("@/lib/remoteFile"),
  ensureRemoteFile: jest.fn(),
  isRemoteFileOnDisk: jest.fn(),
}))
jest.mock("@/services/EventReportingService", () => ({ reportEvent: jest.fn() }))

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

const createDeferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void

  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })

  return { promise, resolve, reject }
}

describe("generateProof queueing", () => {
  const proveMock = jest.fn()
  let generateProof: typeof import("@/lib/noir").generateProof

  beforeEach(() => {
    jest.resetModules()
    proveMock.mockReset()
    ;(NativeModules as any).NoirModule = {
      prove: proveMock,
    }
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const noir = require("@/lib/noir") as typeof import("@/lib/noir")
      generateProof = noir.generateProof
    })
  })

  it("serializes concurrent proof requests", async () => {
    const first = createDeferred<{ proof: string }>()
    const second = createDeferred<{ proof: string }>()

    proveMock.mockImplementationOnce(() => first.promise)
    proveMock.mockImplementationOnce(() => second.promise)

    const proofPromise1 = generateProof({}, "circuit-1", "vkey-1")
    const proofPromise2 = generateProof({}, "circuit-2", "vkey-2")

    await Promise.resolve()

    expect(proveMock).toHaveBeenCalledTimes(1)

    // generateProof strips the 4-byte (8 hex char) noir_rs num_public_inputs prefix
    first.resolve({ proof: "00000000proof-one" })
    await expect(proofPromise1).resolves.toEqual({ proofWithPublicInputs: "proof-one" })

    await new Promise((resolve) => setImmediate(resolve))
    expect(proveMock).toHaveBeenCalledTimes(2)

    second.resolve({ proof: "00000000proof-two" })
    await expect(proofPromise2).resolves.toEqual({ proofWithPublicInputs: "proof-two" })
  })

  it("continues queue after a proof generation failure", async () => {
    const first = createDeferred<{ proof: string }>()
    const second = createDeferred<{ proof: string }>()

    proveMock.mockImplementationOnce(() => first.promise)
    proveMock.mockImplementationOnce(() => second.promise)

    const proofPromise1 = generateProof({}, "circuit-1", "vkey-1")
    const proofPromise2 = generateProof({}, "circuit-2", "vkey-2")

    await Promise.resolve()

    const error = new Error("prover failed")
    first.reject(error)

    await expect(proofPromise1).rejects.toThrow("prover failed")

    await new Promise((resolve) => setImmediate(resolve))
    expect(proveMock).toHaveBeenCalledTimes(2)

    second.resolve({ proof: "00000000proof-two" })
    await expect(proofPromise2).resolves.toEqual({ proofWithPublicInputs: "proof-two" })
  })
})

describe("setupCircuit", () => {
  const nativeSetupCircuit = jest.fn()
  let noir: typeof import("@/lib/noir")
  let remoteFile: jest.Mocked<typeof import("@/lib/remoteFile")>
  let reportEvent: jest.Mock

  beforeEach(() => {
    jest.resetModules()
    nativeSetupCircuit.mockReset()
    ;(NativeModules as any).NoirModule = { setupCircuit: nativeSetupCircuit }
    jest.isolateModules(() => {
      noir = require("@/lib/noir")
      remoteFile = require("@/lib/remoteFile")
      reportEvent = require("@/services/EventReportingService").reportEvent
    })
  })

  it("downloads the SRS for this platform and hands its path to the native module", async () => {
    remoteFile.ensureRemoteFile.mockResolvedValue("/cache/srs.dat")
    nativeSetupCircuit.mockResolvedValue({ circuitId: "circuit-1" })
    const circuit = { size: 1_000_000 } as any

    await expect(noir.setupCircuit(circuit, true)).resolves.toBe("circuit-1")

    // 2^20 gates on iOS (the jest default platform): (2^20 + 1) points of 64 bytes
    expect(remoteFile.ensureRemoteFile.mock.calls[0][0]).toEqual({
      url: expect.any(String),
      fileName: "srs.dat",
      bytes: 67_108_928,
      headers: { Range: "bytes=8-67108935" },
    })
    expect(nativeSetupCircuit).toHaveBeenCalledWith(
      JSON.stringify(circuit),
      1_000_000,
      true,
      "/cache/srs.dat",
      1_048_576,
    )
  })

  it("skips the download once the prover holds the SRS, even if the file is gone", async () => {
    remoteFile.ensureRemoteFile.mockResolvedValue("/cache/srs.dat")
    nativeSetupCircuit.mockResolvedValue({ circuitId: "circuit-1" })

    await noir.setupCircuit({ size: 1_000_000 } as any)
    remoteFile.ensureRemoteFile.mockClear()

    await noir.setupCircuit({ size: 1_000_000 } as any)
    await noir.waitForSrsDownload(jest.fn())

    expect(remoteFile.ensureRemoteFile).not.toHaveBeenCalled()
  })

  it("reports a failed download and never calls the native module", async () => {
    remoteFile.ensureRemoteFile.mockRejectedValue(
      new remoteFile.RemoteFileError("download_failed", "offline"),
    )

    // Not a circuit error: that path retries the whole proof and drops the base proofs.
    await expect(noir.setupCircuit({} as any)).rejects.toMatchObject({
      errorType: "DOWNLOAD_ERROR",
      errorSubType: "download_failed",
    })

    expect(reportEvent).toHaveBeenCalledWith("srs_download_failed", {
      reason: "download_failed",
      duration_ms: expect.any(Number),
    })
    expect(nativeSetupCircuit).not.toHaveBeenCalled()
  })
})

describe("waitForSrsDownload", () => {
  let noir: typeof import("@/lib/noir")
  let remoteFile: jest.Mocked<typeof import("@/lib/remoteFile")>

  beforeEach(() => {
    jest.resetModules()
    jest.isolateModules(() => {
      noir = require("@/lib/noir")
      remoteFile = require("@/lib/remoteFile")
    })
  })

  it("fails with a download error, so the request stops before the proofs", async () => {
    remoteFile.isRemoteFileOnDisk.mockResolvedValue(false)
    remoteFile.ensureRemoteFile.mockRejectedValue(
      new remoteFile.RemoteFileError("download_failed", "offline"),
    )

    await expect(noir.waitForSrsDownload(jest.fn())).rejects.toMatchObject({
      errorType: "DOWNLOAD_ERROR",
    })
  })
})
