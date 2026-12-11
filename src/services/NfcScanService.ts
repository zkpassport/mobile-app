import { NativeModules, NativeEventEmitter, Platform, DeviceEventEmitter } from "react-native"
import * as PassportReaderAndroid from "react-native-passport-reader"
import {
  PassportViewModel,
  DataGroupInfo,
  SOD,
  Binary,
  PackagedCertificate,
  PassportReaderEvent,
  getCscaForPassportAsync,
  isCscaSupported,
  isDSCSupported,
  isIDSupported,
} from "@zkpassport/utils"
import { createAppRegistryClient } from "@/lib/registry"
import { IdSupport } from "@/types/DocumentInfo"
import { getVersion, negativeBytesToPositiveBytes } from "@/lib"
import MrzScanService from "./MrzScanService"
import { lookAlikeDocumentNumbers } from "@/lib/lookAlikeDocumentNumbers"
import { trimWhiteBorderBase64, removeBackgroundBase64 } from "../../modules/dg2-crop"

// Use native module based on platform
const PassportReader =
  Platform.OS === "ios" ? NativeModules.PassportReaderModule : PassportReaderAndroid

const PACE_POLLING_MRZ_PREFIXES = ["IDFRA"]

function requiresPacePolling(mrz: string): boolean {
  // French ID cards use PACE polling
  // TODO: Add the other countries that use PACE polling
  return PACE_POLLING_MRZ_PREFIXES.some((prefix) => mrz.startsWith(prefix))
}

// Builds a PassportViewModel from the JSON PassportReaderModule emits — same
// transform as the iOS scan path, reused to import an App Clip's exported passport.
export async function passportViewModelFromScanJson(scanJson: string): Promise<PassportViewModel> {
  const passport = JSON.parse(scanJson)
  passport.sod = SOD.fromDER(Binary.from(passport.sod))
  const hashes = JSON.parse(passport.dataGroupHashes)
  const values = JSON.parse(passport.dataGroupValues)
  const dataGroups: DataGroupInfo[] = Object.keys(hashes).map((key) => ({
    groupNumber: parseInt(key.replaceAll("DG", "")),
    name: key,
    hash: hashes[key],
    value: values[key] ?? [],
  }))
  let processedPhoto = passport.originalPhoto
  if (processedPhoto) {
    try {
      processedPhoto = await trimWhiteBorderBase64(processedPhoto, 20)
    } catch {}
    try {
      processedPhoto = await removeBackgroundBase64(processedPhoto)
    } catch {}
  }
  return {
    ...passport,
    name: `${passport.firstName} ${passport.lastName}`,
    passportNumber: passport.documentNumber,
    passportExpiry: passport.documentExpiryDate,
    dataGroups,
    appVersion: getVersion(),
    photo: processedPhoto,
    originalPhoto: passport.originalPhoto,
  }
}

export enum NfcErrorType {
  USER_CANCELLED = "USER_CANCELLED",
  MRZ_AUTH_FAILED = "MRZ_AUTH_FAILED",
  NFC_DISABLED = "NFC_DISABLED",
  GENERIC_ERROR = "GENERIC_ERROR",
  TIMEOUT = "TIMEOUT",
  /** NFC system-level failure - device restart required */
  NFC_SYSTEM_FAILURE = "NFC_SYSTEM_FAILURE",
  /** WiFi interference detected - suggest user to turn off WiFi */
  // TODO: implement this error handling
  WIFI_INTERFERENCE = "WIFI_INTERFERENCE",
}

export interface NativeErrorInfo {
  errorClass?: string
  phase?: string
}

export interface NfcScanResult extends NativeErrorInfo {
  success: boolean
  passport?: PassportViewModel
  error?: string
  errorType?: NfcErrorType
  keysTried?: number
}

const MAX_LOOK_ALIKE_NUMBERS = 2
const WAIT_AFTER_REFUSED_KEY_MS = 1500
const WAIT_FOR_FREE_SESSION_MS = 2500
const MAX_TRIES_FOR_FREE_SESSION = 4
const SESSION_NOT_FREE_WITHIN_MS = 3000

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export interface NfcScanFailure extends NativeErrorInfo {
  message: string
  code?: string
}

const isScanFailure = (result: PassportViewModel | NfcScanFailure): result is NfcScanFailure =>
  typeof (result as NfcScanFailure).message === "string" && !("dataGroups" in result)

const shortToken = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 && value.length <= 64 ? value : undefined

