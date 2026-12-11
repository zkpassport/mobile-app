import type { PassportViewModel } from "@zkpassport/utils"
import { isChiplessPassport } from "@/lib/chiplessPassport"

type MrzFields = { documentNumber: string; dateOfBirth: string } | null

export interface StoredDocument {
  id: string
  passport: PassportViewModel
  /** Added by a camera read (Tier 2) rather than through its chip */
  cameraRead: boolean
}

const issuer = (mrz: string) => mrz.replaceAll(/\s/g, "").slice(2, 5)

/**
 * The stored IDs that are the same physical document as `mrz`: same issuing country, document
 * number and date of birth, whichever way each was read. Expiry is left out so an OCR slip on it
 * can't hide a match; a renewed document has a new number, so it is a different ID.
 */
export function findSameDocument(
  mrz: string,
  passports: Record<string, PassportViewModel> | null | undefined,
  extract: (mrz: string) => MrzFields,
): StoredDocument[] {
  const ours = extract(mrz)
  if (!ours || !passports) return []
  const matches: StoredDocument[] = []
  for (const [id, passport] of Object.entries(passports)) {
    if (!passport?.mrz) continue
    const theirs = extract(passport.mrz)
    if (
      theirs &&
      theirs.documentNumber === ours.documentNumber &&
      theirs.dateOfBirth === ours.dateOfBirth &&
      issuer(passport.mrz) === issuer(mrz)
    ) {
      matches.push({ id, passport, cameraRead: isChiplessPassport(passport) })
    }
  }
  return matches
}
