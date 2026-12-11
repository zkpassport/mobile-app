import circuitManifest from "../../fixtures/circuit-manifest.json"
import type { RegistryClient } from "@zkpassport/registry"
import type { CircuitManifest } from "@zkpassport/utils"
import { getOuterCircuit } from "@/lib/circuit-matcher"
import { CircuitErrorSubType } from "@/types/Error"

const manifest = {
  ...circuitManifest,
  circuits: {
    ...circuitManifest.circuits,
    outer_evm_count_5: circuitManifest.circuits.outer_count_5,
    outer_aadhaar_count_3: circuitManifest.circuits.outer_count_5,
    outer_evm_aadhaar_count_3: circuitManifest.circuits.outer_count_5,
  },
} as CircuitManifest

const registryClient = {
  getPackagedCircuit: jest.fn((circuitName: string) => ({ name: circuitName })),
  getCircuitManifest: jest.fn(() => manifest),
} as unknown as RegistryClient

describe("getOuterCircuit", () => {
  beforeAll(() => {
    jest.spyOn(console, "log").mockImplementation(() => {})
  })

  it("should get the outer circuit for the three base subproofs and the disclosure proofs", async () => {
    const outerCircuit = await getOuterCircuit(2, manifest, registryClient)
    expect(outerCircuit.name).toBe("outer_count_5")
  })

  it("should get the EVM outer circuit in compressed-evm mode", async () => {
    const outerCircuit = await getOuterCircuit(2, manifest, registryClient, true)
    expect(outerCircuit.name).toBe("outer_evm_count_5")
  })

  it("should throw a CircuitError for a number of disclosure proofs no outer circuit takes", async () => {
    await expect(getOuterCircuit(11, manifest, registryClient)).rejects.toMatchObject({
      errorSubType: CircuitErrorSubType.UnsupportedNumberOfSubproofs,
      message: "Unsupported number of subproofs: 14",
    })
  })
})
