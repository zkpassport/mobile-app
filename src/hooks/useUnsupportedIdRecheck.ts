import { useEffect, useRef } from "react"
import { useSettings } from "@/context/SettingsContext"
import NfcScanService from "@/services/NfcScanService"
import { IdSupport } from "@/types/DocumentInfo"
import { hasSingleBaseProof } from "@/lib/chiplessPassport"

// A flagged ID can become supported after an app update. The flag blocks a
// request before proving would re-check it, so re-check once per app start instead.
export function useUnsupportedIdRecheck() {
  const { settings, passports, passportsLoaded, rememberIdSupport } = useSettings()
  const hasRun = useRef(false)

  useEffect(() => {
    if (hasRun.current || !passportsLoaded) return
    hasRun.current = true
    const allFlaggedIds = (settings.unsupportedIds ?? []).filter((id) => passports[id])
    // A camera read or an Aadhaar proves through its own base proof, not a certificate in the
    // registry: earlier builds flagged it, so lift the flag instead of re-checking it
    const chiplessIds = allFlaggedIds.filter((id) => hasSingleBaseProof(passports[id]))
    const flaggedIds = allFlaggedIds.filter((id) => !hasSingleBaseProof(passports[id]))
    if (allFlaggedIds.length === 0) return

    const recheck = async () => {
      for (const id of chiplessIds) {
        await rememberIdSupport(id, IdSupport.SUPPORTED)
      }
      if (flaggedIds.length === 0) return
      const nfcService = NfcScanService.getInstance()
      const certificates = await nfcService.fetchCertificates()
      if (!certificates) return
      for (const id of flaggedIds) {
        const idSupport = await nfcService.checkIdSupport(passports[id], certificates)
        if (idSupport === IdSupport.SUPPORTED) {
          await rememberIdSupport(id, idSupport)
        }
      }
    }
    recheck()
  }, [passportsLoaded, settings.unsupportedIds, passports, rememberIdSupport])
}
