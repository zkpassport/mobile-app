import { NativeModules, Platform } from "react-native"

export type AppExit = {
  /** Android's exit reason, e.g. "CRASH_NATIVE", "LOW_MEMORY" or "USER_REQUESTED" */
  reason: string
  description: string | null
  foreground: boolean
  at: string
}

const CRASH_REASONS = ["CRASH", "CRASH_NATIVE", "ANR", "INITIALIZATION_FAILURE"]
// Android ending the app for these is our problem only while the app is on screen
const KILL_REASONS = ["LOW_MEMORY", "EXCESSIVE_RESOURCE_USAGE", "SIGNALED", "UNKNOWN"]

/** False when the user or Android closed the app, which no fix in the app can prevent */
export const isAppFault = (exit: AppExit) =>
  CRASH_REASONS.includes(exit.reason) || (exit.foreground && KILL_REASONS.includes(exit.reason))

/** How the first app process that ended after `since` (ms) ended; null on iOS and Android < 11 */
export async function getFirstExitAfter(since: number): Promise<AppExit | null> {
  if (Platform.OS !== "android") return null
  try {
    const exit = await NativeModules.AppExitModule.getFirstExitAfter(since)
    if (!exit) return null
    const { timestamp, ...rest } = exit
    return { ...rest, at: new Date(timestamp).toISOString() }
  } catch (error) {
    console.warn("Could not read the app exit:", error)
    return null
  }
}
