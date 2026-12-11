import {
  hasAcceptedCountries,
  isAcceptedIssuer,
  isAcceptedNationality,
} from "@/lib/acceptedCountries"

const td3 = (issuer: string, nationality: string) =>
  `P<${issuer}DOE<<JANE${"<".repeat(30)}\nX123456780${nationality}9002010F3004030${"<".repeat(14)}00`

const td1 = (issuer: string, nationality: string) =>
  `I<${issuer}D231458907${"<".repeat(15)}\n7408122F1204159${nationality}${"<".repeat(11)}6\nERIKSSON<<ANNA<MARIA${"<".repeat(10)}`

describe("accepted countries", () => {
  it("accepts UN members and observers, Taiwan and Kosovo", () => {
    for (const code of ["FRA", "PSE", "VAT", "TWN", "RKS"]) {
      expect(isAcceptedIssuer(code)).toBe(true)
      expect(isAcceptedNationality(code)).toBe(true)
    }
  })

  it("refuses issuers no UN member or the US and UK accept, and territories as nationalities", () => {
    for (const code of ["ABK", "RSL", "XCT", "ESH", "HKG"]) {
      expect(isAcceptedIssuer(code)).toBe(false)
      expect(isAcceptedNationality(code)).toBe(false)
    }
  })

  it("accepts the UN and EU as issuers but not as nationalities", () => {
    expect(isAcceptedIssuer("UNO")).toBe(true)
    expect(isAcceptedIssuer("EUE")).toBe(true)
    expect(isAcceptedNationality("UNO")).toBe(false)
  })

  it("accepts British national categories, stateless persons and no nationality", () => {
    for (const code of ["GBN", "GBO", "XXA", "XXB", "<<<", ""]) {
      expect(isAcceptedNationality(code)).toBe(true)
    }
    expect(isAcceptedIssuer("GBN")).toBe(false)
  })

  it("reads Germany's one-letter code", () => {
    expect(isAcceptedIssuer("D<<")).toBe(true)
    expect(isAcceptedNationality("D<<")).toBe(true)
  })

  it("checks an MRZ's issuer and nationality, on passports and cards", () => {
    expect(hasAcceptedCountries(td3("FRA", "FRA"))).toBe(true)
    expect(hasAcceptedCountries(td3("ABK", "ABK"))).toBe(false)
    expect(hasAcceptedCountries(td3("UNO", "KEN"))).toBe(true)
    expect(hasAcceptedCountries(td3("UNO", "ABK"))).toBe(false)
    expect(hasAcceptedCountries(td1("DEU", "D<<"))).toBe(true)
    expect(hasAcceptedCountries(td1("XCT", "XCT"))).toBe(false)
    expect(hasAcceptedCountries("P<FRA")).toBe(false)
  })
})
