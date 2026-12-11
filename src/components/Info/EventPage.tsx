import React, { useState, useEffect, useMemo, type ReactNode } from "react"
import Checkmark from "@/assets/images/icons/Checkmark"
import { View, Text, StyleSheet, Image } from "react-native"
import { Colors } from "@/constants/Colors"
import { PrimaryButton } from "@/components/ui/Buttons"
import { t } from "i18next"
import { Trans } from "react-i18next"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Undo2 } from "lucide-react-native"

export enum EventPageType {
  MRZ = "mrz",
  NFC = "nfc",
  NFC_SUPPORT_UNKNOWN = "nfc-support-unknown",
  NFC_FAILED = "nfc-failed",
  NOT_SUPPORTED = "not-supported",
  NOT_SUPPORTED_INTENT = "not-supported-intent", // this is for when a user wants to scan a QR code, but their selected ID is unsupported
  NO_ID = "no-id",
  EXPIRED_ID = "expired-id",
  SOMETHING_WRONG = "something-wrong",
  LOST_CONNECTION = "lost-connection",
  DELETE_ID = "delete-id",
  DELETE_WRONG = "delete-wrong",
  VERIFIED = "verified",
  NOT_SUCCESSFUL = "not-successful",
  CHIP_NOT_DETECTED = "chip-not-detected",
  DOC_NOT_SUPPORTED = "doc-not-supported",
  // A camera read found a chip we can verify, so the chip is read instead
  CHIP_FOUND = "chip-found",
  FACE_MATCH_INTRO = "face-match-intro",
  FACE_MATCH_FAILED = "face-match-failed",
  // The service does not accept the way the user's IDs were verified
  CREDENTIAL_NOT_ACCEPTED = "credential-not-accepted",
}

type EventConfig = {
  title: string
  desc1?: string
  desc2?: string | React.ReactNode
  image: any
  primaryText: string
  secondaryText?: string
  autoContinue?: boolean
}

