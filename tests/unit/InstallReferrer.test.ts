import { extractRequestUrl } from "@/lib/installReferrer"

jest.mock("expo-application", () => ({
  getInstallReferrerAsync: jest.fn(),
}))

const requestUrl =
  "https://zkpassport.id/r?d=demo.zkpassport.id&t=033864f3c561f0dd651a7a622bc7a4b2706332f8385a5808fff5f91f1f06492242&p=033864f3c561f0dd651a7a622bc7a4b2706332f8385a5808fff5f91f1f06492242&m=fast&v=0.11.0&dt=1762183034"

describe("extractRequestUrl", () => {
  it("returns the request URL from a referred install", () => {
    const referrer = `zkp_request_url=${encodeURIComponent(requestUrl)}`
    expect(extractRequestUrl(referrer)).toBe(requestUrl)
  })

  it("returns the request URL when it points at the verify host", () => {
    const verifyUrl = requestUrl.replace("https://zkpassport.id", "https://verify.zkpassport.id")
    const referrer = `zkp_request_url=${encodeURIComponent(verifyUrl)}`
    expect(extractRequestUrl(referrer)).toBe(verifyUrl)
  })

  it("returns the request URL when it uses the App Clip path", () => {
    const appClipUrl = requestUrl.replace("https://zkpassport.id/r", "https://zkpassport.id/c")
    const referrer = `zkp_request_url=${encodeURIComponent(appClipUrl)}`
    expect(extractRequestUrl(referrer)).toBe(appClipUrl)
  })

  it("returns null for an organic install referrer", () => {
    expect(extractRequestUrl("utm_source=google-play&utm_medium=organic")).toBeNull()
  })

  it("returns null when the URL is not a zkpassport.id request link", () => {
    const foreign = "https://evil.example.com/r?t=x&p=y"
    expect(extractRequestUrl(`zkp_request_url=${encodeURIComponent(foreign)}`)).toBeNull()
    const wrongPath = "https://zkpassport.id/other?t=x&p=y"
    expect(extractRequestUrl(`zkp_request_url=${encodeURIComponent(wrongPath)}`)).toBeNull()
  })

  it("returns null when the value is not a valid URL", () => {
    expect(extractRequestUrl("zkp_request_url=not-a-url")).toBeNull()
  })
})
