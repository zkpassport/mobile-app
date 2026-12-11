import type {
  DisclosureCircuitName,
  ExtendedAlpha2Code,
  IDCredential,
  PassportViewModel,
  Query,
  QueryResult,
  QueryResultValue,
} from "@zkpassport/utils"
import { getMrzDisclosedNames } from "@zkpassport/utils"
import { capitalizeEveryWord, getAge, getCountryName, getMRZDate, getPassportExpiryDate } from "."
import { isDate } from "date-fns"
import { TFunction } from "i18next"
import { RESIDENCE_PERMIT_CODES } from "./constants"
import { DocumentType } from "@/types/DocumentInfo"

export function hasRequestedAccessToField(credentialsRequest: Query, field: IDCredential): boolean {
  const fieldValue = credentialsRequest[field as keyof Query]
  // Some query keys hold a plain value instead of a per-field config object.
  // Those are not disclosure requests, so skip them.
  if (typeof fieldValue !== "object" || fieldValue === null) {
    return false
  }
  for (const key in fieldValue) {
    if (
      fieldValue[key as keyof typeof fieldValue] !== undefined &&
      fieldValue[key as keyof typeof fieldValue] !== null
    ) {
      return true
    }
  }
  return false
}

export function hasRequestedAccessToAnyField(credentialsRequest: Query): boolean {
  return Object.keys(credentialsRequest).some((key) =>
    hasRequestedAccessToField(credentialsRequest, key as IDCredential),
  )
}

export function getDocumentType(
  value: string,
  issuingCountry?: string,
  nationality?: string,
): DocumentType {
  if (!value) {
    return DocumentType.OTHER
  }

  if (value.startsWith("P")) {
    return DocumentType.PASSPORT
  } else if (value.startsWith("DL") || value === DocumentType.DRIVING_LICENSE) {
    return DocumentType.DRIVING_LICENSE
  } else if (RESIDENCE_PERMIT_CODES.includes(value)) {
    return DocumentType.RESIDENCE_PERMIT
  } else if (value.startsWith("I") || value.startsWith("C") || value.startsWith("A")) {
    // Anything that starts with I, C or A and that is not a residence permit
    // is an ID card
    // National ID must have the same issuing country as the nationality
    // since they are issued to citizens
    if (issuingCountry && nationality && issuingCountry !== nationality) {
      return DocumentType.RESIDENCE_PERMIT
    } else {
      return DocumentType.ID_CARD
    }
  } else {
    return DocumentType.OTHER
  }
}

export function getDisplayDocumentType(
  value: string,
  issuingCountry?: string,
  nationality?: string,
  t?: TFunction,
) {
  let documentType =
    value === "id_card" || value === "passport" || value === "residence_permit"
      ? value
      : getDocumentType(value, issuingCountry, nationality)
  if (issuingCountry && nationality && documentType === DocumentType.RESIDENCE_PERMIT) {
    if (issuingCountry === nationality) {
      documentType = DocumentType.ID_CARD
    }
  }
  if (issuingCountry && nationality && documentType === DocumentType.ID_CARD) {
    if (issuingCountry !== nationality) {
      documentType = DocumentType.RESIDENCE_PERMIT
    }
  }
  switch (documentType) {
    case DocumentType.PASSPORT:
      return t ? t("passportView.documentType.passport") : "Passport"
    case DocumentType.RESIDENCE_PERMIT:
      return t ? t("passportView.documentType.residencePermit") : "Residence Permit"
    case DocumentType.ID_CARD:
      return t ? t("passportView.documentType.idCard") : "National ID"
    case DocumentType.DRIVING_LICENSE:
      return t ? t("passportView.documentType.drivingLicense") : "Driver's License"
    default:
      return t ? t("passportView.documentType.other") : "Other"
  }
}

export function getIssuingCountry(passport: PassportViewModel) {
  if (passport && passport.mrz) {
    const country = passport.mrz.slice(2, 5)
    return getCountryName(country)
  }
  return ""
}

