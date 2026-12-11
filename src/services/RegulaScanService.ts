import { Platform } from "react-native"
import { Asset } from "expo-asset"
import * as FileSystem from "expo-file-system/legacy"
import { ensureRemoteFile, remoteFilePath, type RemoteFile } from "@/lib/remoteFile"
import {
  DrivingLicenseError,
  parseAamvaBarcode,
  type PrintedIdNationality,
} from "@zkpassport/utils"
import { printedIdExpiry, printedIdMrz } from "@/lib/printedId"
import { hasAcceptedCountries } from "@/lib/acceptedCountries"
import type { PrintedIdReading } from "@/lib/documentCoverage"
import { reportEvent } from "@/services/EventReportingService"
import {
  Authenticity,
  BarcodeStatus,
  BarcodeType,
  DocReaderFrame,
  CheckDiagnose,
  CheckResult,
  FrameShapeType,
  ImageQualityCheckType,
  OcclusionCheckParams,
  SecurityFeatureType,
  DocumentReader,
  DocReaderAction,
  FieldType,
  GraphicFieldType,
  LCID,
  InitConfig,
  ResultType,
  Scenario,
  ScannerConfig,
  type DocReaderException,
  type PrepareProgress,
  type Results,
  type TextField,
  ViewContentMode,
} from "@regulaforensics/document-reader"

/**
 * Camera-only passport reading through the Regula Document Reader SDK, for passports
 * without a chip. Everything runs on the device: the SDK only goes online once, to fetch
 * the document template database it needs.
 *
 * "FullAuthLight" is every document of every country with the authenticity checks a phone
 * can run (document liveness, image patterns, photo embedding). The smaller "Full" database
 * reads the same documents but carries no authenticity definitions, so with it every
 * physical check reports "not done". A database limited to chosen countries and checks is a
 * custom build from Regula.
 */
export const REGULA_DATABASE_ID = "FullAuthLight"

/** Where Regula publishes the database builds, one line per Core generation */
const REGULA_DATABASE_MANIFEST_URL = `https://software.regulaforensics.com/mobile_sdk_db/${REGULA_DATABASE_ID}/db.json`

/** The database generation the installed DocumentReaderCore 9.9 (fullauth) reads; bump it with the Core pod */
export const REGULA_CORE_VERSION = "6.1"

// Any database build this app ever downloaded; the current one also names the database
const ANY_DATABASE_FILE_PREFIX = "regula-db-"
const DATABASE_FILE_PREFIX = `${ANY_DATABASE_FILE_PREFIX}${REGULA_DATABASE_ID.toLowerCase()}-`

/**
 * Scenarios that read the whole data page, best first. FullAuth adds the authenticity checks
 * (document liveness, image patterns, MRZ and OCR print quality) and needs the fullauth Core
 * and a licence that covers them; FullProcess reads and cross-checks the data without them.
 * Which ones exist depends on the Core and on the licence, so the first one the SDK reports
 * as available is used.
 */
const PASSPORT_SCENARIOS: Scenario[] = [Scenario.FULL_AUTH, Scenario.FULL_PROCESS]

/** A printed detail the scan has to read and find equal to the MRZ, named when it couldn't */
export type UnreadField = "name" | "dateOfBirth" | "documentNumber"

/** Below this confidence, a printed value unlike the MRZ is a misreading, not a disagreement */
const MIN_PRINTED_CONFIDENCE = 95

/** The fields stored from the scan, each of which must pass the SDK's validity checks */
const STORED_FIELDS: FieldType[] = [
  FieldType.SURNAME,
  FieldType.GIVEN_NAMES,
  FieldType.DOCUMENT_NUMBER,
  FieldType.NATIONALITY_CODE,
  FieldType.ISSUING_STATE_CODE,
  FieldType.DATE_OF_BIRTH,
  FieldType.DATE_OF_EXPIRY,
  FieldType.SEX,
  FieldType.MRZ_STRINGS,
]

/**
 * The security elements a genuine document must pass on a phone camera, whatever its template
 * defines: the page is a physical print, not a screen or a photocopy. Every other element is
 * template-specific (holograms, OVI, image patterns) and only counts when it fails.
 */
const REQUIRED_SECURITY_ELEMENTS: SecurityFeatureType[] = [
  SecurityFeatureType.LIVENESS_ELECTRONIC_DEVICE,
  SecurityFeatureType.LIVENESS_BLACK_AND_WHITE_COPY_CHECK,
]

/**
 * The checks that need the document tilted under the flash. Each finishes on its own clock,
 * so a slow or short tilt leaves some of them timed out; one that passed is proof enough that
 * the printed features move with the light. The geometry check is not one of them: it still runs
 * and still refuses the page when it fails, but a flat colour print passes it too, so it can't be
 * the check that passed.
 */
const DYNAMIC_SECURITY_ELEMENTS: SecurityFeatureType[] = [
  SecurityFeatureType.HOLO_SIMPLE,
  SecurityFeatureType.HOLO_VERIFY_STATIC,
  SecurityFeatureType.HOLO_VERIFY_MULTI_STATIC,
  SecurityFeatureType.HOLO_VERIFY_DINAMIC,
  SecurityFeatureType.LIVENESS_OVI,
  SecurityFeatureType.LIVENESS_MLI,
  SecurityFeatureType.LIVENESS_DYNAPRINT,
]

/**
 * The checks only a template that knows the document's security features can run: its
 * holograms and the printed features that move with the light. The screen, photocopy,
 * geometry and patched-area checks run on any page, so on their own they say nothing about
 * whether this is the issuer's card. The image patterns are the other such check.
 */
const TEMPLATE_SECURITY_ELEMENTS: SecurityFeatureType[] = [
  SecurityFeatureType.HOLO_SIMPLE,
  SecurityFeatureType.HOLO_VERIFY_STATIC,
  SecurityFeatureType.HOLO_VERIFY_MULTI_STATIC,
  SecurityFeatureType.HOLO_VERIFY_DINAMIC,
  SecurityFeatureType.LIVENESS_OVI,
  SecurityFeatureType.LIVENESS_MLI,
  SecurityFeatureType.LIVENESS_DYNAPRINT,
]

/**
 * The part of the page an occlusion must cover before it fails the image quality check. The
 * tilt checks need the document held in the hand, and a fingertip on its edge is under two
 * percent of the page; a label pasted over a printed field is more, and the patched-area
 * check catches smaller ones
 */
const MAX_OCCLUSION_PART = 0.02

/** How long the tilt checks may take once they start, in seconds */
const LIVENESS_TIMEOUT_S = 25

/** Seconds into the tilt checks after which the label asks for a slower tilt */
const TILT_NUDGE_S = 10

/** Seconds past the tilt checks' own timeout before the scan is stopped for them */
const TILT_GRACE_S = 10

/** How long the SDK has to report once told to stop, before the scan settles without it */
const STOP_GRACE_MS = 3000

/** The perspective angle, in degrees, above which the image quality check fails */
const MAX_PERSPECTIVE_ANGLE = 15

/**
 * The image quality checks a frame must pass before the scanner accepts it. While one fails
 * the scanner keeps looking and shows what is wrong, so the user fixes it with the passport
 * still under the camera instead of reading a rejection afterwards. Glare is left out: a
 * reflection off the laminate in one corner would keep a genuine passport from ever passing.
 */
const EXPECTED_IMAGE_QUALITY: ImageQualityCheckType[] = [
  ImageQualityCheckType.IMAGE_RESOLUTION,
  ImageQualityCheckType.IMAGE_FOCUS,
  ImageQualityCheckType.PERSPECTIVE,
  ImageQualityCheckType.BOUNDS,
  ImageQualityCheckType.OCCLUSION,
]

/** How long the scanner may look for an acceptable frame before the scan is given up */
export const SCAN_TIMEOUT_MS = 90_000

/** Colours of the SDK's camera overlay, as 0xAARRGGBB */
const OVERLAY_STATUS_COLOR = 0xffffffff
const OVERLAY_STATUS_BACKGROUND = 0xcc142262
/** The app's background, behind the camera preview and in the mask around the frame */
const OVERLAY_BACKGROUND = 0xff142262

/** MRZ lengths the circuits read: TD3 (passport, 2 x 44) and TD1 (card, 3 x 30) */
const MRZ_LENGTHS = [2 * 44, 3 * 30]

