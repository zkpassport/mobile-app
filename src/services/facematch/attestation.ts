import { Platform } from "react-native"
import { sha256 } from "@noble/hashes/sha2.js"
import { calculateAttestedDigest, FacematchMode, PassportViewModel, Query } from "@zkpassport/utils"
import { getPassportUniqueId, getVersion } from "@/lib"
import { reportEvent } from "@/services/EventReportingService"
import { DiskStorageService } from "@/services/StorageService"
import {
  classifyAttestationFailure,
  getAndroidAttestationTelemetry,
  getAttestationFailureMessage,
} from "./attestation-diagnostics"
import { AttestationType, CosineScore, FaceMatchMode } from "./asn"
import { AttestationContainer, FaceMatchError, FaceMatchService, Faceprint } from "./facematch"
import { msgFromError } from "./utils"

export type FaceScan = {
  faceprint: Faceprint
  cosineAvgSimilarity: CosineScore
  cosineThreshold: CosineScore
}

/**
 * What a face scan is matched against and what its attestation commits to: the chip's DG2
 * for an ePassport, or the printed portrait for a passport read by camera.
 */
export type FaceSubject = {
  /** Keys the attestation in storage: the passport's unique id */
  id: string
  /** The reference photo, base64 */
  photo: string
  /** Hash the attestation commits to; null when the chip gave no DG2 hash */
  photoHash: Uint8Array | null
  /** attestedId for an ID read by camera, whose photoHash is the device's own digest */
  attestationType?: AttestationType
  /** Set for chip passports, so error reports can attach the ID */
  passport?: PassportViewModel
}

export function faceSubjectFromPassport(passport: PassportViewModel): FaceSubject {
  const dg2 = passport.dataGroups?.find((dg) => dg.groupNumber === 2)
  let photoHash: Uint8Array | null = dg2?.hash ? new Uint8Array(dg2.hash) : null
  let attestationType = AttestationType.faceMatch
  if (!photoHash && !passport.sod && passport.originalPhoto) {
    photoHash = attestedDigest(passport)
    attestationType = AttestationType.attestedId
  }
  return {
    id: getPassportUniqueId(passport),
    photo: passport.originalPhoto,
    photoHash,
    attestationType,
    passport,
  }
}

/**
 * The hash of the portrait a camera read matched. Decoded with Buffer, which takes the SDK's
 * base64 as it comes; this one function gives it to both the attestation and the circuit inputs.
 */
export function portraitHash(passport: PassportViewModel): Uint8Array {
  return sha256(Uint8Array.from(Buffer.from(passport.originalPhoto, "base64")))
}

/**
 * What the device attests for a passport read by camera, in the slot a chip's DG2 hash takes:
 * SHA-256 over the DG1 it read (padded as the circuits pad it) and the hash of the portrait it
 * matched. The attested_id circuit recomputes it from the committed DG1, which is what binds
 * the MRZ to the attestation.
 */
export function attestedDigest(passport: PassportViewModel): Uint8Array {
  const dg1 = passport.dataGroups?.find((dg) => dg.groupNumber === 1)?.value ?? []
  return calculateAttestedDigest(Uint8Array.from(dg1), portraitHash(passport))
}

/** The face-match mode a request asks for, or undefined when it asks for no face match. */
export function getRequestedFaceMatchMode(query?: Query | null): FacematchMode | undefined {
  return query?.facematch ? (query.facematch.mode ?? "strict") : undefined
}

// Loaded when needed rather than at import, so code that only reads attestations (the proof
// services, the circuit matcher) doesn't pull the native module into every screen and test
const appAttest = () => require("modules/app-attest-module").default

export async function getStoredStrictAttestation(
  passport: PassportViewModel,
): Promise<AttestationContainer | null> {
  const facematch = new FaceMatchService({
    storage: new DiskStorageService(),
    appAttest: appAttest(),
  })
  return facematch.getStoredAttestation(
    getPassportUniqueId(passport),
    FaceMatchMode.strict,
    Infinity,
  )
}

export async function canAttest(): Promise<boolean> {
  try {
    return await appAttest().isSupported()
  } catch {
    return false
  }
}

// The native modules time out their own steps sooner; this is the last resort that keeps the
// face screen from waiting forever on a step that never comes back
export const FACEMATCH_ATTESTATION_TIMEOUT_MS = 90_000

function withTimeout<T>(promise: Promise<T>, ms: number, makeError: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(makeError()), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

export async function attestFaceScan({
  subject,
  scan,
  mode,
  requestId,
}: {
  subject: FaceSubject
  scan: FaceScan
  mode: FacematchMode
  requestId?: string | null
}): Promise<AttestationContainer> {
  const startedAtMs = Date.now()
  try {
    if (!subject.photoHash) throw new Error("Error getting DG2 hash from passport")

    const facematch = new FaceMatchService({
      storage: new DiskStorageService(),
      appAttest: appAttest(),
    })

    const attestation = await withTimeout(
      facematch.attestWithNewKey(subject.id, {
        appVersion: getVersion(),
        dg2HashNormalized: subject.photoHash,
        faceprint: scan.faceprint,
        cosineAvgSimilarity: scan.cosineAvgSimilarity,
        cosineThreshold: scan.cosineThreshold,
        mode: FaceMatchMode[mode],
        attestationType: subject.attestationType,
      }),
      FACEMATCH_ATTESTATION_TIMEOUT_MS,
      () =>
        new FaceMatchError(
          `Attesting the face scan did not finish within ${FACEMATCH_ATTESTATION_TIMEOUT_MS / 1000}s`,
          "FACEMATCH_ATTESTATION_TIMEOUT",
        ),
    )
    reportAttestationGenerated(attestation, Date.now() - startedAtMs, false, requestId)
    return attestation
  } catch (error) {
    const reason =
      (error instanceof FaceMatchError ? error.context?.error?.code : undefined) ??
      (error as { code?: string })?.code ??
      "FACEMATCH_ERROR"
    const category = classifyAttestationFailure(reason)
    // Says which step gave up and after how long, which a frozen-screen report alone cannot
    reportEvent(
      "attestation_failed",
      { duration_ms: Date.now() - startedAtMs, reason, category },
      requestId,
    )
    // The user sees the message, so it says what to do; the technical cause goes in the context
    throw new FaceMatchError(
      getAttestationFailureMessage(category),
      error instanceof FaceMatchError ? error.code : "FACEMATCH_ERROR",
      { reason, category, detail: msgFromError(error) },
    )
  }
}

// Reporting must never block or fail the flow that attests, so guard it fully
export async function reportAttestationGenerated(
  attestation: AttestationContainer,
  durationMs: number,
  cached: boolean,
  requestId?: string | null,
) {
  try {
    const telemetry =
      Platform.OS === "android" ? getAndroidAttestationTelemetry(attestation.attestation) : {}
    reportEvent(
      "attestation_generated",
      { duration_ms: durationMs, cached, environment: attestation.environment, ...telemetry },
      requestId,
    )
  } catch (error) {
    console.warn(`Failed reporting attestation_generated: ${msgFromError(error)}`)
  }
}