export function processCountryCode(countryCode: string) {
  if (countryCode === "D<<") {
    return "DEU"
  }
  return countryCode
}

export function getIssuingCountryCode(passport: PassportViewModel) {
  if (passport && passport.mrz) {
    const alpha3Code = passport.mrz.slice(2, 5)
    if (alpha3Code === "D<<") {
      return "DEU"
    }
    return alpha3Code
  }
  return ""
}

function formatDiscloseValue(
  field: IDCredential,
  value: string | number | Date,
  passport?: PassportViewModel,
) {
  if (field === "document_type") {
    if (typeof value === "string") {
      return getDocumentType(
        value,
        passport ? getIssuingCountryCode(passport) : undefined,
        passport ? passport.nationality : undefined,
      )
    }
  }
  if (field === "firstname" || field === "lastname" || field === "fullname") {
    return capitalizeEveryWord(value as string)
  }
  if (field === "expiry_date") {
    if (typeof value === "string") {
      return getPassportExpiryDate(value).toISOString()
    } else if (value instanceof Date) {
      return value.toISOString()
    } else if (typeof value === "object" && Object.hasOwn(value, "getTime")) {
      return new Date((value as any).getTime()).toISOString()
    }
    return value
  }
  if (field === "birthdate") {
    if (typeof value === "string") {
      return getMRZDate(value).toISOString()
    } else if (value instanceof Date) {
      return value.toISOString()
    } else if (typeof value === "object" && Object.hasOwn(value, "getTime")) {
      return new Date((value as any).getTime()).toISOString()
    }
    return value
  }
  return value
}

// The circuits compare whole UTC days. A bound with a time of day (e.g. noon) must still match
// an ID date on that same day, so drop the time before comparing.
function toUtcDay(date: Date | string | number): number {
  const d = new Date(date)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}

export function getQueryResultValue(
  query: Query,
  field: IDCredential,
  value: string | number | string[] | Date,
  passport?: PassportViewModel,
): QueryResultValue<IDCredential> | undefined {
  const queryField = query[field]
  const isValueDate = value instanceof Date || isDate(value)
  const result: QueryResultValue<IDCredential> = {
    eq:
      queryField && queryField.eq
        ? {
            expected: queryField.eq,
            result: (() => {
              if (field === "document_type") {
                return (
                  queryField.eq ===
                  getDocumentType(
                    value as string,
                    passport ? getIssuingCountryCode(passport) : undefined,
                    passport ? passport.nationality : undefined,
                  )
                )
              } else if (isValueDate) {
                return toUtcDay(value) === toUtcDay(queryField.eq)
              } else if (typeof value === "string") {
                return value.toLowerCase().trim() === queryField.eq.toLowerCase().trim()
              } else if (typeof value === "number") {
                return value === queryField.eq
              } else if (Array.isArray(value)) {
                return (
                  value.sort().join(",").toLowerCase().trim() ===
                  queryField.eq.sort().join(",").toLowerCase().trim()
                )
              }
              return false
            })(),
          }
        : undefined,
    gt:
      queryField && queryField.gt
        ? {
            expected: queryField.gt,
            result: isValueDate ? toUtcDay(value) > toUtcDay(queryField.gt) : value > queryField.gt,
          }
        : undefined,
    gte:
      queryField && queryField.gte
        ? {
            expected: queryField.gte,
            result: isValueDate
              ? toUtcDay(value) >= toUtcDay(queryField.gte)
              : value >= queryField.gte,
          }
        : undefined,
    lte:
      queryField && queryField.lte
        ? {
            expected: queryField.lte,
            result: isValueDate
              ? toUtcDay(value) <= toUtcDay(queryField.lte)
              : value <= queryField.lte,
          }
        : undefined,
    lt:
      queryField && queryField.lt
        ? {
            expected: queryField.lt,
            result: isValueDate ? toUtcDay(value) < toUtcDay(queryField.lt) : value < queryField.lt,
          }
        : undefined,
    range:
      queryField && queryField.range
        ? {
            expected: queryField.range,
            result: isValueDate
              ? toUtcDay(value) >= toUtcDay(queryField.range[0]) &&
                toUtcDay(value) <= toUtcDay(queryField.range[1])
              : value >= queryField.range[0] && value <= queryField.range[1],
          }
        : undefined,
    disclose: queryField?.disclose
      ? { result: formatDiscloseValue(field, value as string | number | Date, passport) }
      : undefined,
    in:
      queryField && queryField.in
        ? {
            expected: queryField.in,
            result: queryField.in.includes(value),
          }
        : undefined,
    out:
      queryField && queryField.out
        ? {
            expected: queryField.out,
            result: !queryField.out.includes(value),
          }
        : undefined,
  }
  for (const key in result) {
    if (!result[key as keyof QueryResultValue<IDCredential>]) {
      delete result[key as keyof QueryResultValue<IDCredential>]
    }
  }
  return result
}

