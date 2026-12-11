import {
  AADHAAR_CIRCUIT_NAME,
  getAadhaarCircuitInputs,
  type CircuitManifest,
  type PassportViewModel,
  type ProofResult,
} from "@zkpassport/utils"
import { getPackagedCircuit } from "@/lib/circuit-matcher"
import { setupCircuit, generateProof } from "@/lib/noir"
import { getIntegrityToDisclosureSalts, needsLowMemoryProver } from "@/lib"
import { CircuitError, CircuitErrorSubType, ZKPassportError } from "@/types/Error"
import { onProgressEvents, ProofGenerationParams } from "@/types/ProofService"
import type { RegistryClient } from "@zkpassport/registry"

export const AADHAAR_PROOF_NAME = "aadhaar_id_subproof"

export enum AadhaarErrors {
  CircuitNotFound = "The Aadhaar circuit is not in the circuit manifest",
  FailedInputs = "Failed to build the Aadhaar circuit inputs",
  CircuitSetupFailed = "Failed to set up the Aadhaar circuit",
  ProofGenerationFailed = "Failed to generate the Aadhaar proof",
}

const fail = (subType: CircuitErrorSubType, message: AadhaarErrors, error?: unknown) =>
  new CircuitError(subType, message, {
    circuit_name: AADHAAR_CIRCUIT_NAME,
    error_details: error,
  })

export class AadhaarBaseProofService {
  private static instance: AadhaarBaseProofService

  private constructor() {}

  public static getInstance(): AadhaarBaseProofService {
    if (!AadhaarBaseProofService.instance) {
      AadhaarBaseProofService.instance = new AadhaarBaseProofService()
    }
    return AadhaarBaseProofService.instance
  }

  private async getCircuit(circuitManifest: CircuitManifest, registryClient: RegistryClient) {
    const circuit = await getPackagedCircuit(AADHAAR_CIRCUIT_NAME, circuitManifest, registryClient)
    if (!circuit) throw fail(CircuitErrorSubType.CircuitNotFound, AadhaarErrors.CircuitNotFound)
    return circuit
  }

  private async getInputs(
    passport: PassportViewModel,
    salt: bigint,
    registryClient: RegistryClient,
  ) {
    try {
      const packagedCerts = await registryClient.getCertificates(undefined, { validate: false })
      return await getAadhaarCircuitInputs(
        passport,
        getIntegrityToDisclosureSalts(salt),
        packagedCerts,
      )
    } catch (error) {
      throw fail(CircuitErrorSubType.ProofGenerationFailed, AadhaarErrors.FailedInputs, error)
    }
  }

  public async generateBaseSubproofs(
    params: ProofGenerationParams & {
      onTimingOperation?: (proofType: string, isEnd?: boolean) => void
      onError?: (
        error: ZKPassportError,
        proofType: string,
      ) => Promise<{ handled: boolean; shouldReturn: boolean }>
    },
  ): Promise<ProofResult[]> {
    const { passport, salt, circuitManifest, registryClient, onProgress, updateSettings } = params
    params.onTimingOperation?.(AADHAAR_PROOF_NAME)
    try {
      const circuit = await this.getCircuit(circuitManifest, registryClient)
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

      let circuitId: string
      try {
        circuitId = (await setupCircuit(circuit, needsLowMemoryProver(circuit.size))) as string
      } catch (error) {
        if (error instanceof ZKPassportError) throw error
        throw fail(
          CircuitErrorSubType.ProofGenerationFailed,
          AadhaarErrors.CircuitSetupFailed,
          error,
        )
      }
      const inputs = await this.getInputs(passport, BigInt(salt), registryClient)
      let proofResult
      try {
        proofResult = await generateProof(inputs, circuitId, circuit.vkey)
      } catch (error) {
        throw fail(
          CircuitErrorSubType.ProofGenerationFailed,
          AadhaarErrors.ProofGenerationFailed,
          error,
        )
      }

      onProgress?.(onProgressEvents.Complete, progress(onProgressEvents.Complete))
      params.onTimingOperation?.(AADHAAR_PROOF_NAME, true)

      return [
        {
          proof: proofResult.proofWithPublicInputs,
          vkeyHash: circuit.vkey_hash,
          version: circuitManifest.version as `${number}.${number}.${number}`,
          name: circuit.name,
        },
      ]
    } catch (error) {
      if (params.onError && error instanceof ZKPassportError) {
        await params.onError(error, AADHAAR_PROOF_NAME)
      }
      throw error
    }
  }
}

export default AadhaarBaseProofService
