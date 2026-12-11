import React, { useEffect, useState } from "react"
import { StyleProp, StyleSheet, Text, View, ViewStyle } from "react-native"
import { ClipboardPasteButton } from "expo-clipboard"
import { useTranslation } from "react-i18next"

const BACKGROUND = "#F6D38F"
const FOREGROUND = "#142262"
const ICON_WIDTH = 22
const ICON_GAP = 8
const ARMING_DELAY_MS = 1000

interface ClipboardRequestButtonProps {
  onCopiedText: (text: string) => void
  compact?: boolean
  style?: StyleProp<ViewStyle>
}

export const ClipboardRequestButton: React.FC<ClipboardRequestButtonProps> = ({
  onCopiedText,
  compact = false,
  style,
}) => {
  const { t } = useTranslation()
  const [labelWidth, setLabelWidth] = useState(0)
  const controlShown = compact || labelWidth > 0
  // iOS asks to allow the paste when the control is tapped right after it appears
  const [isArmed, setIsArmed] = useState(false)
  useEffect(() => {
    if (!controlShown) return
    const timeout = setTimeout(() => setIsArmed(true), ARMING_DELAY_MS)
    return () => clearTimeout(timeout)
  }, [controlShown])

  // iOS only reads the clipboard without asking while the control's icon is uncovered, so the
  // label sits beside it. Widening the control past the left edge moves its centred icon left,
  // which centres the icon and label as a pair. The control mounts once the label is measured
  // so it never moves under the user's finger.
  const iconShift = compact ? 0 : (labelWidth + ICON_GAP) / 2

  return (
    <View style={[styles.container, style]}>
      {controlShown && (
        <ClipboardPasteButton
          style={[styles.control, { left: -2 * iconShift }]}
          acceptedContentTypes={["plain-text"]}
          displayMode="iconOnly"
          cornerStyle="fixed"
          backgroundColor={BACKGROUND}
          foregroundColor={FOREGROUND}
          onPress={(pasted) => onCopiedText(pasted.type === "text" ? pasted.text : "")}
        />
      )}
      {!compact && (
        <View
          style={[styles.label, { marginLeft: ICON_WIDTH / 2 + ICON_GAP - iconShift }]}
          pointerEvents="none"
        >
          <Text
            style={styles.labelText}
            onLayout={(event) => setLabelWidth(event.nativeEvent.layout.width)}
          >
            {t("homeView.startVerification")}
          </Text>
        </View>
      )}
      {!isArmed && <View style={styles.guard} onStartShouldSetResponder={() => true} />}
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    borderRadius: 9999,
    overflow: "hidden",
    backgroundColor: BACKGROUND,
  },
  control: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
  },
  guard: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  label: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: "50%",
    justifyContent: "center",
  },
  labelText: {
    fontSize: 18,
    fontWeight: "600",
    color: "#000000",
  },
})