function hasQueryResultFalseValue(
  queryResult: QueryResult,
  field: IDCredential,
  keys?: (keyof QueryResultValue<IDCredential>)[],
) {
  const value = queryResult[field as keyof QueryResult] as QueryResultValue<IDCredential>
  if (!value) {
    return false
  }
  if (keys) {
    for (const key of keys) {
      if (value[key] && value[key]?.result === false) {
        return true
      }
    }
  } else {
    for (const key in value) {
      if (
        value[key as keyof QueryResultValue<IDCredential>] &&
        value[key as keyof QueryResultValue<IDCredential>]?.result === false
      ) {
        return true
      }
    }
  }
  return false
}

export function canGenerateProofForCircuit(
  circuitName: DisclosureCircuitName,
  queryResult: QueryResult,
) {
  if (circuitName === "compare_age" || circuitName === "compare_age_evm") {
    return !hasQueryResultFalseValue(queryResult, "age", ["gte", "lt", "eq", "range"])
  }
  if (circuitName === "compare_birthdate" || circuitName === "compare_birthdate_evm") {
    return !hasQueryResultFalseValue(queryResult, "birthdate", ["gte", "gt", "lt", "lte", "range"])
  }
  if (circuitName === "compare_expiry" || circuitName === "compare_expiry_evm") {
    return !hasQueryResultFalseValue(queryResult, "expiry_date", [
      "gte",
      "gt",
      "lt",
      "lte",
      "range",
    ])
  }
  if (circuitName === "disclose_bytes" || circuitName === "disclose_bytes_evm") {
    return (
      !hasQueryResultFalseValue(queryResult, "birthdate", ["eq"]) &&
      !hasQueryResultFalseValue(queryResult, "expiry_date", ["eq"]) &&
      !hasQueryResultFalseValue(queryResult, "document_type", ["eq"]) &&
      !hasQueryResultFalseValue(queryResult, "nationality", ["eq"]) &&
      !hasQueryResultFalseValue(queryResult, "document_number", ["eq"]) &&
      !hasQueryResultFalseValue(queryResult, "issuing_country", ["eq"]) &&
      !hasQueryResultFalseValue(queryResult, "gender", ["eq"]) &&
      !hasQueryResultFalseValue(queryResult, "firstname", ["eq"]) &&
      !hasQueryResultFalseValue(queryResult, "lastname", ["eq"]) &&
      !hasQueryResultFalseValue(queryResult, "fullname", ["eq"])
    )
  }
  if (
    circuitName === "exclusion_check_issuing_country" ||
    circuitName === "exclusion_check_issuing_country_evm"
  ) {
    return !hasQueryResultFalseValue(queryResult, "issuing_country", ["out"])
  }
  if (
    circuitName === "exclusion_check_nationality" ||
    circuitName === "exclusion_check_nationality_evm"
  ) {
    return !hasQueryResultFalseValue(queryResult, "nationality", ["out"])
  }
  if (
    circuitName === "inclusion_check_issuing_country" ||
    circuitName === "inclusion_check_issuing_country_evm"
  ) {
    return !hasQueryResultFalseValue(queryResult, "issuing_country", ["in"])
  }
  if (
    circuitName === "inclusion_check_nationality" ||
    circuitName === "inclusion_check_nationality_evm"
  ) {
    return !hasQueryResultFalseValue(queryResult, "nationality", ["in"])
  }
  return true
}

