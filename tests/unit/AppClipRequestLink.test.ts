import { redirectSystemPath } from "@/app/+native-intent"
import { parseRequestUrl } from "@/hooks/useParseDeepLinkParams"

jest.mock("expo-linking", () => ({
  parse: (url: string) => ({ queryParams: Object.fromEntries(new URL(url).searchParams) }),
}))

const topic = "033864f3c561f0dd651a7a622bc7a4b2706332f8385a5808fff5f91f1f06492242"
const requestParams = `d=demo.zkpassport.id&t=${topic}&p=${topic}&m=fast&v=0.11.0&dt=1762183034&dev=0`
const requestLink = `https://zkpassport.id/r?${requestParams}`
const appClipLink = `https://zkpassport.id/c?${requestParams}`

describe("App Clip request link", () => {
  it("opens the home screen like a normal request link", () => {
    expect(redirectSystemPath({ path: requestLink })).toBe("/")
    expect(redirectSystemPath({ path: appClipLink })).toBe("/")
  })

  it("parses to the same request as a normal request link", () => {
    const appClipRequest = parseRequestUrl(appClipLink)
    expect(appClipRequest.topic).toBe(topic)
    expect(appClipRequest).toEqual(parseRequestUrl(requestLink))
  })
})
