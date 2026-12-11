import React from "react"
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from "react-native"
import { X } from "lucide-react-native"
import { useTranslation } from "react-i18next"
import { ClipboardRequestButton } from "./ClipboardRequestButton"

interface ClipboardRequestCardProps {
  isOpening: boolean
  onCopiedText: (text: string) => void
  onDismiss: () => void
}

export const ClipboardRequestCard: React.FC<ClipboardRequestCardProps> = ({
  isOpening,
  onCopiedText,
  onDismiss,
}) => {
  const { t } = useTranslation()

  return (
    <View style={styles.card}>
      <View style={styles.text}>
        <Text style={styles.title}>{t("homeView.resumeRequest.title")}</Text>
        <Text style={styles.description}>{t("homeView.resumeRequest.description")}</Text>
      </View>
      {isOpening ? (
        <ActivityIndicator color="#F6D38F" style={styles.button} />
      ) : (
        <>
          <ClipboardRequestButton compact style={styles.button} onCopiedText={onCopiedText} />
          <TouchableOpacity
            onPress={onDismiss}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel={t("homeView.resumeRequest.dismiss")}
          >
            <X size={18} color="#9AA4D4" />
          </TouchableOpacity>
        </>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    alignSelf: "stretch",
    backgroundColor: "#1A2655",
    borderColor: "rgba(245, 213, 152, 0.4)",
    borderWidth: 1,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  text: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
    color: "#F0F2FC",
  },
  description: {
    fontSize: 13,
    lineHeight: 18,
    color: "#9AA4D4",
  },
  button: {
    width: 64,
    height: 44,
  },
})
