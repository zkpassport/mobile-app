import React from "react"
import { Linking, StyleProp, StyleSheet, Text, TextStyle } from "react-native"
import { useTranslation } from "react-i18next"

interface TermsNoticeProps {
  linksEnabled?: boolean
  style?: StyleProp<TextStyle>
}

export const TermsNotice: React.FC<TermsNoticeProps> = ({ linksEnabled = true, style }) => {
  const { t } = useTranslation()
  const open = (url: string) => (linksEnabled ? () => Linking.openURL(url) : undefined)

  return (
    <Text style={[styles.notice, style]} numberOfLines={1} adjustsFontSizeToFit>
      {t("onboardingModal.agreePrefix")}
      <Text style={styles.link} onPress={open("https://zkpassport.id/terms")}>
        {t("onboardingModal.termsLink")}
      </Text>
      {t("onboardingModal.and")}
      <Text style={styles.link} onPress={open("https://zkpassport.id/privacy-policy")}>
        {t("onboardingModal.privacyLink")}
      </Text>
    </Text>
  )
}

const styles = StyleSheet.create({
  notice: {
    fontSize: 12,
    lineHeight: 18,
    color: "rgba(251, 251, 251, 0.6)",
    textAlign: "center",
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  link: {
    color: "rgba(251, 251, 251, 0.85)",
    textDecorationLine: "underline",
  },
})
