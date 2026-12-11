import * as Localization from "expo-localization"
import {
  BUNDLED_COVERAGE,
  countryCodeAlpha2ToAlpha3,
  VerificationMethod,
  VerificationTier,
  decideVerificationPaths,
  DEFAULT_ALLOWED_VERIFICATION_METHODS,
  listCountries,
  listDocumentTypes,
  loadCoverage,
  type AllowedVerificationMethod,
  type Coverage,
  type CoverageCountryOption,
  type CoverageDecision,
  type CoverageDocument,
  type CoverageDocumentType,
  type CoverageShape,
  type PrintedIdNationality,
} from "@zkpassport/utils"
import { CDN_URL } from "@/lib/constants"
import { attestedCaptureScheme } from "@/lib/verificationMethodPolicy"
import { isSchemeEnabled } from "@/lib/features"
import { TIME_ZONE_COUNTRIES } from "@/lib/timeZoneCountries"
import type { PendingRequest } from "@/context/QRScannerContext"
import { DocumentType } from "@/types/DocumentInfo"

export const COVERAGE_URL = `${CDN_URL}/coverage/latest.json`

/** Everything, for a user adding an ID with no request waiting */
export const ANY_CREDENTIAL: AllowedVerificationMethod[] = [
  VerificationTier.GOVERNMENT_SIGNED,
  VerificationTier.DEVICE_ATTESTED,
]

let coverage: Coverage = BUNDLED_COVERAGE
let refresh: Promise<Coverage> | null = null

/** The table as currently known: the bundled copy until the CDN's has loaded */
export function getCoverage(): Coverage {
  return coverage
}

/** Fetches the CDN's table once per app start; later calls return the same promise */
export function refreshCoverage(): Promise<Coverage> {
  refresh ??= loadCoverage({ url: COVERAGE_URL }).then((loaded) => {
    coverage = loaded.coverage
    console.log(`Document coverage: ${loaded.source} table of ${loaded.coverage.generatedAt}`)
    return coverage
  })
  return refresh
}

export function setCoverageForTests(table: Coverage) {
  coverage = table
}

/**
 * The documents the camera reads: those with an ICAO MRZ, which the circuits take as a DG1, and
 * North American licences, whose barcode is turned into one
 */
const CAMERA_READABLE: CoverageDocumentType[] = [
  "passport",
  "id_card",
  "residence_permit",
  "driving_license",
]

/** The schemes this app can prove for a document: the chip, and an MRZ document's camera read */
export function deviceSchemes(documentType: CoverageDocumentType): VerificationMethod[] {
  const schemes = CAMERA_READABLE.includes(documentType)
    ? [VerificationMethod.ICAO_CHIP, attestedCaptureScheme()]
    : [VerificationMethod.ICAO_CHIP]
  // Only what the feature flags enable: a camera read stays off until they say otherwise
  return schemes.filter(isSchemeEnabled)
}

/**
 * The policy to add an ID under: the waiting request's, or anything when none waits. A request
 * that names no policy asks for the default one (tier 1), as everywhere else in the app.
 */
export function policyForRequest(
  request: PendingRequest | null,
): AllowedVerificationMethod[] | null {
  if (!request) return null
  return request.params.allowedVerificationMethods ?? [...DEFAULT_ALLOWED_VERIFICATION_METHODS]
}

export interface DocumentChoice {
  country: string
  documentType: CoverageDocumentType
  issueYear?: number
  /** Whether the document carries the chip symbol, when the country has both kinds */
  hasChip?: boolean
}

/**
 * Which reads to attempt for the document the user described. `allowedVerificationMethods` null means
 * no request is waiting, so every read this device can do is allowed.
 */
export function decideForDocument(
  choice: DocumentChoice,
  allowedVerificationMethods: AllowedVerificationMethod[] | null | undefined,
): CoverageDecision {
  return decideVerificationPaths(coverage, {
    ...choice,
    allowedVerificationMethods:
      allowedVerificationMethods === null ? ANY_CREDENTIAL : allowedVerificationMethods,
    supportedSchemes: deviceSchemes(choice.documentType),
  })
}

/**
 * Whether the camera may read a national ID from its printed text, for a card without an MRZ:
 * the templates of the series the coverage decision considered that are read this way, and where
 * each one's nationality comes from; null when none of them is read that way
 */
export function printedIdReading(documents: readonly CoverageDocument[]): PrintedIdReading | null {
  const cards = documents.filter((d) => d.type === "id_card" && d.text && d.available !== false)
  if (cards.length === 0) return null
  // The scan accepts only these templates: a card Regula recognises as anything else isn't read
  // from its text. A series without a rule proves no nationality: its issuer is taken only for
  // series checked to be issued to citizens only, and per series, since a country's older cards
  // may have gone to residents too
  const nationalities: Record<number, PrintedIdNationality> = {}
  for (const card of cards) {
    if (card.regulaId !== undefined) nationalities[card.regulaId] = card.nationality ?? "none"
  }
  return { regulaIds: Object.keys(nationalities).map(Number), nationalities }
}

