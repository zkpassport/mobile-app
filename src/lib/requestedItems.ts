import type {
  ExtendedAlpha2Code,
  IDCredential,
  PassportViewModel,
  Query,
  QueryResult,
  QueryResultValue,
  SanctionsConfig,
} from "@zkpassport/utils"
import { getChainDisplayName } from "@zkpassport/utils"
import { TFunction } from "i18next"
import { capitalizeEveryWord, formatLongDate, getCountryName, getCountryNameAlpha2 } from "."
import { getDisplayDocumentType, getIssuingCountryCode } from "./credentials"

export type CheckStatus = "met" | "notMet" | "pending"

export type LabeledValue = {
  label: string
  value: string
}

export type CheckItem = {
  label: string
  detail?: string
  status: CheckStatus
}

export type RequestedItems = {
  shared: LabeledValue[]
  checks: CheckItem[]
  attached: LabeledValue[]
}

type Comparison = "eq" | "gte" | "gt" | "lte" | "lt" | "range" | "in" | "out"

const AGE_AND_DATE_COMPARISONS: Comparison[] = ["eq", "gte", "gt", "lte", "lt", "range"]

const COMPARISONS_BY_FIELD: Record<IDCredential, Comparison[]> = {
  fullname: ["eq"],
  firstname: ["eq"],
  lastname: ["eq"],
  birthdate: AGE_AND_DATE_COMPARISONS,
  age: AGE_AND_DATE_COMPARISONS,
  gender: ["eq"],
  nationality: ["eq", "in", "out"],
  issuing_country: ["eq", "in", "out"],
  document_type: ["eq"],
  document_number: ["eq"],
  expiry_date: AGE_AND_DATE_COMPARISONS,
}

const SHARED_ORDER: IDCredential[] = [
  "firstname",
  "lastname",
  "fullname",
  "gender",
  "birthdate",
  "age",
  "document_type",
  "document_number",
  "nationality",
  "issuing_country",
  "expiry_date",
]

const CHECK_ORDER: IDCredential[] = [
  "age",
  "birthdate",
  "expiry_date",
  "nationality",
  "issuing_country",
  "fullname",
  "firstname",
  "lastname",
  "gender",
  "document_type",
  "document_number",
]

const MAX_COUNTRIES_IN_LABEL = 3

const GENDER_KEYS: Record<string, string> = {
  M: "male",
  MALE: "male",
  F: "female",
  FEMALE: "female",
}

export function emptyRequestedItems(): RequestedItems {
  return { shared: [], checks: [], attached: [] }
}

export function buildRequestedItems({
  query,
  result,
  t,
  passport,
  resultsKnown = false,
}: {
  query: Query
  result: QueryResult
  t: TFunction
  passport?: PassportViewModel
  resultsKnown?: boolean
}): RequestedItems {
  const items = emptyRequestedItems()
  const resultOf = (field: IDCredential) =>
    result[field] as QueryResultValue<IDCredential> | undefined

  const sharesFullName = !!resultOf("fullname")?.disclose
  for (const field of SHARED_ORDER) {
    const disclosed = resultOf(field)?.disclose
    if (!disclosed) continue
    if (sharesFullName && (field === "firstname" || field === "lastname")) continue
    items.shared.push({
      label: t(`requested.fields.${field}`),
      value: formatValue(field, disclosed.result, t, passport),
    })
  }

  for (const field of CHECK_ORDER) {
    const value = resultOf(field)
    if (!value) continue
    for (const comparison of COMPARISONS_BY_FIELD[field]) {
      const comparedValue = value[comparison]
      if (comparedValue) {
        items.checks.push(
          buildCheck(field, comparison, comparedValue.expected, toStatus(comparedValue.result), t),
        )
      }
    }
  }

  if (query.sanctions) {
    items.checks.push({
      label: t("requested.checks.sanctions"),
      detail: sanctionsDetail(query.sanctions, t),
      status: resultsKnown ? toStatus(result.sanctions?.passed) : "pending",
    })
  }

  if (query.facematch) {
    items.checks.push({
      label: t("requested.checks.facematch"),
      status: resultsKnown ? toStatus(result.facematch?.passed) : "pending",
    })
  }

  if (items.shared.length === 0 && items.checks.length === 0) {
    items.checks.push({
      label: t("requested.checks.validId"),
      status: resultsKnown ? "met" : "pending",
    })
  }

  items.attached = buildAttached(query, t)
  return items
}