const EVENT_CONTENT: Record<EventPageType, EventConfig> = {
  [EventPageType.MRZ]: {
    title: t("eventPage.title.mrz"),
    desc1: t("eventPage.description.success"),
    image: require("@/assets/images/ScanSuccess.png"),
    primaryText: t("continue"),
    autoContinue: true,
  },
  [EventPageType.NFC]: {
    title: t("eventPage.title.nfc"),
    desc1: t("eventPage.description.success"),
    image: require("@/assets/images/ScanSuccess.png"),
    primaryText: t("continue"),
    autoContinue: true,
  },
  [EventPageType.NFC_SUPPORT_UNKNOWN]: {
    title: t("eventPage.title.nfc"),
    desc1: t("eventPage.description.supportUnknown"),
    image: require("@/assets/images/ScanSuccess.png"),
    primaryText: t("continue"),
    autoContinue: false,
  },
  [EventPageType.NFC_FAILED]: {
    title: t("eventPage.title.nfcFailed"),
    desc1: t("eventPage.description.nfcFailed"),
    desc2: <Text style={{ fontWeight: "700" }}>{t("eventPage.secondaryText.useAnotherID")}</Text>,
    image: require("@/assets/images/SomethingWrong.png"),
    primaryText: t("chooseAnotherID"),
    autoContinue: false,
  },
  [EventPageType.NOT_SUPPORTED]: {
    title: t("eventPage.title.notSupported"),
    desc1: t("eventPage.description.notSupported"),
    image: require("@/assets/images/IDNotSupported.png"),
    primaryText: t("continue"),
    autoContinue: false,
  },
  [EventPageType.NOT_SUPPORTED_INTENT]: {
    title: t("eventPage.title.notSupported"),
    desc1: t("eventPage.description.notSupportedIntent"),
    image: require("@/assets/images/IDNotSupported.png"),
    primaryText: t("chooseAnotherID"),
    secondaryText: t("close"),
    autoContinue: false,
  },
  [EventPageType.CREDENTIAL_NOT_ACCEPTED]: {
    title: t("eventPage.title.credentialNotAccepted"),
    desc1: t("eventPage.description.credentialNotAccepted"),
    image: require("@/assets/images/IDNotSupported.png"),
    primaryText: t("passportView.addID"),
    secondaryText: t("close"),
    autoContinue: false,
  },
  [EventPageType.NO_ID]: {
    title: t("home.noID"),
    desc1: t("home.scanIDFirst"),
    image: require("@/assets/images/IDNotSupported.png"),
    primaryText: t("passportView.addID"),
    secondaryText: t("close"),
    autoContinue: false,
  },
  [EventPageType.EXPIRED_ID]: {
    title: t("eventPage.title.expiredId"),
    desc1: t("eventPage.description.expiredId"),
    image: require("@/assets/images/IDNotSupported.png"),
    primaryText: t("chooseAnotherID"),
    secondaryText: t("close"),
    autoContinue: false,
  },
  [EventPageType.SOMETHING_WRONG]: {
    title: t("eventPage.title.somethingWrong"),
    desc1: t("eventPage.description.somethingWrong"),
    desc2: (
      <Trans
        i18nKey="eventPage.secondaryText.somethingWrong"
        components={{
          bold: <Text style={{ fontWeight: "700" }} />,
        }}
      />
    ),
    image: require("@/assets/images/SomethingWrong.png"),
    primaryText: t("refreshApp"),
    autoContinue: false,
  },
  [EventPageType.LOST_CONNECTION]: {
    title: t("eventPage.title.lostConnection"),
    desc1: t("eventPage.description.lostConnection"),
    desc2: (
      <Trans
        i18nKey="eventPage.secondaryText.lostConnection"
        components={{
          bold: <Text style={{ fontWeight: "700" }} />,
        }}
      />
    ),
    image: require("@/assets/images/NoWifi.png"),
    primaryText: t("refreshApp"),
    autoContinue: false,
  },
  [EventPageType.DELETE_ID]: {
    title: t("eventPage.title.deleteId"),
    image: require("@/assets/images/ScanSuccess.png"),
    primaryText: t("close"),
    autoContinue: true,
  },
  [EventPageType.DELETE_WRONG]: {
    title: t("eventPage.title.deleteWrong"),
    image: require("@/assets/images/SomethingWrong.png"),
    primaryText: t("close"),
    autoContinue: true,
  },
  [EventPageType.VERIFIED]: {
    title: t("eventPage.title.verified"),
    desc1: t("eventPage.description.verified"),
    image: require("@/assets/images/ScanSuccess.png"),
    primaryText: t("done"),
    autoContinue: false,
  },
  [EventPageType.NOT_SUCCESSFUL]: {
    title: t("eventPage.title.notSuccessful"),
    desc1: t("eventPage.description.notSuccessful"),
    desc2: t("eventPage.secondaryText.contactServiceProvider"),
    image: require("@/assets/images/ScanSuccess.png"),
    primaryText: t("close"),
    autoContinue: true,
  },
  [EventPageType.CHIP_NOT_DETECTED]: {
    title: t("eventPage.title.chipNotDetected"),
    desc1: t("eventPage.description.chipNotDetected"),
    desc2: <Text style={{ fontWeight: "700" }}>{t("eventPage.secondaryText.useAnotherID")}</Text>,
    image: require("@/assets/images/SomethingWrong.png"),
    primaryText: t("chooseAnotherID"),
    autoContinue: true,
  },
  [EventPageType.DOC_NOT_SUPPORTED]: {
    title: t("eventPage.title.docNotSupported"),
    desc1: t("eventPage.description.docNotSupported"),
    desc2: <Text style={{ fontWeight: "700" }}>{t("eventPage.secondaryText.useAnotherID")}</Text>,
    image: require("@/assets/images/IDNotSupported.png"),
    primaryText: t("chooseAnotherID"),
    autoContinue: false,
  },
  [EventPageType.CHIP_FOUND]: {
    title: t("eventPage.title.chipFound"),
    desc1: t("eventPage.description.chipFound"),
    image: require("@/assets/images/Scan.png"),
    primaryText: t("scanning.readChip"),
    autoContinue: false,
  },
  [EventPageType.FACE_MATCH_INTRO]: {
    title: t("facematch.onboarding.title"),
    desc1: t("facematch.onboarding.description"),
    image: require("@/assets/images/onboarding/Facematch.png"),
    primaryText: t("facematch.onboarding.start"),
    autoContinue: false,
  },
  [EventPageType.FACE_MATCH_FAILED]: {
    title: t("facematch.onboarding.failedTitle"),
    desc1: t("facematch.attestationErrors.unknown"),
    image: require("@/assets/images/SomethingWrong.png"),
    primaryText: t("tryAgain"),
    secondaryText: t("facematch.onboarding.skip"),
    autoContinue: false,
  },
}

