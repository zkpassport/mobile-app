import { useEffect, useState } from "react"
import { NativeModules, Platform } from "react-native"
import type { QRCodeData } from "@zkpassport/utils"
import { useSettings } from "@/context/SettingsContext"
import { parseRequestUrl } from "@/hooks/useParseDeepLinkParams"
import { extractFreshRequest } from "@/lib/clipHandoff"
import NfcScanService, { passportViewModelFromScanJson } from "@/services/NfcScanService"

// The App Clip leaves its request and its scanned passport in a folder it shares with the app
const { PassportReaderModule: ClipHandoffFiles } = NativeModules

/**
 * What an App Clip handed over, iOS only. The passport it scanned is saved first,
 * then the request it could not finish becomes available.
 */
export function useClipHandoff() {
  const { passportsLoaded, savePassport } = useSettings()
  const [requestParams, setRequestParams] = useState<QRCodeData | null>(null)
  const [isImportingPassport, setIsImportingPassport] = useState(false)

  useEffect(() => {
    if (Platform.OS !== "ios" || !passportsLoaded) return

    const importScannedPassport = async (scanJson: string) => {
      const passport = await passportViewModelFromScanJson(scanJson)
      const idSupport = NfcScanService.getInstance().checkIdSupportLocally(passport)
      await savePassport(passport, idSupport)
    }

    const resumeHandoff = async () => {
      const scanJson: string | null = await ClipHandoffFiles.readClipHandoffPassport()
      const pendingRequestJson: string | null = await ClipHandoffFiles.readClipHandoffRequest()
      await ClipHandoffFiles.clearClipHandoff()

      if (scanJson) {
        setIsImportingPassport(true)
        // A failed import must not lose the request: the user scans the ID again in the app
        await importScannedPassport(scanJson).catch(console.warn)
        setIsImportingPassport(false)
      }

      const freshRequest = pendingRequestJson && extractFreshRequest(pendingRequestJson)
      if (freshRequest) {
        const params = parseRequestUrl(freshRequest.requestUrl)
        const { issuingCountry } = freshRequest
        setRequestParams(issuingCountry ? { ...params, issuingCountry } : params)
      }
    }

    resumeHandoff().catch(console.warn)
  }, [passportsLoaded])

  return { requestParams, isImportingPassport }
}
