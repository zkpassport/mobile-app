import { checkDomainTrust, createProjectLookup } from "@zkpassport/utils"
import { DASHBOARD_API_URL } from "@/lib/constants"

export type OriginTrustSuccess =
  | "same-host"
  | "www-alias"
  | "localhost"
  | "zkpassport-popup"
  | "subdomain"
  | "parent-domain"
  | "allowed-origin"

export type OriginTrustUnverified = "no-origin" | "non-browser"

export type OriginTrustBlocked = "lookup-failed" | "no-project" | "origin-not-allowed"

/**
 * - `verified`: the origin is the domain's own site, or the domain's verified project allows it.
 * - `unverified`: there is no page origin to check, so nothing contradicts the domain.
 * - `blocked`: the origin is a different site that the domain has not been shown to allow.
 */
export type OriginTrust = { originHost: string; domainHost: string } & (
  | { trusted: true; status: "verified"; outcome: OriginTrustSuccess }
  | { trusted: false; status: "unverified"; outcome: OriginTrustUnverified }
  | { trusted: false; status: "blocked"; outcome: OriginTrustBlocked }
)

// The hosted verification popup opens the bridge from its own origin for any website. It only
// reports the domain of the page that opened it, so its origin is safe for every request domain.
const ZKPASSPORT_TRUSTED_ORIGINS = ["verify.zkpassport.id"]

const lookupProject = createProjectLookup({ apiUrl: DASHBOARD_API_URL })

export async function checkOriginTrust(
  realOrigin: string | undefined,
  constructorDomain: string,
): Promise<OriginTrust> {
  const trust = await checkDomainTrust({
    origin: realOrigin,
    domain: constructorDomain,
    lookupProject,
    trustedOrigins: ZKPASSPORT_TRUSTED_ORIGINS,
  })
  const { originHost, domainHost } = trust
  if (trust.status === "verified") {
    const outcome = trust.reason === "trusted-origin" ? "zkpassport-popup" : trust.reason
    return { trusted: true, status: "verified", outcome, originHost, domainHost }
  }
  if (trust.status === "unverified") {
    return { trusted: false, status: "unverified", outcome: trust.reason, originHost, domainHost }
  }
  return { trusted: false, status: "blocked", outcome: trust.reason, originHost, domainHost }
}

export async function isOriginTrusted(
  realOrigin: string | undefined,
  constructorDomain: string,
): Promise<boolean> {
  return (await checkOriginTrust(realOrigin, constructorDomain)).trusted
}

export type BridgeOriginReport = {
  /** The origin the bridge reported for the website on connect, if it reported one */
  reported: string | undefined
  /** The distinct origins the bridge stamped on the website's messages */
  fromWebsite: string[]
}

// The bridge client compares origins without their port, so the same form is used here
function withoutPort(origin: string): string {
  try {
    const url = new URL(origin)
    return `${url.protocol}//${url.hostname}`
  } catch {
    return origin
  }
}

/**
 * Records what the bridge says about the website's origin: its report on connect, and the origin
 * it stamps on each of the website's messages from that connection's Origin header.
 */
export function createBridgeOriginTracker() {
  let reported: string | undefined
  const fromWebsite = new Set<string>()

  return {
    onRawMessage(raw: unknown) {
      if (typeof raw !== "string") return
      let frame: { method?: unknown; origin?: unknown; params?: { origin?: unknown } }
      try {
        frame = JSON.parse(raw)
      } catch {
        return
      }
      if (frame?.method === "ooc" && typeof frame.params?.origin === "string") {
        reported = withoutPort(frame.params.origin)
      } else if (frame?.method === "encryptedMessage" && typeof frame.origin === "string") {
        fromWebsite.add(withoutPort(frame.origin))
      }
    },
    report: (): BridgeOriginReport => ({ reported, fromWebsite: [...fromWebsite] }),
  }
}

export type BridgeOriginTracker = ReturnType<typeof createBridgeOriginTracker>

/**
 * The website's origin: the one the bridge client verified, else the bridge's own report, else
 * the origin on the website's messages when they all agree. The bridge's report can be missing
 * while the website is connected, and its messages still carry the origin.
 */
export function resolveWebsiteOrigin(
  bridgeOrigin: string | undefined,
  report: BridgeOriginReport,
): string | undefined {
  if (bridgeOrigin) return bridgeOrigin
  if (report.reported) return report.reported
  return report.fromWebsite.length === 1 ? report.fromWebsite[0] : undefined
}
