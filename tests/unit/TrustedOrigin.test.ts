import { checkOriginTrust, isOriginTrusted } from "@/lib/trustedOrigin"

const project = {
  domain: "demo.zkpassport.id",
  domainVerified: true,
  allowedOrigins: ["app.example.com"],
}

function respondWith(body: unknown) {
  global.fetch = jest.fn(() =>
    Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response),
  )
}

describe("checkOriginTrust", () => {
  beforeEach(() => respondWith({ project: null }))

  it("trusts the page the request names", async () => {
    const trust = await checkOriginTrust("https://demo.zkpassport.id", "demo.zkpassport.id")
    expect(trust).toEqual({
      trusted: true,
      status: "verified",
      outcome: "same-host",
      originHost: "demo.zkpassport.id",
      domainHost: "demo.zkpassport.id",
    })
  })

  it("reads a domain with a dotted scheme as the host after it, as the feature flags do", async () => {
    const trust = await checkOriginTrust("https://evil.com", "evil.com://demo.zkpassport.id")
    expect(trust).toMatchObject({ trusted: false, domainHost: "demo.zkpassport.id" })
  })

  it("treats www and the bare domain as the same site", async () => {
    const fromWww = await checkOriginTrust("https://www.demo.zkpassport.id", "demo.zkpassport.id")
    expect(fromWww).toMatchObject({ trusted: true, outcome: "www-alias" })
    const toWww = await checkOriginTrust("https://demo.zkpassport.id", "www.demo.zkpassport.id")
    expect(toWww).toMatchObject({ trusted: true, outcome: "www-alias" })
  })

  it("trusts a subdomain of the domain without asking the dashboard", async () => {
    const trust = await checkOriginTrust("https://app.demo.zkpassport.id", "demo.zkpassport.id")
    expect(trust).toMatchObject({ trusted: true, status: "verified", outcome: "subdomain" })
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it("trusts the parent site of the domain without asking the dashboard", async () => {
    const trust = await checkOriginTrust("https://zkpassport.id", "demo.zkpassport.id")
    expect(trust).toMatchObject({ trusted: true, status: "verified", outcome: "parent-domain" })
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it("does not treat a subdomain of a shared hosting domain as the same site", async () => {
    const tenant = await checkOriginTrust("https://attacker.vercel.app", "vercel.app")
    expect(tenant).toMatchObject({ trusted: false, status: "blocked", outcome: "no-project" })
    const tld = await checkOriginTrust("https://evil.com", "com")
    expect(tld).toMatchObject({ trusted: false, status: "blocked" })
  })

  it("does not take a look-alike host for a subdomain", async () => {
    respondWith({ project })
    const trust = await checkOriginTrust("https://evil-demo.zkpassport.id", "demo.zkpassport.id")
    expect(trust).toMatchObject({ trusted: false, outcome: "origin-not-allowed" })
  })

  it("trusts the hosted verification popup for any request domain", async () => {
    const trust = await checkOriginTrust("https://verify.zkpassport.id", "demo.zkpassport.id")
    expect(trust.trusted).toBe(true)
    expect(trust.outcome).toBe("zkpassport-popup")
  })

  it("trusts an origin the verified dashboard project allows", async () => {
    respondWith({ project })
    const trust = await checkOriginTrust("https://app.example.com", "demo.zkpassport.id")
    expect(trust.trusted).toBe(true)
    expect(trust.outcome).toBe("allowed-origin")
  })

  it("names an origin the project does not allow", async () => {
    respondWith({ project })
    const trust = await checkOriginTrust("https://evil.example.com", "demo.zkpassport.id")
    expect(trust).toMatchObject({ trusted: false, outcome: "origin-not-allowed" })
  })

  it("tells a domain without a dashboard project apart from a disallowed origin", async () => {
    const trust = await checkOriginTrust("https://app.example.com", "demo.zkpassport.id")
    expect(trust).toMatchObject({ trusted: false, status: "blocked", outcome: "no-project" })
  })

  it("reports a request created outside a browser", async () => {
    const trust = await checkOriginTrust("nodejs", "demo.zkpassport.id")
    expect(trust).toMatchObject({
      trusted: false,
      status: "unverified",
      outcome: "non-browser",
      originHost: "nodejs",
    })
  })

  it("reports a missing origin", async () => {
    const trust = await checkOriginTrust(undefined, "demo.zkpassport.id")
    expect(trust).toMatchObject({ trusted: false, status: "unverified", outcome: "no-origin" })
  })

  it("reports the bridge's placeholder for a connection without an origin as a missing origin", async () => {
    const trust = await checkOriginTrust("none", "demo.zkpassport.id")
    expect(trust).toMatchObject({ trusted: false, status: "unverified", outcome: "no-origin" })
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it("does not blame the website when the dashboard lookup fails", async () => {
    global.fetch = jest.fn(() => Promise.reject(new Error("network down")))
    const trust = await checkOriginTrust("https://app.example.com", "demo.zkpassport.id")
    expect(trust).toMatchObject({ trusted: false, status: "blocked", outcome: "lookup-failed" })
  })

  it("keeps the boolean shortcut", async () => {
    expect(await isOriginTrusted("https://verify.zkpassport.id", "demo.zkpassport.id")).toBe(true)
    expect(await isOriginTrusted("https://evil.example.com", "demo.zkpassport.id")).toBe(false)
  })
})
