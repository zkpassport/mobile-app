import { isListedState } from "@zkpassport/utils"

/**
 * Which issuers and nationalities a camera-read ID may carry. The countries are the UN's member
 * and observer states and the states outside it whose passports the US and UK accept (Taiwan,
 * Kosovo): the utils' listed states. An issuer the camera read accepts beyond those is a body
 * ICAO 9303 gives a code whose laissez-passer the US and UK accept; such a document's nationality
 * is still its holder's own. A chip read needs no such list: its issuer's certificates in the
 * registry are the check.
 */

/** The UN, its specialised agencies and the EU, as ICAO 9303 codes them */
const ISSUING_BODIES = ["UNO", "UNA", "EUE"]

/**
 * Nationalities ICAO 9303 codes that are no country: the British national categories (dependent
 * territories, overseas, overseas citizen, protected person, subject) and stateless persons and
 * refugees
 */
const NATIONALITY_CATEGORIES = ["GBD", "GBN", "GBO", "GBP", "GBS", "XXA", "XXB", "XXC", "XXX"]

/** ICAO's code for its specimen documents, which only a development build may read */
const SPECIMEN = "UTO"

/** A code as the lists hold it: no filler, and Germany's one-letter code as its alpha-3 */
const normalize = (code: string) => {
  const stripped = code.replaceAll("<", "").trim()
  return stripped === "D" ? "DEU" : stripped
}

const isSpecimen = (code: string) => __DEV__ && code === SPECIMEN

export function isAcceptedIssuer(code: string): boolean {
  const issuer = normalize(code)
  return isListedState(issuer) || ISSUING_BODIES.includes(issuer) || isSpecimen(issuer)
}

/** No nationality (a licence's, or an ID's that proves none) is accepted: it proves nothing */
export function isAcceptedNationality(code: string): boolean {
  const nationality = normalize(code)
  return (
    nationality === "" ||
    isListedState(nationality) ||
    NATIONALITY_CATEGORIES.includes(nationality) ||
    isSpecimen(nationality)
  )
}

/** Where an MRZ's nationality starts, by its length without line breaks (TD1, TD2, TD3) */
const NATIONALITY_OFFSET: Record<number, number> = { 90: 45, 72: 46, 88: 54 }

/**
 * Whether an MRZ's issuer and nationality are both accepted; false for an MRZ of no known layout,
 * which the scan refuses anyway
 */
export function hasAcceptedCountries(mrz: string): boolean {
  const compact = mrz.replaceAll(/\s/g, "").toUpperCase()
  const offset = NATIONALITY_OFFSET[compact.length]
  if (offset === undefined) return false
  return (
    isAcceptedIssuer(compact.slice(2, 5)) &&
    isAcceptedNationality(compact.slice(offset, offset + 3))
  )
}