/**
 * The fields a card's back must agree on with its front, MRZ against printed text: the date
 * of birth and at least one of the name fields. They tie the MRZ to the side with the portrait.
 */
const SIDE_BINDING_NAME_FIELDS: FieldType[] = [
  FieldType.SURNAME,
  FieldType.GIVEN_NAMES,
  FieldType.SURNAME_AND_GIVEN_NAMES,
]

/**
 * The printed details that must have been read and found equal to the MRZ, which tie the MRZ to
 * the printed page: a name, the date of birth and, on a passport's page, the document number (a
 * card's MRZ number is often not the one printed). Other printed values may come out unread; one
 * read with confidence that differs from the MRZ is still refused.
 */
const BINDING_FIELDS: { name: UnreadField; types: FieldType[]; passportOnly?: boolean }[] = [
  { name: "name", types: SIDE_BINDING_NAME_FIELDS },
  { name: "dateOfBirth", types: [FieldType.DATE_OF_BIRTH] },
  { name: "documentNumber", types: [FieldType.DOCUMENT_NUMBER], passportOnly: true },
]

/** A line of the guide over the camera preview: what to do, and how */
export interface GuideLine {
  title: string
  hint: string
}

/** What the camera screen says, in the app's language */
export interface ScanGuideTexts {
  /** One per side, in order: which step it is and what to do to have it read */
  sides: { step: string; find: GuideLine }[]
  /** While the tilt checks run, with the seconds they have left */
  tilt: (secondsLeft: number) => GuideLine
  /** The same once the tilt has run a while without finishing */
  tiltSlower: (secondsLeft: number) => GuideLine
  /** The tilt time is up and the SDK is finishing the checks */
  finishing: GuideLine
  /** Replacements for the SDK's own messages, keyed by its string names */
  sdkMessages?: Record<string, string>
}

type GuideImage =
  | "overlayCardFront"
  | "overlayCardBack"
  | "overlayPassportPage"
  | "flipCardFront"
  | "flipCardBack"
  | "tilt"
  | "blank"

/** Drawn by scripts/scan-guides.mjs */
const GUIDE_IMAGES: Record<GuideImage, number> = {
  overlayCardFront: require("@/assets/images/ScanGuide/overlay-card-front.png"),
  overlayCardBack: require("@/assets/images/ScanGuide/overlay-card-back.png"),
  overlayPassportPage: require("@/assets/images/ScanGuide/overlay-passport-page.png"),
  flipCardFront: require("@/assets/images/ScanGuide/flip-card-front.png"),
  flipCardBack: require("@/assets/images/ScanGuide/flip-card-back.png"),
  tilt: require("@/assets/images/ScanGuide/tilt.png"),
  blank: require("@/assets/images/ScanGuide/blank.png"),
}

/**
 * Where the guide's parts sit, as the SDK's vertical multipliers (0 the top of the screen, 1 its
 * middle, 2 its bottom). The overlay's cut-out spans about 0.77 to 1.20 on an iPhone: the labels
 * stack above it, the tilt icon and the SDK's own messages below it.
 */
const GUIDE_POSITION = { step: 0.56, title: 0.635, hint: 0.7, icon: 1.3, status: 1.45 }

/** The tilt icon's size on screen, in points */
const TILT_ICON_SIZE = 64

/** A guide image as the SDK takes it, base64; null when it can't be read, the scan goes on without */
async function loadGuideImage(name: GuideImage): Promise<string | null> {
  try {
    const asset = Asset.fromModule(GUIDE_IMAGES[name])
    await asset.downloadAsync()
    if (!asset.localUri) throw new Error(`Scan guide ${name} is missing from the app bundle`)
    return await FileSystem.readAsStringAsync(asset.localUri, {
      encoding: FileSystem.EncodingType.Base64,
    })
  } catch (error) {
    console.log("Regula scan: guide image not loaded:", error)
    return null
  }
}

/** The labels over the camera preview: the step in small capitals, the title, the hint under it */
function guideLayer(step: string, line: GuideLine, tiltIcon: string | null) {
  const label = (text: string, v: number, style: Record<string, unknown>) => ({
    label: { text, alignment: "center", position: { h: 1, v }, ...style },
  })
  return {
    objects: [
      label(step, GUIDE_POSITION.step, { fontColor: "#F6D38F", fontSize: 13, fontStyle: "bold" }),
      label(line.title, GUIDE_POSITION.title, {
        fontColor: "#FFFFFF",
        fontSize: 22,
        fontStyle: "bold",
      }),
      label(line.hint, GUIDE_POSITION.hint, { fontColor: "#C9D1F0", fontSize: 15 }),
      ...(tiltIcon
        ? [
            {
              image: {
                data: tiltIcon,
                contentMode: "center",
                size: { width: TILT_ICON_SIZE, height: TILT_ICON_SIZE },
                position: { h: 1, v: GUIDE_POSITION.icon },
              },
            },
          ]
        : []),
    ].filter((object) => !("label" in object) || object.label.text),
  }
}

/** The printed details a national ID's MRZ was built from, which its portrait side must bear */
export interface PrintedFields {
  number: string | null
  dateOfBirth: string | null
  dateOfExpiry?: string | null
}

/** Why a scanned document was refused */
export type ScanRejection =
  | "printed_unread"
  | "printed_unsupported"
  | "issuer_unsupported"
  | "barcode_missing"
  | "barcode_invalid"
  | "mrz_missing"
  | "mrz_format"
  | "sides_mismatch"
  | "document_type"
  | "mrz_invalid"
  | "text_invalid"
  | "not_found"
  | "text_unread"
  | "image_quality"
  | "occluded"
  | "expired"
  | "authenticity_failed"
  | "authenticity_timeout"
  | "authenticity_unavailable"
  | "authenticity_unchecked"
  | "document_not_live"
  | "device_integrity"
  | "verification_missing"
  | "no_clean_read"
  | "portrait_missing"

/** A part of the captured page an image quality check marked, in the page image's pixels */
export interface MarkedArea {
  kind: "glare" | "occlusion"
  left: number
  top: number
  right: number
  bottom: number
}

/** The page as the SDK captured it, with what its checks marked on it */
export interface ScanCapture {
  /** PNG, base64 */
  image: string
  areas: MarkedArea[]
}

export interface RegularPassportData {
  surname: string | null
  givenNames: string | null
  documentNumber: string | null
  nationalityCode: string | null
  issuingStateCode: string | null
  dateOfBirth: string | null
  dateOfExpiry: string | null
  sex: string | null
  /** The two MRZ lines read from the data page, separated by a newline */
  mrz: string | null
  /** A North American licence's AAMVA barcode, as text; only read for a licence */
  barcode: string | null
  /**
   * A national ID without an MRZ: the TD1 MRZ its printed text converts to, or why it couldn't
   * (`printedError`); only read for such a card when no MRZ was found
   */
  printedMrz?: string | null
  printedError?: string
  /** The number and date of birth the printed MRZ was built from, as read */
  printedFields?: PrintedFields
  /** The Regula template the card was recognised as */
  templateId?: number | null
  /** The printed photo as a base64 PNG */
  portrait: string | null
  /** Whether the recognised template carries a chip */
  chip: boolean
}

export type RegulaPrepareProgress =
  | { stage: "database"; progress: number; downloadedBytes: number; totalBytes: number }
  | { stage: "initializing" }

export type RegulaScanOutcome =
  | { status: "success"; data: RegularPassportData }
  | {
      status: "rejected"
      reasons: ScanRejection[]
      capture: ScanCapture | null
      /** With `text_unread`: the stored fields whose printed value came out blank */
      unread?: UnreadField[]
    }
  | { status: "cancelled" }
  | { status: "error"; message: string }

const describeError = (error: DocReaderException | null, fallback: string) =>
  error ? `${error.message} (code ${error.code})` : fallback

type ManifestEntry = {
  id: string
  url: string
  compatibleCoreVersion: string
  version: string
  size: number
}

/** The newest database build for the installed Core, as published in Regula's manifest */
async function latestDatabaseFile(): Promise<RemoteFile> {
  const response = await fetch(REGULA_DATABASE_MANIFEST_URL)
  if (!response.ok) {
    throw new Error(`Database manifest returned HTTP ${response.status}`)
  }
  const { versions } = (await response.json()) as { versions: ManifestEntry[] }
  const entry = versions.filter((v) => v.compatibleCoreVersion === REGULA_CORE_VERSION).pop()
  if (!entry) {
    throw new Error(`No Regula database published for Core ${REGULA_CORE_VERSION}`)
  }
  return {
    url: entry.url,
    fileName: `${DATABASE_FILE_PREFIX}${entry.version}.dat`,
    bytes: entry.size,
  }
}

