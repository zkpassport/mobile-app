import { sha256 } from "@noble/hashes/sha2.js"
import { AttestationContainer, type AttestationContainerJson } from "@/services/facematch/facematch"
import { attestedDigest } from "@/services/facematch/attestation"
import { parseAttestationClientData } from "@/services/facematch/utils"
import {
  attestedIdInputsToProverToml,
  generateAttestedIdCircuitInputs,
  getIntegrityTokenTimestamp,
} from "@/services/tier2/attestedIdInputs"
import attestationContainerJson from "../../fixtures/facematch-attestation.json"

jest.mock("modules/app-attest-module", () => ({
  __esModule: true,
  default: { isSupported: jest.fn(), generateKey: jest.fn(), attestKey: jest.fn() },
}))

jest.mock("@/services/facematch/utils", () => ({
  ...jest.requireActual("@/services/facematch/utils"),
  parseAttestationClientData: jest.fn(),
}))

const mockParseClientData = parseAttestationClientData as jest.Mock
const realParseClientData = jest.requireActual("@/services/facematch/utils")
  .parseAttestationClientData as typeof parseAttestationClientData

const MRZ =
  "P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<" + "L898902C36UTO7408122F1204159ZE184226B<<<<<10"
const dg1 = [0x61, 0x5b, 0x5f, 0x1f, 0x58, ...Array.from(Buffer.from(MRZ, "ascii"))]
const portrait = Buffer.from("png bytes").toString("base64")
const passport = {
  mrz: MRZ,
  originalPhoto: portrait,
  dataGroups: [{ groupNumber: 1, name: "DG1", hash: [], value: dg1 }],
  sod: undefined,
} as any

const attestation = AttestationContainer.fromJSON(
  attestationContainerJson as AttestationContainerJson,
)

// The fixture was attested for a chip passport; make its client data claim this passport's digest
const claimDigest = (digest: Uint8Array) =>
  mockParseClientData.mockImplementation((der: Uint8Array) => {
    const parsed = realParseClientData(der)
    parsed.attestationData.faceMatch!.dg2Hash.digest = digest.buffer.slice(
      digest.byteOffset,
      digest.byteOffset + digest.byteLength,
    ) as ArrayBuffer
    return parsed
  })

describe("generateAttestedIdCircuitInputs", () => {
  beforeEach(() => mockParseClientData.mockImplementation(realParseClientData))

  it("builds the circuit's inputs from the attestation, the DG1 and the portrait", async () => {
    claimDigest(attestedDigest(passport))

    const inputs = await generateAttestedIdCircuitInputs(attestation, passport, 7n)

    expect(inputs.salted_dg1.value).toHaveLength(95)
    expect(inputs.salted_dg1.value.slice(0, 93)).toEqual(dg1)
    expect(inputs.salted_dg1.value.slice(93)).toEqual([0, 0])
    expect(inputs.salted_dg1.hash).toBe("0x0")
    expect(inputs.salted_dg1.salt).toBe("0x7")
    expect(inputs.private_nullifier_salt).toBe("0x7")
    // The public salt is derived from the private one, as for chip passports
    expect(inputs.dg2_hash_salt).toBe(inputs.expiry_date_salt)
    expect(inputs.dg2_hash_salt).not.toBe("0x7")
    // A SHA-256 can exceed the field; the public salt is reduced so nargo accepts it
    const fieldModulus =
      21888242871839275222246405745257275088548364400416034343698204186575808495617n
    expect(BigInt(inputs.dg2_hash_salt)).toBeLessThan(fieldModulus)
    expect(inputs.portrait_hash).toEqual(Array.from(sha256(new TextEncoder().encode("png bytes"))))
    expect(inputs.root_key).toHaveLength(96)
    expect(inputs.intermediate_tbs).toHaveLength(500)
    expect(inputs.credential_tbs).toHaveLength(1000)
    expect(inputs.auth_data).toHaveLength(384)
    expect(inputs.client_data).toHaveLength(169)
    expect(inputs.app_id).toHaveLength(100)
    expect([0, 1]).toContain(inputs.environment)
    expect(inputs).not.toHaveProperty("client_data_hash")
  })

  it("refuses an attestation made for other data", async () => {
    await expect(generateAttestedIdCircuitInputs(attestation, passport, 7n)).rejects.toThrow(
      "not made for this passport",
    )
  })

  it("refuses a chip passport", async () => {
    await expect(
      generateAttestedIdCircuitInputs(attestation, { ...passport, sod: {} }, 7n),
    ).rejects.toThrow("read by camera")
  })
})

describe("attestedIdInputsToProverToml", () => {
  it("writes every input the way nargo reads it", async () => {
    claimDigest(attestedDigest(passport))
    const inputs = await generateAttestedIdCircuitInputs(attestation, passport, 7n)

    const toml = attestedIdInputsToProverToml(inputs)

    expect(toml).toContain('expiry_date_salt = "')
    expect(toml).toContain(`environment = "${inputs.environment}"`)
    expect(toml).toMatch(/^portrait_hash = \["\d+"(, "\d+"){31}\]$/m)
    expect(toml).toMatch(/^root_key = \["\d+"(, "\d+"){95}\]$/m)
    // The struct input comes last, as a TOML table
    expect(toml.trimEnd().split("\n").slice(-4)).toEqual([
      "[salted_dg1]",
      'hash = "0x0"',
      'salt = "0x7"',
      `value = [${inputs.salted_dg1.value.map((b) => `"${b}"`).join(", ")}]`,
    ])
  })
})

describe("getIntegrityTokenTimestamp", () => {
  const withToken = (token: object) =>
    ({
      integrity_token: Buffer.from(
        JSON.stringify({
          decryptedTokenBase64: Buffer.from(JSON.stringify(token)).toString("base64"),
        }),
      ).toString("base64"),
    }) as unknown as AttestationContainer

  it("reads the token's timestamp in seconds, rounded down as the circuit reads it", () => {
    const attestation = withToken({ requestDetails: { timestampMillis: "1760262881999" } })
    expect(getIntegrityTokenTimestamp(attestation)).toBe(1760262881)
  })

  it("refuses an attestation with no token or no timestamp", () => {
    expect(() => getIntegrityTokenTimestamp({} as AttestationContainer)).toThrow(
      "no integrity token",
    )
    expect(() => getIntegrityTokenTimestamp(withToken({ requestDetails: {} }))).toThrow(
      "no timestamp",
    )
  })
})