export function describeNativeError(error: unknown): NativeErrorInfo {
  const native = error as { code?: unknown; userInfo?: Record<string, unknown> } | null | undefined
  return {
    // A reject without an exception (e.g. NFC turned off) has only its reject code.
    errorClass: shortToken(native?.userInfo?.error_class) ?? shortToken(native?.code),
    phase: shortToken(native?.userInfo?.phase),
  }
}

class NfcScanService {
  private static instance: NfcScanService
  private mrzService: MrzScanService
  private constructor() {
    this.mrzService = MrzScanService.getInstance()
  }

  static getInstance(): NfcScanService {
    if (!NfcScanService.instance) {
      NfcScanService.instance = new NfcScanService()
    }

    return NfcScanService.instance
  }

  async checkNFCEnabled(): Promise<boolean> {
    if (Platform.OS === "android") {
      try {
        const isNfcEnabled = await PassportReader.isNFCEnabled()
        return isNfcEnabled
      } catch (error) {
        console.warn("Failed to check NFC status:", error)
        return false
      }
    }
    return true
  }

  async goToNfcSetting(): Promise<boolean> {
    if (Platform.OS === "android") {
      try {
        return await PassportReader.goToNfcSetting()
      } catch (error) {
        console.warn("Failed to open NFC settings:", error)
        return false
      }
    }
    return true
  }

  /**
   * Scans NFC chip and returns a structured result
   */
  async scanWithResult(
    mrz: string,
    { tryLookAlikes = false }: { tryLookAlikes?: boolean } = {},
  ): Promise<NfcScanResult> {
    const refused = await this.scanOnce(mrz)
    if (!tryLookAlikes || refused.errorType !== NfcErrorType.MRZ_AUTH_FAILED) {
      return refused
    }
    const documentNumber = this.mrzService.parseMRZ(mrz)?.documentNumber ?? ""
    const lookAlikes = lookAlikeDocumentNumbers(documentNumber).slice(0, MAX_LOOK_ALIKE_NUMBERS)
    let keysTried = 1
    for (const lookAlike of lookAlikes) {
      await wait(WAIT_AFTER_REFUSED_KEY_MS)
      keysTried++
      const result = await this.scanWhenSessionIsFree(mrz, lookAlike)
      if (result.success || result.errorType === NfcErrorType.USER_CANCELLED) {
        return { ...result, keysTried }
      }
      if (result.errorType !== NfcErrorType.MRZ_AUTH_FAILED) {
        break
      }
    }
    return keysTried > 1 ? { ...refused, keysTried } : refused
  }

  private async scanWhenSessionIsFree(mrz: string, documentNumber: string): Promise<NfcScanResult> {
    for (let tries = 1; ; tries++) {
      const startedAt = Date.now()
      const result = await this.scanOnce(mrz, documentNumber)
      const failedAtOnce =
        !result.success &&
        result.errorType !== NfcErrorType.MRZ_AUTH_FAILED &&
        result.errorType !== NfcErrorType.USER_CANCELLED &&
        Date.now() - startedAt < SESSION_NOT_FREE_WITHIN_MS
      if (!failedAtOnce || tries > MAX_TRIES_FOR_FREE_SESSION) {
        return result
      }
      await wait(WAIT_FOR_FREE_SESSION_MS)
    }
  }

