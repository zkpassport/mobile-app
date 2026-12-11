import React, { useState, useEffect } from "react"
import {
  View,
  Text,
  Image,
  TouchableOpacity,
  StyleSheet,
  Dimensions,
  TouchableWithoutFeedback,
  Alert,
  BackHandler,
  ActivityIndicator,
} from "react-native"
import { useSettings } from "@/context/SettingsContext"
import { useTranslation } from "react-i18next"
import { useHideTabBar } from "@/context/TabBarVisibilityContext"
import { useQRScanner } from "@/context/QRScannerContext"
import { QuestionCircleIcon } from "@/assets/images/icons/QuestionCircleIcon"
import { PrimaryButton } from "@/components/ui/Buttons"
import { PassportIcon } from "@/assets/images/icons/PassportIcon"
import WhyScanView from "./Info/WhyScanId"
import { DevModeModal, OnboardingModal } from "./Modals"
import { useRouter } from "expo-router"
import type { ClipboardRequestOffer } from "@/types/ClipboardRequest"
import { ClipboardRequestButton } from "./ClipboardRequestButton"
import RequestPreview from "./RequestPreview"
import { LinearGrad } from "./ui/Text/LinearGradient"
import { TermsNotice } from "./ui/Text/TermsNotice"

interface HomeEmptyViewProps {
  canLoadPassport?: boolean
  clipboardRequest?: ClipboardRequestOffer
}

