import { Platform } from "react-native"
import AsyncStorage from "@react-native-async-storage/async-storage"
import * as Application from "expo-application"
import { REQUEST_LINK_PATHS } from "@/lib/requestLink"

const CHECKED_STORAGE_KEY = "installReferrerChecked"

// The home screen can mount more than once (navigation replace after adding an ID);
// every mount must see the same result, so the read is cached for the app session.
let cachedRequestUrl: Promise<string | null> | null = null

/**
 * The verify page puts the request URL into the Play Store install referrer so
 * the request survives the app install. Read at most once per install.
 */
export function getInstallReferrerRequestUrl(): Promise<string | null> {
  cachedRequestUrl ??= readInstallReferrerRequestUrl()
  return cachedRequestUrl
}

async function readInstallReferrerRequestUrl(): Promise<string | null> {
  if (Platform.OS !== "android") return null
  try {
    if (await AsyncStorage.getItem(CHECKED_STORAGE_KEY)) return null
    await AsyncStorage.setItem(CHECKED_STORAGE_KEY, "true")
    const referrer = await Application.getInstallReferrerAsync()
    return extractRequestUrl(referrer)
  } catch {
    // Play Store missing or outdated — same as an organic install
    return null
  }
}

export function extractClipboardRequestLink(pasted: string): string | null {
  const requestUrl = toRequestUrl(pasted.trim())
  if (!requestUrl) return null
  const { pathname, search } = new URL(requestUrl)
  return `zkpassport://${pathname}${search}`
}

/**
 * Pull the request URL out of a raw referrer string; null when it is not a
 * ZKPassport request link. The verify page sets this key (cross-repo contract)
 * and still writes the canonical zkpassport.id/r form, so both hosts are accepted.
 */
export function extractRequestUrl(referrer: string): string | null {
  try {
    const requestUrl = new URLSearchParams(referrer).get("zkp_request_url")
    return requestUrl ? toRequestUrl(requestUrl) : null
  } catch {
    return null
  }
}

function toRequestUrl(requestUrl: string): string | null {
  try {
    const url = new URL(requestUrl)
    const isRequestHost =
      url.hostname === "zkpassport.id" || url.hostname === "verify.zkpassport.id"
    if (!isRequestHost || !REQUEST_LINK_PATHS.includes(url.pathname)) return null
    return requestUrl
  } catch {
    return null
  }
}

// The recovered request may reach the request-handling flow only once, even
// though several home screen mounts can hold it in state at the same time.
let requestHandled = false

export function markInstallReferrerRequestHandled() {
  requestHandled = true
}

export function wasInstallReferrerRequestHandled() {
  return requestHandled
}