  private async scanOnce(mrz: string, documentNumber?: string): Promise<NfcScanResult> {
    try {
      const result = await (documentNumber ? this.scan(mrz, documentNumber) : this.scan(mrz))
      if (isScanFailure(result)) {
        // Classify the error
        let errorType = NfcErrorType.GENERIC_ERROR
        const lowerResult = result.message.toLowerCase()

        if (result.message.includes("canceled")) {
          errorType = NfcErrorType.USER_CANCELLED
        } else if (
          lowerResult.includes("wifi interference") ||
          lowerResult.includes("e_wifi_interference")
        ) {
          // WiFi interference detected - suggest turning off WiFi
          errorType = NfcErrorType.WIFI_INTERFERENCE
        } else if (
          lowerResult.includes("nfc system failure") ||
          lowerResult.includes("device restart required") ||
          lowerResult.includes("nfc system is busy") ||
          lowerResult.includes("unable to create nfc session")
        ) {
          // Critical NFC system failure - requires device restart
          errorType = NfcErrorType.NFC_SYSTEM_FAILURE
        } else if (
          result.code === "E_SCAN_FAILED_AUTH" ||
          lowerResult.includes("security status not satisfied") ||
          lowerResult.includes("invalid mrz key")
        ) {
          errorType = NfcErrorType.MRZ_AUTH_FAILED
        } else if (lowerResult.includes("timeout") || lowerResult.includes("disconnect")) {
          errorType = NfcErrorType.TIMEOUT
        }
        return {
          success: false,
          error: result.message,
          errorType,
          errorClass: result.errorClass,
          phase: result.phase,
        }
      }

      return {
        success: true,
        passport: result,
      }
    } catch (error: any) {
      // Check if the error indicates NFC system failure or WiFi interference
      const errorMessage = error?.message || String(error)
      const lowerError = errorMessage.toLowerCase()

      // Check for WiFi interference first
      if (lowerError.includes("wifi interference") || error?.code === "E_WIFI_INTERFERENCE") {
        return { success: false, error: errorMessage, errorType: NfcErrorType.WIFI_INTERFERENCE }
      }

      if (
        lowerError.includes("nfc system failure") ||
        lowerError.includes("device restart required") ||
        lowerError.includes("nfc system is busy") ||
        lowerError.includes("unable to create nfc session") ||
        error?.code === "E_NFC_SYSTEM_FAILURE"
      ) {
        return {
          success: false,
          error: errorMessage,
          errorType: NfcErrorType.NFC_SYSTEM_FAILURE,
        }
      }

      return {
        success: false,
        error: errorMessage,
        errorType: NfcErrorType.GENERIC_ERROR,
      }
    }
  }

  async scan(mrz: string, documentNumber?: string): Promise<PassportViewModel | NfcScanFailure> {
    try {
      const mrzDetails = this.mrzService.parseMRZ(mrz)
      if (!mrzDetails) {
        return { message: "Invalid MRZ data", errorClass: "INVALID_MRZ_INPUT" }
      }

      const { dateOfBirth, dateOfExpiry } = mrzDetails
      documentNumber ??= mrzDetails.documentNumber

      if (Platform.OS === "ios") {
        const isPacePolling = requiresPacePolling(mrz)
        // Passport scanning on iOS
        const passport = JSON.parse(
          await PassportReader.scan(documentNumber, dateOfBirth, dateOfExpiry, isPacePolling),
        )
        passport.sod = SOD.fromDER(Binary.from(passport.sod))
        const passportDataGroupHashes = JSON.parse(passport.dataGroupHashes)
        const passportDataGroupValues = JSON.parse(passport.dataGroupValues)
        const passportDataGroups: DataGroupInfo[] = []
        for (const key in passportDataGroupHashes) {
          passportDataGroups.push({
            groupNumber: parseInt(key.replaceAll("DG", "")),
            name: key,
            hash: passportDataGroupHashes[key],
            value: passportDataGroupValues[key] ?? [],
          })
        }

        // Process DG2 photo: crop white borders, then remove background (iOS)
        let processedPhoto = passport.originalPhoto
        try {
          if (processedPhoto) {
            // Crop white borders
            try {
              console.log("[NfcScanService] Processing DG2 photo (iOS) - Cropping white borders")
              processedPhoto = await trimWhiteBorderBase64(processedPhoto, 20)
            } catch {}
            // Remove background
            console.log("[NfcScanService] Processing DG2 photo (iOS) - Removing background")
            try {
              processedPhoto = await removeBackgroundBase64(processedPhoto)
            } catch {}
          }
        } catch (error) {
          console.warn("[NfcScanService] Failed to process DG2 photo (iOS)", error)
        }

        const passportViewModel: PassportViewModel = {
          ...passport,
          name: `${passport.firstName} ${passport.lastName}`,
          passportNumber: passport.documentNumber,
          passportExpiry: passport.documentExpiryDate,
          dataGroups: passportDataGroups,
          appVersion: getVersion(),
          photo: processedPhoto,
          originalPhoto: passport.originalPhoto,
        }
        return passportViewModel
      } else {
        // Passport scanning on Android
        const passport = await PassportReader.scan({
          documentNumber,
          dateOfBirth,
          dateOfExpiry,
        })
        const positiveSodBytes = negativeBytesToPositiveBytes(passport.sod)
        passport.sod = SOD.fromDER(Binary.from(positiveSodBytes))
        const passportDataGroupHashes = JSON.parse(passport.dataGroupHashes)
        const passportDataGroupValues = JSON.parse(passport.dataGroupValues)
        const passportDataGroups: DataGroupInfo[] = []
        for (const key in passportDataGroupHashes) {
          passportDataGroups.push({
            groupNumber: parseInt(key),
            name: `DG${key}`,
            hash: negativeBytesToPositiveBytes(passportDataGroupHashes[key]),
            value: negativeBytesToPositiveBytes(passportDataGroupValues[key] ?? []),
          })
        }

        // Process DG2 photo: crop white borders (Android)
        let processedPhoto = passport.photo.base64
        try {
          if (processedPhoto) {
            // Crop white borders
            try {
              console.log(
                "[NfcScanService] Processing DG2 photo (Android) - Cropping white borders",
              )
              processedPhoto = await trimWhiteBorderBase64(processedPhoto, 20)
            } catch {}
          }
        } catch (error) {
          console.warn("[NfcScanService] Failed to process DG2 photo (Android)", error)
        }

        const passportViewModel: PassportViewModel = {
          ...passport,
          mrz: passport.mrz.replaceAll(" ", "").replaceAll("\n", ""),
          name: `${passport.firstName} ${passport.lastName}`,
          passportNumber: passport.documentNumber,
          passportExpiry: passport.documentExpiryDate,
          photo: processedPhoto,
          originalPhoto: passport.photo.base64,
          appVersion: getVersion(),
          dataGroups: passportDataGroups,
          gender:
            passport.gender?.toLowerCase() === "male"
              ? "M"
              : passport.gender?.toLowerCase() === "female"
                ? "F"
                : "",
        }
        return passportViewModel
      }
    } catch (error: any) {
      console.log(error)
      // The native reason: phase, error class, NFC code, failed reads, session length
      console.log("[NfcScanService] Native scan failure", error?.code, error?.userInfo)
      return {
        message: error && error.message ? error.message : "error",
        code: shortToken(error?.code),
        ...describeNativeError(error),
      }
    }
  }

