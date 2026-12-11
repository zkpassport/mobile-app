import React, { useCallback, useEffect, useRef, useState } from "react"
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Image,
  type LayoutChangeEvent,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native"
import { useTranslation } from "react-i18next"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Colors } from "@/constants/Colors"
import { BackButton, PrimaryButton } from "@/components/ui/Buttons"
import { HorizontalProgress } from "@/components/AccessRequest/HorizontalProgress"
import { OUTER_CONTAINER_TOP_PADDING } from "@/lib/constants"
import { checkCameraPermission } from "@/lib/permissions"
import { DocumentType } from "@/types/DocumentInfo"
import type { PrintedIdReading } from "@/lib/documentCoverage"
import RegulaScanService, {
  type RegularPassportData,
  type RegulaPrepareProgress,
  type ScanCapture,
  type ScanRejection,
  type RegulaScanOutcome,
  type ScanGuideTexts,
  type UnreadField,
} from "@/services/RegulaScanService"

type Phase =
  | { name: "preparing"; progress: RegulaPrepareProgress | null }
  | { name: "scanning" }
  | {
      name: "rejected"
      reasons: ScanRejection[]
      capture: ScanCapture | null
      unread: UnreadField[]
    }
  | { name: "error"; message: string }

interface RegularPassportScanProps {
  onBack: () => void
  onDone: (data: RegularPassportData) => void
  /** Off only in a development build, to test without a licence for the physical checks */
  requireAuthenticity?: boolean
  /** What is being read; a card is two-sided and the texts say so */
  idType?: DocumentType
  /** A national ID that may have no MRZ, read from its printed text then */
  printedId?: PrintedIdReading | null
}

/** The texts a card has its own version of, under `scanning.regularPassport.card` */
const CARD_TEXTS = new Set(["scanning", "error", "rejectedTitle"])

/**
 * The page as the scanner captured it, with the areas its checks marked drawn over it, so a
 * reflection or a covered corner is pointed at rather than described.
 */
const CapturedPage: React.FC<{ capture: ScanCapture }> = ({ capture }) => {
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null)
  const [box, setBox] = useState<{ width: number; height: number } | null>(null)
  const uri = `data:image/png;base64,${capture.image}`

  useEffect(() => {
    Image.getSize(
      uri,
      (width, height) => setImageSize({ width, height }),
      () => setImageSize(null),
    )
  }, [uri])

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout
    setBox({ width, height })
  }

  // Where the image lands inside its box with "contain" scaling
  let drawn: { scale: number; offsetX: number; offsetY: number } | null = null
  if (imageSize && box) {
    const scale = Math.min(box.width / imageSize.width, box.height / imageSize.height)
    drawn = {
      scale,
      offsetX: (box.width - imageSize.width * scale) / 2,
      offsetY: (box.height - imageSize.height * scale) / 2,
    }
  }

  return (
    <View style={styles.capture} onLayout={onLayout} testID="regular-passport-capture">
      <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="contain" />
      {drawn &&
        capture.areas.map((area, index) => (
          <View
            key={index}
            testID={`marked-area-${area.kind}`}
            style={[
              styles.markedArea,
              area.kind === "glare" ? styles.glareArea : styles.occlusionArea,
              {
                left: drawn.offsetX + area.left * drawn.scale,
                top: drawn.offsetY + area.top * drawn.scale,
                width: Math.max((area.right - area.left) * drawn.scale, 12),
                height: Math.max((area.bottom - area.top) * drawn.scale, 12),
              },
            ]}
          />
        ))}
    </View>
  )
}

/**
 * Reads the printed data page of a passport, or both sides of a card, through the Regula SDK.
 * The camera opens straight away: the SDK's camera screen carries the instructions, step by
 * step. This view covers what comes before it (the database download) and after it.
 */