export function buildRequestPreviewItems({
  query,
  t,
}: {
  query: Query
  t: TFunction
}): RequestedItems {
  const items = emptyRequestedItems()
  const configOf = (field: IDCredential) =>
    query[field] as Partial<Record<Comparison | "disclose", unknown>> | undefined

  const sharesFullName = !!configOf("fullname")?.disclose
  for (const field of SHARED_ORDER) {
    if (!configOf(field)?.disclose) continue
    if (sharesFullName && (field === "firstname" || field === "lastname")) continue
    items.shared.push({ label: t(`requested.fields.${field}`), value: "" })
  }

  for (const field of CHECK_ORDER) {
    const config = configOf(field)
    if (!config) continue
    for (const comparison of COMPARISONS_BY_FIELD[field]) {
      const expected = config[comparison]
      if (expected !== undefined && expected !== null) {
        items.checks.push(buildCheck(field, comparison, expected, "pending", t))
      }
    }
  }

  if (query.sanctions) {
    items.checks.push({
      label: t("requested.checks.sanctions"),
      detail: sanctionsDetail(query.sanctions, t),
      status: "pending",
    })
  }
  if (query.facematch) {
    items.checks.push({ label: t("requested.checks.facematch"), status: "pending" })
  }
  if (items.shared.length === 0 && items.checks.length === 0) {
    items.checks.push({ label: t("requested.checks.validId"), status: "pending" })
  }

  items.attached = buildAttached(query, t)
  return items
}

function buildAttached(query: Query, t: TFunction): LabeledValue[] {
  const attached: LabeledValue[] = []
  if (query.bind?.user_address) {
    attached.push({ label: t("requested.wallet"), value: String(query.bind.user_address) })
  }
  if (query.bind?.chain) {
    attached.push({
      label: t("requested.network"),
      value: getChainDisplayName(query.bind.chain),
    })
  }
  if (query.bind?.custom_data) {
    attached.push({ label: t("requested.data"), value: String(query.bind.custom_data) })
  }
  return attached
}

export function hasUnmetCheck(items: RequestedItems): boolean {
  return items.checks.some((check) => check.status === "notMet")
}

function buildCheck(
  field: IDCredential,
  comparison: Comparison,
  expected: unknown,
  status: CheckStatus,
  t: TFunction,
): CheckItem {
  const labelKey = `requested.checks.${field}.${comparison}`

  if (comparison === "in" || comparison === "out") {
    const countries = asArray(expected).map((code) => getCountryName(String(code)))
    if (countries.length <= MAX_COUNTRIES_IN_LABEL) {
      return { label: t(`${labelKey}Few`, { countries: joinWithOr(countries, t) }), status }
    }
    return {
      label: t(labelKey),
      detail: t(
        comparison === "in" ? "requested.acceptedCountries" : "requested.excludedCountries",
        {
          total: countries.length,
          countries: countries.join(", "),
        },
      ),
      status,
    }
  }

  if (comparison === "range") {
    const [min, max] = asArray(expected)
    return {
      label: t(labelKey, {
        min: formatValue(field, min, t),
        max: formatValue(field, max, t),
      }),
      status,
    }
  }

  return { label: t(labelKey, { value: formatValue(field, expected, t) }), status }
}

function formatValue(
  field: IDCredential,
  value: unknown,
  t: TFunction,
  passport?: PassportViewModel,
): string {
  switch (field) {
    case "nationality":
    case "issuing_country":
      return getCountryName(String(value))
    case "birthdate":
    case "expiry_date": {
      const date = new Date(value as string)
      return isNaN(date.getTime()) ? String(value) : formatLongDate(date)
    }
    case "document_type":
      return getDisplayDocumentType(
        value as string,
        passport && getIssuingCountryCode(passport),
        passport?.nationality,
        t,
      )
    case "gender":
      return t(`requested.genderValues.${GENDER_KEYS[String(value).toUpperCase()] ?? "other"}`)
    case "fullname":
    case "firstname":
    case "lastname":
      return capitalizeEveryWord(String(value))
    default:
      return String(value)
  }
}

function sanctionsDetail(sanctions: SanctionsConfig, t: TFunction): string | undefined {
  if (!Array.isArray(sanctions.countries)) return undefined
  const countries = sanctions.countries.map((country) =>
    getCountryNameAlpha2(country as ExtendedAlpha2Code),
  )
  return t("requested.sanctionsCountryLists", { countries: countries.join(", ") })
}

function joinWithOr(values: string[], t: TFunction): string {
  if (values.length < 2) return values.join("")
  return `${values.slice(0, -1).join(", ")} ${t("requested.or")} ${values[values.length - 1]}`
}

function toStatus(met?: boolean): CheckStatus {
  return met ? "met" : "notMet"
}

// The website writes the query, so a value we expect to be a list may not be one.
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