const HomeEmptyView = ({ canLoadPassport = false, clipboardRequest }: HomeEmptyViewProps) => {
  const router = useRouter()
  const { t } = useTranslation()
  const { loadPassports, saveMockPassports, savedIdsUnreadable, deleteUnreadableIds } =
    useSettings()
  const [showDevModeModal, setShowDevModeModal] = useState(false)
  const [showWhyScanView, setShowWhyScanView] = useState(false)
  const [isLoadingMockData, setIsLoadingMockData] = useState(false)
  const [showOnboardingModal, setShowOnboardingModal] = useState(false)
  const { heldRequest, approveHeldRequest, dismissHeldRequest } = useQRScanner()
  const isOpeningRequest = !!clipboardRequest?.isOpening && !heldRequest
  const offersResume =
    !!clipboardRequest &&
    (clipboardRequest.offered || isOpeningRequest) &&
    !heldRequest &&
    !canLoadPassport

  const previewedRequest = !canLoadPassport && !savedIdsUnreadable ? heldRequest : null

  // Hide tab bar when showing empty view
  useHideTabBar(true)

  // Handle back button/gesture for conditional views
  useEffect(() => {
    const onBackPress = () => {
      if (showWhyScanView) {
        setShowWhyScanView(false)
        return true
      }
      return false
    }

    const subscription = BackHandler.addEventListener("hardwareBackPress", onBackPress)

    return () => subscription.remove()
  }, [showWhyScanView])

  // button for the onboarding modal
  const handleOnboardingModal = () => {
    setShowOnboardingModal(true)
  }

  const handleScanPassport = () => {
    setShowOnboardingModal(false)
    router.push("/scan-passport")
  }

  const handleLoadPassport = async () => {
    await loadPassports()
  }

  const deleteSavedIds = async () => {
    try {
      await deleteUnreadableIds()
    } catch (error) {
      console.warn("Error deleting unreadable IDs: " + error)
      Alert.alert(t("homeView.unreadableIds.deleteFailed"))
    }
  }

  const handleDeleteSavedIds = () => {
    Alert.alert(
      t("homeView.unreadableIds.confirmTitle"),
      t("homeView.unreadableIds.confirmDescription"),
      [
        { text: t("cancel"), style: "cancel" },
        { text: t("homeView.unreadableIds.delete"), style: "destructive", onPress: deleteSavedIds },
      ],
    )
  }

  // Function to handle long press and show dev mode modal
  const handleLongPress = () => {
    console.log("Long press detected - showing dev mode options")
    setShowDevModeModal(true)
  }

  // Function to load mock passport data
  const handleEnableDevMode = async () => {
    try {
      console.log("Loading mock passport data")
      setIsLoadingMockData(true)
      // Let the loading state show first: signing the mock passports blocks the JS thread
      await new Promise((resolve) => setTimeout(resolve, 0))

      await saveMockPassports()

      // Close the dev mode modal
      setShowDevModeModal(false)

      // Show success message
      Alert.alert(t("devModeEnabled"), t("mockPassportsLoadedMessage"), [{ text: t("ok") }])
    } catch (error) {
      console.warn("Error enabling dev mode: " + error)
    } finally {
      setIsLoadingMockData(false)
    }
  }

  // Function to show WhyScan view
  const handleShowWhyScan = () => {
    setShowWhyScanView(true)
  }

  return (
    <>
      {showWhyScanView ? (
        <WhyScanView onBack={() => setShowWhyScanView(false)} onScan={handleScanPassport} />
      ) : (
        <View style={styles.container}>
          {previewedRequest && (
            <RequestPreview request={previewedRequest.params} onDismiss={dismissHeldRequest} />
          )}
          <View style={[styles.content, previewedRequest && styles.hidden]}>
            <Image
              source={require("@/assets/images/zkpassport-app-home-logo.webp")}
              style={styles.logo}
              resizeMode="contain"
            />
            <Text style={styles.tagline}>
              {savedIdsUnreadable ? t("homeView.unreadableIds.title") : t("homeView.tagline")}
            </Text>
            {savedIdsUnreadable && (
              <Text style={styles.requestWaiting}>{t("homeView.unreadableIds.description")}</Text>
            )}
            {heldRequest && (
              <Text style={styles.requestWaiting}>
                {t("homeView.requestWaiting", { domain: heldRequest.params.domain })}
              </Text>
            )}

            {!canLoadPassport && !offersResume && (
              <TouchableOpacity style={styles.linkContainer} onPress={handleShowWhyScan}>
                <QuestionCircleIcon width={16} height={16} color="#F3D9A4" />
                <LinearGrad
                  text={t("homeView.whyScanLink")}
                  colors={["#F2DCB0", "#F6D38F"]}
                  textStyle={styles.linkText}
                />
              </TouchableOpacity>
            )}
          </View>

          {/* Invisible touchable area at the top of the screen for dev mode */}
          {!canLoadPassport && !previewedRequest && (
            <TouchableWithoutFeedback onLongPress={handleLongPress}>
              <View style={styles.hiddenDevModeArea} />
            </TouchableWithoutFeedback>
          )}

          <View style={styles.bottomSection}>
            <View style={styles.buttonWrapper}>
              {savedIdsUnreadable ? (
                <PrimaryButton
                  text={t("homeView.unreadableIds.button")}
                  primary
                  onPress={handleDeleteSavedIds}
                />
              ) : previewedRequest ? (
                <PrimaryButton
                  text={t("continue")}
                  primary
                  onPress={() => {
                    approveHeldRequest()
                    router.push("/scan-passport")
                  }}
                />
              ) : offersResume ? (
                <>
                  <Text style={styles.resumeHint}>{t("homeView.resumeRequest.description")}</Text>
                  {isOpeningRequest ? (
                    <ActivityIndicator color="#F6D38F" style={styles.resumeButton} />
                  ) : (
                    <ClipboardRequestButton
                      style={styles.resumeButton}
                      onCopiedText={(copied) => clipboardRequest?.onCopiedText(copied)}
                    />
                  )}
                </>
              ) : (
                <PrimaryButton
                  text={canLoadPassport ? t("homeView.loadIDs") : t("homeView.scanButton")}
                  icon={<PassportIcon width={24} height={24} />}
                  primary
                  onPress={canLoadPassport ? handleLoadPassport : handleOnboardingModal}
                />
              )}
            </View>
            {previewedRequest && <TermsNotice />}
          </View>

          {/* Dev Mode Modal */}
          <DevModeModal
            visible={showDevModeModal}
            onClose={() => setShowDevModeModal(false)}
            onEnableDevMode={handleEnableDevMode}
            isLoading={isLoadingMockData}
          />
        </View>
      )}

      {/* Onboarding Modal */}
      <OnboardingModal visible={showOnboardingModal} onComplete={handleScanPassport} />
    </>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#142262",
    paddingBottom: 24,
    paddingHorizontal: 16,
  },
  content: {
    flex: 6,
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  resumeHint: {
    marginBottom: 12,
    fontSize: 13,
    lineHeight: 18,
    color: "rgba(255, 255, 255, 0.7)",
    textAlign: "center",
  },
  resumeButton: {
    alignSelf: "stretch",
    height: 56,
  },
  hidden: {
    display: "none",
  },
  logo: {
    width: Dimensions.get("window").width * 0.6,
    height: 50,
    marginBottom: 24,
  },
  tagline: {
    fontSize: 18,
    color: "white",
    textAlign: "center",
    // fontFamily: "Inter",
    fontWeight: "600",
  },
  requestWaiting: {
    marginTop: 16,
    fontSize: 14,
    lineHeight: 20,
    color: "rgba(255, 255, 255, 0.8)",
    textAlign: "center",
  },
  bottomSection: {
    justifyContent: "center",
    paddingBottom: 12,
  },
  linkContainer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 12,
    paddingTop: 24,
  },
  linkText: {
    marginLeft: 8,
    fontSize: 14,
    color: "white",
    textAlign: "center",
    // fontFamily: "Inter",
    fontWeight: "500",
  },
  buttonWrapper: {
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  hiddenDevModeArea: {
    position: "absolute",
    top: "60%",
    left: "15%",
    width: "65%",
    height: 150,
    zIndex: 1,
  },
})

export default HomeEmptyView
