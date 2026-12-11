import {
  PackagedCircuit,
  CircuitManifest,
  ProofResult,
  OuterCircuitProof,
  getOuterCircuitProof,
  getOuterCircuitInputs,
  AADHAAR_CIRCUIT_NAME,
  getAadhaarOuterCircuitInputs,
  getAttestedOuterCircuitInputs,
  withRetry,
} from "@zkpassport/utils"
import type { RegistryClient } from "@zkpassport/registry"
import { getOuterCircuit, getPackagedCircuit } from "@/lib/circuit-matcher"
import { computeMerkleProof } from "@/lib/native-operations"
import { CircuitError, CircuitErrorSubType, ZKPassportError } from "@/types/Error"
import {
  createCloudProverError,
  getCloudProverErrorSubType,
  getVkeysAndPublicInputs,
  parseError,
} from "@/lib/errorUtils"
import {
  OuterProofParams,
  CloudProverResponse,
  CloudProverRequest,
  ProofNames,
  CloudProverMode,
  OuterProofErrors,
  DisclosureErrors,
  TimingEvents,
  ProofModeEnum,
} from "@/types/ProofService"

export class OuterProofService {
  private static instance: OuterProofService

  private constructor() {}

  public static getInstance(): OuterProofService {
    if (!OuterProofService.instance) {
      OuterProofService.instance = new OuterProofService()
    }
    return OuterProofService.instance
  }

  /**
   * Prepares outer circuit proof data for a given subproof
   */
  private async prepareOuterCircuitProof(
    subproof: ProofResult,
    circuit: PackagedCircuit,
    circuitManifest: CircuitManifest,
  ): Promise<OuterCircuitProof> {
    try {
      return await getOuterCircuitProof(subproof, circuit, circuitManifest, computeMerkleProof)
    } catch (error) {
      throw new CircuitError(
        CircuitErrorSubType.ProofGenerationFailed,
        OuterProofErrors.FailedToGetOuterCircuitInputs,
        {
          circuit_name: ProofNames.Outer,
          error_details: error,
        },
      )
    }
  }

  /**
   * Prepares the outer circuit proof for a base subproof, using the circuit named on the
   * subproof so the ID and its certificates don't have to be checked again
   */
  private async prepareBaseOuterCircuitProof(
    baseSubproofs: ProofResult[],
    namePrefix: ProofNames,
    circuitManifest: CircuitManifest,
    registryClient: RegistryClient,
  ): Promise<OuterCircuitProof> {
    const subproof = baseSubproofs.find((x) => x.name?.startsWith(namePrefix))
    if (!subproof?.name) {
      throw new CircuitError(
        CircuitErrorSubType.BaseSubproofError,
        OuterProofErrors.BaseSubproofNotFound,
        {
          circuit_name: ProofNames.Outer,
          error_details: `No base subproof found for ${namePrefix}`,
        },
      )
    }
    const circuit = await getPackagedCircuit(subproof.name, circuitManifest, registryClient)
    return await this.prepareOuterCircuitProof(subproof, circuit, circuitManifest)
  }

