import React, { createContext, useContext, useState, useCallback, useRef, useEffect } from "react"
import { View, StyleSheet } from "react-native"
import * as Haptics from "expo-haptics"
import { router, usePathname } from "expo-router"
import { type AllowedVerificationMethod } from "@zkpassport/utils"
import type { NullifierType, PassportViewModel, QRCodeData, Query } from "@zkpassport/utils"

import { checkCameraPermission } from "@/lib/permissions"
import { useSettings } from "@/context/SettingsContext"
import { useWebSocket } from "@/context/WebSocketContext"
import { useError } from "@/context/ErrorContext"
import { setCurrentDeepLinkTopic } from "@/lib/navigationState"
import { createWebSocketError } from "@/lib/errorUtils"
import { WebSocketErrorSubType } from "@/types/Error"
import QRCodeScannerView from "@/components/QRCodeScannerView"
import EventPage, { EventPageType } from "@/components/Info/EventPage"
import { MrzScanService } from "@/services/MrzScanService"
import { getPassportUniqueId } from "@/lib"
import { t } from "i18next"
import {
  isPassportAccepted,
  notAcceptedReason,
  policyToRouteParam,
  type NotAcceptedReason,
} from "@/lib/verificationMethodPolicy"
import { policyForService } from "@/lib/features"
import { reportEvent, RequestBlockedReason } from "@/services/EventReportingService"

export type RequestSource = "qr" | "deeplink" | "install_referrer" | "app_clip" | "clipboard"

export type PendingRequest = {
  params: QRCodeData
  source: RequestSource
  approved?: boolean
}

const BLOCK_PAGES = {
  [RequestBlockedReason.NoId]: EventPageType.NO_ID,
  [RequestBlockedReason.AllIdsExpired]: EventPageType.EXPIRED_ID,
  [RequestBlockedReason.IdUnsupported]: EventPageType.NOT_SUPPORTED_INTENT,
  [RequestBlockedReason.CredentialNotAccepted]: EventPageType.CREDENTIAL_NOT_ACCEPTED,
}
type IdBlockReason = keyof typeof BLOCK_PAGES

const NOT_ACCEPTED_TEXT: Record<NotAcceptedReason, string> = {
  none: "eventPage.description.credentialNotAcceptedNone",
  nationality: "eventPage.description.credentialNotAcceptedNationality",
  salted: "eventPage.description.credentialNotAcceptedSalted",
  chipOnly: "eventPage.description.credentialNotAccepted",
  cameraOnly: "eventPage.description.credentialNotAcceptedCameraOnly",
  scheme: "eventPage.description.credentialNotAcceptedScheme",
}

interface QRScannerContextType {
  isShowingScanner: boolean
  openScanner: () => Promise<boolean>
  closeScanner: () => void
  handleScannedCode: (
    data: QRCodeData,
    source?: RequestSource,
    options?: { approved?: boolean },
  ) => Promise<void>
  isCodeScanHandled: () => boolean
  setCodeScanHandled: (handled: boolean) => void
  heldRequest: PendingRequest | null
  approveHeldRequest: () => void
  /** Lets a waiting request go, when the ID being added can't serve it */
  dismissHeldRequest: () => void
}

const QRScannerContext = createContext<QRScannerContextType | undefined>(undefined)

