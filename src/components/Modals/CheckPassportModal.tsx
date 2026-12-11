import React from "react"
import { View, Text, StyleSheet, Image } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { BackButton, PrimaryButton } from "@/components/ui/Buttons"
import { Colors } from "@/constants/Colors"
import { ModalWrapper } from "./ModalWrapper"
import { DocumentType } from "@/types/DocumentInfo"
import { useTranslation } from "react-i18next"

const CHIP_SYMBOL = require("@/assets/images/icons/icao-icon.png")

type Content = {
  titleKey: string
  descriptionKey: string
}

const CONTENT: Record<Exclude<DocumentType, DocumentType.OTHER>, Content> = {
  [DocumentType.PASSPORT]: {
    titleKey: "modals.checkPassport.title.passport",
    descriptionKey: "modals.checkPassport.description.passport",
  },
  [DocumentType.ID_CARD]: {
    titleKey: "modals.checkPassport.title.idCard",
    descriptionKey: "modals.checkPassport.description.idCard",
  },
  [DocumentType.RESIDENCE_PERMIT]: {
    titleKey: "modals.checkPassport.title.residencePermit",
    descriptionKey: "modals.checkPassport.description.residencePermit",
  },
  // A licence has no chip to ask about; it never comes here
  [DocumentType.DRIVING_LICENSE]: {
    titleKey: "modals.checkPassport.title.idCard",
    descriptionKey: "modals.checkPassport.description.idCard",
  },
}

interface CheckPassportModalProps {
  visible: boolean
  onClose: () => void
  onConfirm: () => void
  onDecline: () => void
  idType: DocumentType
}

/** Asks whether the ID has a chip, as a full screen with the symbol to look for */
export const CheckPassportModal: React.FC<CheckPassportModalProps> = ({
  visible,
  onClose,
  onConfirm,
  onDecline,
  idType,
}) => {
  const { t } = useTranslation()
  const insets = useSafeAreaInsets()
  const content = CONTENT[idType as keyof typeof CONTENT] ?? CONTENT[DocumentType.PASSPORT]

  return (
    <ModalWrapper
      visible={visible}
      animationType="fade"
      onRequestClose={onClose}
      overlayConfig={{ show: false }}
    >
      <View
        style={[
          styles.screen,
          { paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 16) + 8 },
        ]}
      >
        <View style={styles.back}>
          <BackButton onPress={onClose} text={t("scanning.back")} />
        </View>

        <Text style={styles.title}>{t(content.titleKey)}</Text>
        <Text style={styles.description}>{t(content.descriptionKey)}</Text>

        <View style={styles.symbolArea}>
          <Image source={CHIP_SYMBOL} style={styles.symbol} resizeMode="contain" />
        </View>

        {/* A question with two equal answers: a highlighted "Yes" was tapped without reading */}
        <View style={styles.answers}>
          <PrimaryButton
            text={t("modals.checkPassport.noIDontHaveIt")}
            onPress={onDecline}
            primary={false}
            halfWidth
          />
          <PrimaryButton
            text={t("modals.checkPassport.yesIHaveIt")}
            onPress={onConfirm}
            primary={false}
            halfWidth
          />
        </View>
      </View>
    </ModalWrapper>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Colors.dark.background,
    paddingHorizontal: 16,
  },
  back: {
    paddingVertical: 16,
    alignSelf: "flex-start",
  },
  title: {
    fontSize: 24,
    fontWeight: "600",
    color: "#FBFBFB",
    marginTop: 30,
    marginBottom: 12,
    lineHeight: 32,
  },
  description: {
    fontSize: 15,
    color: "#E7E7E7",
    lineHeight: 22,
  },
  symbolArea: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  symbol: {
    width: 72,
    height: 44,
    tintColor: "#F6D38F",
  },
  answers: {
    flexDirection: "row",
    gap: 12,
  },
})
