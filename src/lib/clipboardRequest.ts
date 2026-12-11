import { Platform } from "react-native"
import AsyncStorage from "@react-native-async-storage/async-storage"
import * as Application from "expo-application"
import ClipboardHint from "../../modules/clipboard-hint"

const HANDLED_STORAGE_KEY = "clipboardRequestHandledChangeCount"
const FRESH_INSTALL_WINDOW_MS = 60 * 60 * 1000

let changeCountAtStart: number | null = null

/**
 * The clipboard copy to offer as a request to resume, or null. The verify page copies the request
 * link when the user leaves for the App Store, so only a fresh install has one to pick up; an
 * installed app is opened by the link itself.
 */
export async function getClipboardRequestOffer(): Promise<number | null> {
  if (Platform.OS !== "ios" || !ClipboardHint) return null
  try {
    const installedAt = await Application.getInstallationTimeAsync()
    if (Date.now() - installedAt.getTime() > FRESH_INSTALL_WINDOW_MS) return null
    const { changeCount, hasLink } = await ClipboardHint.getLinkHint()
    // iOS asks to allow the paste when the copy was made after the app started
    changeCountAtStart ??= changeCount
    if (!hasLink || changeCount !== changeCountAtStart) return null
    const handled = await AsyncStorage.getItem(HANDLED_STORAGE_KEY)
    return handled === String(changeCount) ? null : changeCount
  } catch {
    return null
  }
}

export async function markClipboardRequestHandled(changeCount: number): Promise<void> {
  await AsyncStorage.setItem(HANDLED_STORAGE_KEY, String(changeCount)).catch(() => {})
}
