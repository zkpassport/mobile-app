import {
  VerificationMethod,
  VerificationTier,
  expandAllowedVerificationMethods,
  getTierForVerificationMethod,
  isVerificationMethodAllowed,
  parseAllowedVerificationMethod,
  type AllowedVerificationMethod,
} from "@zkpassport/utils"
import { API_URL } from "@/lib/constants"

/**
 * The app's feature flags, from zkpassport-api's GET /features, read once on launch. Until they
 * load, or when they can't, the defaults hold, and those are the conservative ones: a flag never
 * turns something on by failing to load.
 */
export interface Features {
  /**
   * The verification methods the app may prove, as tiers (1, 2) and/or exact schemes (100, 201):
   * a camera read is only offered, and only proven, when its scheme is in here
   */
  verificationMethods: AllowedVerificationMethod[]
  /**
   * The services (request domains) that may request device-attested (tier 2, scheme 2xx) IDs;
   * tier 1 is open to every service. The contracts and the SDK accept a tier 2 proof for any
   * service that asks, so this is what keeps one that never opted in from receiving one: only
   * this app can make them.
   */
  tier2Domains: string[]
}

export const DEFAULT_FEATURES: Features = {
  verificationMethods: [VerificationTier.GOVERNMENT_SIGNED],
  tier2Domains: [],
}

const FEATURES_ENDPOINT = `${API_URL}/features`
const TIMEOUT_MS = 5000
/** How long loaded flags are kept: the API caches them as long, so withdrawing one reaches a running app */
const MAX_AGE_MS = 5 * 60 * 1000

let current: Features = DEFAULT_FEATURES
let loading: Promise<Features> | null = null
let loadedAt = 0

/** A request's domain as the flags write it: the hostname, lower case (zkpassport-api's rule) */
export function normalizeDomain(domain: string): string {
  return domain
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d+$/, "")
    .replace(/\.$/, "")
}

/** The flags as served, or null when they aren't well formed; unknown flags are ignored */
export function parseFeatures(body: unknown): Features | null {
  if (typeof body !== "object" || body === null) return null
  const { verificationMethods, tier2Domains } = body as Record<string, unknown>
  if (!Array.isArray(verificationMethods) || !Array.isArray(tier2Domains)) return null
  try {
    return {
      // An entry this app doesn't know is refused as a whole, rather than read halfway
      verificationMethods: verificationMethods.map((entry) =>
        parseAllowedVerificationMethod(entry),
      ),
      tier2Domains: tier2Domains
        .filter((domain): domain is string => typeof domain === "string")
        .map(normalizeDomain),
    }
  } catch {
    return null
  }
}

async function fetchFeatures(): Promise<Features> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(FEATURES_ENDPOINT, { signal: controller.signal })
    if (!response.ok) throw new Error(`features failed: ${response.status}`)
    const features = parseFeatures(await response.json())
    if (!features) throw new Error("features malformed")
    return features
  } finally {
    clearTimeout(timeout)
  }
}

/**
 * Loads the flags, at most once every five minutes; called on launch so nothing waits on them
 * later. Once loaded they hold until a reload succeeds.
 */
export function loadFeatures(): Promise<Features> {
  if (loading && loadedAt > 0 && Date.now() - loadedAt > MAX_AGE_MS) loading = null
  loading ??= fetchFeatures()
    .then((features) => {
      current = features
      loadedAt = Date.now()
      return features
    })
    .catch((error) => {
      console.warn("Feature flags could not be loaded, keeping the defaults:", error)
      // Not kept: the next caller tries again
      loading = null
      return current
    })
  return loading
}

/** The flags as currently known: the defaults until they have loaded */
export const getFeatures = (): Features => current

/** Whether the app may prove a verification method, by the flags as currently known */
export const isSchemeEnabled = (scheme: VerificationMethod): boolean =>
  isVerificationMethodAllowed(scheme, current.verificationMethods)

const isAttested = (scheme: VerificationMethod) =>
  getTierForVerificationMethod(scheme) === VerificationTier.DEVICE_ATTESTED

function isAllowedBy(
  features: Features,
  scheme: VerificationMethod,
  domain: string | null | undefined,
): boolean {
  if (!isVerificationMethodAllowed(scheme, features.verificationMethods)) return false
  if (!isAttested(scheme)) return true
  // Only a domain already in its normal form: one that has to be normalised to match could be
  // read as another host by the origin check (`evil.com://zkpassport.id`), and the proof is
  // scoped to the domain as sent
  if (!domain || normalizeDomain(domain) !== domain) return false
  return features.tier2Domains.includes(domain)
}

/** Whether a service may receive an ID of this scheme; waits for the flags */
export async function isSchemeAllowedFor(
  scheme: VerificationMethod,
  domain: string | null | undefined,
): Promise<boolean> {
  return isAllowedBy(await loadFeatures(), scheme, domain)
}

/**
 * The policy the app applies to a service's request: what it asks, less any scheme the flags
 * don't enable and any device-attested scheme the service isn't listed for. Returned as asked
 * when nothing is taken away, else as the exact schemes left.
 */
export async function policyForService(
  allowed: AllowedVerificationMethod[] | null | undefined,
  domain: string | null | undefined,
): Promise<AllowedVerificationMethod[] | null | undefined> {
  if (!allowed) return allowed
  const asked = expandAllowedVerificationMethods(allowed)
  // Loaded once: when the flags can't be reached, each load tries again and waits its timeout
  const features = await loadFeatures()
  const kept = asked.filter((scheme) => isAllowedBy(features, scheme, domain))
  return kept.length === asked.length ? allowed : kept
}

/** For tests */
export function resetFeaturesForTests(features: Features = DEFAULT_FEATURES) {
  current = features
  loading = null
  loadedAt = 0
}
