import { createSign, generateKeyPairSync } from "crypto"
import { sha256 } from "@noble/hashes/sha2.js"
import { bytesToHex } from "@noble/hashes/utils.js"
import {
  buildAadhaarSignedData,
  createPackagedCertificatesFile,
  VerificationMethod,
  encodeAadhaarQr,
  getAadhaarCircuitInputs,
  PACKAGED_CERT_TYPE_UIDAI,
} from "@zkpassport/utils"
import { AadhaarQrError, aadhaarPassportFromQr } from "@/lib/aadhaar"
import { hasSingleBaseProof, isChiplessPassport } from "@/lib/chiplessPassport"
import { getIntegrityToDisclosureSalts, getPassportUniqueId } from "@/lib"
import { faceSubjectFromPassport } from "@/services/facematch/attestation"
import { decodePng } from "@/lib/png"

jest.mock("../../../modules/dg2-crop", () => {
  const { encodePng } = jest.requireActual("@/lib/png")
  const data = new Uint8Array(60 * 60 * 4).fill(128)
  for (let i = 3; i < data.length; i += 4) data[i] = 255
  const face = { width: 60, height: 60, data }
  return {
    trimWhiteBorderBase64: jest.fn(async () => Buffer.from(encodePng(face)).toString("base64")),
  }
})

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
const MODULUS = Buffer.from(publicKey.export({ format: "jwk" }).n!, "base64url").toString("hex")
const KEYS = async () => [{ name: "test", modulus: MODULUS, validFrom: "", validTo: "" }]
const NO_KEYS = async () => []

jest.mock("@/lib/registry", () => ({ createAppRegistryClient: jest.fn() }))

const uidaiCerts = (modulus: string) =>
  createPackagedCertificatesFile({
    timestamp: 1777479919,
    certificates: [
      {
        country: "IND",
        signature_algorithm: "RSA",
        public_key: { type: "RSA", modulus: `0x${modulus}`, exponent: 65537, key_size: 2048 },
        validity: { not_before: 1770112572, not_after: 1864634916 },
        fingerprint: `0x${"11".repeat(31)}`,
        tags: ["IN"],
        type: PACKAGED_CERT_TYPE_UIDAI,
      },
    ],
    masterlists: [],
  })

const PHOTO = new Uint8Array([0xff, 0x4f, 0xff, 0x51, 0x00, 0x2f, 0x01, 0x02])

async function qrText(signedAt: string) {
  const signedData = buildAadhaarSignedData(
    {
      aadhaarLastDigits: "1234",
      signedAt,
      name: "Rahul Kumar Sharma",
      dateOfBirth: "15-08-1990",
      gender: "M",
    },
    PHOTO,
  )
  const signature = new Uint8Array(createSign("SHA256").update(signedData).sign(privateKey))
  return encodeAadhaarQr(signedData, signature)
}

describe("Aadhaar", () => {
  it("keeps a QR code as an Aadhaar proven by one base proof", async () => {
    const passport = await aadhaarPassportFromQr(await qrText("20260315123045678"), KEYS)
    expect(passport.verificationMethod).toBe(VerificationMethod.UIDAI_AADHAAR)
    expect(passport.mrz.slice(0, 5)).toBe("IDIND")
    expect(passport.photo).toBe(`data:image/png;base64,${passport.originalPhoto}`)
    const framed = decodePng(Buffer.from(passport.originalPhoto, "base64"))
    expect([framed.width, framed.height]).toEqual([480, 480])
    expect(Array.from(framed.data.subarray(0, 4))).toEqual([255, 255, 255, 255])
    const centre = (240 * 480 + 240) * 4
    expect(Array.from(framed.data.subarray(centre, centre + 4))).toEqual([128, 128, 128, 255])
    expect(isChiplessPassport(passport)).toBe(false)
    expect(hasSingleBaseProof(passport)).toBe(true)
    expect(bytesToHex(faceSubjectFromPassport(passport).photoHash!)).toBe(bytesToHex(sha256(PHOTO)))
    const certs = await uidaiCerts(MODULUS)
    const inputs = await getAadhaarCircuitInputs(
      passport,
      getIntegrityToDisclosureSalts(123n),
      certs,
    )
    expect(inputs.qr_data_length).toBeGreaterThan(PHOTO.length)
    expect(inputs.certificate_registry_root).toBe(certs.root)
  })

  it("keeps the same ID for a newer QR code of the same person", async () => {
    const first = await aadhaarPassportFromQr(await qrText("20260315123045678"), KEYS)
    const later = await aadhaarPassportFromQr(await qrText("20270101000000000"), KEYS)
    expect(first.passportExpiry).not.toBe(later.passportExpiry)
    expect(getPassportUniqueId(first)).toBe(getPassportUniqueId(later))
  })

  it("refuses a QR code signed by an unknown key, and one that is not Aadhaar", async () => {
    const text = await qrText("20260315123045678")
    await expect(aadhaarPassportFromQr(text, NO_KEYS)).rejects.toEqual(
      new AadhaarQrError("unknown_key"),
    )
    await expect(aadhaarPassportFromQr("https://example.com", KEYS)).rejects.toEqual(
      new AadhaarQrError("not_aadhaar"),
    )
  })
})
