import { useEffect, useState } from "react"
import type { QRCodeData } from "@zkpassport/utils"
import { getInstallReferrerRequestUrl } from "@/lib/installReferrer"
import { parseRequestUrl } from "@/hooks/useParseDeepLinkParams"

/** Request params recovered from the Play Store install referrer, at most once per install. */
export function useInstallReferrerParams(): QRCodeData | null {
  const [params, setParams] = useState<QRCodeData | null>(null)

  useEffect(() => {
    getInstallReferrerRequestUrl().then((url) => {
      if (!url) return
      try {
        setParams(parseRequestUrl(url))
      } catch {
        // Malformed request params in the referrer — same as no request
      }
    })
  }, [])

  return params
}