/** The templates a national ID may be read from by its printed text, and their nationality rule */
export interface PrintedIdReading {
  regulaIds: number[]
  nationalities: Record<number, PrintedIdNationality>
}

export function isAadhaarListed(): boolean {
  return listDocumentTypes(coverage, "IND").some((o) => o.type === "aadhaar" && o.available)
}

export const COVERAGE_DOCUMENT_TYPES: CoverageDocumentType[] = [
  "passport",
  "id_card",
  "residence_permit",
  "driving_license",
  "my_number_card",
  "aadhaar",
]

export function isCoverageDocumentType(value: unknown): value is CoverageDocumentType {
  return COVERAGE_DOCUMENT_TYPES.includes(value as CoverageDocumentType)
}

/** The table's name for one of the ICAO documents the app scans; none for "other" */
export function coverageTypeOf(idType: DocumentType): CoverageDocumentType | null {
  switch (idType) {
    case DocumentType.PASSPORT:
      return "passport"
    case DocumentType.ID_CARD:
      return "id_card"
    case DocumentType.RESIDENCE_PERMIT:
      return "residence_permit"
    case DocumentType.DRIVING_LICENSE:
      return "driving_license"
    default:
      return null
  }
}

/** The app's name for a document the table or the hosted page named */
export function documentTypeOf(type: string | null | undefined): DocumentType | null {
  switch (type) {
    case "passport":
      return DocumentType.PASSPORT
    case "id_card":
      return DocumentType.ID_CARD
    case "residence_permit":
      return DocumentType.RESIDENCE_PERMIT
    case "driving_license":
      return DocumentType.DRIVING_LICENSE
    default:
      return null
  }
}

const alpha3 = (alpha2: string | null | undefined) =>
  alpha2 ? (countryCodeAlpha2ToAlpha3(alpha2) ?? null) : null

/** The country of the phone's region setting, as an alpha-3 code */
export function deviceCountry(): string | null {
  try {
    return alpha3(Localization.getLocales()[0]?.regionCode)
  } catch {
    return null
  }
}

/** The country of the phone's time zone, as an alpha-3 code */
export function timeZoneCountry(): string | null {
  try {
    const zone = Localization.getCalendars()[0]?.timeZone
    return alpha3(zone ? TIME_ZONE_COUNTRIES[zone] : null)
  } catch {
    return null
  }
}

/**
 * The countries the user most likely holds an ID from, each once: the time zone's, the phone's
 * region setting, then the issuers of the IDs already in the app. Nothing leaves the phone.
 */
export function suggestedCountries(heldCountries: string[] = []): string[] {
  const candidates = [timeZoneCountry(), deviceCountry(), ...heldCountries]
  return [...new Set(candidates)].filter(
    (code): code is string => !!code && !!coverage.countries[code],
  )
}

export type CountryOption = CoverageCountryOption & { suggested?: boolean }

/** Every country in the table by name, the suggested ones first */
export function countryOptions(heldCountries: string[] = []): CountryOption[] {
  const options = listCountries(coverage)
  const suggested = suggestedCountries(heldCountries)
  const first = suggested.flatMap((code) =>
    options
      .filter((option) => option.code === code)
      .map((option) => ({ ...option, suggested: true })),
  )
  return [...first, ...options.filter((option) => !suggested.includes(option.code))]
}

export function countryName(code: string): string {
  return coverage.countries[code]?.name ?? code
}

export function shapeOf(documentType: CoverageDocumentType): CoverageShape {
  return coverage.shapes[coverage.documentTypes[documentType].shape]
}

export interface DocumentOption {
  idType: DocumentType
  /** The table's name for the document, e.g. "National ID" */
  name: string
  decision: CoverageDecision
}

/**
 * The documents of a country the app can read, with what the table decides for each, so the
 * picker only lists what can go ahead. Documents the app has no reader for are left out.
 */
export function documentOptions(
  country: string,
  allowedVerificationMethods: AllowedVerificationMethod[] | null | undefined,
): DocumentOption[] {
  return listDocumentTypes(coverage, country).flatMap((option) => {
    const idType = documentTypeOf(option.type)
    if (!idType) return []
    const decision = decideForDocument(
      { country, documentType: option.type },
      allowedVerificationMethods,
    )
    if (decision.outcome === "unsupported") return []
    return [{ idType, name: option.name, decision }]
  })
}
