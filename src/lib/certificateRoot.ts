import {
  AADHAAR_CIRCUIT_NAME,
  getAadhaarProofPublicInputCount,
  getCertificateRegistryRootFromAadhaarProof,
  getDSCProofPublicInputCount,
  getMerkleRootFromDSCProof,
  getProofData,
  type ProofResult,
} from "@zkpassport/utils"

export function getCertificateRootFromBaseProofs(proofs: ProofResult[]): bigint {
  const aadhaar = proofs.find((proof) => proof.name === AADHAAR_CIRCUIT_NAME)
  if (aadhaar) {
    return getCertificateRegistryRootFromAadhaarProof(
      getProofData(aadhaar.proof!, getAadhaarProofPublicInputCount()),
    )
  }
  const dsc = proofs.find((proof) => proof.name?.startsWith("sig_check_dsc"))!
  return getMerkleRootFromDSCProof(getProofData(dsc.proof!, getDSCProofPublicInputCount()))
}
