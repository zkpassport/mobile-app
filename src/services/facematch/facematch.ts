import AsyncStorage from "@react-native-async-storage/async-storage"
import { DiskStorageService, type StorageService } from "../StorageService"
import {
  AlgorithmIdentifier,
  AttestationData,
  AttestationType,
  type CosineScore,
  DigestInfo,
  FaceMatchAttestation,
  FaceMatchMode,
  OID_SHA1,
  OID_SHA224,
  OID_SHA256,
  OID_SHA384,
  OID_SHA512,
  ZKPassportAppAttest,
} from "./asn"
import type { AppAttestModule } from "./types"
import {
  getAppIdFromCertificate,
  getEnvironmentFromAuthData,
  hashFaceprintPoseidon2,
  msgFromError,
  packAndHashPoseidon2,
  parseAppleKeyAttestation,
  parseAndroidIntegrityAttestation,
  serializeAttestation,
  isAndroidAttestation,
} from "./utils"

/**
 * Detects hash algorithm OID based on hash length
 */
function getHashAlgorithmOID(hashLength: number): string {
  switch (hashLength) {
    case 20:
      return OID_SHA1
    case 28:
      return OID_SHA224
    case 32:
      return OID_SHA256
    case 48:
      return OID_SHA384
    case 64:
      return OID_SHA512
    default:
      throw new Error(
        `Unsupported hash length: ${hashLength} bytes. Supported lengths: 20 (SHA-1), 28 (SHA-224), 32 (SHA-256), 48 (SHA-384), 64 (SHA-512)`,
      )
  }
}

// Utility to build a fixed-length tuple
type Tuple<T, N extends number, R extends unknown[] = []> = R["length"] extends N
  ? R
  : Tuple<T, N, [T, ...R]>
// 512-D faceprint
export type Faceprint = Tuple<number, 512>

// How long a stored key attestation can be reused before the app forces a new
// face scan
export const FACEMATCH_ATTESTATION_TTL_MS = 30 * 24 * 60 * 60 * 1000

/**
 * How long a camera-read ID's strict attestation can prove it. The outer circuits take one up to
 * 30 days old, dated by the Android integrity token or the iOS certificate's notBefore day (up to
 * a day before the scan); two days short of that leaves room for both and for a slow proof.
 */
export const ATTESTED_ID_ATTESTATION_MAX_AGE_MS = 28 * 24 * 60 * 60 * 1000

/**
 * When a stored attestation is renewed, by its storing time: a day before the max age, as the
 * proof it gives is dated up to a day earlier (the certificate's notBefore day). Renewing it only
 * at the max age left up to a day in which every request proved again from it, each proof as old.
 */
export const ATTESTED_ID_ATTESTATION_RENEWAL_AGE_MS =
  ATTESTED_ID_ATTESTATION_MAX_AGE_MS - 24 * 60 * 60 * 1000

/**
 * Parameters for creating a facematch attestation client data
 */
export interface CreateAttestationClientDataParams {
  appVersion: string
  dg2HashNormalized: Uint8Array
  faceprint: Faceprint
  cosineAvgSimilarity: CosineScore
  cosineThreshold?: CosineScore
  mode: FaceMatchMode
  /** faceMatch unless given */
  attestationType?: AttestationType
}

export class AttestationContainer {
  constructor(
    public readonly attestation: Uint8Array,
    public readonly client_data: Uint8Array,
    public readonly dg2_hash: Uint8Array,
    public readonly app_id: string,
    public readonly environment: "development" | "production",
    public readonly assertion?: Uint8Array,
    public readonly integrity_token?: string,
  ) {}
  toJSON(): AttestationContainerJson {
    return {
      attestation: Buffer.from(this.attestation).toString("base64"),
      client_data: Buffer.from(this.client_data).toString("base64"),
      dg2_hash: Buffer.from(this.dg2_hash).toString("base64"),
      app_id: this.app_id,
      environment: this.environment,
      assertion: this.assertion ? Buffer.from(this.assertion).toString("base64") : undefined,
      integrity_token: this.integrity_token,
    }
  }
  static fromJSON(json: AttestationContainerJson): AttestationContainer {
    const requiredFields = ["attestation", "app_id", "environment", "dg2_hash", "client_data"]
    for (const field of requiredFields) {
      if (!json[field as keyof AttestationContainerJson])
        throw new Error(`Attestation container JSON missing required field: '${field}'`)
    }
    return new AttestationContainer(
      new Uint8Array(Buffer.from(json.attestation, "base64")),
      new Uint8Array(Buffer.from(json.client_data, "base64")),
      new Uint8Array(Buffer.from(json.dg2_hash, "base64")),
      json.app_id,
      json.environment as "development" | "production",
      json.assertion ? new Uint8Array(Buffer.from(json.assertion, "base64")) : undefined,
      json.integrity_token ? json.integrity_token : undefined,
    )
  }
}

