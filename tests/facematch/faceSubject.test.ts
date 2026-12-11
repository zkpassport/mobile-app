import { sha256 } from "@noble/hashes/sha2.js"
import { AttestationType } from "@/services/facematch/asn"
import { faceSubjectFromPassport } from "@/services/facematch/attestation"

jest.mock("modules/app-attest-module", () => ({
  __esModule: true,
  default: { isSupported: jest.fn(), generateKey: jest.fn(), attestKey: jest.fn() },
}))

jest.mock("@/lib", () => ({
  getPassportUniqueId: (passport: { id: string }) => passport.id,
  getVersion: () => "1.0.0",
}))

describe("faceSubjectFromPassport", () => {
  // A chip passport always carries its SOD
  const passport = (dataGroups: { groupNumber: number; hash?: number[] }[]) =>
    ({ id: "pp-1", originalPhoto: "cGhvdG8=", dataGroups, sod: {} }) as any

  it("takes the chip photo and the DG2 hash from the passport", () => {
    const subject = faceSubjectFromPassport(passport([{ groupNumber: 2, hash: [1, 2, 3] }]))

    expect(subject).toEqual({
      id: "pp-1",
      photo: "cGhvdG8=",
      photoHash: new Uint8Array([1, 2, 3]),
      attestationType: AttestationType.faceMatch,
      passport: expect.objectContaining({ id: "pp-1" }),
    })
  })

  it("leaves the hash empty when the chip gave no DG2 hash", () => {
    expect(faceSubjectFromPassport(passport([{ groupNumber: 1 }])).photoHash).toBeNull()
  })
})

describe("faceSubjectFromPassport for a passport read by camera", () => {
  const portrait = Buffer.from("png bytes").toString("base64")
  const dg1 = [0x61, 0x5b, 0x5f, 0x1f, 0x58, ...Array.from(Buffer.from("P<FRA", "ascii"))]
  const passport = {
    id: "cam-1",
    originalPhoto: portrait,
    dataGroups: [{ groupNumber: 1, name: "DG1", hash: [], value: dg1 }],
    sod: undefined,
  } as any

  it("commits to the DG1 and the printed portrait in place of the DG2 hash", () => {
    const subject = faceSubjectFromPassport(passport)

    // sha256(DG1 zero-padded to 95 bytes || sha256(portrait)), as the attested_id circuit recomputes it
    const paddedDg1 = new Uint8Array(95)
    paddedDg1.set(dg1)
    const expected = sha256(
      new Uint8Array([...paddedDg1, ...sha256(new TextEncoder().encode("png bytes"))]),
    )
    expect(subject.photo).toBe(portrait)
    expect(subject.photoHash).toEqual(expected)
    expect(subject.id).toBe("cam-1")
    // Its own attestation type: the Tier 2 circuits refuse a chip face match's
    expect(subject.attestationType).toBe(AttestationType.attestedId)
  })

  it("has nothing to commit to without a portrait", () => {
    expect(faceSubjectFromPassport({ ...passport, originalPhoto: "" }).photoHash).toBeNull()
  })
})