  async cancel(): Promise<void> {
    if (Platform.OS === "android") {
      return PassportReader.cancel()
    }
    return Promise.resolve()
  }

  addPassportReaderListener(listener: (event: PassportReaderEvent) => void) {
    if (Platform.OS === "android") {
      return DeviceEventEmitter.addListener("PassportReaderEvent", listener)
    }
    // iOS sends only the gap between its NFC sessions, when iOS cut a read short
    return new NativeEventEmitter(NativeModules.PassportReaderModule).addListener(
      "PassportReaderEvent",
      listener,
    )
  }

  /** Start this early so the download runs while the chip is being read. */
  async fetchCertificates(): Promise<PackagedCertificate[] | null> {
    try {
      const registry = createAppRegistryClient("ethereum")
      const { certificates } = await registry.getCertificates(undefined, { validate: false })
      return certificates as PackagedCertificate[]
    } catch (error) {
      console.warn("Failed to fetch certificates:", error)
      return null
    }
  }

  /**
   * The part of the support check that needs no network, so a slow or failed
   * download cannot skip it. Supported here means only that nothing looked wrong.
   */
  checkIdSupportLocally(passport: PassportViewModel): IdSupport {
    try {
      const supported = isDSCSupported(passport.sod.certificate) && isIDSupported(passport)
      return supported ? IdSupport.SUPPORTED : IdSupport.UNSUPPORTED
    } catch (error) {
      console.warn("Failed to check ID support locally:", error)
      return IdSupport.UNKNOWN
    }
  }

  async checkIdSupport(
    passport: PassportViewModel,
    certificates: PackagedCertificate[] | null,
  ): Promise<IdSupport> {
    const localSupport = this.checkIdSupportLocally(passport)
    if (localSupport !== IdSupport.SUPPORTED) {
      return localSupport
    }
    // Only the Sepolia registry holds the certificates that issue ZKR mock IDs, so the mainnet
    // certificates can never confirm one
    if (passport.nationality === "ZKR") {
      return IdSupport.SUPPORTED
    }
    if (!certificates) {
      return IdSupport.UNKNOWN
    }
    try {
      const csca = await getCscaForPassportAsync(passport.sod.certificate, certificates)
      if (!csca) {
        // The registry may simply not have this issuer's certificate yet.
        return IdSupport.UNKNOWN
      }
      return isCscaSupported(csca) ? IdSupport.SUPPORTED : IdSupport.UNSUPPORTED
    } catch (error) {
      console.warn("Failed to check ID support:", error)
      return IdSupport.UNKNOWN
    }
  }
}

export default NfcScanService