/** Database builds already on disk, newest first; ".part" files are downloads in progress */
async function databasesOnDisk(): Promise<string[]> {
  const dir = FileSystem.cacheDirectory
  if (!dir) return []
  const names = await FileSystem.readDirectoryAsync(dir)
  return names
    .filter((name) => name.startsWith(DATABASE_FILE_PREFIX) && name.endsWith(".dat"))
    .sort()
    .reverse()
}

async function removeOtherDatabases(keep: string): Promise<void> {
  const dir = FileSystem.cacheDirectory
  if (!dir) return
  const names = await FileSystem.readDirectoryAsync(dir)
  await Promise.all(
    names
      .filter((name) => name.startsWith(ANY_DATABASE_FILE_PREFIX) && !name.startsWith(keep))
      .map((name) => FileSystem.deleteAsync(dir + name, { idempotent: true })),
  )
}

async function loadLicense(): Promise<string> {
  const asset = Asset.fromModule(require("@/assets/regula/regula.license"))
  await asset.downloadAsync()
  if (!asset.localUri) {
    throw new Error("Regula licence is missing from the app bundle")
  }
  return FileSystem.readAsStringAsync(asset.localUri, {
    encoding: FileSystem.EncodingType.Base64,
  })
}

async function extractPassportData(
  results: Results,
  license: boolean,
  /**
   * A national ID that may have no MRZ, and where its nationality comes from, by the template the
   * card is recognised as
   */
  printed: Record<number, PrintedIdNationality> | null = null,
): Promise<RegularPassportData> {
  const text = (field: FieldType) => results.textFieldValueByType(field)
  const [
    surname,
    givenNames,
    documentNumber,
    nationalityCode,
    issuingStateCode,
    dateOfBirth,
    dateOfExpiry,
    sex,
    mrz,
    portrait,
  ] = await Promise.all([
    text(FieldType.SURNAME),
    text(FieldType.GIVEN_NAMES),
    text(FieldType.DOCUMENT_NUMBER),
    text(FieldType.NATIONALITY_CODE),
    text(FieldType.ISSUING_STATE_CODE),
    text(FieldType.DATE_OF_BIRTH),
    text(FieldType.DATE_OF_EXPIRY),
    text(FieldType.SEX),
    text(FieldType.MRZ_STRINGS),
    // The same portrait whose page the security checks were judged on, when the SDK gave it
    portraitField(results)?.value || results.graphicFieldImageByType(GraphicFieldType.PORTRAIT),
  ])
  const data: RegularPassportData = {
    surname,
    givenNames,
    documentNumber,
    nationalityCode,
    issuingStateCode,
    dateOfBirth,
    dateOfExpiry,
    sex,
    mrz,
    barcode: license ? aamvaBarcode(results) : null,
    portrait,
    chip: results.chipPage > 0,
  }
  if (printed !== null && !mrz) {
    data.templateId = results.documentType?.[0]?.id ?? null
    // A template not listed is refused by the verdict; it proves nothing meanwhile
    const nationality = (data.templateId !== null && printed[data.templateId]) || "none"
    const read = await printedIdFromResults(results, data, nationality)
    if ("mrz" in read) data.printedMrz = read.mrz
    else {
      data.printedMrz = null
      data.printedError = read.error
      console.log("Regula: the ID's printed text can't be used:", read.error)
    }
  }
  return data
}

/** A national ID's MRZ from its printed text: the Latin version of each name field */
async function printedIdFromResults(
  results: Results,
  data: RegularPassportData,
  nationality: PrintedIdNationality,
) {
  const latin = async (field: FieldType) =>
    (await results.textFieldValueByTypeLcid(field, LCID.LATIN)) ??
    (await results.textFieldValueByType(field))
  const [surname, givenNames, surnameAndGivenNames, cardNumber, personalNumber] = await Promise.all(
    [
      latin(FieldType.SURNAME),
      latin(FieldType.GIVEN_NAMES),
      latin(FieldType.SURNAME_AND_GIVEN_NAMES),
      results.textFieldValueByType(FieldType.IDENTITY_CARD_NUMBER),
      results.textFieldValueByType(FieldType.PERSONAL_NUMBER),
    ],
  )
  // The number is the first of these fields the card's template has, never a later one because
  // that one came out unread: each would give the card its own nullifier. An unread number asks
  // for another scan.
  const present = new Set((results.textResult?.fields ?? []).map((field) => field.fieldType))
  const number = present.has(FieldType.DOCUMENT_NUMBER)
    ? data.documentNumber
    : present.has(FieldType.IDENTITY_CARD_NUMBER)
      ? cardNumber
      : personalNumber
  data.printedFields = { number, dateOfBirth: data.dateOfBirth, dateOfExpiry: data.dateOfExpiry }
  return printedIdMrz(
    {
      issuingStateCode: data.issuingStateCode,
      nationalityCode: data.nationalityCode,
      documentNumber: number,
      surname,
      givenNames,
      surnameAndGivenNames,
      dateOfBirth: data.dateOfBirth,
      dateOfExpiry: data.dateOfExpiry,
      sex: data.sex,
    },
    nationality,
  )
}

/** The PDF417 barcode the SDK decoded, as text; its data comes base64-encoded */
function aamvaBarcode(results: Results): string | null {
  const field = results.barcodeResult?.fields.find(
    (barcode) =>
      barcode.barcodeType === BarcodeType.PDF417 &&
      barcode.status === BarcodeStatus.NO_ERR &&
      !!barcode.data,
  )
  return field?.data ? Buffer.from(field.data, "base64").toString("latin1") : null
}

/** Why a licence's barcode can't be used, if it can't */
function barcodeRejection(barcode: string | null): ScanRejection | null {
  if (!barcode) return "barcode_missing"
  try {
    const license = parseAamvaBarcode(barcode)
    return isoDateExpired(license.dateOfExpiry) ? "expired" : null
  } catch (error) {
    if (error instanceof DrivingLicenseError) {
      console.log("Regula: licence barcode refused:", error.message)
      return "barcode_invalid"
    }
    throw error
  }
}

const normalizedText = (value: string | null | undefined) =>
  (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "")

/**
 * The number, date of birth and a name the printed MRZ was built from were read off the side
 * with the portrait, each with high confidence
 */
function printedOnPortraitPage(results: Results, fields: PrintedFields | undefined): boolean {
  if (!fields) return false
  const portraitPage = portraitField(results)?.pageIndex ?? 0
  const textFields = results.textResult?.fields ?? []
  const readOnPortraitPage = (types: FieldType[], expected?: string | null) =>
    textFields.some(
      (field) =>
        types.includes(field.fieldType) &&
        (field.values ?? []).some(
          (value) =>
            value.sourceType === ResultType.VISUAL_OCR_EXTENDED &&
            value.pageIndex === portraitPage &&
            value.probability >= MIN_PRINTED_CONFIDENCE &&
            (expected === undefined ||
              (!!normalizedText(expected) &&
                normalizedText(value.value) === normalizedText(expected))),
        ),
    )
  // The expiry, where the side with the portrait prints it and it was read surely there, is the
  // one used: else another card's back could lend a later date (and a second nullifier). A card
  // that prints it only on its back, or whose front date went unread, keeps the back's.
  const expiryOnPortraitPage = textFields
    .filter((field) => field.fieldType === FieldType.DATE_OF_EXPIRY)
    .flatMap((field) => field.values ?? [])
    .filter(
      (value) =>
        value.sourceType === ResultType.VISUAL_OCR_EXTENDED &&
        value.pageIndex === portraitPage &&
        value.probability >= MIN_PRINTED_CONFIDENCE &&
        !!value.value?.trim() &&
        !value.value.includes("?"),
    )
  const sameDate = (a: string | null | undefined, b: string | null | undefined) =>
    (a ?? "").trim() === (b ?? "").trim() ||
    (!!normalizedText(a) && normalizedText(a) === normalizedText(b))
  if (
    expiryOnPortraitPage.length > 0 &&
    !expiryOnPortraitPage.some((value) => sameDate(value.value, fields.dateOfExpiry))
  ) {
    return false
  }
  return (
    readOnPortraitPage(
      [FieldType.DOCUMENT_NUMBER, FieldType.IDENTITY_CARD_NUMBER, FieldType.PERSONAL_NUMBER],
      fields.number,
    ) &&
    readOnPortraitPage([FieldType.DATE_OF_BIRTH], fields.dateOfBirth) &&
    readOnPortraitPage([
      FieldType.SURNAME,
      FieldType.GIVEN_NAMES,
      FieldType.SURNAME_AND_GIVEN_NAMES,
    ])
  )
}

