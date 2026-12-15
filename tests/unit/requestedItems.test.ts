import { PASSPORTS } from "@/assets/mock-data/passport"
import { getMRZDate } from "@/lib"
import { getPassportFieldsFromQuery } from "@/lib/credentials"
import { buildRequestedItems, hasUnmetCheck } from "@/lib/requestedItems"
import type { Query } from "@zkpassport/utils"
import type { TFunction } from "i18next"

const passport = PASSPORTS.john

// Returns the key plus its values, so the tests can also assert what gets interpolated.
const t = ((key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key) as unknown as TFunction

function build(query: Query, resultsKnown = false, id = passport) {
  const sanctionsAndFaceMatchPassed = true
  return buildRequestedItems({
    query,
    result: getPassportFieldsFromQuery(
      query,
      id,
      sanctionsAndFaceMatchPassed,
      sanctionsAndFaceMatchPassed,
    ),
    t,
    passport: id,
    resultsKnown,
  })
}

describe("buildRequestedItems", () => {
  it("separates disclosed values from checks", () => {
    const items = build({ age: { gte: 18, disclose: true } })

    expect(items.shared).toEqual([{ label: "requested.fields.age", value: expect.any(String) }])
    expect(items.checks).toEqual([
      { label: 'requested.checks.age.gte {"value":"18"}', status: "met" },
    ])
  })

  it("blocks the request when a check is not met", () => {
    const items = build({ age: { gte: 99 } })

    expect(items.checks[0].status).toBe("notMet")
    expect(hasUnmetCheck(items)).toBe(true)
  })

  it("names a few countries in the label and moves longer lists to the detail", () => {
    const few = build({ nationality: { in: ["FRA", "DEU"] } })
    expect(few.checks[0].label).toContain("requested.checks.nationality.inFew")
    expect(few.checks[0].detail).toBeUndefined()

    const many = build({ nationality: { in: ["FRA", "DEU", "ESP", "ITA"] } })
    expect(many.checks[0].label).toBe("requested.checks.nationality.in")
    expect(many.checks[0].detail).toContain("requested.acceptedCountries")
  })

  it("waits for the proof before showing sanctions and face match results", () => {
    const items = build({ sanctions: { countries: "all" }, facematch: { mode: "regular" } })

    expect(items.checks).toEqual([
      { label: "requested.checks.sanctions", status: "pending", detail: undefined },
      { label: "requested.checks.facematch", status: "pending" },
    ])
  })

  it("shows sanctions and face match as checks once the results are known", () => {
    const items = build({ sanctions: { countries: "all" }, facematch: { mode: "regular" } }, true)

    expect(items.checks.map((check) => [check.label, check.status])).toEqual([
      ["requested.checks.sanctions", "met"],
      ["requested.checks.facematch", "met"],
    ])
  })

  it("explains a sanctions check only when it is narrowed to some countries", () => {
    const countries = ["US", "GB"] as unknown as "all"
    const items = build({ sanctions: { countries } })

    expect(items.checks[0].detail).toContain("requested.sanctionsCountryLists")
  })

  it("orders checks like the web intro: age, dates, countries, then other fields", () => {
    const items = build({
      document_type: { eq: "passport" },
      nationality: { in: ["FRA", "DEU"] },
      expiry_date: { gte: new Date("2030-01-01") },
      age: { gte: 18 },
      sanctions: { countries: "all" },
    })

    expect(items.checks.map((check) => check.label.split(" ")[0])).toEqual([
      "requested.checks.age.gte",
      "requested.checks.expiry_date.gte",
      "requested.checks.nationality.inFew",
      "requested.checks.document_type.eq",
      "requested.checks.sanctions",
    ])
  })

  it("compares dates by day, so a bound later on the same day still passes", () => {
    const noonOnBirthdate = new Date(getMRZDate(passport.dateOfBirth).getTime() + 12 * 3_600_000)
    const items = build({ birthdate: { gte: noonOnBirthdate, lte: noonOnBirthdate } })

    expect(items.checks.map((check) => check.status)).toEqual(["met", "met"])
  })

  it("names a shared country the ISO table doesn't know", () => {
    const sharedNationality = (nationality: string) =>
      build({ nationality: { disclose: true } }, false, { ...passport, nationality }).shared[0]
        .value
    const sharedIssuer = (issuer: string) =>
      build({ issuing_country: { disclose: true } }, false, {
        ...passport,
        mrz: `${passport.mrz.slice(0, 2)}${issuer}${passport.mrz.slice(5)}`,
      }).shared[0].value

    // A camera-read German ID keeps its nationality without the MRZ's "<" fillers
    expect(sharedNationality("D")).toBe("Germany")
    expect(sharedNationality("RKS")).toBe("Kosovo")
    expect(sharedNationality("XXA")).toBe("XXA")
    expect(sharedNationality("GBD")).toBe("GBD")
    expect(sharedIssuer("RKS")).toBe("Kosovo")
    expect(sharedIssuer("EUE")).toBe("EUE")
  })

  it("folds the first and last name into a shared full name", () => {
    const items = build({
      firstname: { disclose: true },
      lastname: { disclose: true },
      fullname: { disclose: true },
    })

    expect(items.shared.map((row) => row.label)).toEqual(["requested.fields.fullname"])
  })

  it("still names what is proven when the request asks nothing specific", () => {
    expect(build({}).checks).toEqual([{ label: "requested.checks.validId", status: "pending" }])
    expect(build({}, true).checks).toEqual([{ label: "requested.checks.validId", status: "met" }])
  })

  it("survives a query the website filled in wrongly", () => {
    const items = build({
      nationality: { in: "FRA" as unknown as string[] },
      age: { range: 18 as unknown as [number, number] },
      expiry_date: { gte: "whenever" as unknown as Date },
    })

    expect(items.checks).toHaveLength(3)
    expect(items.checks.every((check) => typeof check.label === "string")).toBe(true)
  })

  it("lists data the website attaches to the request", () => {
    const items = build({ bind: { user_address: "0xabc", chain: "base" } })

    expect(items.attached[0]).toEqual({ label: "requested.wallet", value: "0xabc" })
    expect(items.attached[1].label).toBe("requested.network")
  })
})
