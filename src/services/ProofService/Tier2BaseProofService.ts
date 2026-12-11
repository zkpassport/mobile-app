import {
  ATTESTED_ID_CIRCUIT_NAME,
  VerificationMethod,
  getAttestedIdAndroidCircuitName,
  getVerificationMethodForPassport,
  PackagedCircuit,
  PassportViewModel,
  CircuitManifest,
  ProofResult,
} from "@zkpassport/utils"
import type { RegistryClient } from "@zkpassport/registry"
import {
  getAttestedIdAndroidCommittedInputs,
  getAttestedIdCommittedInputs,
  getPackagedCircuit,
} from "@/lib/circuit-matcher"
import { setupCircuit, generateProof } from "@/lib/noir"
import { getPassportUniqueId, needsLowMemoryProver } from "@/lib"
import { CircuitError, CircuitErrorSubType, ZKPassportError } from "@/types/Error"
import { onProgressEvents, ProofGenerationParams } from "@/types/ProofService"
import { FaceMatchMode } from "@/services/facematch/asn"
import {
  ATTESTED_ID_ATTESTATION_RENEWAL_AGE_MS,
  AttestationContainer,
  FaceMatchService,
} from "@/services/facematch/facematch"
import { describeAndroidAttestationChain } from "@/services/facematch/circuit-input-generator"
import { DiskStorageService } from "@/services/StorageService"
import {
  generateAttestedIdAndroidCircuitInputs,
  generateAttestedIdCircuitInputs,
  type AttestedIdAndroidCircuitInputs,
  type AttestedIdCircuitInputs,
} from "@/services/tier2/attestedIdInputs"

export const TIER2_PROOF_NAME = "attested_id_subproof"

export enum Tier2Errors {
  AttestationMissing = "No face scan attestation is stored for this passport, scan your face again",
  SchemeNotProvable = "Camera-read IDs can't be proven on this platform yet",
  CircuitNotFound = "The attested ID circuit is not in the circuit manifest",
  FailedInputs = "Failed to build the attested ID circuit inputs",
  CircuitSetupFailed = "Failed to set up the attested ID circuit",
  ProofGenerationFailed = "Failed to generate the attested ID proof",
}

/**
 * The base proof of a Tier 2 verification. A passport read by camera has no chip, so in place
 * of the three chip proofs (DSC, ID data, integrity) a single proof verifies the device's
 * attestation (App Attest on iOS, key attestation and Play Integrity on Android) of the DG1 it
 * read and the strict face match against the portrait, and outputs the same commitment the
 * integrity proof would. The disclosure proofs then run unchanged on top of it.
 */

export class Tier2BaseProofService {
  private static instance: Tier2BaseProofService

  private constructor() {}

  public static getInstance(): Tier2BaseProofService {
    if (!Tier2BaseProofService.instance) {
      Tier2BaseProofService.instance = new Tier2BaseProofService()
    }
    return Tier2BaseProofService.instance
  }

  /**
   * The ID's strict face scan attestation, made when it was added or renewed by a later scan,
   * while recent enough for the verifier to take
   */
  private async getStoredAttestation(passport: PassportViewModel): Promise<AttestationContainer> {
    // Loaded here rather than at import, so the proof services don't pull in the native module
    const AppAttest = require("modules/app-attest-module").default
    const facematch = new FaceMatchService({
      storage: new DiskStorageService(),
      appAttest: AppAttest,
    })
    const attestation = await facematch.getStoredAttestation(
      getPassportUniqueId(passport),
      FaceMatchMode.strict,
      ATTESTED_ID_ATTESTATION_RENEWAL_AGE_MS,
    )
    if (!attestation) {
      throw new CircuitError(
        CircuitErrorSubType.MissingAttestation,
        Tier2Errors.AttestationMissing,
        { circuit_name: ATTESTED_ID_CIRCUIT_NAME },
      )
    }
    return attestation
  }

  /**
   * The circuit that proves the passport's scheme; on Android, the one for its attestation chain.
   * The EVM variant commits to the attestation with SHA-256, for an outer proof verified on chain.
   */
  private getCircuitName(
    passport: PassportViewModel,
    attestation: AttestationContainer,
    evm: boolean,
  ) {
    const suffix = evm ? "_evm" : ""
    switch (getVerificationMethodForPassport(passport)) {
      case VerificationMethod.ATTESTED_CAPTURE_IOS:
        return ATTESTED_ID_CIRCUIT_NAME + suffix
      case VerificationMethod.ATTESTED_CAPTURE_ANDROID:
        return (
          getAttestedIdAndroidCircuitName(describeAndroidAttestationChain(attestation)) + suffix
        )
      default:
        return undefined
    }
  }