export function QRScannerProvider({ children }: { children: React.ReactNode }) {
  const [isShowingScanner, setIsShowingScanner] = useState(false)
  const { settings, currentPassport, passports, updateSettings, checkUnsupportedId } = useSettings()
  const { scan } = useWebSocket()
  const { reportError } = useError()
  const pathname = usePathname()
  const codeScanHandledRef = useRef(false)
  const [heldRequest, setHeldRequest] = useState<PendingRequest | null>(null)
  const [blockPage, setBlockPage] = useState<EventPageType | null>(null)

  const mrzService = MrzScanService.getInstance()
  const isExpired = (passport: PassportViewModel) => mrzService.isExpired(passport.mrz)
  const isUsable = (passport: PassportViewModel) =>
    !isExpired(passport) && !checkUnsupportedId(getPassportUniqueId(passport))
  const loadedPassports = Object.values(passports)
  const usablePassports = loadedPassports.filter(isUsable)

  const findBlockedReason = (
    allowedVerificationMethods: AllowedVerificationMethod[] | null | undefined,
    query?: Query | null,
    request: {
      mode?: string | null
      sdkVersion?: string | null
      uniqueIdentifierType?: NullifierType | null
    } = {},
  ): IdBlockReason | null => {
    if (loadedPassports.length === 0) return RequestBlockedReason.NoId
    if (loadedPassports.every(isExpired)) return RequestBlockedReason.AllIdsExpired
    if (usablePassports.length === 0) return RequestBlockedReason.IdUnsupported
    if (
      !usablePassports.some((passport) =>
        isPassportAccepted(passport, allowedVerificationMethods, query, request),
      )
    ) {
      return RequestBlockedReason.CredentialNotAccepted
    }
    return null
  }

  const setCodeScanHandled = useCallback((handled: boolean) => {
    codeScanHandledRef.current = handled
  }, [])

  const isCodeScanHandled = useCallback(() => {
    return codeScanHandledRef.current
  }, [])

  const openScanner = useCallback(async () => {
    // Check camera permission first
    const hasPermission = await checkCameraPermission()
    if (!hasPermission) {
      return false
    }
    setCodeScanHandled(false)

    // Haptic feedback when opening scanner
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)

    setIsShowingScanner(true)
    return true
  }, [])

  const closeScanner = useCallback(() => {
    setIsShowingScanner(false)
  }, [])

  const handleScannedCode = useCallback(
    async (
      data: QRCodeData,
      source: RequestSource = "qr",
      { approved = false }: { approved?: boolean } = {},
    ) => {
      closeScanner()

      console.log("Scanned QR code:", data)

      if (!data?.domain || !data?.topic || !data?.pubkey) {
        const error = createWebSocketError(
          "Missing required parameters",
          WebSocketErrorSubType.INVALID_PARAMETERS,
          data?.domain ?? undefined,
        )
        await reportError(error, null, currentPassport)
        console.warn("QR code missing required parameters")
        return
      }

      // The policy less what the feature flags don't enable for this service, e.g. tier 2 for one
      // not on the list
      const policy = await policyForService(data.allowedVerificationMethods, data.domain)
      if (policy !== data.allowedVerificationMethods)
        data = { ...data, allowedVerificationMethods: policy ?? null }

      const requestEventProps = {
        entry_method: source === "qr" ? "qr_code" : source,
        domain: data.domain,
        service_name: data.service?.name ?? undefined,
        field_count: data.query ? Object.keys(data.query).length : undefined,
        mode: data.mode,
        dev_mode: data.devMode ?? false,
        sdk_version: data.sdkVersion ?? undefined,
      }

      const blockedReason = findBlockedReason(data.allowedVerificationMethods, data.query, {
        mode: data.mode,
        uniqueIdentifierType: data.uniqueIdentifierType,
        sdkVersion: data.sdkVersion,
      })
      if (blockedReason) {
        reportEvent("request_blocked", { ...requestEventProps, reason: blockedReason }, data.pubkey)
        setHeldRequest({ params: data, source })
        // First-time users add their ID from the onboarding home screen instead
        if (settings.hasAddedIdBefore) setBlockPage(BLOCK_PAGES[blockedReason])
        return
      }

      const isAccepted = (passport: PassportViewModel) =>
        isUsable(passport) &&
        isPassportAccepted(passport, data.allowedVerificationMethods, data.query, {
          mode: data.mode,
          uniqueIdentifierType: data.uniqueIdentifierType,
          sdkVersion: data.sdkVersion,
        })
      const passportId =
        currentPassport && isAccepted(currentPassport)
          ? getPassportUniqueId(currentPassport)
          : getPassportUniqueId(usablePassports.find(isAccepted)!)
      if (passportId !== settings.activePassport) {
        await updateSettings({ activePassport: passportId })
      }

      reportEvent("request_opened", requestEventProps, data.pubkey)

      setCurrentDeepLinkTopic(data.topic ?? null)

      // Navigate to the modal instead of setting state
      await scan(
        data.domain!,
        data.topic!,
        data.pubkey!,
        {
          bridgeUrl: data.service?.bridgeUrl,
          devMode: data.devMode ?? false,
        },
        // Error callback
        () => router.back(),
      )

      console.log("data", data)
      console.log("data.domain", data.domain)

      // Prepare query param by encoding the JSON
      const encodedQuery = encodeURIComponent(JSON.stringify(data.query))

      const accessRequestRoute = {
        pathname: "/access-request",
        params: {
          topic: data.topic,
          query: encodedQuery,
          domain: data.domain,
          pubkey: data.pubkey,
          mode: data.mode,
          purpose: data.service?.purpose,
          logo: data.service?.logo,
          name: data.service?.name,
          scope: data.service?.scope,
          chainId: data.service?.chainId,
          cloudProverUrl: data.service?.cloudProverUrl,
          sdkVersion: data.sdkVersion,
          bridgeUrl: data.service?.bridgeUrl,
          timestamp: data.timestamp,
          devMode: data.devMode != null ? String(data.devMode) : undefined,
          uniqueIdentifierType:
            data.uniqueIdentifierType != null ? String(data.uniqueIdentifierType) : undefined,
          oprfKeyId: data.oprfKeyId ?? undefined,
          // A scanned QR code is on another device, so the browser is not waiting here
          returnDeepLink: source === "qr" ? undefined : (data.returnDeepLink ?? undefined),
          allowedVerificationMethods: policyToRouteParam(data.allowedVerificationMethods),
          passportId,
          approved: approved ? "true" : undefined,
        },
      } as const

      router.push(accessRequestRoute)
    },
    [
      settings,
      currentPassport,
      passports,
      checkUnsupportedId,
      updateSettings,
      scan,
      reportError,
      closeScanner,
    ],
  )

  // The ID scan flow ends with a navigation back to the home screen; opening
  // the request earlier would put the approval screen under the scan screen
  useEffect(() => {
    if (
      !heldRequest ||
      pathname !== "/" ||
      findBlockedReason(heldRequest.params.allowedVerificationMethods, heldRequest.params.query, {
        mode: heldRequest.params.mode,
        uniqueIdentifierType: heldRequest.params.uniqueIdentifierType,
        sdkVersion: heldRequest.params.sdkVersion,
      })
    )
      return
    setHeldRequest(null)
    handleScannedCode(heldRequest.params, heldRequest.source, { approved: heldRequest.approved })
  }, [heldRequest, pathname, passports, settings.unsupportedIds])

  return (
    <QRScannerContext.Provider
      value={{
        isShowingScanner,
        openScanner,
        closeScanner,
        handleScannedCode,
        isCodeScanHandled,
        setCodeScanHandled,
        heldRequest,
        approveHeldRequest: () =>
          setHeldRequest((held) => (held ? { ...held, approved: true } : held)),
        dismissHeldRequest: () => {
          setBlockPage(null)
          setHeldRequest(null)
        },
      }}
    >
      {children}

      {/* Global QR Scanner Overlay */}
      {isShowingScanner && (
        <View style={styles.scannerOverlay}>
          <QRCodeScannerView
            onScan={(data) => {
              console.log("QR scan data:", data)
              if (isCodeScanHandled()) {
                return
              }

              setCodeScanHandled(true)
              handleScannedCode(data, "qr")
            }}
            onCancel={closeScanner}
          />
        </View>
      )}
      {blockPage && (
        <View style={styles.scannerOverlay}>
          <EventPage
            stepType={blockPage}
            descriptionOverride={
              // Why, rather than one text for every case; the service isn't named, its origin
              // isn't verified yet
              blockPage === EventPageType.CREDENTIAL_NOT_ACCEPTED && heldRequest
                ? t(
                    NOT_ACCEPTED_TEXT[
                      notAcceptedReason(
                        usablePassports,
                        heldRequest.params.allowedVerificationMethods,
                        heldRequest.params.query,
                      )
                    ],
                  )
                : undefined
            }
            onContinue={() => {
              setBlockPage(null)
              router.push("/scan-passport")
            }}
            onSecondary={() => {
              setBlockPage(null)
              setHeldRequest(null)
            }}
          />
        </View>
      )}
    </QRScannerContext.Provider>
  )
}

export const useQRScanner = () => {
  const context = useContext(QRScannerContext)
  if (!context) {
    throw new Error("useQRScanner must be used within a QRScannerProvider")
  }
  return context
}

const styles = StyleSheet.create({
  scannerOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 999,
  },
})
