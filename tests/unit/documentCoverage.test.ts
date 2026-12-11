import { resetFeaturesForTests } from "@/lib/features"
import { Platform } from "react-native"
import {
  BUNDLED_COVERAGE,
  VerificationMethod,
  VerificationTier,
  DEFAULT_ALLOWED_VERIFICATION_METHODS,
} from "@zkpassport/utils"
import type { Coverage } from "@zkpassport/utils"
import { DocumentType } from "@/types/DocumentInfo"
import {
  countryOptions,
  coverageTypeOf,
  decideForDocument,
  documentTypeOf,
  deviceSchemes,
  documentOptions,
  isAadhaarListed,
  policyForRequest,
  printedIdReading,
  setCoverageForTests,
  shapeOf,
} from "@/lib/documentCoverage"

const mockGetLocales = jest.fn()
const mockGetCalendars = jest.fn()
jest.mock("expo-localization", () => ({
  getLocales: () => mockGetLocales(),
  getCalendars: () => mockGetCalendars(),
}))

const table: Coverage = {
  ...BUNDLED_COVERAGE,
  countries: {
    IND: {
      name: "India",
      chipCertificates: { supported: true, from: 2011, to: 2039 },
      signedSupport: { passport: 0.25, id_card: 0, residence_permit: 0 },
      documents: [
        { type: "passport", name: "Passport (2000)", from: 2000, chip: false, mrz: true },
        { type: "passport", name: "Passport (2013)", from: 2013, chip: false, mrz: true },
        { type: "passport", name: "ePassport (2024)", from: 2024, chip: true, mrz: true },
        { type: "passport", name: "Old", chip: false, mrz: false, deprecated: true },
      ],
    },
    AUS: {
      name: "Australia",
      chipCertificates: { supported: true, from: 2005, to: 2040 },
      signedSupport: { passport: 1, id_card: 0, residence_permit: 0 },
      documents: [
        { type: "passport", name: "ePassport (2014)", from: 2014, chip: true, mrz: true },
      ],
    },
    ZWE: {
      name: "Zimbabwe",
      chipCertificates: { supported: false, from: null, to: null },
      signedSupport: { passport: 0, id_card: 0, residence_permit: 0 },
      documents: [
        { type: "passport", name: "Passport", from: 2010, chip: false, mrz: true },
        { type: "id_card", name: "National ID", from: 2015, chip: false, mrz: true },
      ],
    },
  },
}

