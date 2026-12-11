import React, { useState, useEffect, useRef, useMemo } from "react"
import { View, StyleSheet, Animated, Dimensions, Platform, BackHandler } from "react-native"
import { router, useLocalSearchParams, usePathname } from "expo-router"
import { StatusBar } from "expo-status-bar"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import * as Haptics from "expo-haptics"
import { useTranslation } from "react-i18next"

import HomeEmptyView from "@/components/HomeEmptyView"
import UpdateModalView from "@/components/UpdateModalView"
import { useFonts } from "expo-font"
import { SplashScreen } from "expo-router"
import type { PassportViewModel } from "@zkpassport/utils"
import { useSettings } from "@/context/SettingsContext"
import { useError } from "@/context/ErrorContext"
import { useParseDeepLinkParams } from "@/hooks/useParseDeepLinkParams"
import { useInstallReferrerParams } from "@/hooks/useInstallReferrerParams"
import { useClipHandoff } from "@/hooks/useClipHandoff"
import { useClipboardRequestOffer } from "@/hooks/useClipboardRequestOffer"
import * as Linking from "expo-linking"
import type { QRCodeData } from "@zkpassport/utils"
import {
  markInstallReferrerRequestHandled,
  wasInstallReferrerRequestHandled,
} from "@/lib/installReferrer"
import { markClipHandoffRequestHandled, wasClipHandoffRequestHandled } from "@/lib/clipHandoff"
import LoadingView from "@/components/LoadingView"
import { prefetchSrs } from "@/lib/noir"
import { deleteUnpackedFaceMatchModels, prefetchFaceMatchModels } from "@/services/facematch/models"
import { getCurrentDeepLinkTopic, setCurrentDeepLinkTopic } from "@/lib/navigationState"
import {
  checkVersions,
  openAppStore,
  requiresAppUpdate,
  SDKVersionCheckResult,
  VersionCheck,
} from "@/lib"
import { reportActivity } from "@/services/ActivityReportingService"
import { ErrorType } from "@/types/Error"
import IDPage from "@/components/PassportView/IDPage"
import { AlertModal } from "@/components/Modals"
import { Colors } from "@/constants/Colors"
import { useQRScanner, PendingRequest } from "@/context/QRScannerContext"

const canHandleRequest = ({ params, source }: PendingRequest) =>
  !!params.topic &&
  !!params.query &&
  !!params.pubkey &&
  !!params.domain &&
  !!params.service &&
  (source === "clipboard" || getCurrentDeepLinkTopic() !== params.topic) &&
  (source !== "install_referrer" || !wasInstallReferrerRequestHandled()) &&
  (source !== "app_clip" || !wasClipHandoffRequestHandled())

