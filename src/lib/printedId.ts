import {
  PrintedIdError,
  printedIdToMrz,
  type PrintedDate,
  type PrintedIdNationality,
} from "@zkpassport/utils"

/**
 * A national ID without an MRZ, read by camera from its printed text: the values the Regula SDK
 * read off it, turned into the TD1 MRZ it is proven as. The utils hold the rules that fill in what
 * the card doesn't print; this side only reads the SDK's text.
 *
 * Checked against the SDK's documentation, not yet on real cards: how a template writes a partial
 * or lifetime date, and whether it has a Latin version of the name, need a scan of each.
 */

/** What the scan read off the card, as the SDK's text */
export interface PrintedIdText {
  issuingStateCode: string | null
  nationalityCode: string | null
  documentNumber: string | null
  /** In Latin script: the SDK's Latin version of the field, else the field when already Latin */
  surname: string | null
  givenNames: string | null
  /** When the template has no separate fields for the two */
  surnameAndGivenNames: string | null
  dateOfBirth: string | null
  dateOfExpiry: string | null
  sex: string | null
}

/** What a card says when it never expires, in the languages of the cards we read */
const LIFETIME =
  /unlimit|indefin|permanen|life ?time|for life|no expir|non[- ]?expir|seumur hidup|长期|長期|бессроч|безстроков|vitalic|ilimitad|indefinid|à vie|a vie|süresiz|suresiz|مدى الحياة/i

/**
 * A date as the SDK writes it: "dd.MM.yyyy" by default, a part it couldn't read as zeros or
 * missing ("00.00.1985", "1985"), or a word meaning the card never expires
 */
export function parsePrintedDate(value: string | null | undefined): PrintedDate {
  const text = (value ?? "").trim()
  if (!text) return {}
  if (LIFETIME.test(text)) return { lifetime: true }
  const part = (n: string | undefined) => (n && Number(n) > 0 ? Number(n) : undefined)
  const dayFirst = text.match(/^(\d{1,2})[./ -](\d{1,2})[./ -](\d{4})$/)
  if (dayFirst) return { day: part(dayFirst[1]), month: part(dayFirst[2]), year: part(dayFirst[3]) }
  const yearFirst = text.match(/^(\d{4})[./ -](\d{1,2})[./ -](\d{1,2})$/)
  if (yearFirst) {
    return { year: part(yearFirst[1]), month: part(yearFirst[2]), day: part(yearFirst[3]) }
  }
  const monthYear = text.match(/^(\d{1,2})[./ -](\d{4})$/)
  if (monthYear) return { month: part(monthYear[1]), year: part(monthYear[2]) }
  const year = text.match(/^(\d{4})$/)
  if (year) return { year: part(year[1]) }
  return {}
}

/** Latin letters, spaces and the punctuation names carry; anything else isn't a Latin name */
export const latinName = (value: string | null | undefined): string => {
  const text = (value ?? "").trim()
  return text && /^[\p{Script=Latin}\s'.,-]+$/u.test(text) ? text : ""
}

const sexOf = (value: string | null): "M" | "F" | "X" | "" => {
  const first = (value ?? "").trim().charAt(0).toUpperCase()
  return first === "M" || first === "F" || first === "X" ? first : ""
}

/** The card's TD1 MRZ, or why it can't have one */
export function printedIdMrz(
  text: PrintedIdText,
  nationality: PrintedIdNationality,
): { mrz: string } | { error: string } {
  let surname = latinName(text.surname)
  let givenNames = latinName(text.givenNames)
  if (!surname && !givenNames) {
    // One field for the whole name: kept whole, as the surname
    surname = latinName(text.surnameAndGivenNames)
    givenNames = ""
  }
  const issuingCountry = (text.issuingStateCode ?? "").trim().toUpperCase()
  if (!/^[A-Z]{3}$/.test(issuingCountry)) return { error: "no issuing country" }
  try {
    return {
      mrz: printedIdToMrz({
        issuingCountry,
        nationalityRule: nationality,
        printedNationality: text.nationalityCode ?? undefined,
        number: text.documentNumber ?? "",
        surname,
        givenNames,
        dateOfBirth: parsePrintedDate(text.dateOfBirth),
        dateOfExpiry: parsePrintedDate(text.dateOfExpiry),
        sex: sexOf(text.sex),
      }),
    }
  } catch (error) {
    if (error instanceof PrintedIdError) return { error: error.message }
    throw error
  }
}

/** The expiry date the MRZ carries, from a TD1 MRZ without separators */
export const printedIdExpiry = (mrz: string): string => mrz.slice(38, 44)