describe("document coverage", () => {
  beforeEach(() => {
    // Camera reads on, as the feature flags serve them
    resetFeaturesForTests({ verificationMethods: [1, 2], tier2Domains: [] })
    setCoverageForTests(table)
    mockGetLocales.mockReturnValue([{ regionCode: "IN" }])
    mockGetCalendars.mockReturnValue([{ timeZone: null }])
    Platform.OS = "ios"
  })

  it("lists the countries by name with the phone's own first", () => {
    expect(countryOptions().map((c) => c.code)).toEqual(["IND", "AUS", "ZWE"])
    mockGetLocales.mockReturnValue([{ regionCode: "AU" }])
    expect(countryOptions().map((c) => c.code)).toEqual(["AUS", "IND", "ZWE"])
    mockGetLocales.mockReturnValue([{ languageTag: "en" }])
    expect(countryOptions().map((c) => c.code)).toEqual(["AUS", "IND", "ZWE"])
  })

  it("suggests the time zone's country, then the region's, then the held IDs', each once", () => {
    mockGetLocales.mockReturnValue([{ regionCode: "US" }])
    mockGetCalendars.mockReturnValue([{ timeZone: "Australia/Sydney" }])
    const options = countryOptions(["ZWE", "AUS", "IND"])
    expect(options.map((c) => c.code)).toEqual(["AUS", "ZWE", "IND"])
    expect(options.map((c) => !!c.suggested)).toEqual([true, true, true])

    mockGetLocales.mockReturnValue([{ regionCode: "IN" }])
    mockGetCalendars.mockReturnValue([{ timeZone: "Asia/Calcutta" }])
    expect(countryOptions().map((c) => [c.code, !!c.suggested])).toEqual([
      ["IND", true],
      ["AUS", false],
      ["ZWE", false],
    ])

    mockGetCalendars.mockReturnValue([{ timeZone: "Etc/UTC" }])
    mockGetLocales.mockReturnValue([{ languageTag: "en" }])
    expect(countryOptions().some((c) => c.suggested)).toBe(false)
  })

  it("lists only the documents of a country the app can read, with the table's decision", () => {
    const summary = (country: string, policy: any = null) =>
      documentOptions(country, policy).map((o) => [o.idType, o.name, o.decision.outcome])
    expect(summary("IND")).toEqual([[DocumentType.PASSPORT, "Passport", "ask_chip"]])
    expect(summary("ZWE")).toEqual([
      [DocumentType.PASSPORT, "Passport", "proceed"],
      [DocumentType.ID_CARD, "National ID", "proceed"],
    ])
    expect(summary("ZWE", [VerificationTier.GOVERNMENT_SIGNED])).toEqual([
      [DocumentType.PASSPORT, "Passport", "rejected_by_policy"],
      [DocumentType.ID_CARD, "National ID", "rejected_by_policy"],
    ])
    expect(summary("XXX")).toEqual([])
  })

  it("allows every read this device can do when no request waits", () => {
    const decision = decideForDocument({ country: "ZWE", documentType: "passport" }, null)
    expect(decision.outcome).toBe("proceed")
    expect(decision.paths.map((p) => p.method)).toEqual(["camera"])
  })

  it("applies the waiting request's policy", () => {
    const decision = decideForDocument({ country: "ZWE", documentType: "passport" }, [
      VerificationTier.GOVERNMENT_SIGNED,
    ])
    expect(decision.outcome).toBe("rejected_by_policy")
  })

  it("asks whether an Indian passport has a chip, and the answer settles it", () => {
    expect(decideForDocument({ country: "IND", documentType: "passport" }, null).outcome).toBe(
      "ask_chip",
    )
    const withChip = decideForDocument(
      { country: "IND", documentType: "passport", hasChip: true },
      null,
    )
    expect(withChip.paths.map((p) => p.method)).toEqual(["nfc", "camera"])
    const without = decideForDocument(
      { country: "IND", documentType: "passport", hasChip: false },
      null,
    )
    expect(without.paths.map((p) => p.method)).toEqual(["camera"])
  })

  it("proves the camera read of an MRZ document under the platform's own scheme", () => {
    const both = [VerificationMethod.ICAO_CHIP, VerificationMethod.ATTESTED_CAPTURE_IOS]
    expect(deviceSchemes("passport")).toEqual(both)
    expect(deviceSchemes("id_card")).toEqual(both)
    expect(deviceSchemes("residence_permit")).toEqual(both)
    expect(deviceSchemes("my_number_card")).toEqual([VerificationMethod.ICAO_CHIP])
    const card = decideForDocument({ country: "ZWE", documentType: "id_card" }, null)
    expect(card.outcome).toBe("proceed")
    expect(card.paths.map((p) => p.method)).toEqual(["camera"])
    Platform.OS = "android"
    const android = [VerificationMethod.ICAO_CHIP, VerificationMethod.ATTESTED_CAPTURE_ANDROID]
    expect(deviceSchemes("id_card")).toEqual(android)
    expect(deviceSchemes("passport")).toEqual(android)
    expect(deviceSchemes("my_number_card")).toEqual([VerificationMethod.ICAO_CHIP])
    const passport = decideForDocument({ country: "ZWE", documentType: "passport" }, null)
    expect(passport.outcome).toBe("proceed")
    expect(passport.paths.map((p) => p.method)).toEqual(["camera"])
  })

  it("reads the request's policy, the default for one naming none, or none when no request waits", () => {
    expect(policyForRequest(null)).toBeNull()
    expect(policyForRequest({ params: { allowedVerificationMethods: [1, 200] } } as any)).toEqual([
      1, 200,
    ])
    // A request without a policy asks for tier 1, so a new user isn't sent to a camera read
    expect(policyForRequest({ params: { allowedVerificationMethods: null } } as any)).toEqual([
      ...DEFAULT_ALLOWED_VERIFICATION_METHODS,
    ])
    expect(policyForRequest({ params: {} } as any)).toEqual([
      ...DEFAULT_ALLOWED_VERIFICATION_METHODS,
    ])
  })

  it("gives the passport frame its page proportions", () => {
    expect(shapeOf("passport").aspectRatio).toBeCloseTo(1.42)
  })

  it("names the ICAO documents the same way as the table, and nothing else", () => {
    expect(coverageTypeOf(DocumentType.PASSPORT)).toBe("passport")
    expect(coverageTypeOf(DocumentType.ID_CARD)).toBe("id_card")
    expect(coverageTypeOf(DocumentType.RESIDENCE_PERMIT)).toBe("residence_permit")
    expect(coverageTypeOf(DocumentType.OTHER)).toBeNull()
    expect(documentTypeOf("residence_permit")).toBe(DocumentType.RESIDENCE_PERMIT)
    expect(documentTypeOf("aadhaar")).toBeNull()
  })

  it("reads a national ID from its printed text when its series say so", () => {
    const card = (fields: object) =>
      ({ type: "id_card", name: "Id Card", chip: false, mrz: false, regulaId: 7, ...fields }) as any
    // Without a rule, no nationality: the issuer only for cards checked to be citizens-only
    expect(printedIdReading([card({ text: true })])).toEqual({
      regulaIds: [7],
      nationalities: { 7: "none" },
    })
    expect(printedIdReading([card({ text: true, nationality: "printed" })])?.nationalities).toEqual(
      { 7: "printed" },
    )
    // Per series: a country's older cards may prove none where its newer ones prove the issuer
    expect(
      printedIdReading([
        card({ text: true, nationality: "issuer" }),
        card({ text: true, nationality: "none", regulaId: 8 }),
      ]),
    ).toEqual({ regulaIds: [7, 8], nationalities: { 7: "issuer", 8: "none" } })
    // Only the text-read series' templates
    expect(
      printedIdReading([card({ text: true }), card({ mrz: true, regulaId: 9 })])?.regulaIds,
    ).toEqual([7])
    expect(printedIdReading([card({})])).toBeNull()
    expect(printedIdReading([card({ text: true, available: false })])).toBeNull()
    expect(printedIdReading([{ ...card({ text: true }), type: "passport" }])).toBeNull()
  })

  it("offers a camera read only when the feature flags enable it", () => {
    resetFeaturesForTests()
    expect(deviceSchemes("passport")).toEqual([VerificationMethod.ICAO_CHIP])
    resetFeaturesForTests({ verificationMethods: [1, 2], tier2Domains: [] })
    expect(deviceSchemes("passport")).toHaveLength(2)
  })
  it("offers Aadhaar only once the table lists it as available", () => {
    const aadhaar = { type: "aadhaar" as const, name: "Aadhaar", chip: false, mrz: false }
    const withAadhaar = (available?: false) => ({
      ...table,
      countries: {
        ...table.countries,
        IND: {
          ...table.countries.IND,
          documents: [...table.countries.IND.documents, { ...aadhaar, available }],
        },
      },
    })
    expect(isAadhaarListed()).toBe(false)
    setCoverageForTests(withAadhaar(false))
    expect(isAadhaarListed()).toBe(false)
    setCoverageForTests(withAadhaar())
    expect(isAadhaarListed()).toBe(true)
  })
})