/** A YYMMDD date as YYYY-MM-DD: an expiry, so a two-digit year is in this century */
const yymmddToIso = (date: string) =>
  `20${date.slice(0, 2)}-${date.slice(2, 4)}-${date.slice(4, 6)}`

function isoDateExpired(isoDate: string, now = new Date()): boolean {
  const [year, month, day] = isoDate.split("-").map(Number)
  return (
    Date.UTC(year, month - 1, day) <
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  )
}

type RawImageQualityCheck = {
  type: number
  result: number
  areas?: { List?: { left: number; top: number; right: number; bottom: number }[] }
}

/**
 * The areas the glare and occlusion checks marked. The SDK's result classes drop them, so
 * they come from the raw result, where they are in the coordinates of the page image.
 */
export function markedAreas(rawResult: string, pageIndex = 0): MarkedArea[] {
  try {
    const raw = JSON.parse(rawResult) as {
      ContainerList?: {
        List?: {
          result_type: number
          page_idx?: number
          ImageQualityCheckList?: { List?: RawImageQualityCheck[] }
        }[]
      }
    }
    const kinds: Partial<Record<number, MarkedArea["kind"]>> = {
      [ImageQualityCheckType.IMAGE_GLARES]: "glare",
      [ImageQualityCheckType.OCCLUSION]: "occlusion",
    }
    return (raw.ContainerList?.List ?? [])
      .filter((container) => (container.page_idx ?? 0) === pageIndex)
      .flatMap((container) => container.ImageQualityCheckList?.List ?? [])
      .flatMap((check) => {
        const kind = kinds[check.type]
        if (!kind || check.result !== CheckResult.ERROR) return []
        return (check.areas?.List ?? []).map((area) => ({ kind, ...area }))
      })
  } catch {
    return []
  }
}

/**
 * The portrait the face is matched against: the first one the SDK read. Its page is the one the
 * screen and photocopy checks must pass on, so both come from this one field.
 */
function portraitField(results: Results) {
  return results.graphicResult?.fields.find(
    (field) => field.fieldType === GraphicFieldType.PORTRAIT,
  )
}

/** The page the portrait was read from: the one the face is matched against */
function portraitPage(results: Results): number {
  return portraitField(results)?.pageIndex ?? 0
}

/**
 * The page to show with a rejection: the first one an image quality or security check failed
 * on, so a covered back is shown rather than a clean front, else the portrait's page
 */
function pageToShow(results: Results): number {
  const failed = [
    ...(results.imageQuality ?? [])
      .filter((group) => group.result === CheckResult.ERROR)
      .map((group) => group.pageIndex),
    ...(results.authenticityResult?.checks ?? [])
      .filter((check) =>
        check.elements.some(
          (element) =>
            element.status === CheckResult.ERROR &&
            element.elementDiagnose !== CheckDiagnose.FINISHED_BY_TIMEOUT,
        ),
      )
      .map((check) => check.pageIndex),
  ]
  return failed.length > 0 ? Math.min(...failed) : portraitPage(results)
}

/** The captured page with its marked areas, or null when the SDK kept no page image */
async function captureFromResults(results: Results): Promise<ScanCapture | null> {
  const page = pageToShow(results)
  const image = await results
    .graphicFieldImageByTypeSourcePageIndex(
      GraphicFieldType.DOCUMENT_IMAGE,
      ResultType.RAW_IMAGE,
      page,
    )
    .catch(() => null)
  if (image) return { image, areas: markedAreas(results.rawResult, page) }
  const any = await results
    .graphicFieldImageByType(GraphicFieldType.DOCUMENT_IMAGE)
    .catch(() => null)
  return any ? { image: any, areas: [] } : null
}

/**
 * The SDK's verdicts on a scan. The MRZ must have been read and pass its check digits, every
 * stored field must be valid and agree with the other zones, the document type must be known,
 * and with the FullAuth scenario the physical security checks must pass. Without FullAuth the
 * physical checks never ran, which only a development build may accept.
 */
export function verifyScanResults(
  results: Results,
  scenario: Scenario,
  requireAuthenticity: boolean,
  mrz: string | null,
  twoSided = false,
  /** A licence: its data comes from the barcode on its back, there is no MRZ */
  barcode?: string | null,
  /**
   * A national ID read from its printed text, when it has no MRZ: the MRZ that text converts to,
   * the template the card was recognised as and those the coverage table reads this way, and the
   * number and date of birth the MRZ was built from
   */
  printed?: {
    mrz: string | null
    templateId: number | null
    regulaIds: number[]
    fields?: PrintedFields
  },
): ScanRejection[] {
  const reasons: ScanRejection[] = []
  const optical = results.status?.detailsOptical
  if (!optical) {
    return ["verification_missing"]
  }
  const license = barcode !== undefined
  // Nothing recognised: whatever the checks say is about something other than the document
  if (!mrz && !barcode && optical.docType === CheckResult.ERROR) return ["not_found"]
  if (license) {
    const rejection = barcodeRejection(barcode)
    if (rejection) reasons.push(rejection)
  } else if (!mrz && printed) {
    // A national ID without an MRZ: only the national ID templates the coverage table reads this
    // way (not any card Regula knows, nor one whose MRZ went unread); its printed fields must all
    // be there, read surely on the side with the portrait, so another card's back can't lend its
    // details to this face and an unsure read can't give the card a second nullifier; and its
    // date must be current
    if (printed.templateId === null || !printed.regulaIds.includes(printed.templateId)) {
      reasons.push("printed_unsupported")
    } else if (!printed.mrz || !printedOnPortraitPage(results, printed.fields)) {
      reasons.push("printed_unread")
    } else if (isoDateExpired(yymmddToIso(printedIdExpiry(printed.mrz)))) reasons.push("expired")
  } else {
    if (!mrz) reasons.push("mrz_missing")
    else if (!MRZ_LENGTHS.includes(mrz.replaceAll(/\s/g, "").length)) reasons.push("mrz_format")
    // A visa's MRZ is as long as a passport's, but there is no visa to prove
    else if (mrz.trim().startsWith("V")) reasons.push("mrz_format")
    if (optical.mrz !== CheckResult.OK) reasons.push("mrz_invalid")
  }
  // Only a country the app lists, or a body whose laissez-passer is accepted, may issue a
  // camera-read ID, and its nationality must be one too: an MRZ coded for an issuer nobody
  // recognises would otherwise pass a nationality exclusion
  const read = license ? null : (mrz ?? printed?.mrz ?? null)
  if (read && !reasons.includes("mrz_format") && !hasAcceptedCountries(read)) {
    reasons.push("issuer_unsupported")
  }
  if (optical.docType === CheckResult.ERROR) reasons.push("document_type")
  // A printed value that came out blank or garbled is a read to retry, not zones that disagree
  const failing = (results.textResult?.fields ?? []).filter(
    (field) =>
      field.status === CheckResult.ERROR ||
      field.validityStatus === CheckResult.ERROR ||
      field.comparisonStatus === CheckResult.ERROR,
  )
  const disagreeing = failing.filter((field) => !printedValueUnread(field))
  const stored = (field: TextField) => STORED_FIELDS.includes(field.fieldType)
  // The overall text check failing for anything but a misread printed value is a disagreement
  const textFailed =
    optical.text === CheckResult.ERROR && (disagreeing.length > 0 || failing.length === 0)
  if (disagreeing.some(stored) || textFailed) reasons.push("text_invalid")
  // A card's name and date of birth are what binds its sides, and that check names itself
  else if (!twoSided && unconfirmedFields(results).length > 0) reasons.push("text_unread")
  if (twoSided && (mrz || barcode) && !sidesAgree(results)) reasons.push("sides_mismatch")
  // The face is matched against the portrait, so a scan without one can't be used
  if (!portraitField(results)) reasons.push("portrait_missing")
  if (optical.imageQA === CheckResult.ERROR) reasons.push("image_quality")
  if (occluded(results)) reasons.push("occluded")
  // From the MRZ, whose date the check digit covers; the SDK's verdict also weighs the printed
  // date, and a misread one made a valid passport expired
  if (mrz) {
    // The SDK's verdict only where the MRZ's own date can't be read: it isn't let through unchecked
    const expired = mrzExpired(mrz)
    if (expired ?? optical.expiry === CheckResult.ERROR) reasons.push("expired")
  }
  if (results.status?.captureProcessIntegrity === CheckResult.ERROR) {
    reasons.push("device_integrity")
  }
  if (scenario === Scenario.FULL_AUTH) {
    const verdict = securityVerdict(results, twoSided)
    if (verdict !== "passed") reasons.push(verdict)
  } else if (requireAuthenticity) {
    reasons.push("authenticity_unavailable")
  } else {
    console.warn("Regula: no authenticity checks ran, the document is accepted unverified")
  }
  return reasons
}