const HomeView = () => {
  const { t } = useTranslation()
  const { sdkVersionCheckResult: sdkVersionCheckResultStr } = useLocalSearchParams<{
    sdkVersionCheckResult?: string
  }>()
  const sdkVersionCheckResult = sdkVersionCheckResultStr
    ? (JSON.parse(sdkVersionCheckResultStr) as SDKVersionCheckResult)
    : undefined
  const {
    isShowingScanner,
    closeScanner,
    handleScannedCode,
    isCodeScanHandled,
    setCodeScanHandled,
    heldRequest,
  } = useQRScanner()
  const [showUpdateAppModal, setShowUpdateAppModal] = useState(false)
  const [requiredVersion, setRequiredVersion] = useState("")
  const contentOpacity = useRef(new Animated.Value(0)).current
  const [loaded] = useFonts({
    Metropolis: require("@/assets/fonts/Metropolis-Medium.otf"),
    MetropolisBold: require("@/assets/fonts/Metropolis-Bold.otf"),
    MetropolisSemiBold: require("@/assets/fonts/Metropolis-SemiBold.otf"),
  })
  const { currentPassport, settings, failedToLoadPassport, passports, passportsLoaded } =
    useSettings()
  const { isErrorReportingConsentAsked, setErrorReportingConsent } = useError()
  const [showLoader, setShowLoader] = useState(false)
  const deepLinkParams = useParseDeepLinkParams()
  const referrerParams = useInstallReferrerParams()
  const { requestParams: clipHandoffParams, isImportingPassport } = useClipHandoff()
  const linkingUrl = Linking.useLinkingURL()
  const clipboardRequestOffer = useClipboardRequestOffer()
  const [copiedRequest, setCopiedRequest] = useState<{
    params: QRCodeData
    linkingUrl: string | null
  } | null>(null)
  const [isOpeningCopiedRequest, setIsOpeningCopiedRequest] = useState(false)
  const handledCopiedRequestRef = useRef<QRCodeData | null>(null)
  const pathname = usePathname()

  const openCopiedRequest = (copied: string): boolean => {
    const params = clipboardRequestOffer.takeRequest(copied)
    if (!params) return false
    setCopiedRequest({ params, linkingUrl })
    setIsOpeningCopiedRequest(true)
    return true
  }

  useEffect(() => {
    if (!isOpeningCopiedRequest) return
    if (heldRequest) {
      setIsOpeningCopiedRequest(false)
      return
    }
    if (pathname !== "/" || sdkVersionCheckResultStr || showUpdateAppModal) {
      setIsOpeningCopiedRequest(false)
      clipboardRequestOffer.complete()
      return
    }
    const timeout = setTimeout(() => {
      setIsOpeningCopiedRequest(false)
      clipboardRequestOffer.complete()
    }, 10000)
    return () => clearTimeout(timeout)
  }, [isOpeningCopiedRequest, heldRequest, pathname, sdkVersionCheckResultStr, showUpdateAppModal])

  const heldCopiedRequestRef = useRef<{ approved: boolean } | null>(null)
  useEffect(() => {
    if (heldRequest?.source === "clipboard") {
      heldCopiedRequestRef.current = { approved: !!heldRequest.approved }
    } else if (!heldRequest && heldCopiedRequestRef.current) {
      if (heldCopiedRequestRef.current.approved) clipboardRequestOffer.complete()
      else clipboardRequestOffer.release()
      heldCopiedRequestRef.current = null
    }
  }, [heldRequest])

  const clipboardRequest = {
    offered: clipboardRequestOffer.offered,
    isOpening: isOpeningCopiedRequest,
    onCopiedText: openCopiedRequest,
    onDismiss: clipboardRequestOffer.dismiss,
  }
  const insets = useSafeAreaInsets()

  // Convert passports object to array for the IDPage component
  const allPassports = useMemo(() => {
    if (!settings.passports || settings.passports.length === 0) return []
    return settings.passports
      .map((p) => passports[p.id])
      .filter((p): p is PassportViewModel => p !== null && p !== undefined)
  }, [passports, settings.passports])
  const hasAnyPassports = allPassports.length > 0
  const shouldShowIdPage = !failedToLoadPassport && (hasAnyPassports || settings.hasAddedIdBefore)

  const pendingRequest = useMemo((): PendingRequest | null => {
    if (copiedRequest && copiedRequest.linkingUrl === linkingUrl)
      return { params: copiedRequest.params, source: "clipboard" }
    if (deepLinkParams) return { params: deepLinkParams, source: "deeplink" }
    if (referrerParams) return { params: referrerParams, source: "install_referrer" }
    if (clipHandoffParams) return { params: clipHandoffParams, source: "app_clip" }
    return null
  }, [copiedRequest, linkingUrl, deepLinkParams, referrerParams, clipHandoffParams])

  // Track which requests we've already handled for SDK version errors
  const [versionCheckedRequest, setVersionCheckedRequest] = useState<PendingRequest | null>(null)

  // Add loading state fade animations
  const loaderOpacity = useRef(new Animated.Value(1)).current

  // When the scanner is focused, the back gesture will close the scanner.
  useEffect(() => {
    const onBackPress = () => {
      if (isShowingScanner) {
        closeScanner()
        return true
      }
      return true
    }

    const subscription = BackHandler.addEventListener("hardwareBackPress", onBackPress)

    return () => subscription.remove()
  }, [])

  // Handle deep link checking here instead of deep link params hook
  // Will run whenever the pending request changes
  useEffect(() => {
    if (!pendingRequest) {
      setVersionCheckedRequest(null)
      return
    }
    const { params } = pendingRequest

    setCodeScanHandled(false)

    const checkVersionsAsync = async () => {
      // Check both app and SDK version
      const check: VersionCheck = {
        appVersion: true,
        sdkVersion: !!params.sdkVersion,
      }

      const { appVersion, sdkVersion } = await checkVersions(
        check,
        settings.passports?.length ?? 0,
        params.sdkVersion ?? undefined,
      )

      // Handle app version update requirement
      if (appVersion?.needToUpdate) {
        setRequiredVersion(appVersion.requiredVersion)
        setShowUpdateAppModal(true)
        return
      }

      // Handle SDK version incompatibility
      if (sdkVersion && !sdkVersion.sdkVersionSupported) {
        if (params.pubkey && params.domain) {
          reportActivity({
            requestId: params.pubkey,
            domain: params.domain,
            scope: params.service?.scope,
            policyId: params.service?.policyId,
            devMode: params.devMode ?? false,
            status: "failed",
            errorCode: ErrorType.SDK_VERSION_NOT_SUPPORTED,
          })
        }
        router.setParams({
          sdkVersionCheckResult: JSON.stringify(sdkVersion),
        })
        return
      }

      // Version checks passed, params are valid
      setVersionCheckedRequest(pendingRequest)
    }

    checkVersionsAsync()
  }, [pendingRequest])

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync()

      if (!versionCheckedRequest) {
        return
      }

      const { params, source } = versionCheckedRequest
      const isHandledCopy = handledCopiedRequestRef.current === params
      if (source === "clipboard" && !isHandledCopy && !canHandleRequest(versionCheckedRequest)) {
        setIsOpeningCopiedRequest(false)
        clipboardRequestOffer.complete()
      }
      if (
        passportsLoaded &&
        canHandleRequest(versionCheckedRequest) &&
        !isCodeScanHandled() &&
        !isHandledCopy
      ) {
        if (source === "clipboard") handledCopiedRequestRef.current = params
        setCodeScanHandled(true)
        setCurrentDeepLinkTopic(params.topic ?? null)
        if (source === "install_referrer") {
          markInstallReferrerRequestHandled()
        }
        if (source === "app_clip") {
          markClipHandoffRequestHandled()
        }
        setTimeout(() => {
          handleScannedCode(params, source)
        }, 300)
      }
    }
  }, [loaded, versionCheckedRequest, currentPassport, passportsLoaded])

  // Smooth transition from loader to content
  useEffect(() => {
    if (currentPassport && showLoader) {
      Animated.timing(loaderOpacity, {
        toValue: 0,
        duration: 600,
        useNativeDriver: true,
      }).start(() => {
        setShowLoader(false)
      })
    }
  }, [currentPassport, showLoader])

  useEffect(() => {
    if (!showLoader) {
      Animated.timing(contentOpacity, {
        toValue: 1,
        duration: 600,
        useNativeDriver: true,
      }).start()
    }
  }, [showLoader])

  useEffect(() => {
    if (settings && settings.passports && settings.passports.length > 0) {
      if (!currentPassport) {
        console.log("loading passport")
        setShowLoader(true)
      }
    } else {
      setShowLoader(isImportingPassport)
    }
  }, [currentPassport, settings, isImportingPassport])

  useEffect(() => {
    // Handle other initialization logic
    prefetchSrs()
    prefetchFaceMatchModels()
    deleteUnpackedFaceMatchModels()
    const check: VersionCheck = {
      appVersion: true,
      sdkVersion: false,
    }

    checkVersions(
      check, // check: VersionCheck
      settings.passports?.length ?? 0, // scannedIdCount: number
      null, // sdkVersion: null (not available on mount)
      true, // onMount: true
    ).then(({ appVersion }) => {
      if (appVersion?.needToUpdate) {
        setRequiredVersion(appVersion.requiredVersion)
        setShowUpdateAppModal(true)
      }
    })
  }, [])

  const handleAddID = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
    router.push("/scan-passport")
  }

  useEffect(() => {
    if (failedToLoadPassport) {
      setShowLoader(false)
    }
  }, [failedToLoadPassport])

  const appOutdated = !!sdkVersionCheckResult && requiresAppUpdate(sdkVersionCheckResult)

  // A request that is opening leaves the home screen showing for a few seconds while it connects
  const [isRequestOpening, setIsRequestOpening] = useState(false)
  const hadHeldRequestRef = useRef(false)
  useEffect(() => {
    if (hadHeldRequestRef.current && !heldRequest) setIsRequestOpening(true)
    hadHeldRequestRef.current = !!heldRequest
  }, [heldRequest])
  useEffect(() => {
    if (versionCheckedRequest) setIsRequestOpening(true)
  }, [versionCheckedRequest])
  useEffect(() => {
    if (!isRequestOpening) return
    if (pathname !== "/") {
      setIsRequestOpening(false)
      return
    }
    const timeout = setTimeout(() => setIsRequestOpening(false), 15000)
    return () => clearTimeout(timeout)
  }, [isRequestOpening, pathname])

  const [hasVisitedScan, setHasVisitedScan] = useState(false)
  useEffect(() => {
    if (pathname === "/scan-passport") setHasVisitedScan(true)
  }, [pathname])

  const canAskReportingConsent =
    isErrorReportingConsentAsked === false &&
    pathname === "/" &&
    !heldRequest &&
    !isOpeningCopiedRequest &&
    !isRequestOpening &&
    !showLoader &&
    !showUpdateAppModal &&
    !sdkVersionCheckResult &&
    (hasAnyPassports || hasVisitedScan)
  const [showReportingConsent, setShowReportingConsent] = useState(false)
  useEffect(() => {
    if (!canAskReportingConsent) {
      setShowReportingConsent(false)
      return
    }
    const timeout = setTimeout(() => setShowReportingConsent(true), 1500)
    return () => clearTimeout(timeout)
  }, [canAskReportingConsent])

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <StatusBar style="light" />

      {showLoader && !failedToLoadPassport && (
        <Animated.View style={{ flex: 1, opacity: loaderOpacity }}>
          <LoadingView
            loaded={!!currentPassport}
            onHide={() => {
              setShowLoader(false)
            }}
          />
        </Animated.View>
      )}
      {!showLoader && (
        <Animated.View style={[styles.mainContainer, { opacity: contentOpacity }]}>
          {shouldShowIdPage ? (
            <IDPage
              ids={allPassports}
              passportIds={settings.passports?.map((p) => p.id) || []}
              onAddID={handleAddID}
              onShowDetails={(id) => console.log("Show details for:", id)}
              onOptions={(id) => console.log("Options for:", id)}
            />
          ) : (
            <HomeEmptyView
              canLoadPassport={failedToLoadPassport}
              clipboardRequest={clipboardRequest}
            />
          )}
        </Animated.View>
      )}

      {showUpdateAppModal && (
        <View style={styles.modalOverlay}>
          <UpdateModalView requiredVersion={requiredVersion} />
        </View>
      )}

      <AlertModal
        visible={showReportingConsent}
        onClose={() => setErrorReportingConsent(false)}
        onAccept={() => setErrorReportingConsent(true)}
        icon={require("@/assets/images/zkpassport-logo.png")}
        iconSize={50}
        title={t("homeView.errorReportingConsent.title")}
        description={t("homeView.errorReportingConsent.description")}
        disclaimer={t("homeView.errorReportingConsent.disclaimer")}
        buttonText={t("homeView.errorReportingConsent.sendReports")}
        buttonText2={t("homeView.errorReportingConsent.notNow")}
        description2={true}
      />

      <AlertModal
        visible={!!sdkVersionCheckResult}
        onClose={() => {
          router.setParams({ sdkVersionCheckResult: undefined })
        }}
        onAccept={() => {
          if (appOutdated) {
            openAppStore()
          }
          router.setParams({ sdkVersionCheckResult: undefined })
        }}
        icon={require("@/assets/images/zkpassport-logo.png")}
        iconSize={50}
        title={t(
          appOutdated ? "modals.incompatibleSdk.updateTitle" : "modals.incompatibleSdk.title",
        )}
        description={t(
          appOutdated
            ? "modals.incompatibleSdk.updateDescription"
            : "modals.incompatibleSdk.description",
        )}
        disclaimer={appOutdated ? undefined : t("modals.incompatibleSdk.disclaimer")}
        buttonText={appOutdated ? t("modals.incompatibleSdk.updateButton") : t("ok")}
        description2={!appOutdated}
      />
    </View>
  )
}