export interface AttestationContainerJson {
  attestation: string
  client_data: string
  app_id: string
  environment: string
  dg2_hash: string
  assertion?: string
  integrity_token?: string
}

export interface FaceMatchServiceOptions {
  storage: StorageService
  appAttest: AppAttestModule
}

export class FaceMatchService {
  private readonly storage: StorageService
  private readonly appAttest: AppAttestModule

  constructor(options: Partial<FaceMatchServiceOptions> = {}) {
    this.storage = options.storage ?? new DiskStorageService()
    this.appAttest = options.appAttest!
  }

  async isSupported(): Promise<boolean> {
    try {
      return await this.appAttest.isSupported()
    } catch (error) {
      throw new FaceMatchError(`Failed to check if App Attest is supported`, "FACEMATCH_ERROR", {
        error,
      })
    }
  }

  private attestationStorageKey(instanceId: string, mode: FaceMatchMode): string {
    return `appattest.attestations.${instanceId}.${mode}`
  }

  async removeStoredAttestations(instanceId: string): Promise<void> {
    try {
      for (const mode of [FaceMatchMode.regular, FaceMatchMode.strict]) {
        await this.storage.removeItem(this.attestationStorageKey(instanceId, mode))
      }
    } catch (error) {
      throw new FaceMatchError(
        `Failed removing stored attestations for ${instanceId}: ${msgFromError(error)}`,
        "FACEMATCH_ERROR",
        {
          error,
        },
      )
    }
  }

  // Attest a face scan on a brand-new key: Apple allows attesting a key only once.
  async attestWithNewKey(
    instanceId: string,
    params: CreateAttestationClientDataParams,
  ): Promise<AttestationContainer> {
    let keyId: string
    try {
      keyId = await this.appAttest.generateKey()
    } catch (error) {
      throw new FaceMatchError(`Failed to generate key`, "FACEMATCH_ERROR", {
        error,
      })
    }
    const attestation = await this.generateKeyAttestationWithClientData(keyId, params)
    await this.storeAttestation(instanceId, attestation, params.mode)
    return attestation
  }

  private async generateKeyAttestationWithClientData(
    keyId: string,
    params: CreateAttestationClientDataParams,
  ): Promise<AttestationContainer> {
    const { dg2HashNormalized } = params
    try {
      const clientData = await FaceMatchService.createAttestationClientData(params)
      const clientDataDER = serializeAttestation(clientData)
      const clientDataHash = await packAndHashPoseidon2(clientDataDER)
      const clientDataHashB64 = Buffer.from(clientDataHash).toString("base64")

      console.log("Client Data:", clientData)
      console.log("Client Data Hash (Base64):", clientDataHashB64)
      console.log("Requesting key attestation for keyId:", keyId)
      const keyAttestation = await this.appAttest.attestKey(keyId, clientDataHashB64)

      // Check if this is an Android or iOS attestation
      const attestationDER = Uint8Array.from(Buffer.from(keyAttestation, "base64"))
      let appId: string | null = null
      let environment: "development" | "production" = "development"
      let integrityToken: string | undefined = undefined

      if (isAndroidAttestation(attestationDER)) {
        // Android Play Integrity attestation
        const androidResponse = parseAndroidIntegrityAttestation(keyAttestation)
        integrityToken = androidResponse.integrityToken
        appId = androidResponse.appId
        environment = androidResponse.environment as "development" | "production"
        console.log(`Android Play Integrity attestation: ${JSON.stringify(androidResponse)}`)
        console.log(`App ID from Play Integrity: ${appId}`)
        console.log(`Environment from Play Integrity: ${environment}`)
      } else {
        // iOS App Attest attestation
        const { authData, attStmt } = parseAppleKeyAttestation(attestationDER)
        appId = getAppIdFromCertificate(attStmt.x5c[0])
        environment = getEnvironmentFromAuthData(authData)
        console.log(`App ID from App Attest credential cert: ${appId}`)
        console.log(`Environment from App Attest auth data: ${environment}`)
      }

      if (!appId) {
        throw new FaceMatchError(`Failed to extract appId from attestation`, "FACEMATCH_ERROR")
      }
      if (!environment) {
        throw new FaceMatchError(
          `Failed to extract environment from attestation`,
          "FACEMATCH_ERROR",
        )
      }

      const attestationContainer = new AttestationContainer(
        attestationDER,
        clientDataDER,
        dg2HashNormalized,
        appId,
        environment,
        undefined,
        integrityToken,
      )

      return attestationContainer
    } catch (error) {
      throw new FaceMatchError(
        `Failed getting key attestation for keyId ${keyId}: ${msgFromError(error)}`,
        "FACEMATCH_ERROR",
        {
          key_id: keyId,
          error,
        },
      )
    }
  }

