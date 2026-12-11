import { Buffer } from "buffer/"
globalThis.Buffer = Buffer as any

import { PassportViewModel } from "@zkpassport/utils"
import { createMockPassport, type MockPassportOptions } from "@zkpassport/utils/mock-passports"
import photo from "./photo.json"
import { getVersion } from "@/lib"
import { getIssuingCountryCode } from "@/lib/credentials"

// The passports dev mode adds to the wallet, John first as the active one
const MOCK_PASSPORTS: Record<string, MockPassportOptions> = {
  john: {},
  mary: {
    firstName: "Mary",
    gender: "F",
    dateOfBirth: new Date("1975-03-02"),
    expiryDate: new Date("2030-01-01"),
    documentNumber: "ZP2222222",
    signature: "ecdsa-p256-sha256",
  },
  jane: {
    firstName: "Jane",
    gender: "F",
    dateOfBirth: new Date("2009-02-25"),
    expiryDate: new Date("2027-01-01"),
    documentNumber: "ZP3333333",
    signature: "rsa-3072-sha384",
  },
  jack: {
    firstName: "Jack",
    dateOfBirth: new Date("2002-04-14"),
    expiryDate: new Date("2028-01-01"),
    documentNumber: "ZP4444444",
    signature: "rsa-4096-sha512",
  },
  paul: {
    firstName: "Paul",
    dateOfBirth: new Date("1950-07-17"),
    expiryDate: new Date("2031-01-01"),
    documentNumber: "ZP6666666",
    signature: "ecdsa-p384-sha384",
  },
  stephanie: {
    firstName: "Stephanie",
    gender: "F",
    dateOfBirth: new Date("2015-05-03"),
    expiryDate: new Date("2029-01-01"),
    documentNumber: "ZP5555555",
    signature: "ecdsa-p521-sha512",
  },
  misterSanctioned: {
    firstName: "Mister",
    middleName: "",
    lastName: "Sanctioned",
    dateOfBirth: new Date("1975-01-01"),
    expiryDate: new Date("2030-02-01"),
    documentNumber: "ZP7777777",
  },
}

/** The dev-mode passports by name, each built the first time it's read */
export const PASSPORTS: {
  [key: string]: PassportViewModel
} = Object.defineProperties(
  {},
  Object.fromEntries(
    Object.entries(MOCK_PASSPORTS).map(([name, options]) => {
      let passport: PassportViewModel | undefined
      const get = () => (passport ??= buildPassport(options))
      return [name, { enumerable: true, get }]
    }),
  ),
)

/** Only the mock passports are issued by the Zero Knowledge Republic (ZKR) */
export function isMockPassport(passport: PassportViewModel) {
  return getIssuingCountryCode(passport) === "ZKR"
}

function buildPassport(options: MockPassportOptions): PassportViewModel {
  const passport = createMockPassport(options)
  const portrait = passport.gender === "F" ? photo.female : photo.male
  return { ...passport, appVersion: getVersion(), photo: portrait, originalPhoto: portrait }
}