  private async getCircuit(
    passport: PassportViewModel,
    attestation: AttestationContainer,
    circuitManifest: CircuitManifest,
    registryClient: RegistryClient,
    evm: boolean,
  ): Promise<PackagedCircuit> {
    const scheme = getVerificationMethodForPassport(passport)
    const circuitName = this.getCircuitName(passport, attestation, evm)
    if (!circuitName) {
      throw new CircuitError(CircuitErrorSubType.CircuitNotFound, Tier2Errors.SchemeNotProvable, {
        circuit_name: `attested_id (scheme ${scheme})`,
      })
    }
    const circuit = await getPackagedCircuit(circuitName, circuitManifest, registryClient)
    if (!circuit) {
      throw new CircuitError(CircuitErrorSubType.CircuitNotFound, Tier2Errors.CircuitNotFound, {
        circuit_name: circuitName,
      })
    }
    return circuit
  }

  private async getInputs(
    attestation: AttestationContainer,
    passport: PassportViewModel,
    salt: bigint,
  ): Promise<AttestedIdCircuitInputs | AttestedIdAndroidCircuitInputs> {
    try {
      return getVerificationMethodForPassport(passport) ===
        VerificationMethod.ATTESTED_CAPTURE_ANDROID
        ? await generateAttestedIdAndroidCircuitInputs(attestation, passport, salt)
        : await generateAttestedIdCircuitInputs(attestation, passport, salt)
    } catch (error) {
      throw new CircuitError(CircuitErrorSubType.ProofGenerationFailed, Tier2Errors.FailedInputs, {
        circuit_name: ATTESTED_ID_CIRCUIT_NAME,
        error_details: error,
      })
    }
  }

  private async setup(circuit: PackagedCircuit): Promise<string> {
    try {
      return (await setupCircuit(circuit, needsLowMemoryProver(circuit.size))) as string
    } catch (error) {
      if (error instanceof ZKPassportError) throw error
      throw new CircuitError(
        CircuitErrorSubType.ProofGenerationFailed,
        Tier2Errors.CircuitSetupFailed,
        { circuit_name: ATTESTED_ID_CIRCUIT_NAME, error_details: error },
      )
    }
  }

  private async prove(
    inputs: AttestedIdCircuitInputs | AttestedIdAndroidCircuitInputs,
    circuitId: string,
    vkey: string,
  ) {
    try {
      return await generateProof(inputs, circuitId, vkey)
    } catch (error) {
      throw new CircuitError(
        CircuitErrorSubType.ProofGenerationFailed,
        Tier2Errors.ProofGenerationFailed,
        { circuit_name: ATTESTED_ID_CIRCUIT_NAME, error_details: error },
      )
    }
  }

  /**
   * Generates the attested ID proof. Returned as a one-element array, since it takes the
   * place of the base subproofs everywhere. `evm` proves the variant an on-chain outer proof
   * takes, which is made per request rather than cached.
   */
  public async generateBaseSubproofs(
    params: ProofGenerationParams & {
      evm?: boolean
      onTimingOperation?: (proofType: string, isEnd?: boolean) => void
      onError?: (
        error: ZKPassportError,
        proofType: string,
      ) => Promise<{ handled: boolean; shouldReturn: boolean }>
    },
  ): Promise<ProofResult[]> {
    const { passport, salt, circuitManifest, registryClient, onProgress, updateSettings } = params
    params.onTimingOperation?.(TIER2_PROOF_NAME)
    try {
      const attestation = await this.getStoredAttestation(passport)
      const circuit = await this.getCircuit(
        passport,
        attestation,
        circuitManifest,
        registryClient,
        params.evm ?? false,
      )

      if (updateSettings) {
        await updateSettings({ generatingBaseSubproofs: true, circuitBeingProven: circuit.name })
      }
      const progress = (stage: onProgressEvents) => ({
        circuitName: circuit.name,
        circuitSize: circuit.size,
        stage,
        proofIndex: 1,
        totalProofs: 1,
      })
      onProgress?.(onProgressEvents.Start, progress(onProgressEvents.Start))

      const circuitId = await this.setup(circuit)
      const inputs = await this.getInputs(attestation, passport, BigInt(salt))
      const proofResult = await this.prove(inputs, circuitId, circuit.vkey)

      onProgress?.(onProgressEvents.Complete, progress(onProgressEvents.Complete))
      params.onTimingOperation?.(TIER2_PROOF_NAME, true)

      return [
        {
          proof: proofResult.proofWithPublicInputs,
          vkeyHash: circuit.vkey_hash,
          version: circuitManifest.version as `${number}.${number}.${number}`,
          name: circuit.name,
          // The verifier recomputes the param commitment from these, as it does for facematch
          committedInputs:
            "current_date" in inputs
              ? { attested_id_android: getAttestedIdAndroidCommittedInputs(inputs) }
              : { attested_id_ios: getAttestedIdCommittedInputs(inputs) },
        },
      ]
    } catch (error) {
      if (params.onError && error instanceof ZKPassportError) {
        await params.onError(error, TIER2_PROOF_NAME)
      }
      throw error
    }
  }
}

export default Tier2BaseProofService