/**
 * The field failed only because its printed value was misread: blank, garbled, or read with
 * low confidence, while every other source (the MRZ) is valid.
 */
function printedValueUnread(field: TextField): boolean {
  // Every printed value, on either side: one read surely that disagrees is a disagreement, even
  // when another side's value of the field came out unread
  const printed = (field.values ?? []).filter(
    (value) => value.sourceType === ResultType.VISUAL_OCR_EXTENDED,
  )
  if (printed.length === 0) return false
  const misread = printed.every((read) => {
    const value = read.value?.trim() ?? ""
    return !value || value.includes("?") || read.probability < MIN_PRINTED_CONFIDENCE
  })
  if (!misread) return false
  return (field.validityList ?? []).every(
    (validity) =>
      validity.sourceType === ResultType.VISUAL_OCR_EXTENDED ||
      validity.status !== CheckResult.ERROR,
  )
}

/** The binding details no printed value confirmed, for the rejection page to name */
export function unconfirmedFields(results: Results, twoSided = false): UnreadField[] {
  const fields = results.textResult?.fields ?? []
  return BINDING_FIELDS.filter(
    (binding) =>
      !(binding.passportOnly && twoSided) &&
      !fields.some(
        (field) =>
          binding.types.includes(field.fieldType) && field.comparisonStatus === CheckResult.OK,
      ),
  ).map((binding) => binding.name)
}

/**
 * The MRZ's date of expiry is past: TD3's second line at 21, TD1's at 8, as YYMMDD; null when it
 * can't be read there. The lines are told apart by their length when nothing separates them.
 */
export function mrzExpired(mrz: string, now = new Date()): boolean | null {
  const compact = mrz.replaceAll(/\s/g, "")
  const date =
    compact.length === 88
      ? compact.slice(44 + 21, 44 + 27)
      : compact.length === 90
        ? compact.slice(30 + 8, 30 + 14)
        : null
  if (!date || !/^\d{6}$/.test(date)) return null
  const yy = Number(date.slice(0, 2))
  const expiry = Date.UTC(
    yy < 70 ? 2000 + yy : 1900 + yy,
    Number(date.slice(2, 4)) - 1,
    Number(date.slice(4, 6)),
  )
  return expiry < Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
}

/**
 * A card's MRZ or a licence's barcode, on the back, agrees with the printed front: the SDK
 * compared the date of birth
 * and a name field across the two zones and found them equal. Without it the back could come
 * from another card than the front whose portrait the face is matched against.
 */
function sidesAgree(results: Results): boolean {
  const fields = results.textResult?.fields ?? []
  const compared = (types: FieldType[]) =>
    fields.some(
      (field) => types.includes(field.fieldType) && field.comparisonStatus === CheckResult.OK,
    )
  return compared([FieldType.DATE_OF_BIRTH]) && compared(SIDE_BINDING_NAME_FIELDS)
}

/**
 * Something covered part of the page: a finger, or a label pasted over the printed data. The
 * glare check is left to the group's verdict: a reflection off the laminate in one corner is
 * the normal case for a genuine passport
 */
function occluded(results: Results): boolean {
  return (results.imageQuality ?? [])
    .flatMap((group) => group.imageQualityList)
    .some(
      (check) =>
        check.type === ImageQualityCheckType.OCCLUSION && check.result === CheckResult.ERROR,
    )
}

const CHECK_NAMES = ["ERROR", "OK", "NOT_DONE"]
const checkName = (value: CheckResult | undefined) =>
  value === undefined ? "undefined" : (CHECK_NAMES[value] ?? String(value))

/** Every verdict behind a rejection, for tuning which checks a phone camera can satisfy */
function logVerdicts(results: Results) {
  const optical = results.status?.detailsOptical
  if (optical) {
    const summary = (["docType", "mrz", "text", "imageQA", "expiry", "security"] as const)
      .map((key) => `${key}=${checkName(optical[key])}`)
      .join(" ")
    console.log(`Regula optical: ${summary}`)
  }
  for (const group of results.imageQuality ?? []) {
    const checks = group.imageQualityList
      .map((check) => `${check.type}=${checkName(check.result)}`)
      .join(", ")
    console.log(
      `Regula image quality page ${group.pageIndex}: ${checkName(group.result)} [${checks}]`,
    )
  }
  for (const field of results.textResult?.fields ?? []) {
    if (
      field.status === CheckResult.ERROR ||
      field.validityStatus === CheckResult.ERROR ||
      field.comparisonStatus === CheckResult.ERROR
    ) {
      console.log(
        `Regula field ${field.fieldName} (${field.fieldType}): status=${checkName(field.status)} validity=${checkName(field.validityStatus)} comparison=${checkName(field.comparisonStatus)}`,
      )
    }
  }
  for (const check of results.authenticityResult?.checks ?? []) {
    const elements = check.elements
      .map(
        (element) =>
          `${element.elementTypeName}=${checkName(element.status)}${element.elementDiagnoseName ? ` (${element.elementDiagnoseName})` : ""}`,
      )
      .join(", ")
    console.log(
      `Regula authenticity ${check.typeName} page ${check.pageIndex}: ${checkName(check.status)} [${elements}]`,
    )
  }
}

/**
 * The security elements' verdict, read element by element rather than from the SDK's overall
 * status, which counts a tilt check that ran out of time as a failure. No element may have
 * failed outright on any page. The screen and photocopy checks must have passed on the page
 * with the portrait, the one the face is matched against: on a card's back the SDK does not
 * always run them, and the back is tied to the front by the MRZ comparison instead. Where the
 * template defines tilt checks at least one of them, on either side, must have passed;
 * otherwise a tilt that merely ran out of time asks for another go, and anything else fails.
 * A card must also have passed a check specific to its template, an image pattern or one of
 * its printed security features: Regula's templates for some cards define none, and a card
 * that only passed the checks any page gets is not taken.
 */