  /**
   * The stored attestation of a face scan, once older than `maxAgeMs` a new scan is wanted. A
   * camera-read ID's strict attestation is its credential, so it is read with no age limit.
   */
  async getStoredAttestation(
    instanceId: string,
    mode: FaceMatchMode,
    maxAgeMs: number = FACEMATCH_ATTESTATION_TTL_MS,
  ): Promise<AttestationContainer | null> {
    try {
      const data = await this.storage.getItem(this.attestationStorageKey(instanceId, mode))
      if (!data) return null
      const json = JSON.parse(data) as AttestationContainerJson & { stored_at?: number }
      const isReusable = !!json.stored_at && Date.now() - json.stored_at <= maxAgeMs
      if (!isReusable) {
        console.log("Stored facematch attestation expired, a face scan will renew it")
        return null
      }
      return AttestationContainer.fromJSON(json)
    } catch (error) {
      throw new FaceMatchError(
        `Failed checking existing key attestation for ${instanceId}: ${msgFromError(error)}`,
        "FACEMATCH_ERROR",
        {
          error,
        },
      )
    }
  }

  private async storeAttestation(
    instanceId: string,
    attestation: AttestationContainer,
    mode: FaceMatchMode,
  ): Promise<void> {
    try {
      const data = { ...attestation.toJSON(), stored_at: Date.now() }
      await this.storage.setItem(this.attestationStorageKey(instanceId, mode), JSON.stringify(data))
    } catch (error) {
      throw new FaceMatchError(
        `Failed storing key attestation for ${instanceId}: ${msgFromError(error)}`,
        "FACEMATCH_ERROR",
        {
          error,
        },
      )
    }
  }

  /**
   * Factory function to create facematch attestation client data
   */
  static async createAttestationClientData(
    params: CreateAttestationClientDataParams,
  ): Promise<ZKPassportAppAttest> {
    const {
      appVersion,
      dg2HashNormalized,
      faceprint,
      cosineAvgSimilarity,
      cosineThreshold,
      mode,
      attestationType = AttestationType.faceMatch,
    } = params
    // Hash faceprint of DG2 reference image
    const dg2FaceprintHash = await hashFaceprintPoseidon2(faceprint)
    // Create attestation data
    const faceMatchData = new FaceMatchAttestation({
      mode,
      dg2Hash: new DigestInfo({
        algorithm: new AlgorithmIdentifier({
          // Auto-detect hash algorithm based on length
          algorithm: getHashAlgorithmOID(dg2HashNormalized.byteLength),
        }),
        digest: dg2HashNormalized.buffer as ArrayBuffer,
      }),
      dg2FaceprintHash: dg2FaceprintHash.buffer as ArrayBuffer,
      cosineAvgSimilarity,
      cosineThreshold,
    })
    const attestationData = new AttestationData({
      faceMatch: faceMatchData,
    })
    // Create outer most AppAttest envelope
    return new ZKPassportAppAttest({
      version: 1,
      appVersion,
      attestationType,
      attestationData,
    })
  }
}

// Only storage is touched, so no attest module is needed here. A failure must
// never stop an ID from being removed.
export async function removeStoredFaceMatchAttestations(instanceIds: string[]): Promise<void> {
  try {
    const facematch = new FaceMatchService({ storage: new DiskStorageService() })
    for (const instanceId of instanceIds) {
      await facematch.removeStoredAttestations(instanceId)
    }
  } catch (error) {
    console.warn(`Failed removing stored facematch attestations: ${msgFromError(error)}`)
  }
}

// Older app versions stored attestations under App Attest key ids and often left them behind when
// an ID was deleted or the cache cleared. Nothing reads them now, so remove them all.
export async function removeLegacyFaceMatchRecords(): Promise<void> {
  try {
    const legacyStorageKeys = (await AsyncStorage.getAllKeys()).filter(
      (storageKey) =>
        storageKey.startsWith("appattest.key-ids.") ||
        storageKey.startsWith("appattest.key-attestations-by-key-id."),
    )
    if (legacyStorageKeys.length > 0) await AsyncStorage.multiRemove(legacyStorageKeys)
  } catch (error) {
    console.warn(
      `Failed removing facematch records from older app versions: ${msgFromError(error)}`,
    )
  }
}

// TODO: Add subtype?
export class FaceMatchError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly context?: Record<string, any>,
  ) {
    super(message)
    this.name = "FaceMatchError"
  }
  toJSON(): Record<string, any> {
    return {
      name: this.name,
      message: this.message,
      code: this.code,
      context: this.context,
      stack: this.stack,
    }
  }
}
