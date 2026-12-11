import { createRegistryClient } from "@zkpassport/registry"
import {
  createAppRegistryClient,
  getLocalCircuitsUrl,
  localCircuitsRegistryOptions,
  setLocalCircuitsUrl,
} from "@/lib/registry"

jest.mock("@zkpassport/registry", () => ({
  createRegistryClient: jest.fn(() => ({ client: true })),
}))

const mockCreate = createRegistryClient as jest.Mock

describe("createAppRegistryClient", () => {
  beforeEach(() => {
    mockCreate.mockClear()
    setLocalCircuitsUrl(undefined)
  })

  it("ignores a local URL outside a development build", () => {
    const dev = (global as any).__DEV__
    ;(global as any).__DEV__ = false
    try {
      setLocalCircuitsUrl("http://192.168.0.155:8000")
      expect(getLocalCircuitsUrl()).toBeUndefined()
    } finally {
      ;(global as any).__DEV__ = dev
    }
  })

  it("uses the CDN when no local URL is set", () => {
    createAppRegistryClient("ethereum_sepolia")
    expect(mockCreate).toHaveBeenCalledWith("ethereum_sepolia", undefined)
  })

  it("points circuit fetches at the local server, keeping the chain's registry", () => {
    setLocalCircuitsUrl(" http://192.168.0.155:8000/ ")
    expect(getLocalCircuitsUrl()).toBe("http://192.168.0.155:8000")

    createAppRegistryClient("ethereum")

    const [chain, options] = mockCreate.mock.calls[0]
    expect(chain).toBe("ethereum")
    expect(options.circuitManifestUrlGenerator(1, { version: "0.21.0" })).toBe(
      "http://192.168.0.155:8000/by-version/0.21.0/manifest.json",
    )
    expect(options.circuitManifestUrlGenerator(1, { root: "0xabc" })).toBe(
      "http://192.168.0.155:8000/by-root/0xabc/manifest.json",
    )
    expect(options.packagedCircuitUrlGenerator(1, "0x2e36")).toBe(
      "http://192.168.0.155:8000/by-hash/0x2e36.json",
    )
    expect(options).not.toHaveProperty("rpcUrl")
  })

  it("treats an empty field as no override", () => {
    setLocalCircuitsUrl("   ")
    expect(getLocalCircuitsUrl()).toBeUndefined()
    expect(Object.keys(localCircuitsRegistryOptions("http://x"))).toEqual([
      "circuitManifestUrlGenerator",
      "packagedCircuitUrlGenerator",
    ])
  })
})