function securityVerdict(
  results: Results,
  twoSided = false,
):
  | "passed"
  | "authenticity_failed"
  | "authenticity_timeout"
  | "authenticity_unchecked"
  | "document_not_live"
  | "device_integrity" {
  const checks = results.authenticityResult?.checks ?? []
  const elements = checks.flatMap((check) => check.elements)
  const timedOut = (element: (typeof elements)[number]) =>
    element.elementDiagnose === CheckDiagnose.FINISHED_BY_TIMEOUT
  const failed = elements.filter(
    (element) => element.status === CheckResult.ERROR && !timedOut(element),
  )
  const diagnosed = (diagnose: CheckDiagnose) =>
    failed.length > 0 && failed.every((element) => element.elementDiagnose === diagnose)
  if (
    failed.some(
      (element) => element.elementDiagnose === CheckDiagnose.DOC_LIVENESS_VIRTUAL_CAMERA_DETECTED,
    )
  ) {
    return "device_integrity"
  }
  // The neural-network check alone saw a re-captured page: flickering lights band the picture,
  // which looks the same, so the user is asked to change the light rather than told it's fake
  if (diagnosed(CheckDiagnose.DOC_LIVENESS_DOCUMENT_NOT_LIVE)) return "document_not_live"
  if (failed.length > 0) return "authenticity_failed"
  const page = portraitPage(results)
  const onPortraitPage = checks
    .filter((check) => check.pageIndex === page)
    .flatMap((check) => check.elements)
  const passed = (type: SecurityFeatureType) =>
    onPortraitPage.some(
      (element) => element.elementType === type && element.status === CheckResult.OK,
    )
  if (!REQUIRED_SECURITY_ELEMENTS.every(passed)) return "authenticity_failed"
  // A card's other side holds the MRZ or barcode the nullifier comes from: where the SDK ran the
  // screen and photocopy checks on it, they must have passed, not merely not failed, else the
  // user is asked for another go. A side they never ran on is still taken (see above).
  const unfinishedOnOtherSide = checks
    .filter((check) => check.pageIndex !== page)
    .flatMap((check) => check.elements)
    .some(
      (element) =>
        REQUIRED_SECURITY_ELEMENTS.includes(element.elementType) &&
        element.status !== CheckResult.OK,
    )
  if (unfinishedOnOtherSide) return "authenticity_timeout"
  const dynamic = elements.filter((element) =>
    DYNAMIC_SECURITY_ELEMENTS.includes(element.elementType),
  )
  if (dynamic.length > 0 && !dynamic.some((element) => element.status === CheckResult.OK)) {
    return dynamic.some(timedOut) ? "authenticity_timeout" : "authenticity_failed"
  }
  if (!twoSided) return "passed"
  const patternPassed = checks.some(
    (check) => check.type === Authenticity.IMAGE_PATTERN && check.status === CheckResult.OK,
  )
  const specific = elements.filter((element) =>
    TEMPLATE_SECURITY_ELEMENTS.includes(element.elementType),
  )
  if (patternPassed || specific.some((element) => element.status === CheckResult.OK)) {
    return "passed"
  }
  return specific.some(timedOut) ? "authenticity_timeout" : "authenticity_unchecked"
}

class RegulaScanService {
  private static instance: RegulaScanService | null = null
  private preparing: Promise<void> | null = null
  private readonly prepareListeners = new Set<(progress: RegulaPrepareProgress) => void>()
  private lastPrepareProgress: RegulaPrepareProgress | null = null
  private scenario: Scenario | null = null
  /** Stops the scan in flight and settles it, whether or not the SDK reports */
  private stopActiveScan: (() => void) | null = null

  static getInstance(): RegulaScanService {
    if (!RegulaScanService.instance) {
      RegulaScanService.instance = new RegulaScanService()
    }
    return RegulaScanService.instance
  }

  private get reader() {
    return DocumentReader.instance
  }

  /**
   * Downloads the document database if the device doesn't have it yet, then loads the
   * SDK with the licence. Safe to call repeatedly: concurrent callers share one run, each
   * hearing its progress from where it stands, and an already-initialised reader returns at once.
   */
  async prepare(onProgress?: (progress: RegulaPrepareProgress) => void): Promise<void> {
    if (await this.reader.isReady()) {
      if (this.scenario) {
        return
      }
      // The native SDK outlives a JS reload, but the scenario list is only read at init
      this.reader.stopScanner()
      this.reader.deinitializeReader()
    }
    if (!this.preparing) {
      this.lastPrepareProgress = null
      this.preparing = this.doPrepare((progress) => {
        this.lastPrepareProgress = progress
        this.prepareListeners.forEach((listener) => listener(progress))
      }).finally(() => {
        this.preparing = null
      })
    }
    if (!onProgress) return this.preparing
    this.prepareListeners.add(onProgress)
    if (this.lastPrepareProgress) onProgress(this.lastPrepareProgress)
    try {
      return await this.preparing
    } finally {
      this.prepareListeners.delete(onProgress)
    }
  }

  private async doPrepare(onProgress: (progress: RegulaPrepareProgress) => void) {
    const startedAt = Date.now()
    const step = (name: string) =>
      console.log(`Regula prepare: ${name} (${Date.now() - startedAt} ms)`)
    step("loading licence")
    const config = new InitConfig(await loadLicense())
    step("licence loaded")
    // The licence ships with the app, so there is nothing to fetch online at start-up
    config.licenseUpdate = false

    if (Platform.OS === "ios") {
      // The SDK fetches the database through a background URLSession, which iOS runs at low
      // priority (minutes for 80 MB). The app's own downloader is a foreground transfer.
      config.databasePath = await this.downloadDatabase(onProgress)
    } else {
      await this.prepareDatabaseWithSdk(onProgress)
    }

    step(`database ready at ${config.databasePath ?? "(SDK managed)"}`)
    onProgress?.({ stage: "initializing" })
    await this.initialize(config, step)
    // The SDK keeps the database it imported first and ignores another file under another
    // name, so a switch of database or build means dropping its copy and starting again
    const loaded = this.reader.version?.database
    step(`database loaded: ${loaded?.databaseID ?? "unknown"} ${loaded?.version ?? ""}`)
    const downloaded = config.databasePath?.match(/-(\d+)\.dat$/)?.[1]
    if (
      loaded?.databaseID &&
      (loaded.databaseID !== REGULA_DATABASE_ID || (downloaded && loaded.version !== downloaded))
    ) {
      step(`replacing the SDK's ${loaded.databaseID} ${loaded.version} database`)
      await this.reader.removeDatabase()
      this.reader.deinitializeReader()
      if (Platform.OS !== "ios") await this.prepareDatabaseWithSdk(onProgress)
      await this.initialize(config, step)
      step(`database loaded: ${this.reader.version?.database?.databaseID ?? "unknown"}`)
    }

    const available = this.reader.availableScenarios.map((scenario) => scenario.name)
    console.log("Regula scenarios available:", available.join(", "))
    this.scenario = PASSPORT_SCENARIOS.find((scenario) => available.includes(scenario)) ?? null
    if (!this.scenario) {
      throw new Error(
        `The licence and Core offer no passport reading scenario (available: ${available.join(", ") || "none"})`,
      )
    }
    step("configuring processing")
    this.configureProcessing(this.scenario)
    step("prepared")
  }

  /**
   * Every field must be read and checked; with FullAuth, every check a phone camera can do.
   * Extended MRZ and OCR, the UV and IR checks and portrait comparison (which needs Regula's
   * Face SDK) are not available on mobile and stay off, so they can't drag the status down.
   */
  private configureProcessing(scenario: Scenario) {
    const params = this.reader.processParams
    params.checkRequiredTextFields = true
    params.multipageProcessing = false
    // A covered part of the page (a finger, or a label pasted over the printed data) fails the
    // image quality check, which only counts against the document in strict mode. The default
    // size an occlusion must exceed lets a label the size of a character or two through
    params.strictImageQuality = true
    params.imageQA.occlusionCheck = true
    params.imageQA.occlusionCheckParams = new OcclusionCheckParams({
      maxOcclusionPart: MAX_OCCLUSION_PART,
    })
    // Strict mode also makes the perspective check count, and its default refuses a page held
    // at 7 degrees; the physical checks read a page fine at a modest tilt
    params.imageQA.angleThreshold = MAX_PERSPECTIVE_ANGLE
    params.imageQA.expectedPass = EXPECTED_IMAGE_QUALITY
    params.timeoutLiveness = LIVENESS_TIMEOUT_S
    // The SDK's own recognition timeouts end a scan on whatever it last saw (the facing page of an
    // open passport, say) after a few seconds; it keeps looking instead, and our timer ends it
    params.timeout = 0
    params.timeoutFromFirstDetect = 0
    params.timeoutFromFirstDocType = 0
    // Regula's check for a jailbroken or rooted phone, a virtual camera or an emulator, which
    // could feed the scan a picture that never was in front of the camera
    params.checkCaptureProcessIntegrity = true
    // The ID is read on the device: no Regula or other server processes it, and the SDK keeps
    // no package of the scan for reprocessing elsewhere
    params.backendProcessingConfig = undefined
    params.shouldReturnPackageForReprocess = false
    // The Core's own log, the only place a check says why it did not run; it goes to the
    // device console (Console.app on a Mac, filtered on the app's process)
    if (__DEV__) params.logs = true
    // The scenario's default frame crops the image to an ID-1 box before recognition, and the
    // liveness checks need the background around the document; hand over the whole frame
    this.reader.functionality.cameraFrame = DocReaderFrame.MAX
    // The liveness checks want at least 200 PPI on the page. The bridge exposes no setter for
    // the capture resolution, but forwards any key the native side knows
    const functionality = this.reader.functionality as unknown as {
      _set(values: Record<string, unknown>): void
    }
    if (Platform.OS === "ios") {
      functionality._set({ videoSessionPreset: 8 }) // AVCaptureSessionPreset3840x2160
    } else {
      functionality._set({ cameraSize: { width: 3840, height: 2160 } })
    }
    if (scenario !== Scenario.FULL_AUTH) return
    const authenticity = params.authenticityParams
    authenticity.useLivenessCheck = true
    // The neural-network liveness check, which looks for patched areas on the page; not in the
    // public parameters, Regula support's name for it
    params.customParams = { checkDocLivenessNN: true }
    // The older switch for the hologram capture session; kept until Regula confirms which one
    // starts the tilt prompts on this SDK
    params.checkHologram = true
    authenticity.checkImagePatterns = true
    authenticity.checkPhotoEmbedding = true
    authenticity.checkExtMRZ = false
    authenticity.checkExtOCR = false
    authenticity.checkPhotoComparison = false
    authenticity.checkUVLuminiscence = false
    authenticity.checkIRB900 = false
    authenticity.checkFibers = false
    authenticity.checkIRVisibility = false
    authenticity.checkSecurityText = false
    authenticity.checkAxial = false
    const liveness = authenticity.livenessParams
    liveness.checkHolo = true
    liveness.checkOVI = true
    liveness.checkMLI = true
    liveness.checkED = true
    liveness.checkDynaprint = true
    liveness.checkGeometry = true
    liveness.checkBlackAndWhiteCopy = true
  }

