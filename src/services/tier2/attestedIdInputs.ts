import { sha256 } from "@noble/hashes/sha2.js"
import { bytesToHex } from "@noble/hashes/utils.js"
import { DG1_INPUT_LENGTH, PassportViewModel } from "@zkpassport/utils"
import { getIntegrityToDisclosureSalts, getPassportUniqueId } from "@/lib"
import { isChiplessPassport } from "@/lib/chiplessPassport"
import { FaceMatchMode } from "@/services/facematch/asn"
import { attestedDigest, portraitHash } from "@/services/facematch/attestation"
import {
  parseAndroidAttestationInputs,
  parseAppleAttestationInputs,
  type AppleAttestationInputs,
} from "@/services/facematch/circuit-input-generator"
import { AttestationContainer, FaceMatchService } from "@/services/facematch/facematch"
import { parseAttestationClientData } from "@/services/facematch/utils"
import { DiskStorageService } from "@/services/StorageService"

/** The BN254 scalar field the circuits compute in; every Field input must be below it */
const FIELD_MODULUS = 21888242871839275222246405745257275088548364400416034343698204186575808495617n

// Fields go to the prover as hex. The public salt is a SHA-256, 256 bits, and the field has 254,
// so it is reduced first, as the prover would.
const toField = (value: bigint) => `0x${(value % FIELD_MODULUS).toString(16)}`

/**
 * Inputs of the `attested_id_ios` circuit: the base proof of a Tier 2 verification, where the
 * device's App Attest attestation of the camera-read DG1 and the matched portrait stands in for
 * the chip's signatures. Field names match the circuit's `main`.
 */
export interface AttestedIdCircuitInputs extends Omit<AppleAttestationInputs, "client_data_hash"> {
  salted_dg1: { salt: string; value: number[]; hash: string }
  expiry_date_salt: string
  dg2_hash_salt: string
  private_nullifier_salt: string
  portrait_hash: number[]
}

/** The ID side of the attested_id inputs, the same on both platforms */
function getAttestedIdentityInputs(
  attestation: AttestationContainer,
  passport: PassportViewModel,
  salt: bigint,
) {
  if (!isChiplessPassport(passport)) {
    throw new Error("The attested ID circuit is for passports read by camera")
  }
  const dg1 = passport.dataGroups.find((dg) => dg.groupNumber === 1)?.value
  if (!dg1 || dg1.length === 0 || dg1.length > DG1_INPUT_LENGTH) {
    throw new Error(`The passport needs a DG1 of up to ${DG1_INPUT_LENGTH} bytes`)
  }

  // The circuit recomputes this digest from the committed DG1 and compares it with the one the
  // device signed, so a stale attestation (made for another portrait or MRZ) fails here first.
  const faceMatch = parseAttestationClientData(attestation.client_data).attestationData?.faceMatch
  if (!faceMatch) throw new Error("The attestation holds no face match")
  const signedDigest = new Uint8Array(faceMatch.dg2Hash.digest)
  const expectedDigest = attestedDigest(passport)
  if (bytesToHex(signedDigest) !== bytesToHex(expectedDigest)) {
    throw new Error("The attestation was not made for this passport's DG1 and portrait")
  }

  const salts = getIntegrityToDisclosureSalts(salt)
  const paddedDg1 = new Array<number>(DG1_INPUT_LENGTH).fill(0)
  dg1.forEach((byte, i) => (paddedDg1[i] = byte))
  return {
    salted_dg1: { salt: toField(salts.dg1Salt), value: paddedDg1, hash: "0x0" },
    expiry_date_salt: toField(salts.expiryDateSalt),
    dg2_hash_salt: toField(salts.dg2HashSalt),
    private_nullifier_salt: toField(salts.privateNullifierSalt),
    portrait_hash: Array.from(portraitHash(passport)),
  }
}

export async function generateAttestedIdCircuitInputs(
  attestation: AttestationContainer,
  passport: PassportViewModel,
  salt: bigint,
): Promise<AttestedIdCircuitInputs> {
  const identity = getAttestedIdentityInputs(attestation, passport, salt)
  const { client_data_hash: _unused, ...attestationInputs } =
    await parseAppleAttestationInputs(attestation)
  return { ...attestationInputs, ...identity }
}

