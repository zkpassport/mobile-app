import React, { useRef, useState } from "react"
import { View, Text, StyleSheet } from "react-native"
import { scanFromURLAsync } from "expo-camera"
import * as ImagePicker from "expo-image-picker"
import { useTranslation } from "react-i18next"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import type { PassportViewModel } from "@zkpassport/utils"
import { BackButton, PrimaryButton } from "@/components/ui/Buttons"
import { Colors } from "@/constants/Colors"
import { OUTER_CONTAINER_TOP_PADDING } from "@/lib/constants"
import { checkCameraPermission } from "@/lib/permissions"
import { AadhaarQrError, aadhaarPassportFromQr } from "@/lib/aadhaar"
import { AadhaarQrCamera } from "./AadhaarQrCamera"

export const AadhaarQrScan: React.FC<{
  onBack: () => void
  onDone: (passport: PassportViewModel) => void
}> = ({ onBack, onDone }) => {
  const { t } = useTranslation()
  const insets = useSafeAreaInsets()
  const [cameraOn, setCameraOn] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const handlingRef = useRef(false)

  const read = async (text: string) => {
    if (handlingRef.current) return
    handlingRef.current = true
    setBusy(true)
    setError(null)
    try {
      onDone(await aadhaarPassportFromQr(text))
    } catch (e) {
      setError(
        e instanceof AadhaarQrError
          ? [
              t(`scanning.aadhaar.errors.${e.reason}`),
              e.signedOn && t("scanning.aadhaar.errors.signedOn", { date: e.signedOn }),
            ]
              .filter(Boolean)
              .join(" ")
          : t("scanning.aadhaar.errors.unreadable"),
      )
      setCameraOn(false)
    } finally {
      handlingRef.current = false
      setBusy(false)
    }
  }

  const startCamera = async () => {
    setError(null)
    if (await checkCameraPermission()) setCameraOn(true)
  }

  const pickScreenshot = async () => {
    setError(null)
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"] })
    if (picked.canceled || !picked.assets?.[0]?.uri) return
    try {
      const [code] = await scanFromURLAsync(picked.assets[0].uri, ["qr"])
      if (!code?.data) {
        setError(t("scanning.aadhaar.errors.noQrInImage"))
        return
      }
      await read(code.data)
    } catch {
      setError(t("scanning.aadhaar.errors.noQrInImage"))
    }
  }

  if (cameraOn) {
    return (
      <View style={styles.cameraContainer}>
        <AadhaarQrCamera paused={busy} onRead={read} />
        <View
          pointerEvents="box-none"
          style={[styles.cameraOverlay, { paddingTop: insets.top + 16 }]}
        >
          <BackButton onPress={() => setCameraOn(false)} text={t("scanning.back")} />
          <Text style={styles.cameraHint}>{t("scanning.aadhaar.cameraHint")}</Text>
        </View>
      </View>
    )
  }

  return (
    <View style={[styles.safeArea, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.container}>
        <View style={styles.backButton}>
          <BackButton onPress={onBack} text={t("scanning.back")} />
        </View>
        <Text style={styles.title}>{t("scanning.aadhaar.title")}</Text>
        <Text style={styles.subtitle}>{t("scanning.aadhaar.description")}</Text>
        {error && <Text style={styles.error}>{error}</Text>}
        <View style={styles.bottomSection}>
          <PrimaryButton
            text={t("scanning.aadhaar.scanCard")}
            onPress={startCamera}
            primary
            disabled={busy}
          />
          <PrimaryButton
            text={t("scanning.aadhaar.chooseScreenshot")}
            onPress={pickScreenshot}
            primary={false}
            loading={busy}
            disabled={busy}
          />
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
    paddingTop: OUTER_CONTAINER_TOP_PADDING,
    paddingBottom: 24,
    paddingHorizontal: 16,
  },
  backButton: {
    paddingVertical: 16,
  },
  title: {
    fontSize: 24,
    fontWeight: "600",
    color: "#FBFBFB",
    marginBottom: 24,
    marginTop: 30,
    lineHeight: 32,
  },
  subtitle: {
    fontSize: 15,
    color: "#E7E7E7",
    lineHeight: 22,
    marginTop: -12,
    marginBottom: 20,
  },
  error: {
    fontSize: 15,
    color: "#FF8A80",
    lineHeight: 22,
  },
  bottomSection: {
    flex: 1,
    justifyContent: "flex-end",
    gap: 12,
  },
  cameraContainer: {
    flex: 1,
    backgroundColor: "#000",
  },
  cameraOverlay: {
    paddingHorizontal: 16,
    gap: 16,
  },
  cameraHint: {
    fontSize: 15,
    color: "#FBFBFB",
    lineHeight: 22,
  },
})
