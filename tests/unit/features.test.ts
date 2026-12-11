import { VerificationMethod, VerificationTier } from "@zkpassport/utils"
import {
  DEFAULT_FEATURES,
  getFeatures,
  isSchemeAllowedFor,
  isSchemeEnabled,
  loadFeatures,
  parseFeatures,
  policyForService,
  resetFeaturesForTests,
} from "@/lib/features"

const served = (body: unknown, ok = true) =>
  jest.fn().mockResolvedValue({ ok, status: ok ? 200 : 500, json: async () => body })

const FEATURES = { verificationMethods: [1, 2], tier2Domains: ["example.com"] }

describe("feature flags", () => {
  const realFetch = global.fetch
  beforeEach(() => resetFeaturesForTests())
  afterEach(() => {
    global.fetch = realFetch
  })

  it("default to tier 1 and no attested services until they load", () => {
    expect(getFeatures()).toEqual(DEFAULT_FEATURES)
    expect(isSchemeEnabled(VerificationMethod.ICAO_CHIP)).toBe(true)
    expect(isSchemeEnabled(VerificationMethod.ATTESTED_CAPTURE_IOS)).toBe(false)
  })

  it("load once, and keep the defaults when they can't", async () => {
    global.fetch = jest.fn().mockRejectedValueOnce(new Error("offline")) as any
    await loadFeatures()
    expect(getFeatures()).toEqual(DEFAULT_FEATURES)
    global.fetch = served(FEATURES) as any
    await loadFeatures()
    await loadFeatures()
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(isSchemeEnabled(VerificationMethod.ATTESTED_CAPTURE_ANDROID)).toBe(true)
  })

  it("load again once five minutes old, so a withdrawn flag reaches a running app", async () => {
    jest.useFakeTimers({ now: Date.UTC(2026, 10, 14) })
    try {
      global.fetch = served(FEATURES) as any
      await loadFeatures()
      jest.setSystemTime(Date.UTC(2026, 10, 14) + 4 * 60 * 1000)
      await loadFeatures()
      expect(global.fetch).toHaveBeenCalledTimes(1)
      global.fetch = served({ ...FEATURES, verificationMethods: [1] }) as any
      jest.setSystemTime(Date.UTC(2026, 10, 14) + 6 * 60 * 1000)
      await loadFeatures()
      expect(global.fetch).toHaveBeenCalledTimes(1)
      expect(isSchemeEnabled(VerificationMethod.ATTESTED_CAPTURE_IOS)).toBe(false)
    } finally {
      jest.useRealTimers()
    }
  })

  it("refuse flags that aren't well formed, or a scheme this app doesn't know", () => {
    expect(parseFeatures(null)).toBeNull()
    expect(parseFeatures({ verificationMethods: [1] })).toBeNull()
    expect(parseFeatures({ verificationMethods: [1, 999], tier2Domains: [] })).toBeNull()
    expect(
      parseFeatures({
        verificationMethods: [1, 201],
        tier2Domains: ["Example.COM", 3],
      }),
    ).toEqual({ verificationMethods: [1, 201], tier2Domains: ["example.com"] })
  })

  it("let a service receive an attested ID only when enabled and listed", async () => {
    global.fetch = served(FEATURES) as any
    const ios = VerificationMethod.ATTESTED_CAPTURE_IOS
    expect(await isSchemeAllowedFor(ios, "example.com")).toBe(true)
    expect(await isSchemeAllowedFor(ios, "app.example.com")).toBe(false)
    // Only a domain already in its normal form: the origin check reads `evil.com://example.com`
    // as evil.com, and the proof would be scoped to it as sent
    expect(await isSchemeAllowedFor(ios, "evil.com://example.com")).toBe(false)
    expect(await isSchemeAllowedFor(ios, "https://example.com")).toBe(false)
    expect(await isSchemeAllowedFor(ios, "Example.com")).toBe(false)
    expect(await isSchemeAllowedFor(ios, "example.com/verify")).toBe(false)
    expect(await isSchemeAllowedFor(ios, null)).toBe(false)
    expect(await isSchemeAllowedFor(VerificationMethod.ICAO_CHIP, "other.com")).toBe(true)
  })

  it("an attested scheme the flags don't enable stays off even for a listed service", async () => {
    global.fetch = served({ ...FEATURES, verificationMethods: [1, 200] }) as any
    expect(
      await isSchemeAllowedFor(VerificationMethod.ATTESTED_CAPTURE_ANDROID, "example.com"),
    ).toBe(false)
    expect(await isSchemeAllowedFor(VerificationMethod.ATTESTED_CAPTURE_IOS, "example.com")).toBe(
      true,
    )
  })

  it("narrow a request's policy to what the flags allow the service", async () => {
    global.fetch = served(FEATURES) as any
    const policy = [VerificationTier.GOVERNMENT_SIGNED, VerificationTier.DEVICE_ATTESTED]
    expect(await policyForService(policy, "example.com")).toBe(policy)
    const narrowed = await policyForService(policy, "other.com")
    expect(narrowed?.every((scheme) => scheme < 200)).toBe(true)
    expect(narrowed).toContain(VerificationMethod.ICAO_CHIP)
    expect(await policyForService(null, "other.com")).toBeNull()
  })

  it("narrow everything to tier 1 when the flags can't be loaded", async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error("offline")) as any
    const policy = [VerificationTier.GOVERNMENT_SIGNED, VerificationTier.DEVICE_ATTESTED]
    const narrowed = await policyForService(policy, "example.com")
    expect(narrowed?.length).toBeGreaterThan(0)
    expect(narrowed?.every((scheme) => scheme < 200)).toBe(true)
    // One try per request, not one per scheme
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })
})