  /**
   * The SDK's camera screen. The frame is the whole preview (the tilt checks need the background
   * around the document), so its border is hidden and our overlay fills it: the surround dimmed
   * like the SDK's own mask, a cut-out in the document's shape with a faint drawing of the side
   * to show and, for a card, the thumb holding it by its edge. Our labels sit above the cut-out,
   * the SDK's own messages below it. Recognition still runs on the whole preview.
   */
  private configureOverlay(images: Partial<Record<GuideImage, string | null>>, twoSided: boolean) {
    const buttons = this.reader.functionality
    buttons.showCaptureButton = false
    buttons.showCameraSwitchButton = false
    buttons.showChangeFrameButton = false
    buttons.showSkipNextPageButton = false
    buttons.showTorchButton = true
    buttons.showCloseButton = true
    const overlay = this.reader.customization
    overlay.showStatusMessages = true
    overlay.showHelpAnimation = false
    overlay.showNextPageAnimation = twoSided
    overlay.cameraPreviewBackgroundColor = OVERLAY_BACKGROUND
    overlay.showBackgroundMask = true
    overlay.backgroundMaskColor = OVERLAY_BACKGROUND
    overlay.backgroundMaskAlpha = 0.75
    overlay.cameraFrameShapeType = FrameShapeType.CORNER
    overlay.cameraFrameBorderWidth = 0
    overlay.statusTextColor = OVERLAY_STATUS_COLOR
    overlay.statusBackgroundColor = OVERLAY_STATUS_BACKGROUND
    overlay.statusPositionMultiplier = GUIDE_POSITION.status
    overlay.customLabelStatus = ""
    const side = twoSided ? images.overlayCardFront : images.overlayPassportPage
    if (side) {
      overlay.borderBackgroundImage = side
      overlay.borderBackgroundImageTransformsIOS = ViewContentMode.SCALE_ASPECT_FILL
    }
    // The SDK's tilt animation sits over the document; ours goes under it, in the guide
    if (images.blank) overlay.livenessAnimationImage = images.blank
    if (twoSided && images.flipCardFront && images.flipCardBack) {
      overlay.multipageAnimationFrontImage = images.flipCardFront
      overlay.multipageAnimationBackImage = images.flipCardBack
    }
  }

  /** Whether the prepared scenario runs the physical authenticity checks */
  get authenticityAvailable(): boolean {
    return this.scenario === Scenario.FULL_AUTH
  }

  private async initialize(config: InitConfig, step: (name: string) => void) {
    const startedAt = Date.now()
    const watchdog = setInterval(
      () =>
        console.warn(`Regula prepare: initialize still running after ${Date.now() - startedAt} ms`),
      15000,
    )
    let initialized: boolean
    let initError: DocReaderException | null
    try {
      ;[initialized, initError] = await this.reader.initialize(config)
    } finally {
      clearInterval(watchdog)
    }
    step(`initialize returned ${initialized}`)
    if (!initialized) {
      throw new Error(describeError(initError, "Could not start the document reader"))
    }
  }

  /** Path of the newest database build for this Core, downloading it when it isn't on disk */
  private async downloadDatabase(
    onProgress?: (progress: RegulaPrepareProgress) => void,
  ): Promise<string> {
    let file: RemoteFile
    try {
      file = await latestDatabaseFile()
    } catch (error) {
      // Offline: an earlier download still works, the SDK only needs a compatible build
      const [newest] = await databasesOnDisk()
      if (!newest) throw error
      return remoteFilePath({ url: "", fileName: newest, bytes: 0 })
    }
    const path = await ensureRemoteFile(file, (fraction) =>
      onProgress?.({
        stage: "database",
        progress: fraction * 100,
        downloadedBytes: Math.round(fraction * file.bytes),
        totalBytes: file.bytes,
      }),
    )
    await removeOtherDatabases(file.fileName)
    return path
  }

  private async prepareDatabaseWithSdk(onProgress?: (progress: RegulaPrepareProgress) => void) {
    const [databaseReady, databaseError] = await this.reader.prepareDatabase(
      REGULA_DATABASE_ID,
      (progress: PrepareProgress) =>
        onProgress?.({
          stage: "database",
          progress: progress.progress,
          downloadedBytes: progress.downloadedBytes,
          totalBytes: progress.totalBytes,
        }),
    )
    if (!databaseReady) {
      throw new Error(describeError(databaseError, "Could not prepare the document database"))
    }
  }