export const RegularPassportScan: React.FC<RegularPassportScanProps> = ({
  onBack,
  onDone,
  requireAuthenticity = true,
  idType = DocumentType.PASSPORT,
  printedId,
}) => {
  const { t } = useTranslation()
  const isCard = idType !== DocumentType.PASSPORT
  // A card's texts where it has its own version, the passport's otherwise
  const tx = (key: string) =>
    isCard && CARD_TEXTS.has(key)
      ? t(`scanning.regularPassport.card.${key}`)
      : t(`scanning.regularPassport.${key}`)
  const insets = useSafeAreaInsets()
  const [phase, setPhase] = useState<Phase>({ name: "preparing", progress: null })
  const phaseRef = useRef(phase)
  phaseRef.current = phase
  const service = RegulaScanService.getInstance()

  const handleBack = useCallback(() => {
    if (phaseRef.current.name === "scanning") {
      service.stopScan()
    }
    onBack()
  }, [onBack, service])

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      handleBack()
      return true
    })
    return () => subscription.remove()
  }, [handleBack])

  const guide = (): ScanGuideTexts => {
    const camera = (key: string, values?: Record<string, unknown>) =>
      t(`scanning.regularPassport.camera.${key}`, values)
    const line = (key: string, values?: Record<string, unknown>) => ({
      title: camera(`${key}.title`, values),
      hint: camera(`${key}.hint`, values),
    })
    const kind = isCard ? "card" : "passport"
    return {
      sides: isCard
        ? [
            { step: camera("card.frontStep"), find: line("card.front") },
            { step: camera("card.backStep"), find: line("card.back") },
          ]
        : [{ step: camera("passport.step"), find: line("passport.find") }],
      tilt: (seconds) => line(`${kind}.tilt`, { seconds }),
      tiltSlower: (seconds) => line("tiltSlower", { seconds }),
      finishing: line("finishing"),
      sdkMessages: {
        strOcclusionOnDocument: camera("sdk.occlusion"),
        strTiltDocument: camera("sdk.tilt"),
        strPresentNextPage: camera("sdk.nextPage"),
      },
    }
  }

  const startScan = async () => {
    if (!(await checkCameraPermission())) {
      onBack()
      return
    }
    setPhase({ name: "preparing", progress: null })
    try {
      await service.prepare((progress) => setPhase({ name: "preparing", progress }))
    } catch (error) {
      console.log("Regula SDK could not be prepared:", error)
      setPhase({ name: "error", message: error instanceof Error ? error.message : String(error) })
      return
    }

    setPhase({ name: "scanning" })
    showOutcome(
      await service.scanPassport({
        requireAuthenticity,
        guide: guide(),
        twoSided: isCard,
        license: idType === DocumentType.DRIVING_LICENSE,
        printedId: idType === DocumentType.ID_CARD ? (printedId ?? undefined) : undefined,
      }),
    )
  }

  // The camera opens on arrival; the instructions are on its screen. Leaving the screen, or the
  // app, closes it: the tilt checks keep the torch on until the scanner stops
  useEffect(() => {
    startScan()
    const subscription = AppState.addEventListener("change", (state) => {
      // On Android the scanner is its own screen above the app, so the app reports "background"
      // as soon as the scanner opens. Stopping here would end every scan as cancelled.
      if (Platform.OS === "android") return
      if (state === "background" && phaseRef.current.name === "scanning") service.stopScan()
    })
    return () => {
      subscription.remove()
      if (phaseRef.current.name === "scanning") service.stopScan()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const showOutcome = (outcome: RegulaScanOutcome) => {
    // A good read goes straight on: the face scan comes next
    if (outcome.status === "success") {
      onDone(outcome.data)
    } else if (outcome.status === "rejected") {
      setPhase({
        name: "rejected",
        reasons: outcome.reasons,
        capture: outcome.capture,
        unread: outcome.unread ?? [],
      })
    } else if (outcome.status === "cancelled") {
      onBack()
    } else {
      setPhase({ name: "error", message: outcome.message })
    }
  }

  const renderPreparing = (progress: RegulaPrepareProgress | null) => {
    // The first scan loads the reader's data; show how far it has got, without the details
    const loading = progress?.stage === "database"
    const percent = loading ? Math.round(progress.progress) : 0
    return (
      <View style={styles.centered}>
        {loading ? (
          <HorizontalProgress progress={percent} width={220} />
        ) : (
          <ActivityIndicator size="large" color="#F6D38F" />
        )}
        <Text style={styles.statusTitle}>{t("scanning.regularPassport.preparing")}</Text>
        <Text style={styles.statusText}>
          {loading
            ? t("scanning.regularPassport.loading", { progress: percent })
            : t("scanning.regularPassport.initializing")}
        </Text>
      </View>
    )
  }

  return (
    <View style={[styles.safeArea, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.container}>
        <View style={styles.backButton}>
          <BackButton onPress={handleBack} text={t("scanning.regularPassport.back")} />
        </View>

        {phase.name === "preparing" && renderPreparing(phase.progress)}

        {phase.name === "scanning" && (
          <View style={styles.centered}>
            <ActivityIndicator size="large" color="#F6D38F" />
            <Text style={styles.statusText}>{tx("scanning")}</Text>
          </View>
        )}

        {phase.name === "rejected" && (
          <>
            <ScrollView style={styles.content} contentContainerStyle={styles.rejectedContent}>
              <Text style={styles.statusTitle}>{tx("rejectedTitle")}</Text>
              <Text style={styles.statusText}>{tx("rejectedDescription")}</Text>
              {phase.capture && <CapturedPage capture={phase.capture} />}
              <View style={styles.reasons}>
                {phase.reasons.map((reason) => (
                  <View key={reason} style={styles.tipRow}>
                    <Text style={styles.reasonBullet}>•</Text>
                    <Text style={styles.reasonText} testID={`rejection-${reason}`}>
                      {t(`scanning.regularPassport.rejections.${reason}`, {
                        fields: phase.unread
                          .map((field) => t(`scanning.regularPassport.unreadFields.${field}`))
                          .join(", "),
                      })}
                    </Text>
                  </View>
                ))}
              </View>
            </ScrollView>
            <View style={styles.bottomSection}>
              <PrimaryButton text={t("scanning.tryAgain")} onPress={startScan} primary />
            </View>
          </>
        )}

        {phase.name === "error" && (
          <>
            <View style={styles.centered}>
              <Text style={styles.statusTitle}>{tx("error")}</Text>
              <Text style={styles.statusText}>{phase.message}</Text>
            </View>
            <View style={styles.bottomSection}>
              <PrimaryButton text={t("scanning.tryAgain")} onPress={startScan} primary />
            </View>
          </>
        )}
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
    paddingTop: OUTER_CONTAINER_TOP_PADDING,
    paddingBottom: 24,
    paddingHorizontal: 16,
  },
  backButton: {
    paddingVertical: 16,
  },
  content: {
    flex: 1,
  },
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    paddingHorizontal: 16,
  },
  tipRow: {
    flexDirection: "row",
    gap: 8,
  },
  rejectedContent: {
    alignItems: "center",
    gap: 16,
    paddingTop: 24,
    paddingBottom: 16,
  },
  reasons: {
    alignSelf: "stretch",
    gap: 6,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.15)",
    backgroundColor: "rgba(255, 255, 255, 0.05)",
  },
  reasonBullet: {
    color: "#F6D38F",
    fontSize: 13,
    lineHeight: 18,
  },
  reasonText: {
    flex: 1,
    fontSize: 13,
    color: "#E7E7E7",
    lineHeight: 18,
  },
  capture: {
    width: "100%",
    aspectRatio: 125 / 88,
    borderRadius: 8,
    overflow: "hidden",
    backgroundColor: "#0B1540",
  },
  markedArea: {
    position: "absolute",
    borderWidth: 2,
    borderRadius: 4,
  },
  glareArea: {
    borderColor: "#F6D38F",
    backgroundColor: "rgba(246, 211, 143, 0.25)",
  },
  occlusionArea: {
    borderColor: "#FF6B6B",
    backgroundColor: "rgba(255, 107, 107, 0.3)",
  },
  statusTitle: {
    fontSize: 20,
    fontWeight: "600",
    color: "#FBFBFB",
    textAlign: "center",
  },
  statusText: {
    fontSize: 16,
    color: "#E7E7E7",
    textAlign: "center",
    lineHeight: 22,
  },
  bottomSection: {
    paddingTop: 16,
    gap: 16,
  },
})
