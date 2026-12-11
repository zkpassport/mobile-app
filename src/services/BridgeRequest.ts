import { BRIDGE_REQUEST_STORAGE_MAX_REQUESTS } from "@/lib/constants"
import { StorageService } from "./StorageService"
import { KeyPair, BridgeInterface } from "@obsidion/bridge"
import { hexToUint8Array, uint8ArrayToHex } from "@zkpassport/utils"

const STORAGE_KEY = "@zkpassport:bridge_requests"

// Storage for bridge requests
export interface BridgeRequestData {
  pubkey: string
  keyPair: {
    publicKey: string
    privateKey: string
  }
  domain: string
  // Missing on sessions stored before the origin was recorded
  origin?: string
}

export interface StoredSession {
  keyPair: KeyPair
  origin: string
}

// This class is used to store bridge requests in storage, allowing them to be resumed if a user rescans a QR code.
// Currently, we store the last five bridge requests. This is arbitrary and can be changed.

export class BridgeRequestStorage {
  private maxRequests: number = BRIDGE_REQUEST_STORAGE_MAX_REQUESTS
  private requests: BridgeRequestData[] = []
  private storage: StorageService

  constructor(storage: StorageService) {
    this.storage = storage
  }

  /**
   * Load stored bridge requests from storage
   */
  async load(): Promise<void> {
    try {
      const stored = await this.storage.getItem(STORAGE_KEY)
      if (stored) {
        this.requests = JSON.parse(stored)
        console.log(`Loaded ${this.requests.length} bridge request(s) from storage`)
      }
    } catch (error) {
      console.error("Failed to load bridge requests from storage:", error)
      this.requests = []
    }
  }

  /**
   * Save bridge requests to storage
   */
  private async _save(): Promise<void> {
    try {
      await this.storage.setItem(STORAGE_KEY, JSON.stringify(this.requests))
      console.log(`Saved ${this.requests.length} bridge request(s) to storage`)
    } catch (error) {
      console.error("Failed to save bridge requests to storage:", error)
    }
  }

  /**
   * Find a stored session by pubkey. Only sessions that recorded an origin can be resumed.
   * @param pubkey The public key to search for
   * @param domain The domain to search for
   * @returns The session if found, undefined otherwise, with the keypair as uint8Array KeyPair
   */
  findSession(pubkey: string, domain: string): StoredSession | undefined {
    const request = this.requests.find((r) => r.pubkey === pubkey && r.domain === domain)
    if (!request?.origin) {
      return undefined
    }
    return {
      keyPair: {
        publicKey: hexToUint8Array(request.keyPair.publicKey),
        privateKey: hexToUint8Array(request.keyPair.privateKey),
      },
      origin: request.origin,
    }
  }

  /**
   * Add a new bridge request. Maintains FIFO queue of maxRequests items.
   * @param pubkey The public key of the bridge creator
   * @param keyPair The keypair used for this bridge connection
   */
  private async _addRequest(
    pubkey: string,
    keyPair: { publicKey: string; privateKey: string },
    domain: string,
    origin: BridgeRequestData["origin"],
  ): Promise<void> {
    // Check if this pubkey already exists
    const existingIndex = this.requests.findIndex((r) => r.pubkey === pubkey && r.domain === domain)

    if (existingIndex !== -1) {
      // Update existing request and move it to the end (most recent)
      this.requests.splice(existingIndex, 1)
    }

    // Add new request
    this.requests.push({ pubkey, keyPair, domain, origin })

    // Maintain max size - remove oldest if we exceed the limit
    if (this.requests.length > this.maxRequests) {
      const removed = this.requests.shift()
      console.log(`Removed oldest bridge request (pubkey: ${removed?.pubkey.substring(0, 10)}...)`)
    }

    await this._save()
  }

  /**
   * Store a bridge's keypair directly from BridgeInterface
   * @param bridge The bridge instance to extract keypair from
   * @param pubkey The public key to use as identifier
   * @param origin The origin verified for this session
   */
  async storeSession(
    bridge: BridgeInterface,
    pubkey: string,
    domain: string,
    origin: BridgeRequestData["origin"],
  ): Promise<void> {
    const bridgeKeyPair = bridge.getKeyPair()
    await this._addRequest(
      pubkey,
      {
        publicKey: uint8ArrayToHex(bridgeKeyPair.publicKey),
        privateKey: uint8ArrayToHex(bridgeKeyPair.privateKey),
      },
      domain,
      origin,
    )
  }

  /**
   * Remove a stored session, so the next scan connects fresh
   */
  async remove(pubkey: string, domain: string): Promise<void> {
    this.requests = this.requests.filter((r) => !(r.pubkey === pubkey && r.domain === domain))
    await this._save()
  }

  async clear(): Promise<void> {
    this.requests = []
    await this.storage.removeItem(STORAGE_KEY)
  }
}
