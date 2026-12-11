import { describe, it, expect, beforeEach, jest, afterEach } from "@jest/globals"
import OuterProofService from "@/services/ProofService/OuterProofService"
import { CircuitError, CircuitErrorSubType } from "@/types/Error"
import {
  mockBaseSubproofs,
  mockCircuitManifest,
  mockDisclosureCircuits,
  mockDisclosureProofs,
  mockOuterCircuit,
  mockCircuitDSC,
  mockRegistryClient,
} from "../mockData"
import { getOuterCircuit, getPackagedCircuit } from "@/lib/circuit-matcher"
import { computeMerkleProof } from "@/lib/native-operations"
import { createCloudProverError } from "@/lib/errorUtils"
import { OuterProofErrors } from "@/types/ProofService"
import {
  getAadhaarOuterCircuitInputs,
  getAttestedOuterCircuitInputs,
  getOuterCircuitProof,
} from "@zkpassport/utils"

jest.mock("@/lib/circuit-matcher")
jest.mock("@/lib/constants", () => ({
  CIRCUIT_VERSION: "1.0.0",
}))

jest.mock("@zkpassport/utils", () => {
  const actual = jest.requireActual("@zkpassport/utils") as Record<string, any>
  const getOuterCircuitProof = jest.fn<() => Promise<unknown>>().mockResolvedValue({
    proof: ["0x01"],
    publicInputs: ["0x02"],
    vkey: ["0x03"],
    keyHash: "0x04",
    treeHashPath: ["0x05"],
    treeIndex: "0x0",
  })
  const getAttestedOuterCircuitInputs = jest.fn().mockReturnValue({
    attested_id_proof: { key_hash: "0x01" },
    disclosure_proofs: [{ key_hash: "0x04" }],
  })
  const getAadhaarOuterCircuitInputs = jest.fn().mockReturnValue({
    aadhaar_id_proof: { key_hash: "0x01" },
    disclosure_proofs: [{ key_hash: "0x04" }],
  })
  const getOuterCircuitInputs = jest.fn<() => Promise<unknown>>().mockResolvedValue({
    csc_to_dsc_proof: { key_hash: "0x01" },
    dsc_to_id_data_proof: { key_hash: "0x02" },
    integrity_check_proof: { key_hash: "0x03" },
    disclosure_proofs: [{ key_hash: "0x04" }],
  })
  return {
    ...actual,
    getOuterCircuitProof,
    getOuterCircuitInputs,
    getAttestedOuterCircuitInputs,
    getAadhaarOuterCircuitInputs,
    getNowTimestamp: jest.fn().mockReturnValue(1758707194),
  }
})

jest.mock("@/lib/native-operations", () => ({
  computeMerkleProof: jest.fn(),
}))

jest.mock("@/lib/errorUtils", () => {
  const actual = jest.requireActual("@/lib/errorUtils") as Record<string, any>
  const getVkeysAndPublicInputs = jest.fn()
  getVkeysAndPublicInputs.mockReturnValue({
    vkeys: { csc_to_dsc_proof: "0x01" },
    publicInputs: ["0x02"],
  })
  const getCloudProverErrorSubType = jest.fn()
  getCloudProverErrorSubType.mockReturnValue("NETWORK_ERROR")
  const createCloudProverError = jest.fn((_name: string) => new Error("Cloud prover failed"))
  return {
    ...actual,
    getVkeysAndPublicInputs,
    getCloudProverErrorSubType,
    createCloudProverError,
  }
})

const mockParams = {
  baseSubproofs: mockBaseSubproofs,
  disclosureProofs: mockDisclosureProofs,
  disclosureCircuits: mockDisclosureCircuits,
  circuitManifest: mockCircuitManifest,
  registryClient: mockRegistryClient,
  domainName: "example.com",
  mode: "compressed" as const,
  cloudProverUrl: "https://api.cloudprover.com",
  onProgress: jest.fn(),
  updateSettings: jest.fn(),
  proofGenerationTimer: {
    startSubOperation: jest.fn(),
    endSubOperation: jest.fn(),
  } as any,
}

