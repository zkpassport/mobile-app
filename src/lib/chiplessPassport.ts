import {
  drivingLicenseToMrz,
  isAadhaarPassport,
  parseAamvaBarcode,
  type PassportViewModel,
  type SOD,
} from "@zkpassport/utils"
import type { RegularPassportData } from "@/services/RegulaScanService"
import { cameraReadStorageId, getVersion } from "@/lib"
import { attestedCaptureScheme } from "@/lib/verificationMethodPolicy"

/**
 * A passport read by camera has no chip, so there is no SOD to store. That absence is how the
 * rest of the app tells the two kinds apart: no SOD means no proofs, no support re-check and no
 * technical page, while saving, listing and face matching work as for any passport. An Aadhaar
 * has no SOD either, but UIDAI signs its data, so it is not one.
 */
export const isChiplessPassport = (passport: PassportViewModel) =>
  !passport.sod && !isAadhaarPassport(passport)

export const hasSingleBaseProof = (passport: PassportViewModel) =>
  isChiplessPassport(passport) || isAadhaarPassport(passport)

const TD3_LINE_LENGTH = 44
const TD1_LINE_LENGTH = 30

/**
 * The DG1 template ('61') and its MRZ data object ('5F1F'), each with its length, for a TD3
 * (passport, 2 x 44) or TD1 (card, 3 x 30) MRZ: ICAO Doc 9303 Part 10, section 4.7.1. A
 * camera-read document gets a DG1 built this way so the circuits read its MRZ exactly as they
 * read a chip's. The two-line TD2 layout has no circuit, so it is refused.
 */
const TD3_DG1_HEADER = [0x61, 0x5b, 0x5f, 0x1f, 0x58]
const TD1_DG1_HEADER = [0x61, 0x5d, 0x5f, 0x1f, 0x5a]

export function dg1FromMrz(mrz: string): number[] {
  const header = mrz.length === 3 * TD1_LINE_LENGTH ? TD1_DG1_HEADER : TD3_DG1_HEADER
  return [...header, ...Array.from(Buffer.from(mrz, "ascii"))]
}

const stripMrz = (mrz: string) => mrz.replaceAll(/\s/g, "").toUpperCase()

const isTd3Mrz = (mrz: string) => mrz.length === 2 * TD3_LINE_LENGTH && mrz.startsWith("P")
const isTd1Mrz = (mrz: string) => mrz.length === 3 * TD1_LINE_LENGTH && /^([IAC]|DL)/.test(mrz)

/**
 * The SDK formats dates the way it is configured to, "dd.MM.yyyy" by default. The stored
 * passport keeps them as the MRZ writes them, YYMMDD, which is what the rest of the app reads.
 */
export function toMrzDate(date: string | null): string {
  if (!date) return ""
  const trimmed = date.trim()
  if (/^\d{6}$/.test(trimmed)) return trimmed
  const dayFirst = trimmed.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/)
  if (dayFirst) {
    const [, day, month, year] = dayFirst
    return `${year.slice(2)}${month.padStart(2, "0")}${day.padStart(2, "0")}`
  }
  const yearFirst = trimmed.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/)
  if (yearFirst) {
    const [, year, month, day] = yearFirst
    return `${year.slice(2)}${month.padStart(2, "0")}${day.padStart(2, "0")}`
  }
  return ""
}

type MrzFields = {
  issuingState: string
  surname: string
  givenNames: string
  documentNumber: string
  nationality: string
  dateOfBirth: string
  sex: string
  dateOfExpiry: string
}

const toText = (field: string) => field.replaceAll("<", " ").trim()

function parseTd3(mrz: string): MrzFields {
  const line1 = mrz.slice(0, TD3_LINE_LENGTH)
  const line2 = mrz.slice(TD3_LINE_LENGTH)
  const [surname = "", givenNames = ""] = line1.slice(5).split("<<")
  return {
    issuingState: line1.slice(2, 5),
    surname: toText(surname),
    givenNames: toText(givenNames),
    documentNumber: line2.slice(0, 9).replaceAll("<", ""),
    nationality: line2.slice(10, 13),
    dateOfBirth: line2.slice(13, 19),
    sex: line2.slice(20, 21),
    dateOfExpiry: line2.slice(21, 27),
  }
}

