import React from "react"
import { View, Text, StyleSheet, Image } from "react-native"
import { useTranslation } from "react-i18next"

export const UnableToContinue: React.FC = () => {
  const { t } = useTranslation()
  return (
    <View style={styles.container}>
      <Image
        source={require("@/assets/images/icons/AlertTriangle.png")}
        style={styles.icon}
        resizeMode="contain"
      />
      <View style={styles.text}>
        <Text style={styles.title}>{t("UnableToContinue.title")}</Text>
        <Text style={styles.description}>{t("UnableToContinue.description")}</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    backgroundColor: "rgba(230, 101, 126, 0.10)",
    borderWidth: 1,
    borderColor: "rgba(230, 101, 126, 0.45)",
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 16,
  },
  icon: {
    width: 18,
    height: 18,
    marginTop: 1,
    tintColor: "#E6657E",
  },
  text: {
    flex: 1,
    gap: 6,
  },
  title: {
    fontSize: 16,
    fontWeight: "700",
    lineHeight: 22,
    color: "#FFFFFF",
  },
  description: {
    fontSize: 13,
    fontWeight: "400",
    lineHeight: 19,
    color: "#F2C6D0",
  },
})
