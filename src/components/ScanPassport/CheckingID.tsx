import React from "react"
import { View, Text, StyleSheet, ActivityIndicator } from "react-native"
import { Colors } from "@/constants/Colors"
import { useTranslation } from "react-i18next"
import { useSafeAreaInsets } from "react-native-safe-area-context"

export const CheckingIDView: React.FC = () => {
  const { t } = useTranslation()
  const insets = useSafeAreaInsets()

  return (
    <View style={[styles.safeArea, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.content}>
        <ActivityIndicator size="large" color="#F3D7A1" />
        <Text style={styles.title}>{t("scanning.checkingID.title")}</Text>
        <Text style={styles.description}>{t("scanning.checkingID.description")}</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: Colors.dark.background,
  },
  content: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 46,
    gap: 24,
  },
  title: {
    fontSize: 24,
    fontWeight: "600",
    lineHeight: 32,
    color: "#FBFBFB",
    textAlign: "center",
  },
  description: {
    fontSize: 16,
    color: "#E7E7E7",
    textAlign: "center",
    lineHeight: 22,
    maxWidth: 320,
  },
})