  private async useCloudProver(
    cloudProverUrl: string,
    outerCircuit: PackagedCircuit,
    outerCircuitInputs: any,
    mode: CloudProverMode,
  ): Promise<CloudProverResponse> {
    const request: CloudProverRequest = {
      bb_version: outerCircuit.bb_version,
      inputs: outerCircuitInputs,
      vkey: outerCircuit.vkey,
      circuit_root: outerCircuitInputs.circuit_registry_root,
      circuit_name: outerCircuit.name,
      recursive: mode === ProofModeEnum.Compressed,
      evm: mode === ProofModeEnum.CompressedEvm,
      disable_zk: mode === ProofModeEnum.CompressedEvm,
      circuit: {
        bytecode: outerCircuit.bytecode,
        abi: outerCircuit.abi,
        hash: outerCircuit.hash,
      },
    }

    try {
      const response = await withRetry(
        () =>
          fetch(`${cloudProverUrl}/prove`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify(request),
          }),
        3,
      )

      if (!response.ok) {
        // Read as text: an error page from the load balancer is not JSON
        const responseBody = await response.text()
        console.log("Error calling cloud prover: " + responseBody)
        const errorSubType = getCloudProverErrorSubType(new Error(responseBody))
        // Get commitments for the cloud prover error
        const commitments = getVkeysAndPublicInputs(outerCircuitInputs)

        // Throw the proper cloud prover error
        throw createCloudProverError(outerCircuit.name, errorSubType, {
          proverUrl: cloudProverUrl,
          responseHeader: response.status + " " + response.statusText,
          responseBody,
          vkeys: commitments?.vkeys,
          publicInputs: commitments?.publicInputs,
        })
      }

      return (await response.json()) as CloudProverResponse
    } catch (error) {
      // If this is already a ZKPassportError (like from the !response.ok case above), re-throw it
      if (error instanceof ZKPassportError) {
        throw error
      }

      // Otherwise, handle network/fetch failures
      console.log(
        "Error calling cloud prover for outer circuit compression: " +
          error +
          "\nProver URL: " +
          cloudProverUrl,
      )

      // Determine error subtype based on error message
      const errorSubType = getCloudProverErrorSubType(error)
      // Get commitments for error context
      const commitments = getVkeysAndPublicInputs(outerCircuitInputs)

      throw createCloudProverError(outerCircuit.name, errorSubType, {
        proverUrl: cloudProverUrl,
        originalError: parseError(error),
        vkeys: commitments?.vkeys,
        publicInputs: commitments?.publicInputs,
      })
    }
  }

  private async getOuterCircuit(
    disclosureProofsLength: number,
    circuitManifest: CircuitManifest,
    registryClient: RegistryClient,
    evm = false,
    singleBaseProof?: "attested_id" | "aadhaar_id",
  ): Promise<PackagedCircuit> {
    const outerCircuit = await getOuterCircuit(
      disclosureProofsLength,
      circuitManifest,
      registryClient,
      evm,
      singleBaseProof,
    )
    if (!outerCircuit) {
      throw new CircuitError(
        CircuitErrorSubType.CircuitNotFound,
        OuterProofErrors.OuterCircuitNotFound,
        {
          circuit_name: ProofNames.Outer,
          error_details: OuterProofErrors.OuterCircuitNotFound,
          expected_size: disclosureProofsLength,
        },
      )
    }
    return outerCircuit
  }

  private async getOuterCircuitInputs(
    cscToDscOuterCircuitProof: OuterCircuitProof,
    dscToIdOuterCircuitProof: OuterCircuitProof,
    integrityCheckOuterCircuitProof: OuterCircuitProof,
    disclosureOuterCircuitProofs: OuterCircuitProof[],
    circuitManifestRoot: string,
  ): Promise<any> {
    try {
      const outerCircuitInputs = await getOuterCircuitInputs(
        cscToDscOuterCircuitProof,
        dscToIdOuterCircuitProof,
        integrityCheckOuterCircuitProof,
        disclosureOuterCircuitProofs,
        circuitManifestRoot,
      )
      return outerCircuitInputs
    } catch (error) {
      throw new CircuitError(
        CircuitErrorSubType.ProofGenerationFailed,
        OuterProofErrors.FailedToGetOuterCircuitInputs,
        {
          circuit_name: ProofNames.Outer,
          error_details: error,
        },
      )
    }
  }

  private async getAttestedOuterCircuitInputs(
    attestedIdOuterCircuitProof: OuterCircuitProof,
    disclosureOuterCircuitProofs: OuterCircuitProof[],
    circuitManifestRoot: string,
    registryClient: RegistryClient,
  ): Promise<any> {
    try {
      // A camera-read ID uses no certificate, but the verifier checks this root as for a chip ID
      const certificateRegistryRoot = await registryClient.getLatestCertificateRoot()
      return getAttestedOuterCircuitInputs(
        attestedIdOuterCircuitProof,
        disclosureOuterCircuitProofs,
        circuitManifestRoot,
        certificateRegistryRoot,
      )
    } catch (error) {
      throw new CircuitError(
        CircuitErrorSubType.ProofGenerationFailed,
        OuterProofErrors.FailedToGetOuterCircuitInputs,
        {
          circuit_name: ProofNames.Outer,
          error_details: error,
        },
      )
    }
  }

  private getAadhaarOuterCircuitInputs(
    aadhaarIdOuterCircuitProof: OuterCircuitProof,
    disclosureOuterCircuitProofs: OuterCircuitProof[],
    circuitManifestRoot: string,
  ) {
    try {
      return getAadhaarOuterCircuitInputs(
        aadhaarIdOuterCircuitProof,
        disclosureOuterCircuitProofs,
        circuitManifestRoot,
      )
    } catch (error) {
      throw new CircuitError(
        CircuitErrorSubType.ProofGenerationFailed,
        OuterProofErrors.FailedToGetOuterCircuitInputs,
        {
          circuit_name: ProofNames.Outer,
          error_details: error,
        },
      )
    }
  }

  /**
   * Generates outer compression proof using cloud prover
   */
  public async generateOuterProof(params: OuterProofParams): Promise<ProofResult> {
    const {
      baseSubproofs,
      disclosureProofs,
      disclosureCircuits,
      circuitManifest,
      cloudProverUrl,
      mode,
      registryClient,
      onProgress,
    } = params

    // A camera-read ID has one attested ID base proof in place of the three chip ones, and an
    // Aadhaar one aadhaar_id proof
    const attestedIdProof = baseSubproofs.find((x) => x.name?.startsWith("attested_id"))
    const aadhaarIdProof = baseSubproofs.find((x) => x.name === AADHAAR_CIRCUIT_NAME)

    // Get outer circuit
    const outerCircuit = await this.getOuterCircuit(
      disclosureProofs.length,
      circuitManifest,
      registryClient,
      mode === ProofModeEnum.CompressedEvm,
      attestedIdProof ? "attested_id" : aadhaarIdProof ? "aadhaar_id" : undefined,
    )

    if (onProgress) {
      onProgress(TimingEvents.OuterCircuitInputsGeneration, { circuitName: outerCircuit.name })
    }

    // Prepare disclosure outer circuit proofs
    const disclosureOuterCircuitProofs: OuterCircuitProof[] = []
    for (const proof of disclosureProofs) {
      const disclosureCircuit = disclosureCircuits.find(
        (x) => x.circuit.name === proof.name,
      )?.circuit

      if (!disclosureCircuit) {
        throw new CircuitError(
          CircuitErrorSubType.CircuitNotFound,
          DisclosureErrors.DisclosureCircuitNotFound,
          {
            circuit_name: proof.name as string,
            error_details: DisclosureErrors.DisclosureCircuitNotFound,
          },
        )
      }

      const disclosureOuterCircuitProof = await this.prepareOuterCircuitProof(
        proof,
        disclosureCircuit,
        circuitManifest,
      )
      disclosureOuterCircuitProofs.push(disclosureOuterCircuitProof)
    }

    const outerCircuitInputs = aadhaarIdProof
      ? this.getAadhaarOuterCircuitInputs(
          await this.prepareBaseOuterCircuitProof(
            baseSubproofs,
            AADHAAR_CIRCUIT_NAME as ProofNames,
            circuitManifest,
            registryClient,
          ),
          disclosureOuterCircuitProofs,
          circuitManifest.root,
        )
      : attestedIdProof
        ? await this.getAttestedOuterCircuitInputs(
            await this.prepareBaseOuterCircuitProof(
              baseSubproofs,
              attestedIdProof.name as ProofNames,
              circuitManifest,
              registryClient,
            ),
            disclosureOuterCircuitProofs,
            circuitManifest.root,
            registryClient,
          )
        : await this.getOuterCircuitInputs(
            await this.prepareBaseOuterCircuitProof(
              baseSubproofs,
              ProofNames.SigCheckDsc,
              circuitManifest,
              registryClient,
            ),
            await this.prepareBaseOuterCircuitProof(
              baseSubproofs,
              ProofNames.SigCheckIdData,
              circuitManifest,
              registryClient,
            ),
            await this.prepareBaseOuterCircuitProof(
              baseSubproofs,
              ProofNames.DataIntegrity,
              circuitManifest,
              registryClient,
            ),
            disclosureOuterCircuitProofs,
            circuitManifest.root,
          )

    // Call cloud prover
    if (onProgress) {
      onProgress(TimingEvents.CloudProverStart, { circuitName: outerCircuit.name })
    }

    const { proof, public_inputs } = await this.useCloudProver(
      cloudProverUrl!,
      outerCircuit,
      outerCircuitInputs,
      mode,
    )

    if (onProgress) {
      onProgress(TimingEvents.CloudProverComplete, { circuitName: outerCircuit.name })
    }

    // Collect committed inputs from disclosure proofs, and a camera-read ID's device attestation,
    // which a Tier 2 outer proof commits to first
    const committedInputs = [attestedIdProof, ...disclosureProofs]
      .map((x) => x?.committedInputs)
      .reduce((acc, curr) => {
        if (curr) {
          return { ...acc, ...curr }
        }
        return acc
      }, {})

    return {
      proof: (public_inputs as string).concat(proof as string),
      vkeyHash: outerCircuit.vkey_hash,
      name: outerCircuit.name,
      version: circuitManifest.version as `${number}.${number}.${number}`,
      committedInputs,
    }
  }
}

export default OuterProofService
