import { VerificationMethod, NullifierType } from "@zkpassport/utils"
import {
  isPassportAccepted,
  notAcceptedReason,
  parseAllowedVerificationMethodsParam,
  policyToRouteParam,
  parseDocumentTriageParams,
} from "@/lib/verificationMethodPolicy"

const chip = { sod: {} } as any
const camera = {
  sod: undefined,
  verificationMethod: VerificationMethod.ATTESTED_CAPTURE_IOS,
  nationality: "UTO",
} as any
const android = {
  sod: undefined,
  verificationMethod: VerificationMethod.ATTESTED_CAPTURE_ANDROID,
} as any

describe("credential policy", () => {
  it("accepts signed IDs only when the request names no policy", () => {
    expect(isPassportAccepted(chip, null)).toBe(true)
    expect(isPassportAccepted(camera, null)).toBe(false)
    expect(isPassportAccepted(camera, undefined)).toBe(false)
  })

  it("reads a tier as its whole tier and a scheme as itself", () => {
    expect(isPassportAccepted(camera, [1, 200])).toBe(true)
    expect(isPassportAccepted(android, [1, 200])).toBe(false)
    expect(isPassportAccepted(android, [2])).toBe(true)
    expect(isPassportAccepted(chip, [2])).toBe(false)
  })

  it("refuses a driving licence for a request that asks about nationality", () => {
    const license = { ...camera, mrz: "DLUSAD1234567<<7<CA".padEnd(90, "<") }
    expect(isPassportAccepted(license, [2], { nationality: { out: ["PRK"] } } as any)).toBe(false)
    expect(isPassportAccepted(license, [2], { age: { gte: 18 } } as any)).toBe(true)
    expect(isPassportAccepted(camera, [2], { nationality: { out: ["PRK"] } } as any)).toBe(true)
  })

  it("accepts an Aadhaar for a nationality exclusion check, never for inclusion or disclosure", () => {
    const aadhaar = {
      sod: undefined,
      verificationMethod: VerificationMethod.UIDAI_AADHAAR,
      nationality: "XXX",
    } as any
    const request = { sdkVersion: "0.21.0" }
    const accepts = (nationality: object) =>
      isPassportAccepted(aadhaar, null, { nationality } as any, request)
    expect(accepts({ out: ["IRN", "PRK"] })).toBe(true)
    expect(accepts({ in: ["IND"] })).toBe(false)
    expect(accepts({ eq: "IND" })).toBe(false)
    expect(accepts({ disclose: true })).toBe(false)
    expect(isPassportAccepted(aadhaar, null, { age: { gte: 18 } } as any, request)).toBe(true)
  })

  it("refuses an Aadhaar for an SDK that can't verify it", () => {
    const aadhaar = { sod: undefined, verificationMethod: VerificationMethod.UIDAI_AADHAAR } as any
    const query = { age: { gte: 18 } } as any
    expect(isPassportAccepted(aadhaar, null, query, { sdkVersion: "0.20.1" })).toBe(false)
    expect(isPassportAccepted(aadhaar, null, query, {})).toBe(false)
    expect(isPassportAccepted(aadhaar, null, query, { sdkVersion: "0.21.0" })).toBe(true)
    expect(isPassportAccepted(aadhaar, null, query, { sdkVersion: "1.0.0" })).toBe(true)
  })

  it("offers an Aadhaar to a pre-release of the first SDK that verifies it", () => {
    const aadhaar = { sod: undefined, verificationMethod: VerificationMethod.UIDAI_AADHAAR } as any
    const query = { age: { gte: 18 } } as any
    expect(isPassportAccepted(aadhaar, null, query, { sdkVersion: "0.21.0-beta.0" })).toBe(true)
    expect(isPassportAccepted(aadhaar, null, query, { sdkVersion: "0.20.1-beta.3" })).toBe(false)
  })

  it("refuses a camera-read ID for a salted nullifier, whose proofs build on the chip's", () => {
    expect(
      isPassportAccepted(camera, [1, 2], null, { uniqueIdentifierType: NullifierType.SALTED }),
    ).toBe(false)
    expect(
      isPassportAccepted(camera, [1, 2], null, { uniqueIdentifierType: NullifierType.SALTED_MOCK }),
    ).toBe(false)
    expect(
      isPassportAccepted(chip, [1, 2], null, { uniqueIdentifierType: NullifierType.SALTED }),
    ).toBe(true)
    expect(
      isPassportAccepted(camera, [1, 2], null, { uniqueIdentifierType: NullifierType.NON_SALTED }),
    ).toBe(true)
  })

  it("names why no ID is accepted", () => {
    const license = { ...camera, mrz: "DLUSAD1234567<<7<CA".padEnd(90, "<"), nationality: "" }
    const nationality = { nationality: { out: ["PRK"] } } as any
    expect(notAcceptedReason([chip], [])).toBe("none")
    expect(notAcceptedReason([camera], null)).toBe("chipOnly")
    expect(notAcceptedReason([chip], [2])).toBe("cameraOnly")
    expect(notAcceptedReason([android], [1, 200])).toBe("scheme")
    expect(notAcceptedReason([license], [2], nationality)).toBe("nationality")
    // Accepted on its scheme and the query: only a salted nullifier refuses it
    expect(notAcceptedReason([camera], [1, 2], null)).toBe("salted")
  })

  it("keeps a policy that accepts nothing empty between screens, not the default", () => {
    expect(policyToRouteParam([])).toBe("none")
    expect(parseAllowedVerificationMethodsParam(policyToRouteParam([]))).toEqual([])
    expect(parseAllowedVerificationMethodsParam(policyToRouteParam([1, 201]))).toEqual([1, 201])
    expect(policyToRouteParam(null)).toBeUndefined()
  })

  it("reads a repeated policy parameter as its first, as a QR code's is read", () => {
    expect(parseAllowedVerificationMethodsParam(["1", "2"])).toEqual([1])
    expect(parseAllowedVerificationMethodsParam([])).toBeNull()
  })

  it("parses the request parameter and drops entries it does not know", () => {
    expect(parseAllowedVerificationMethodsParam("1,200")).toEqual([1, 200])
    expect(parseAllowedVerificationMethodsParam("1, 999")).toEqual([1])
    expect(parseAllowedVerificationMethodsParam("")).toBeNull()
    expect(parseAllowedVerificationMethodsParam(null)).toBeNull()
  })

  it("reads what the hosted page learned about the document, and ignores odd values", () => {
    const params = (values: Record<string, string>) => ({
      get: (key: string) => values[key] ?? null,
    })
    expect(
      parseDocumentTriageParams(params({ dc: "IND", dd: "passport", dy: "2019", dh: "0" })),
    ).toEqual({
      issuingCountry: "IND",
      documentType: "passport",
      issueYear: 2019,
      hasChip: false,
    })
    expect(parseDocumentTriageParams(params({ dc: "india", dy: "19", dh: "yes" }))).toEqual({
      issuingCountry: null,
      documentType: null,
      issueYear: null,
      hasChip: null,
    })
  })

  it("refuses an ID without a nationality for a request about nationality, never a chip ID", () => {
    const nationality = { nationality: { in: ["CHN"] } } as any
    const noNationality = { ...camera, mrz: "ID", nationality: "" }
    expect(isPassportAccepted(noNationality, [1, 2], nationality)).toBe(false)
    expect(isPassportAccepted(noNationality, [1, 2], { age: { gte: 18 } } as any)).toBe(true)
    expect(
      isPassportAccepted({ ...camera, mrz: "ID", nationality: "CHN" }, [1, 2], nationality),
    ).toBe(true)
    // Germany's MRZ writes D<<
    expect(
      isPassportAccepted({ ...camera, mrz: "ID", nationality: "D" }, [1, 2], nationality),
    ).toBe(true)
    expect(isPassportAccepted({ ...chip, nationality: "" }, [1], nationality)).toBe(true)
  })
})
