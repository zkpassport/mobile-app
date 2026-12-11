import { Platform } from "react-native"
import { isMeetingMinVersion } from "@/lib/version"
import {
  VerificationMethod,
  VerificationTier,
  DEFAULT_ALLOWED_VERIFICATION_METHODS,
  expandAllowedVerificationMethods,
  getVerificationMethodForPassport,
  getTierForVerificationMethod,
  isAadhaarNationalityConditionAllowed,
  isVerificationMethodAllowed,
  NullifierType,
  parseAllowedVerificationMethod,
  serializeAllowedVerificationMethods,
  type AllowedVerificationMethod,
  type PassportViewModel,
  type Query,
} from "@zkpassport/utils"

export const AADHAAR_MIN_SDK_VERSION = "0.21.0"

/** The scheme a camera read on this device proves under */
export const attestedCaptureScheme = (): VerificationMethod =>
  Platform.OS === "android"
    ? VerificationMethod.ATTESTED_CAPTURE_ANDROID
    : VerificationMethod.ATTESTED_CAPTURE_IOS

/** How a policy that accepts nothing travels between the app's screens; "" would read as none given */
const NOTHING_ACCEPTED = "none"

/** A request's policy as a route parameter, so an empty one stays empty rather than the default */
export function policyToRouteParam(
  policy: readonly AllowedVerificationMethod[] | null | undefined,
): string | undefined {
  if (!policy) return undefined
  return policy.length === 0 ? NOTHING_ACCEPTED : serializeAllowedVerificationMethods(policy)
}

/**
 * The verification method policy of a request. Entries this build doesn't know are dropped
 * rather than failing the request: a newer SDK may name a method this app can't prove anyway.
 */
export function parseAllowedVerificationMethodsParam(
  param: string | string[] | null | undefined,
): AllowedVerificationMethod[] | null {
  // A repeated `ac` is read as its first, as URLSearchParams.get reads it for a QR code, so a
  // deep link and a QR code of the same request get the same policy
  const value = Array.isArray(param) ? param[0] : param
  if (!value) return null
  if (value === NOTHING_ACCEPTED) return []
  const entries: AllowedVerificationMethod[] = []
  for (const part of value.split(",")) {
    try {
      entries.push(parseAllowedVerificationMethod(part.trim()))
    } catch {
      console.log(`Unknown verification method policy entry ignored: ${part}`)
    }
  }
  return entries
}

/**
 * What the user said on the hosted page about the document they will add: the issuing country
 * (`dc`), the document type (`dd`), the issue year (`dy`) and whether it has the chip symbol
 * (`dh`). Absent when they weren't asked.
 */
export function parseDocumentTriageParams(params: { get(key: string): string | null }): {
  issuingCountry: string | null
  documentType: string | null
  issueYear: number | null
  hasChip: boolean | null
} {
  const country = params.get("dc")
  const year = params.get("dy")
  const chip = params.get("dh")
  return {
    issuingCountry: country && /^[A-Z]{3}$/.test(country) ? country : null,
    documentType: params.get("dd") || null,
    issueYear: year && /^\d{4}$/.test(year) ? Number(year) : null,
    hasChip: chip === "1" ? true : chip === "0" ? false : null,
  }
}

/** Whether a request asks for a salted nullifier, which only a chip ID's proofs can be given for */
export const isSaltedNullifier = (type: NullifierType | null | undefined) =>
  type === NullifierType.SALTED || type === NullifierType.SALTED_MOCK

/** Whether a request's policy accepts the way an ID was verified; no policy means signed IDs only */
export function isPassportAccepted(
  passport: PassportViewModel,
  allowedVerificationMethods: readonly AllowedVerificationMethod[] | null | undefined,
  query?: Query | null,
  request: {
    mode?: string | null
    uniqueIdentifierType?: NullifierType | null
    sdkVersion?: string | null
  } = {},
): boolean {
  if (passport.verificationMethod === VerificationMethod.UIDAI_AADHAAR) {
    if (!isAadhaarNationalityConditionAllowed(query?.nationality)) return false
    if (!request.sdkVersion || !isMeetingMinVersion(request.sdkVersion, AADHAAR_MIN_SDK_VERSION)) {
      return false
    }
  }
  // A driving licence, or a camera-read ID whose card doesn't prove it, has no nationality: its
  // MRZ leaves it empty, which an exclusion check would pass. A request that asks about
  // nationality can't be answered with one.
  else if (query?.nationality && !hasNationality(passport)) return false
  const scheme = getVerificationMethodForPassport(passport)
  // The salted nullifier's OPRF proofs are built on the chip's base proofs: a camera-read ID
  // would only fail after the device had made its proofs
  if (
    isSaltedNullifier(request.uniqueIdentifierType) &&
    getTierForVerificationMethod(scheme) === VerificationTier.DEVICE_ATTESTED
  ) {
    return false
  }
  return isVerificationMethodAllowed(
    scheme,
    allowedVerificationMethods ?? DEFAULT_ALLOWED_VERIFICATION_METHODS,
  )
}

export const isDrivingLicense = (passport: PassportViewModel) => !!passport.mrz?.startsWith("DL")

/**
 * Whether the ID proves a nationality: a chip ID always does; a camera-read one has none when its
 * MRZ leaves it empty (a licence, or a card that doesn't prove one), and an Aadhaar never does.
 * Germany writes "D<<".
 */
export const hasNationality = (passport: PassportViewModel) =>
  !isDrivingLicense(passport) &&
  passport.verificationMethod !== VerificationMethod.UIDAI_AADHAAR &&
  (!!passport.sod || (passport.nationality ?? "").replaceAll("<", "").trim().length > 0)

/** Why none of the user's IDs is accepted for a request, for the page that says so */
export type NotAcceptedReason =
  /** The policy, once narrowed to what this service may receive, accepts nothing the app makes */
  | "none"
  /** The request asks about nationality, which none of the accepted IDs shows */
  | "nationality"
  /** A salted nullifier needs a chip ID */
  | "salted"
  /** Only chip IDs are accepted, and the user has only camera-read ones */
  | "chipOnly"
  /** Only camera-read IDs are accepted, and the user has only chip ones */
  | "cameraOnly"
  /** Some other mix of schemes */
  | "scheme"

export function notAcceptedReason(
  passports: readonly PassportViewModel[],
  allowedVerificationMethods: readonly AllowedVerificationMethod[] | null | undefined,
  query?: Query | null,
): NotAcceptedReason {
  const policy = allowedVerificationMethods ?? DEFAULT_ALLOWED_VERIFICATION_METHODS
  if (policy.length === 0) return "none"
  const byScheme = passports.filter((passport) => isPassportAccepted(passport, policy))
  if (byScheme.length > 0) {
    // The way they were verified is accepted: the query, or else the salted nullifier, refuses them
    return byScheme.some((passport) => isPassportAccepted(passport, policy, query))
      ? "salted"
      : "nationality"
  }
  const tiers = new Set(
    expandAllowedVerificationMethods([...policy]).map((scheme) =>
      getTierForVerificationMethod(scheme),
    ),
  )
  if (!tiers.has(VerificationTier.DEVICE_ATTESTED)) return "chipOnly"
  if (!tiers.has(VerificationTier.GOVERNMENT_SIGNED)) return "cameraOnly"
  return "scheme"
}