/**
 * A card number longer than nine characters overflows into the optional data: a filler takes
 * the check digit's place, and the rest of the number follows in the optional data up to its
 * own check digit (ICAO 9303 Part 5, 4.2.2, note j)
 */
function td1DocumentNumber(line1: string): string {
  const principal = line1.slice(5, 14)
  if (line1.charAt(14) !== "<") return principal.replaceAll("<", "")
  const overflow = line1.slice(15).split("<")[0]
  return `${principal}${overflow.slice(0, -1)}`.replaceAll("<", "")
}

/** ICAO 9303 Part 5: the names are on the third line, the dates and nationality on the second */
function parseTd1(mrz: string): MrzFields {
  const line1 = mrz.slice(0, TD1_LINE_LENGTH)
  const line2 = mrz.slice(TD1_LINE_LENGTH, 2 * TD1_LINE_LENGTH)
  const line3 = mrz.slice(2 * TD1_LINE_LENGTH)
  const [surname = "", givenNames = ""] = line3.split("<<")
  return {
    issuingState: line1.slice(2, 5),
    surname: toText(surname),
    givenNames: toText(givenNames),
    documentNumber: td1DocumentNumber(line1),
    nationality: line2.slice(15, 18),
    dateOfBirth: line2.slice(0, 6),
    sex: line2.slice(7, 8),
    dateOfExpiry: line2.slice(8, 14),
  }
}

const parseMrz = (mrz: string): MrzFields => (isTd1Mrz(mrz) ? parseTd1(mrz) : parseTd3(mrz))

const normalizeSex = (sex: string) => {
  const first = sex.trim().charAt(0).toUpperCase()
  return first === "M" || first === "F" ? first : ""
}

/**
 * The stored record for a passport or card read by camera, shaped like one read from a chip.
 * Every field comes from the MRZ, which the SDK has checked, or from a licence's barcode; the
 * printed fields only ever served to cross-check it. A scan without either is refused before
 * it gets here.
 */
export function chiplessPassportFromScan(data: RegularPassportData): PassportViewModel {
  // A licence has no MRZ: the one its barcode converts to stands in for it, as the one its
  // printed text converts to does for a national ID without one
  const mrz = data.barcode
    ? drivingLicenseToMrz(parseAamvaBarcode(data.barcode))
    : !data.mrz && data.printedMrz
      ? data.printedMrz
      : stripMrz(data.mrz ?? "")
  if (!isTd3Mrz(mrz) && !isTd1Mrz(mrz)) {
    throw new Error("The document's MRZ was not read")
  }
  const parsed = parseMrz(mrz)
  const fields: MrzFields = { ...parsed, sex: normalizeSex(parsed.sex) }
  const portrait = data.portrait ?? ""

  return {
    mrz,
    name: `${fields.givenNames} ${fields.surname}`.trim(),
    fullName: `${fields.givenNames} ${fields.surname}`.trim(),
    firstName: fields.givenNames,
    lastName: fields.surname,
    dateOfBirth: fields.dateOfBirth,
    // A licence, or an ID that doesn't prove one, has no nationality
    nationality: fields.nationality.replaceAll("<", ""),
    gender: fields.sex,
    passportNumber: fields.documentNumber,
    dateOfIssue: "",
    passportExpiry: fields.dateOfExpiry,
    photo: portrait ? `data:image/png;base64,${portrait}` : "",
    originalPhoto: portrait,
    chipAuthSupported: false,
    chipAuthSuccess: false,
    chipAuthFailed: false,
    LDSVersion: "",
    // Only DG1 exists: there is no chip to hash the groups, so the hash stays empty
    dataGroups: [{ groupNumber: 1, name: "DG1", hash: [], value: dg1FromMrz(mrz) }],
    dataGroupsHashAlgorithm: "",
    sod: undefined as unknown as SOD,
    verificationMethod: attestedCaptureScheme(),
    appVersion: getVersion(),
    // Read by getPassportUniqueId: derived under the master key, not a plain hash of the MRZ
    storageId: cameraReadStorageId(mrz),
  } as PassportViewModel
}
