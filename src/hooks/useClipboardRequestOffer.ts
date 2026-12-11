import { useCallback, useEffect, useState } from "react"
import { AppState } from "react-native"
import type { QRCodeData } from "@zkpassport/utils"
import { parseRequestUrl } from "@/hooks/useParseDeepLinkParams"
import { getClipboardRequestOffer, markClipboardRequestHandled } from "@/lib/clipboardRequest"
import { extractClipboardRequestLink } from "@/lib/installReferrer"

export function useClipboardRequestOffer() {
  const [offer, setOffer] = useState<number | null>(null)
  const [isInUse, setIsInUse] = useState(false)

  useEffect(() => {
    let active = true
    const check = () => getClipboardRequestOffer().then((found) => active && setOffer(found))
    check()
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") check()
    })
    return () => {
      active = false
      subscription.remove()
    }
  }, [])

  const dismiss = useCallback(() => {
    if (offer === null) return
    markClipboardRequestHandled(offer)
    setOffer(null)
  }, [offer])

  const takeRequest = useCallback(
    (copied: string): QRCodeData | null => {
      const link = extractClipboardRequestLink(copied)
      try {
        if (link) {
          const request = parseRequestUrl(link)
          setIsInUse(true)
          return request
        }
      } catch {}
      dismiss()
      return null
    },
    [dismiss],
  )

  const release = useCallback(() => setIsInUse(false), [])

  const complete = useCallback(() => {
    dismiss()
    setIsInUse(false)
  }, [dismiss])

  return { offered: offer !== null && !isInUse, takeRequest, release, complete, dismiss }
}