export function getPassportFieldsFromQuery(
  query: Query,
  passport: PassportViewModel,
  sanctionPassed: boolean = false,
  facematchPassed: boolean = false,
) {
  const fields = Object.keys(query).filter((key) =>
    hasRequestedAccessToField(query, key as IDCredential),
  )
  // Source the disclosed name from the MRZ (the bytes the proof commits to), not the DG11 display
  // name, so the disclosed value always matches what the verifier attests.
  const names = getMrzDisclosedNames(passport, query)
  const results: QueryResult = {}
  for (const field of fields) {
    switch (field) {
      case "firstname":
        results.firstname = getQueryResultValue(query, "firstname", names.firstName)
        break
      case "lastname":
        results.lastname = getQueryResultValue(query, "lastname", names.lastName)
        break
      case "fullname":
        results.fullname = getQueryResultValue(query, "fullname", names.fullName)
        break
      case "birthdate":
        results.birthdate = getQueryResultValue(
          query,
          "birthdate",
          getMRZDate(passport.dateOfBirth),
        )
        break
      case "expiry_date":
        results.expiry_date = getQueryResultValue(
          query,
          "expiry_date",
          getPassportExpiryDate(passport.passportExpiry),
        )
        break
      case "nationality":
        results.nationality = getQueryResultValue(
          query,
          "nationality",
          processCountryCode(passport.nationality),
        )
        break
      case "age":
        results.age = getQueryResultValue(query, "age", getAge(passport.dateOfBirth))
        break
      case "document_number":
        results.document_number = getQueryResultValue(
          query,
          "document_number",
          passport.passportNumber,
        )
        break
      case "document_type":
        results.document_type = getQueryResultValue(
          query,
          "document_type",
          passport.mrz.slice(0, 2),
        )
        break
      case "issuing_country":
        results.issuing_country = getQueryResultValue(
          query,
          "issuing_country",
          processCountryCode(passport.mrz.slice(2, 5)),
        )
        break
      case "gender":
        results.gender = getQueryResultValue(query, "gender", passport.gender)
        break
    }
  }
  if (query.bind) {
    results.bind = {}
    if (query.bind.user_address) {
      results.bind.user_address = query.bind.user_address
    }
    if (query.bind.chain) {
      results.bind.chain = query.bind.chain
    }
    if (query.bind.custom_data) {
      results.bind.custom_data = query.bind.custom_data
    }
  }
  if (query.facematch) {
    results.facematch = {
      mode: query.facematch.mode,
      passed: facematchPassed,
    }
  }
  if (query.sanctions) {
    results.sanctions = {
      passed: sanctionPassed,
      countries: {
        US: { passed: sanctionPassed },
        GB: { passed: sanctionPassed },
        EU: { passed: sanctionPassed },
        CH: { passed: sanctionPassed },
      } as Record<ExtendedAlpha2Code, { passed: boolean }>,
      lists: {
        US_OFAC_SDN: { passed: sanctionPassed },
        CH_SECO_SANCTIONS: { passed: sanctionPassed },
        EU_FSF_SANCTIONS: { passed: sanctionPassed },
        GB_FCDO_SANCTIONS: { passed: sanctionPassed },
      },
      isStrict: query.sanctions.strict ?? false,
    }
  }
  return results
}