  /**
   * Opens the SDK's camera screen and resolves once the user finishes or cancels. A document
   * that fails the SDK's checks is rejected; `requireAuthenticity` false lets a development
   * build accept a document when the licence offers no physical checks. The scanner only
   * finishes on a frame that passes the expected image quality checks, so a page it can
   * never read cleanly (covered, or out of reach) ends in a timeout rather than a verdict.
   * A two-sided card is turned over on the camera screen: the SDK shows the flip and the
   * label changes, then the second side is read into the same session.
   */
  async scanPassport({
    requireAuthenticity = true,
    guide,
    timeoutMs = SCAN_TIMEOUT_MS,
    twoSided = false,
    license = false,
    printedId,
  }: {
    requireAuthenticity?: boolean
    /** What the camera screen says at each step; without it only the SDK's own hints show */
    guide?: ScanGuideTexts
    timeoutMs?: number
    /** A card carries its portrait on the front and its MRZ on the back: both are read */
    twoSided?: boolean
    /** A North American licence, read from the barcode on its back instead of an MRZ */
    license?: boolean
    /**
     * A national ID that may have no MRZ: read from its printed text then, its nationality coming
     * from where the coverage table says
     */
    printedId?: PrintedIdReading
  } = {}): Promise<RegulaScanOutcome> {
    const scenario = this.scenario
    if (!scenario) {
      return { status: "error", message: "The document reader is not prepared" }
    }
    twoSided ||= license || !!printedId
    const names: GuideImage[] = twoSided
      ? ["overlayCardFront", "overlayCardBack", "flipCardFront", "flipCardBack", "tilt", "blank"]
      : ["overlayPassportPage", "tilt", "blank"]
    const images = Object.fromEntries(
      await Promise.all(names.map(async (name) => [name, await loadGuideImage(name)] as const)),
    ) as Partial<Record<GuideImage, string | null>>
    this.reader.functionality.manualMultipageMode = false
    this.reader.processParams.multipageProcessing = twoSided
    this.reader.startNewSession()
    this.configureOverlay(images, twoSided)
    if (guide?.sdkMessages) this.reader.localizationDictionary = guide.sdkMessages
    console.log(`Regula scan: starting scanner with ${scenario}`)
    return new Promise((resolve) => {
      let settled = false
      // Once the SDK has reported, the outcome is being worked out from its results
      let reported = false
      let timedOut: ScanRejection | null = null
      let timer: ReturnType<typeof setTimeout>
      let grace: ReturnType<typeof setTimeout> | undefined
      let tiltTicker: ReturnType<typeof setInterval> | undefined
      let side = 0
      const finish = (outcome: RegulaScanOutcome) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        clearTimeout(grace)
        stopTilt()
        this.stopActiveScan = null
        resolve(outcome)
      }
      // The SDK doesn't always report after it is stopped; the scan must end either way, or the
      // app waits on a camera screen that is gone
      const stopAndSettle = (fallback: RegulaScanOutcome) => {
        clearTimeout(timer)
        stopTilt()
        this.reader.stopScanner()
        clearTimeout(grace)
        grace = setTimeout(() => {
          if (reported) return
          console.log("Regula scan: no report after stopping, settling without it")
          finish(fallback)
        }, STOP_GRACE_MS)
      }
      this.stopActiveScan = () => stopAndSettle({ status: "cancelled" })
      const giveUpAfter = (ms: number, reason: ScanRejection = "no_clean_read") => {
        clearTimeout(timer)
        timer = setTimeout(() => {
          if (settled || reported) return
          timedOut = reason
          console.log(`Regula scan: ${reason} after ${ms} ms, stopping`)
          stopAndSettle({ status: "rejected", reasons: [reason], capture: null })
        }, ms)
      }
      const step = () => guide?.sides[Math.min(side, guide.sides.length - 1)]
      const show = (line: GuideLine, tilting = false) => {
        if (!guide) return
        this.reader.customization.uiCustomizationLayer = guideLayer(
          step()?.step ?? "",
          line,
          tilting ? (images.tilt ?? null) : null,
        )
      }
      const findSide = () => {
        this.reader.customization.showStatusMessages = true
        const line = step()?.find
        if (line) show(line)
      }
      const stopTilt = () => {
        clearInterval(tiltTicker)
        tiltTicker = undefined
      }
      // The SDK says nothing while the tilt checks run; a countdown shows that something is
      // happening and when it ends, and a while in it asks for a slower tilt
      const startTilt = () => {
        stopTilt()
        const startedAt = Date.now()
        // The countdown says what the SDK's own "tilt the document" would
        if (guide) this.reader.customization.showStatusMessages = false
        const tick = () => {
          const elapsed = Math.floor((Date.now() - startedAt) / 1000)
          const left = LIVENESS_TIMEOUT_S - elapsed
          if (!guide) return
          if (left <= 0) {
            show(guide.finishing, true)
            stopTilt()
          } else {
            show(elapsed < TILT_NUDGE_S ? guide.tilt(left) : guide.tiltSlower(left), true)
          }
        }
        tick()
        tiltTicker = setInterval(tick, 1000)
        giveUpAfter((LIVENESS_TIMEOUT_S + TILT_GRACE_S) * 1000, "authenticity_timeout")
      }
      giveUpAfter(timeoutMs)
      findSide()
      this.reader.startScanner(
        ScannerConfig.withScenario(scenario),
        async (action, results, error) => {
          if (settled || reported) return
          if (action === DocReaderAction.PROCESS_WHITE_FLASHLIGHT) {
            console.log("Regula scan: tilt checks started")
            startTilt()
            return
          }
          // The other side of a card: the SDK waits to be told to go on, with its own time
          if (action === DocReaderAction.MORE_PAGES_AVAILABLE) {
            console.log("Regula scan: first side read, asking for the other")
            stopTilt()
            side += 1
            if (images.overlayCardBack) {
              this.reader.customization.borderBackgroundImage = images.overlayCardBack
            }
            findSide()
            giveUpAfter(timeoutMs)
            this.reader.startNewPage()
            return
          }
          // Intermediate frames keep arriving until the SDK stops
          if (!DocReaderAction.stopped(action)) {
            return
          }
          console.log(`Regula scan: stopped with action ${action}`)
          reported = true
          clearTimeout(timer)
          clearTimeout(grace)
          stopTilt()
          if (action === DocReaderAction.CANCEL && !timedOut) {
            finish({ status: "cancelled" })
            return
          }
          if (!results) {
            if (timedOut) {
              finish({ status: "rejected", reasons: [timedOut], capture: null })
              return
            }
            finish({ status: "error", message: describeError(error, "No passport data was read") })
            return
          }
          try {
            if (__DEV__) await this.saveDiagnostics(results)
            if (timedOut) {
              // Whatever the last frame held was not good enough; the page shows why
              logVerdicts(results)
              finish({
                status: "rejected",
                reasons: [timedOut],
                capture: await captureFromResults(results),
              })
              return
            }
            const data = await extractPassportData(
              results,
              license,
              printedId?.nationalities ?? null,
            )
            const reasons = verifyScanResults(
              results,
              scenario,
              requireAuthenticity,
              data.mrz,
              twoSided || license,
              license ? data.barcode : undefined,
              printedId && !data.mrz
                ? {
                    mrz: data.printedMrz ?? null,
                    templateId: data.templateId ?? null,
                    regulaIds: printedId.regulaIds,
                    fields: data.printedFields,
                  }
                : undefined,
            )
            if (reasons.length > 0) {
              console.log("Regula rejected the document:", reasons.join(", "))
              logVerdicts(results)
              finish({
                status: "rejected",
                reasons,
                capture: await captureFromResults(results),
                ...(reasons.includes("text_unread") ? { unread: unconfirmedFields(results) } : {}),
              })
              return
            }
            console.log("Regula accepted the document")
            logVerdicts(results)
            // Only an integrity check that failed is refused; how often one is reported as not
            // done on real phones decides whether that should be refused too
            reportEvent("mrz_scan_succeeded", {
              camera_read: true,
              capture_integrity: checkName(results.status?.captureProcessIntegrity ?? undefined),
            })
            finish({ status: "success", data })
          } catch (e) {
            finish({ status: "error", message: e instanceof Error ? e.message : String(e) })
          }
        },
      )
    })
  }

  /**
   * Prepares the SDK ahead of the scan, database download included, so the start-up runs while
   * the user reads the instructions. A failure waits for the scan, where it is shown.
   */
  async warmUp(): Promise<void> {
    await this.prepare().catch((error) => console.log("Regula warm-up failed:", error))
  }

  /**
   * Development builds keep the last scan's raw result and the parameters sent to the SDK,
   * which is what Regula support asks for. Fetch them from the app container with Xcode
   * (Devices and Simulators > Download Container), `xcrun devicectl device copy from`, or
   * Android Studio's Device Explorer.
   */
  private async saveDiagnostics(results: Results) {
    try {
      const directory = FileSystem.cacheDirectory ?? ""
      // The SDK's parameter classes serialise themselves, but the typings don't say so
      const serialise = (value: unknown) => (value as { toJson(): unknown }).toJson()
      // What the native side holds, rather than what was set from JS
      const native = await (this.reader as unknown as { _getProcessParams(): Promise<unknown> })
        ._getProcessParams()
        .catch((error: unknown) => ({ error: String(error) }))
      const parameters = {
        scenario: this.scenario,
        processParams: serialise(this.reader.processParams),
        nativeProcessParams: serialise(native),
        functionality: serialise(this.reader.functionality),
      }
      await FileSystem.writeAsStringAsync(
        `${directory}regula-last-params.json`,
        JSON.stringify(parameters, null, 2),
      )
      await FileSystem.writeAsStringAsync(`${directory}regula-last-result.json`, results.rawResult)
      console.log(`Regula diagnostics saved to ${directory}regula-last-{params,result}.json`)
    } catch (error) {
      console.log("Regula diagnostics could not be saved:", error)
    }
  }

  /** Closes the camera screen; the scan in flight settles as cancelled */
  stopScan() {
    if (this.stopActiveScan) this.stopActiveScan()
    else this.reader.stopScanner()
  }

  /**
   * The native SDK outlives a JS reload, and so does a camera screen left open by the previous
   * JS session, torch included. Called once at app start to close it.
   */
  async closeLeftoverScanner(): Promise<void> {
    try {
      if (this.stopActiveScan || !(await this.reader.isReady())) return
      this.reader.stopScanner()
    } catch (error) {
      console.log("Regula: could not close a leftover scanner:", error)
    }
  }

  /** Frees the SDK's memory; the next scan prepares it again (the database stays on disk) */
  release() {
    this.reader.deinitializeReader()
  }
}

export default RegulaScanService
