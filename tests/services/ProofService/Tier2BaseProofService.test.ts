import { Tier2BaseProofService, Tier2Errors } from "@/services/ProofService/Tier2BaseProofService"
import { CircuitError } from "@/types/Error"
import * as noir from "@/lib/noir"
import { getPackagedCircuit } from "@/lib/circuit-matcher"
import { ATTESTED_ID_ATTESTATION_RENEWAL_AGE_MS } from "@/services/facematch/facematch"
import {
  generateAttestedIdAndroidCircuitInputs,
  generateAttestedIdCircuitInputs,
} from "@/services/tier2/attestedIdInputs"

jest.mock("@/lib/noir", () => ({
  setupCircuit: jest.fn(),
  generateProof: jest.fn(),
}))
jest.mock("@/lib/circuit-matcher", () => ({
  ...jest.requireActual("@/lib/circuit-matcher"),
  getPackagedCircuit: jest.fn(),
}))
jest.mock("@/services/tier2/attestedIdInputs", () => ({
  generateAttestedIdCircuitInputs: jest.fn(),
  generateAttestedIdAndroidCircuitInputs: jest.fn(),
}))
jest.mock("@/services/facematch/circuit-input-generator", () => ({
  describeAndroidAttestationChain: () => ({
    rootType: "ecdsa",
    intermediates: [{ type: "ecdsa", bitSize: 384, hashAlgorithm: "sha256" }],
  }),
}))
jest.mock("modules/app-attest-module", () => ({
  __esModule: true,
  default: { isSupported: jest.fn(), generateKey: jest.fn(), attestKey: jest.fn() },
}))

const mockGetAttestation = jest.fn()
jest.mock("@/services/facematch/facematch", () => ({
  ...jest.requireActual("@/services/facematch/facematch"),
  FaceMatchService: jest.fn().mockImplementation(() => ({
    getStoredAttestation: mockGetAttestation,
  })),
}))

const passport = { mrz: "P<FRA...", sod: undefined, dataGroups: [] } as any
const circuit = { name: "attested_id_ios", vkey: "vk", vkey_hash: "0xabc", size: 729190 }
const params = () => ({
  passport,
  salt: "7",
  circuitManifest: { version: "0.21.0", root: "0x1", circuits: {} } as any,
  registryClient: {} as any,
  onProgress: jest.fn(),
  updateSettings: jest.fn(),
})