const { width, height } = Dimensions.get("window")
const isSmallDevice = height < 700

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.dark.background,
  },
  backgroundGradient: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  },
  mainContainer: {
    flex: 1,
  },
  content: {
    flex: 1,
    justifyContent: "flex-start",
    alignItems: "center",
    paddingTop: isSmallDevice ? 30 : 50,
  },
  settingsButton: {
    position: "absolute",
    top: 10,
    right: 15,
    zIndex: 10,
  },
  settingsButtonTouchable: {
    borderRadius: 20,
    overflow: "hidden",
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(255, 255, 255, 0.2)",
    paddingRight: 12,
  },
  passportCount: {
    color: "white",
    fontSize: 18,
    fontWeight: "600",
    paddingVertical: 12,
    paddingLeft: 12,
    paddingRight: 5,
  },
  connectButtonContainer: {
    position: "absolute",
    bottom: Platform.OS === "ios" ? 40 : 30,
    width: "100%",
    alignItems: "center",
  },
  connectButton: {
    width: width * 0.85,
    maxWidth: 360,
    height: 56,
    borderRadius: 28,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 5,
    elevation: 8,
  },
  connectButtonGradient: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    height: "100%",
    width: "100%",
    paddingHorizontal: 24,
    gap: 12,
  },
  connectButtonIcon: {
    width: 24,
    height: 24,
    marginRight: 12,
    tintColor: "white",
  },
  connectButtonText: {
    color: "white",
    fontSize: 18,
    fontWeight: "600",
  },
  securityNoteContainer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 10,
  },
  securityIcon: {
    marginRight: 5,
  },
  securityNote: {
    color: "rgba(255, 255, 255, 0.7)",
    fontSize: 12,
    textAlign: "center",
  },
  modalOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0, 0, 0, 0.2)",
    zIndex: 1000,
  },
  helpButtonContainer: {
    position: "absolute",
    bottom: Platform.OS === "ios" ? 130 : 120,
    width: "100%",
    alignItems: "center",
  },
  helpButton: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 20,
    marginBottom: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.2)",
  },
  helpButtonText: {
    color: "rgba(255, 255, 255, 0.9)",
    fontSize: 14,
    fontWeight: "500",
    marginLeft: 8,
    marginRight: 4,
  },
  helpModalContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  helpModalContent: {
    backgroundColor: "white",
    padding: 24,
    borderRadius: 20,
    width: "100%",
    maxWidth: 400,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.3,
    shadowRadius: 20,
    elevation: 10,
  },
  helpModalHeader: {
    alignItems: "center",
    marginBottom: 24,
  },
  helpModalTitle: {
    color: "#07245C",
    fontSize: 22,
    fontWeight: "700",
    marginTop: 8,
    textAlign: "center",
  },
  helpModalBody: {
    marginBottom: 24,
  },
  helpStep: {
    flexDirection: "row",
    alignItems: "flex-start",
    marginBottom: 20,
  },
  helpStepIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#4784FF",
    justifyContent: "center",
    alignItems: "center",
    marginTop: 2,
  },
  helpStepNumber: {
    color: "white",
    fontSize: 16,
    fontWeight: "700",
  },
  helpStepContent: {
    flex: 1,
    marginLeft: 12,
  },
  helpStepTitle: {
    color: "#07245C",
    fontSize: 16,
    fontWeight: "600",
    marginBottom: 4,
  },
  helpStepDescription: {
    color: "rgba(7, 36, 92, 0.7)",
    fontSize: 13,
    lineHeight: 20,
  },
  helpModalActions: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
  },
  helpModalSecondaryButton: {
    backgroundColor: "rgba(0, 0, 0, 0.05)",
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderRadius: 8,
    minWidth: 120,
  },
  helpModalSecondaryButtonText: {
    color: "rgba(0, 0, 0, 0.7)",
    fontSize: 16,
    fontWeight: "500",
    textAlign: "center",
  },
  helpModalPrimaryButton: {
    borderRadius: 8,
    flex: 1,
    width: "100%",
    overflow: "hidden",
  },
  helpModalPrimaryButtonGradient: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
    paddingVertical: 12,
    gap: 8,
  },
  helpModalPrimaryButtonText: {
    color: "white",
    fontSize: 16,
    fontWeight: "600",
  },
  helpModalBlur: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
  },
})

export default HomeView
