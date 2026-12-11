import { t } from "i18next"
import {
  extractAndroidCredentialMetadata,
  extractCertificateSignatureInfo,
  type AndroidVerifiedBootState,
  type CertificateSignatureInfo,
} from "./android-cert-metadata"

/** What a user can do about a failed attestation, which decides the message they see. */
export type AttestationFailureCategory =
  | "play_services"
  | "not_from_play"
  | "network"
  | "try_later"
  | "unsupported_device"
  | "unknown"

const FAILURE_CATEGORIES: Record<string, AttestationFailureCategory> = {
  APPATTEST_INTEGRITY_API_NOT_AVAILABLE: "play_services",
  APPATTEST_INTEGRITY_PLAY_STORE_NOT_FOUND: "play_services",
  APPATTEST_INTEGRITY_PLAY_STORE_ACCOUNT_NOT_FOUND: "play_services",
  APPATTEST_INTEGRITY_PLAY_SERVICES_NOT_FOUND: "play_services",
  APPATTEST_INTEGRITY_PLAY_STORE_VERSION_OUTDATED: "play_services",
  APPATTEST_INTEGRITY_PLAY_SERVICES_VERSION_OUTDATED: "play_services",
  APPATTEST_INTEGRITY_APP_NOT_INSTALLED: "not_from_play",
  APPATTEST_INTEGRITY_APP_UID_MISMATCH: "not_from_play",
  APPATTEST_INTEGRITY_NETWORK_ERROR: "network",
  APPATTEST_INTEGRITY_TIMEOUT: "network",
  APPATTEST_DECRYPT_FAILED: "network",
  APPATTEST_TIMEOUT: "network",
  FACEMATCH_ATTESTATION_TIMEOUT: "network",
  APPATTEST_INTEGRITY_TOO_MANY_REQUESTS: "try_later",
  APPATTEST_INTEGRITY_GOOGLE_SERVER_UNAVAILABLE: "try_later",
  APPATTEST_INTEGRITY_CLIENT_TRANSIENT_ERROR: "try_later",
  APPATTEST_INTEGRITY_INTERNAL_ERROR: "try_later",
  APPATTEST_INTEGRITY_CANNOT_BIND_TO_SERVICE: "try_later",
  APPATTEST_KEY_GENERATION_FAILED: "unsupported_device",
}

export function classifyAttestationFailure(code?: string): AttestationFailureCategory {
  if (!code) return "unknown"
  if (/^APPATTEST_DECRYPT_HTTP_5\d\d$/.test(code)) return "try_later"
  return FAILURE_CATEGORIES[code] ?? "unknown"
}

const FAILURE_MESSAGE_KEYS: Record<AttestationFailureCategory, string> = {
  play_services: "facematch.attestationErrors.playServices",
  not_from_play: "facematch.attestationErrors.notFromPlay",
  network: "facematch.attestationErrors.network",
  try_later: "facematch.attestationErrors.tryLater",
  unsupported_device: "facematch.attestationErrors.unsupportedDevice",
  unknown: "facematch.attestationErrors.unknown",
}

export function getAttestationFailureMessage(category: AttestationFailureCategory): string {
  return t(FAILURE_MESSAGE_KEYS[category])
}

export type AndroidAttestationTelemetry = {
  security_level?: string
  os_version?: number
  os_patch_level?: string
  device_locked?: boolean
  verified_boot_state?: AndroidVerifiedBootState
  root_key?: string
  chain?: string
  app_recognition_verdict?: string
  device_verdicts?: string
  app_licensing_verdict?: string
}

const describeCertificate = ({ publicKeyAlgorithm, signedBy }: CertificateSignatureInfo) =>
  `${publicKeyAlgorithm.curve ?? publicKeyAlgorithm.algorithm}/${signedBy.algorithm}`

/**
 * Summarises an Android attestation for reporting: the key attestation facts that decide
 * whether a device would pass a stricter check, and the Play Integrity verdict labels.
 * Leaves out anything that identifies the device, such as certificate serial numbers.
 */
export function getAndroidAttestationTelemetry(
  attestation: Uint8Array,
): AndroidAttestationTelemetry {
  const attestationData = JSON.parse(Buffer.from(attestation).toString("utf-8"))
  const certificates: Uint8Array[] = (attestationData.keyAttestation?.certificates ?? []).map(
    (certB64: string) => Buffer.from(certB64, "base64"),
  )
  const telemetry: AndroidAttestationTelemetry = {}

  if (certificates.length > 0) {
    const credential = extractAndroidCredentialMetadata(certificates[0])
    telemetry.security_level = credential.attestationSecurityLevel.name
    telemetry.os_version = credential.osVersion?.value
    telemetry.os_patch_level = credential.osPatchLevel?.formatted
    telemetry.device_locked = credential.rootOfTrust?.deviceLocked
    telemetry.verified_boot_state = credential.rootOfTrust?.verifiedBootState
  }
  if (certificates.length > 1) {
    const root = extractCertificateSignatureInfo(certificates[certificates.length - 1])
    telemetry.root_key = root.publicKeyAlgorithm.algorithm
    telemetry.chain = certificates
      .slice(1, -1)
      .map((cert) => describeCertificate(extractCertificateSignatureInfo(cert)))
      .join(">")
  }

  if (attestationData.integrityToken) {
    const token = JSON.parse(
      Buffer.from(attestationData.integrityToken, "base64").toString("utf-8"),
    ).decryptedToken
    telemetry.app_recognition_verdict = token?.appIntegrity?.appRecognitionVerdict
    telemetry.device_verdicts = token?.deviceIntegrity?.deviceRecognitionVerdict?.join(",")
    telemetry.app_licensing_verdict = token?.accountDetails?.appLicensingVerdict
  }

  return telemetry
}