describe("OuterProofService", () => {
  let service: OuterProofService
  const originalFetch = global.fetch
  let fetchMock: jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()
    ;(getPackagedCircuit as jest.MockedFunction<typeof getPackagedCircuit>).mockResolvedValue(
      mockCircuitDSC,
    )

    // Default fetch to success
    fetchMock = jest.fn()
    ;(fetchMock as any).mockResolvedValue({
      ok: true,
      json: async () => ({ proof: "mock-outer-proof", public_inputs: "mock-public-inputs" }),
    } as any)
    ;(global as any).fetch = fetchMock as any

    service = OuterProofService.getInstance()
  })

  afterEach(() => {
    ;(global as any).fetch = originalFetch as any
  })

  describe("getInstance", () => {
    it("should return singleton instance", () => {
      const instance1 = OuterProofService.getInstance()
      const instance2 = OuterProofService.getInstance()
      expect(instance1).toBe(instance2)
    })
  })

  describe("generateOuterProof", () => {
    beforeEach(() => {
      // Mock circuit matcher
      ;(getOuterCircuit as jest.MockedFunction<typeof getOuterCircuit>).mockResolvedValue(
        mockOuterCircuit,
      )
    })

    it("should successfully generate outer proof in compressed mode", async () => {
      const result = await service.generateOuterProof(mockParams as any)

      expect(result).toEqual({
        proof: "mock-public-inputsmock-outer-proof",
        vkeyHash: "mock-vkey-hash",
        version: "1.0.0",
        name: "outer_circuit",
        committedInputs: {
          compare_age: {
            currentDateTimestamp: 1758707194,
            maxAge: 0,
            minAge: 25,
          },
          compare_birthdate: {
            currentDateTimestamp: 1758707194,
            maxDateTimestamp: 631152000,
            minDateTimestamp: 631152000,
          },
        },
      })

      // Verify circuit fetching
      expect(getOuterCircuit).toHaveBeenCalledWith(
        mockParams.disclosureProofs.length,
        mockParams.circuitManifest,
        mockRegistryClient,
        false,
        undefined,
      )

      // Verify progress callbacks
      expect(mockParams.onProgress).toHaveBeenCalledWith("cloud_prover_start", {
        circuitName: "outer_circuit",
      })
      expect(mockParams.onProgress).toHaveBeenCalledWith("cloud_prover_complete", {
        circuitName: "outer_circuit",
      })
    })

    it("wraps a camera-read ID's attested ID proof in the Tier 2 outer circuit", async () => {
      const attested = {
        name: "attested_id_android_rk_ecdsa_ik_count_1_ik_ecdsa_p256_sha256_evm",
        proof: "0xattested",
        vkeyHash: "0xa",
        committedInputs: { attested_id_android: { rootKeyLeaf: "0x1", mode: "strict" } },
      }
      const registryClient = {
        ...mockRegistryClient,
        getLatestCertificateRoot: jest.fn<() => Promise<string>>().mockResolvedValue("0xcert"),
      }

      const result = await service.generateOuterProof({
        ...mockParams,
        baseSubproofs: [attested],
        registryClient,
        mode: "compressed-evm",
      } as any)

      expect(getOuterCircuit).toHaveBeenCalledWith(
        mockParams.disclosureProofs.length,
        mockParams.circuitManifest,
        registryClient,
        true,
        "attested_id",
      )
      expect(getPackagedCircuit).toHaveBeenCalledWith(
        attested.name,
        mockParams.circuitManifest,
        registryClient,
      )
      expect(getAttestedOuterCircuitInputs).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(Array),
        mockParams.circuitManifest.root,
        "0xcert",
      )
      // The device attestation comes with the disclosure proofs' committed inputs
      expect(Object.keys(result.committedInputs!)).toEqual([
        "attested_id_android",
        "compare_age",
        "compare_birthdate",
      ])
    })

    it("wraps an Aadhaar's aadhaar_id proof in the Aadhaar outer circuit", async () => {
      const aadhaar = { name: "aadhaar_id", proof: "0xaadhaar", vkeyHash: "0xa" }

      const result = await service.generateOuterProof({
        ...mockParams,
        baseSubproofs: [aadhaar],
        mode: "compressed-evm",
      } as any)

      expect(getOuterCircuit).toHaveBeenCalledWith(
        mockParams.disclosureProofs.length,
        mockParams.circuitManifest,
        mockRegistryClient,
        true,
        "aadhaar_id",
      )
      expect(getAadhaarOuterCircuitInputs).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(Array),
        mockParams.circuitManifest.root,
      )
      expect(Object.keys(result.committedInputs!)).toEqual(["compare_age", "compare_birthdate"])
    })

    it("should load each base proof's circuit by the name stored on the proof", async () => {
      await service.generateOuterProof(mockParams as any)

      for (const baseSubproof of mockBaseSubproofs) {
        expect(getPackagedCircuit).toHaveBeenCalledWith(
          baseSubproof.name,
          mockParams.circuitManifest,
          mockRegistryClient,
        )
      }
    })

    it("should prepare every subproof with the native Merkle proof", async () => {
      await service.generateOuterProof(mockParams as any)

      for (const subproof of [...mockBaseSubproofs, ...mockDisclosureProofs]) {
        expect(getOuterCircuitProof).toHaveBeenCalledWith(
          subproof,
          expect.anything(),
          mockParams.circuitManifest,
          computeMerkleProof,
        )
      }
    })

    it("should throw a CircuitError when a subproof cannot go into the outer circuit", async () => {
      jest.mocked(getOuterCircuitProof).mockRejectedValueOnce(new Error("Invalid index"))

      await expect(service.generateOuterProof(mockParams as any)).rejects.toMatchObject({
        errorSubType: CircuitErrorSubType.ProofGenerationFailed,
        message: OuterProofErrors.FailedToGetOuterCircuitInputs,
      })
    })

    it("should throw a CircuitError when a base subproof is missing", async () => {
      const paramsWithoutDscProof = {
        ...mockParams,
        baseSubproofs: mockBaseSubproofs.filter((x) => x.name !== "sig_check_dsc"),
      }

      await expect(service.generateOuterProof(paramsWithoutDscProof as any)).rejects.toMatchObject({
        errorSubType: CircuitErrorSubType.BaseSubproofError,
        message: OuterProofErrors.BaseSubproofNotFound,
      })
      expect(getPackagedCircuit).not.toHaveBeenCalled()
    })

    it("should handle compressed-evm mode", async () => {
      const evmParams = { ...mockParams, mode: "compressed-evm" as const }

      const result = await service.generateOuterProof(evmParams as any)

      expect(result).toEqual({
        proof: "mock-public-inputsmock-outer-proof",
        vkeyHash: "mock-vkey-hash",
        version: "1.0.0",
        name: "outer_circuit",
        committedInputs: {
          compare_age: {
            currentDateTimestamp: 1758707194,
            maxAge: 0,
            minAge: 25,
          },
          compare_birthdate: {
            currentDateTimestamp: 1758707194,
            maxDateTimestamp: 631152000,
            minDateTimestamp: 631152000,
          },
        },
      })

      // Verify evm flag was passed correctly
      expect(getOuterCircuit).toHaveBeenCalledWith(
        mockParams.disclosureProofs.length,
        mockParams.circuitManifest,
        mockRegistryClient,
        true,
        undefined,
      )
    })

    it("should throw error when outer circuit not found", async () => {
      ;(getOuterCircuit as jest.MockedFunction<typeof getOuterCircuit>).mockResolvedValue(
        null as any,
      )

      await expect(service.generateOuterProof(mockParams as any)).rejects.toThrow(CircuitError)
    })

    it("should handle cloud prover errors", async () => {
      ;(fetchMock as any).mockRejectedValue(new Error("Cloud prover failed"))

      await expect(service.generateOuterProof(mockParams as any)).rejects.toThrow(
        "Cloud prover failed",
      )
    })

    it("keeps the status and body of a cloud prover error page that is not JSON", async () => {
      ;(fetchMock as any).mockResolvedValueOnce({
        ok: false,
        status: 502,
        statusText: "Bad Gateway",
        text: async () => "<html>502 Bad Gateway</html>",
      } as any)

      await expect(service.generateOuterProof(mockParams as any)).rejects.toThrow(
        "Cloud prover failed",
      )
      expect(createCloudProverError).toHaveBeenCalledWith(
        expect.any(String),
        expect.anything(),
        expect.objectContaining({
          responseHeader: "502 Bad Gateway",
          responseBody: "<html>502 Bad Gateway</html>",
        }),
      )
    })

    it("should handle missing callbacks gracefully", async () => {
      const paramsWithoutCallbacks = {
        ...mockParams,
        onProgress: undefined,
        updateSettings: undefined,
      }

      const result = await service.generateOuterProof(paramsWithoutCallbacks as any)

      expect(result).toEqual({
        proof: "mock-public-inputsmock-outer-proof",
        vkeyHash: "mock-vkey-hash",
        version: "1.0.0",
        name: "outer_circuit",
        committedInputs: {
          compare_age: {
            currentDateTimestamp: 1758707194,
            maxAge: 0,
            minAge: 25,
          },
          compare_birthdate: {
            currentDateTimestamp: 1758707194,
            maxDateTimestamp: 631152000,
            minDateTimestamp: 631152000,
          },
        },
      })
    })

    it("should handle missing timer gracefully", async () => {
      const paramsWithoutTimer = {
        ...mockParams,
        proofGenerationTimer: undefined,
      }

      const result = await service.generateOuterProof(paramsWithoutTimer as any)

      expect(result).toEqual({
        proof: "mock-public-inputsmock-outer-proof",
        vkeyHash: "mock-vkey-hash",
        version: "1.0.0",
        name: "outer_circuit",
        committedInputs: {
          compare_age: {
            currentDateTimestamp: 1758707194,
            maxAge: 0,
            minAge: 25,
          },
          compare_birthdate: {
            currentDateTimestamp: 1758707194,
            maxDateTimestamp: 631152000,
            minDateTimestamp: 631152000,
          },
        },
      })
    })

    it("should throw error when no disclosure proofs are provided", async () => {
      const paramsWithEmptyDisclosureProofs = {
        ...mockParams,
        disclosureProofs: [],
      }

      // Mock getOuterCircuit to return null for 0 disclosure proofs
      ;(getOuterCircuit as jest.MockedFunction<typeof getOuterCircuit>).mockResolvedValueOnce(
        null as any,
      )

      await expect(
        service.generateOuterProof(paramsWithEmptyDisclosureProofs as any),
      ).rejects.toThrow(CircuitError)

      // Verify it tried to get outer circuit with 0 disclosure proofs
      expect(getOuterCircuit).toHaveBeenCalledWith(
        0,
        mockParams.circuitManifest,
        mockRegistryClient,
        false,
        undefined,
      )

      // Verify the error details
      try {
        await service.generateOuterProof(paramsWithEmptyDisclosureProofs as any)
      } catch (error: any) {
        expect(error).toBeInstanceOf(CircuitError)
        expect(error.errorSubType).toBe(CircuitErrorSubType.CircuitNotFound)
        expect(error.message).toBe(OuterProofErrors.OuterCircuitNotFound)
        expect(error.context?.expected_size).toBe(0)
      }
    })
  })
})