interface EventPageProps {
  onContinue: () => void
  onSecondary?: () => void
  stepType: EventPageType
  initialCountdown?: number
  loading?: boolean
  primaryTextOverride?: string
  secondaryTextOverride?: string
  descriptionOverride?: ReactNode
  /** A step just finished, shown above the title so its page can be skipped */
  notice?: string
  /** Where to go next, in a box above the buttons, when that matters more than the button */
  returnHint?: string
}

const EventPage: React.FC<EventPageProps> = ({
  onContinue,
  onSecondary,
  stepType = EventPageType.MRZ,
  initialCountdown = 5,
  loading = false,
  primaryTextOverride,
  secondaryTextOverride,
  descriptionOverride,
  notice,
  returnHint,
}) => {
  const [seconds, setSeconds] = useState(initialCountdown)
  const insets = useSafeAreaInsets()

  const content = useMemo(() => EVENT_CONTENT[stepType], [stepType])
  const autoContinue = content.autoContinue

  useEffect(() => {
    if (!autoContinue) return

    if (seconds <= 0) {
      onContinue()
      return
    }

    const id = setTimeout(() => setSeconds((s) => s - 1), 1000)
    return () => clearTimeout(id)
  }, [seconds, autoContinue])

  const primaryText = primaryTextOverride ?? content.primaryText
  const secondaryText = secondaryTextOverride ?? content.secondaryText
  const primaryLabel = autoContinue && seconds > 0 ? `${primaryText} (${seconds}s)` : primaryText
  const handleSecondary = onSecondary ?? onContinue

  return (
    <View style={[styles.safeArea, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.container}>
        <View style={styles.content}>
          <View style={styles.iconContainer}>
            <Image source={content.image} style={styles.icon} resizeMode="contain" />
          </View>

          {notice && (
            <View style={styles.notice}>
              <Checkmark width={14} height={14} color="#60BA6C" />
              <Text style={styles.noticeText}>{notice}</Text>
            </View>
          )}

          <Text style={styles.title}>{content.title}</Text>

          <Text style={styles.description}>{descriptionOverride ?? content.desc1}</Text>

          {content.desc2 && <Text style={styles.description2}>{content.desc2}</Text>}
        </View>

        <View style={styles.bottomSection}>
          {returnHint && (
            <View style={styles.returnHint}>
              <Undo2 size={20} color="#F6D38F" strokeWidth={2.25} />
              <Text style={styles.returnHintText}>{returnHint}</Text>
            </View>
          )}
          <PrimaryButton
            text={primaryLabel}
            onPress={onContinue}
            primary={!returnHint}
            borderless={!!returnHint}
            loading={loading}
          />
          {secondaryText && (
            <View style={styles.secondaryButton}>
              <PrimaryButton text={secondaryText} onPress={handleSecondary} primary={false} />
            </View>
          )}
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: Colors.dark.background,
  },
  container: {
    flex: 1,
    backgroundColor: Colors.dark.background,
    paddingVertical: 24,
    paddingHorizontal: 16,
  },
  content: {
    flex: 1,
    paddingHorizontal: 30,
    alignItems: "center",
    justifyContent: "center",
  },
  iconContainer: {
    marginBottom: 40,
  },
  icon: {
    width: 160,
    height: 160,
  },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 12,
    marginBottom: 16,
    borderRadius: 16,
    backgroundColor: "rgba(96, 186, 108, 0.15)",
  },
  noticeText: {
    fontSize: 14,
    fontWeight: "600",
    color: "#8FD49A",
  },
  title: {
    fontSize: 24,
    fontWeight: "600",
    lineHeight: 32,
    color: "#FBFBFB",
    textAlign: "center",
    marginBottom: 16,
    // fontFamily: "Inter",
  },
  description: {
    fontSize: 16,
    color: "#E7E7E7",
    textAlign: "center",
    lineHeight: 22,
    // fontFamily: "Inter",
    fontWeight: "400",
    maxWidth: 320,
  },
  description2: {
    paddingTop: 20,
    fontSize: 16,
    color: "#E7E7E7",
    textAlign: "center",
    lineHeight: 22,
    // fontFamily: "Inter",
    fontWeight: "400",
    maxWidth: 320,
  },
  secondaryButton: {
    paddingTop: 24,
  },
  returnHint: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 18,
    paddingHorizontal: 20,
    marginBottom: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(246, 211, 143, 0.45)",
    backgroundColor: "#1A2655",
  },
  returnHintText: {
    flex: 1,
    fontSize: 17,
    lineHeight: 24,
    color: "#FBFBFB",
  },
  bottomSection: {
    width: "100%",
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
})
export default EventPage
