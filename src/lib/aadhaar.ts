import {
  aadhaarToPassportViewModel,
  decodeAadhaarQr,
  findUidaiPublicKey,
  getUidaiPublicKeys,
  isAadhaarPassport,
  parseAadhaarData,
  type PassportViewModel,
  type SupportedChain,
  type UidaiPublicKey,
} from "@zkpassport/utils"
import { trimWhiteBorderBase64 } from "../../modules/dg2-crop"
import { getVersion } from "@/lib"
import { createAppRegistryClient } from "@/lib/registry"
import { decodePng, encodePng, padAndEnlarge } from "@/lib/png"

export { isAadhaarPassport }

export type AadhaarQrErrorReason = "not_aadhaar" | "unknown_key" | "keys_unavailable"

export class AadhaarQrError extends Error {
  constructor(
    public readonly reason: AadhaarQrErrorReason,
    public readonly signedOn?: string,
  ) {
    super(
      reason === "not_aadhaar"
        ? "This is not an Aadhaar Secure QR code"
        : reason === "keys_unavailable"
          ? "UIDAI's keys could not be loaded from the Certificate Registry"
          : "This Aadhaar QR code was not signed by a UIDAI key this app knows",
    )
  }
}

const UIDAI_KEY_CHAINS: SupportedChain[] = ["ethereum", "ethereum_sepolia"]

export async function loadUidaiPublicKeys(): Promise<UidaiPublicKey[]> {
  const results = await Promise.allSettled(
    UIDAI_KEY_CHAINS.map(async (chain) =>
      getUidaiPublicKeys(
        await createAppRegistryClient(chain).getCertificates(undefined, { validate: false }),
      ),
    ),
  )
  const loaded = results.flatMap((result) => (result.status === "fulfilled" ? [result] : []))
  if (loaded.length === 0) throw new AadhaarQrError("keys_unavailable")
  const keys = new Map<string, UidaiPublicKey>()
  for (const { value } of loaded) for (const key of value) keys.set(key.modulus, key)
  return [...keys.values()]
}

// The ~60px JPEG 2000 photo is kept as a framed, enlarged PNG so the face detector finds the
// face; the proofs hash the original from the signed QR data
export async function aadhaarPassportFromQr(
  text: string,
  loadKeys: () => Promise<UidaiPublicKey[]> = loadUidaiPublicKeys,
): Promise<PassportViewModel> {
  let qr
  try {
    qr = decodeAadhaarQr(text)
  } catch {
    throw new AadhaarQrError("not_aadhaar")
  }
  const key = findUidaiPublicKey(qr, await loadKeys())
  if (!key) {
    let signedOn: string | undefined
    try {
      const data = parseAadhaarData(qr.signedData)
      signedOn = `${data.signedAt.slice(0, 4)}-${data.signedAt.slice(4, 6)}-${data.signedAt.slice(6, 8)}`
      console.warn(`[aadhaar] QR v${data.version} signed ${data.signedAt} by an unknown UIDAI key`)
    } catch {}
    throw new AadhaarQrError("unknown_key", signedOn)
  }
  const passport = aadhaarToPassportViewModel(qr, key)
  const png = framePhoto(await trimWhiteBorderBase64(passport.originalPhoto, 0))
  return {
    ...passport,
    photo: `data:image/png;base64,${png}`,
    originalPhoto: png,
    appVersion: getVersion(),
  }
}

const PHOTO_MARGIN = 0.5
const PHOTO_SIZE = 480

function framePhoto(pngBase64: string): string {
  const png = Uint8Array.from(atob(pngBase64), (c) => c.charCodeAt(0))
  const framed = encodePng(padAndEnlarge(decodePng(png), PHOTO_MARGIN, PHOTO_SIZE))
  let binary = ""
  for (let i = 0; i < framed.length; i += 0x8000) {
    binary += String.fromCharCode(...framed.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}
