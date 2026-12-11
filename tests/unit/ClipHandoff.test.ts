import { extractFreshRequest } from "@/lib/clipHandoff"

const requestUrl =
  "https://zkpassport.id/c?d=demo.zkpassport.id&t=033864f3c561f0dd651a7a622bc7a4b2706332f8385a5808fff5f91f1f06492242&p=033864f3c561f0dd651a7a622bc7a4b2706332f8385a5808fff5f91f1f06492242&m=fast&v=0.19.3&dt=1762183034"

// The App Clip writes the time without milliseconds
const storedRequest = (minutesAgo: number) =>
  JSON.stringify({
    invocationURL: requestUrl,
    capturedAt: new Date(Date.now() - minutesAgo * 60 * 1000).toISOString().replace(/\.\d+Z$/, "Z"),
    issuingCountry: "DEU",
  })

describe("extractFreshRequest", () => {
  it("returns the request URL and country the App Clip stored a moment ago", () => {
    expect(extractFreshRequest(storedRequest(2))).toEqual({ requestUrl, issuingCountry: "DEU" })
  })

  it("returns null when the stored request is too old to resume", () => {
    expect(extractFreshRequest(storedRequest(31))).toBeNull()
  })
})
