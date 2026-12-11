// Diff-test ORACLE: emits the attestation-derived facematch circuit inputs from the
// fixture, as ground truth for the Rust port (modules/facematch input-gen).
// Run: npx jest tests/facematch/oracle.test.ts
// Output: /tmp/facematch-oracle.json  (hex arrays + lengths)
import * as fs from "fs"
import {
  getTbsBytes,
  getPublicKeyCoordinates,
  getSignatureBytesFromCertificate,
} from "../../src/services/facematch/circuit-input-generator"
import {
  parseAppleKeyAttestation,
  getEnvironmentFromAuthData,
  getAppIdFromCertificate,
  parseAttestationClientData,
  packAndHashPoseidon2,
  hashFaceprintPoseidon2,
} from "../../src/services/facematch/utils"
import {
  APPLE_AA_ROOT_CA_PUBKEY_X,
  APPLE_AA_ROOT_CA_PUBKEY_Y,
} from "../../src/services/facematch/types"
import fixture from "../fixtures/facematch-attestation.json"

const hex = (a: Uint8Array | number[]) => Buffer.from(a as any).toString("hex")

describe("facematch oracle", () => {
  it("dumps attestation-derived inputs", async () => {
    const attBytes = new Uint8Array(Buffer.from(fixture.attestation, "base64"))
    const clientData = new Uint8Array(Buffer.from(fixture.client_data, "base64"))

    const attestation = parseAppleKeyAttestation(attBytes)
    const [credentialDer, intermediateDer] = attestation.attStmt.x5c

    const root_key = new Uint8Array([...APPLE_AA_ROOT_CA_PUBKEY_X, ...APPLE_AA_ROOT_CA_PUBKEY_Y])
    const intermediate_sig = getSignatureBytesFromCertificate(intermediateDer)
    const intermediate_tbs = getTbsBytes(intermediateDer)
    const [ix, iy] = getPublicKeyCoordinates(intermediateDer)
    const intermediate_key = new Uint8Array([...ix, ...iy])
    const credential_tbs = getTbsBytes(credentialDer)
    const credential_sig = getSignatureBytesFromCertificate(credentialDer)
    const auth_data = attestation.authData
    const client_data_hash = await packAndHashPoseidon2(clientData)
    const env = getEnvironmentFromAuthData(attestation.authData)
    const app_id = getAppIdFromCertificate(credentialDer)
    const mode = parseAttestationClientData(clientData).attestationData?.faceMatch?.mode

    const out = {
      root_key: hex(root_key),
      intermediate_sig: hex(intermediate_sig),
      intermediate_tbs: hex(intermediate_tbs),
      intermediate_tbs_len: intermediate_tbs.length,
      intermediate_key: hex(intermediate_key),
      credential_sig: hex(credential_sig),
      credential_tbs: hex(credential_tbs),
      credential_tbs_len: credential_tbs.length,
      auth_data: hex(auth_data),
      auth_data_len: auth_data.length,
      client_data: hex(clientData),
      client_data_len: clientData.length,
      client_data_hash: (client_data_hash as number[]).map((n) => n),
      environment: env,
      app_id,
      facematch_mode: mode,
    }
    fs.writeFileSync("/tmp/facematch-oracle.json", JSON.stringify(out, null, 2))
    expect(out.intermediate_tbs_len).toBeGreaterThan(0)
    expect(out.credential_tbs_len).toBeGreaterThan(0)
    // eslint-disable-next-line no-console
    console.log("wrote /tmp/facematch-oracle.json", {
      itbs: out.intermediate_tbs_len,
      ctbs: out.credential_tbs_len,
      auth: out.auth_data_len,
      cd: out.client_data_len,
      env,
      app_id,
      mode,
    })
  })

  it("dumps faceprint hash oracle", async () => {
    // Deterministic 512-float faceprint with negatives + a -0 to exercise f32-BE + -0 normalization.
    const faceprint: number[] = []
    for (let i = 0; i < 512; i++) faceprint.push((i - 256) * 0.013)
    faceprint[7] = -0
    const hash = await hashFaceprintPoseidon2(faceprint)
    fs.writeFileSync(
      "/tmp/facematch-faceprint-oracle.json",
      JSON.stringify({ faceprint, hash: hex(hash), hash_len: hash.length }, null, 2),
    )
    expect(hash.length).toBeGreaterThan(0)
  })
})