// The chain inputs are named per intermediate certificate, so only the ones read here are typed
export type AttestedIdAndroidCircuitInputs = Record<string, unknown> & {
  root_key: number[]
  environment: number
  revocation_root: string
  current_date: number
}

/**
 * When Play Integrity issued an Android attestation's token, in unix seconds (rounded down, as
 * the circuit reads it): the attested ID circuit outputs it as the attestation's date
 */
export function getIntegrityTokenTimestamp(attestation: AttestationContainer): number {
  if (!attestation.integrity_token) throw new Error("The attestation has no integrity token")
  const wrapper = JSON.parse(Buffer.from(attestation.integrity_token, "base64").toString("utf-8"))
  const token = JSON.parse(Buffer.from(wrapper.decryptedTokenBase64, "base64").toString("utf-8"))
  const millis = Number(token?.requestDetails?.timestampMillis)
  if (!Number.isFinite(millis)) throw new Error("The integrity token has no timestamp")
  return Math.floor(millis / 1000)
}

/**
 * Inputs of an `attested_id_android_*` circuit (the Play Integrity variant): the key attestation
 * chain and integrity verdict in place of App Attest, and the integrity token's date, which the
 * circuit requires and the outer proof checks is recent.
 */
export async function generateAttestedIdAndroidCircuitInputs(
  attestation: AttestationContainer,
  passport: PassportViewModel,
  salt: bigint,
): Promise<AttestedIdAndroidCircuitInputs> {
  const identity = getAttestedIdentityInputs(attestation, passport, salt)
  // The circuit takes no mode: it requires a strict face match
  const { facematch_mode: _mode, ...attestationInputs } =
    await parseAndroidAttestationInputs(attestation)
  return {
    ...attestationInputs,
    ...identity,
    current_date: getIntegrityTokenTimestamp(attestation),
  }
}

const tomlArray = (bytes: number[]) => `[${bytes.map((b) => `"${b}"`).join(", ")}]`

/** The inputs as a `Prover.toml`, so the circuit can be run with nargo and bb on a computer */
export function attestedIdInputsToProverToml(inputs: AttestedIdCircuitInputs): string {
  const { salted_dg1, ...rest } = inputs
  const lines = Object.entries(rest).map(([name, value]) =>
    Array.isArray(value) ? `${name} = ${tomlArray(value)}` : `${name} = "${value}"`,
  )
  lines.push(
    "",
    "[salted_dg1]",
    `hash = "${salted_dg1.hash}"`,
    `salt = "${salted_dg1.salt}"`,
    `value = ${tomlArray(salted_dg1.value)}`,
  )
  return lines.join("\n") + "\n"
}

/**
 * Development aid: prints the circuit inputs of the passport's stored attestation to the
 * console, to paste into `src/noir/bin/attested_id/ios/standard/Prover.toml` in the circuits
 * repo. Until the proof services generate Tier 2 proofs, this is how the circuit is exercised
 * with real device data.
 */
export async function logAttestedIdProverToml(passport: PassportViewModel): Promise<void> {
  try {
    // Loaded here rather than at import, so screens don't pull in the native module
    const AppAttest = require("modules/app-attest-module").default
    const facematch = new FaceMatchService({
      storage: new DiskStorageService(),
      appAttest: AppAttest,
    })
    const instanceId = getPassportUniqueId(passport)
    const attestation = await facematch.getStoredAttestation(
      instanceId,
      FaceMatchMode.strict,
      Infinity,
    )
    if (!attestation) {
      console.log("[tier2] No stored attestation for this passport")
      return
    }
    // Any salt works for a local run; the proof services will pick the real one. The app's
    // own salt is 31 bytes, so this one is too, which keeps it inside the field.
    const devSalt = BigInt("0x" + bytesToHex(sha256(new TextEncoder().encode(instanceId))).slice(2))
    const inputs = await generateAttestedIdCircuitInputs(attestation, passport, devSalt)
    console.log("[tier2] attested_id_ios Prover.toml (copy from the next line)\n")
    console.log(attestedIdInputsToProverToml(inputs))
  } catch (error) {
    console.log("[tier2] Could not build the attested_id inputs:", error)
  }
}