describe("Tier2BaseProofService", () => {
  const service = Tier2BaseProofService.getInstance()

  beforeEach(() => {
    jest.clearAllMocks()
    mockGetAttestation.mockResolvedValue({ attestation: new Uint8Array() })
    ;(getPackagedCircuit as jest.Mock).mockResolvedValue(circuit)
    ;(generateAttestedIdCircuitInputs as jest.Mock).mockResolvedValue({ environment: 1 })
    ;(noir.setupCircuit as jest.Mock).mockResolvedValue("circuit-id")
    ;(noir.generateProof as jest.Mock).mockResolvedValue({ proofWithPublicInputs: "0xproof" })
  })

  it("refuses a passport whose scheme no attested ID circuit proves", async () => {
    const p = { ...params(), passport: { ...passport, verificationMethod: 202 } }
    await expect(service.generateBaseSubproofs(p)).rejects.toThrow(Tier2Errors.SchemeNotProvable)
    expect(getPackagedCircuit).not.toHaveBeenCalled()
  })

  it("proves an Android camera read with the circuit for its attestation chain", async () => {
    const inputs = {
      root_key: new Array(96).fill(1),
      environment: 1,
      current_date: 1762400000,
    }
    ;(generateAttestedIdAndroidCircuitInputs as jest.Mock).mockResolvedValue(inputs)
    const p = { ...params(), passport: { ...passport, verificationMethod: 201 } }
    const [proof] = await service.generateBaseSubproofs(p)

    expect(getPackagedCircuit).toHaveBeenCalledWith(
      "attested_id_android_rk_ecdsa_ik_count_1_ik_ecdsa_p384_sha256",
      p.circuitManifest,
      p.registryClient,
    )
    // The date is the integrity token's, which the inputs read from the attestation
    expect(generateAttestedIdAndroidCircuitInputs).toHaveBeenCalledWith(
      { attestation: new Uint8Array() },
      p.passport,
      7n,
    )
    expect(proof.committedInputs).toEqual({
      attested_id_android: expect.objectContaining({
        rootKeyLeaf: "0x0e1889bec6c1d686abcf08360ff404f803ab345881ea8cba6aad33b7f7f7ffe0",
        appIdHash: "0x24d9929b248be7eeecaa98e105c034a50539610f3fdd4cb9c8983ef4100d615d",
        mode: "strict",
      }),
    })
  })

  it("proves the EVM variant for an outer proof verified on chain", async () => {
    await service.generateBaseSubproofs({ ...params(), evm: true })
    expect(getPackagedCircuit).toHaveBeenCalledWith(
      "attested_id_ios_evm",
      expect.anything(),
      expect.anything(),
    )

    const p = { ...params(), passport: { ...passport, verificationMethod: 201 }, evm: true }
    ;(generateAttestedIdAndroidCircuitInputs as jest.Mock).mockResolvedValue({
      root_key: new Array(96).fill(1),
      environment: 1,
      current_date: 1762400000,
    })
    await service.generateBaseSubproofs(p)
    expect(getPackagedCircuit).toHaveBeenCalledWith(
      "attested_id_android_rk_ecdsa_ik_count_1_ik_ecdsa_p384_sha256_evm",
      expect.anything(),
      expect.anything(),
    )
  })

  it("proves the attested ID with the stored strict attestation and the request salt", async () => {
    const p = params()
    const proofs = await service.generateBaseSubproofs(p)

    // Strict, and renewed a day before the proof it gives would be too old for the app (28 days)
    expect(mockGetAttestation).toHaveBeenCalledWith(
      expect.any(String),
      2,
      ATTESTED_ID_ATTESTATION_RENEWAL_AGE_MS,
    )
    expect(generateAttestedIdCircuitInputs).toHaveBeenCalledWith(
      { attestation: new Uint8Array() },
      passport,
      7n,
    )
    expect(noir.generateProof).toHaveBeenCalledWith({ environment: 1 }, "circuit-id", "vk")
    expect(proofs).toEqual([
      {
        proof: "0xproof",
        vkeyHash: "0xabc",
        version: "0.21.0",
        name: "attested_id_ios",
        committedInputs: {
          attested_id_ios: expect.objectContaining({ environment: "production", mode: "strict" }),
        },
      },
    ])
    expect(p.updateSettings).toHaveBeenCalledWith({
      generatingBaseSubproofs: true,
      circuitBeingProven: "attested_id_ios",
    })
    expect(p.onProgress).toHaveBeenLastCalledWith(
      "complete",
      expect.objectContaining({ proofIndex: 1, totalProofs: 1 }),
    )
  })

  it("asks for a new face scan when no attestation is stored", async () => {
    mockGetAttestation.mockResolvedValue(null)
    const onError = jest.fn().mockResolvedValue({ handled: false, shouldReturn: true })

    await expect(service.generateBaseSubproofs({ ...params(), onError })).rejects.toThrow(
      Tier2Errors.AttestationMissing,
    )
    expect(onError).toHaveBeenCalledWith(expect.any(CircuitError), "attested_id_subproof")
    expect(noir.generateProof).not.toHaveBeenCalled()
  })

  it("fails clearly when the circuit is not in the manifest", async () => {
    ;(getPackagedCircuit as jest.Mock).mockResolvedValue(null)

    await expect(service.generateBaseSubproofs(params())).rejects.toThrow(
      Tier2Errors.CircuitNotFound,
    )
  })
})
