export enum DocumentType {
  PASSPORT = "passport",
  ID_CARD = "id_card",
  RESIDENCE_PERMIT = "residence_permit",
  DRIVING_LICENSE = "driving_license",
  OTHER = "other",
}

export enum IdSupport {
  SUPPORTED = "supported",
  UNSUPPORTED = "unsupported",
  /** The check could not run, for example with no internet. */
  UNKNOWN = "unknown",
}

export enum DisplayDocumentType {
  PASSPORT = "Passport",
  ID_CARD = "National ID",
  RESIDENCE_PERMIT = "Residence Permit",
  DRIVING_LICENSE = "Driver's License",
  OTHER = "Other",
}

export enum Gender {
  MALE = "M",
  FEMALE = "F",
}

export interface DataGroup {
  groupNumber: number
  name: string
  value: any[]
}
