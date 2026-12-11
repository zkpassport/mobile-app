import React, { useEffect, useRef } from "react"
import { View, Text, Image, StyleSheet, Animated } from "react-native"
import Checkmark from "@/assets/images/icons/Checkmark"
import { CloseButton, BackButton } from "@/components/ui/Buttons"
import { useTranslation } from "react-i18next"
import { AlertTriangleIcon } from "lucide-react-native"

interface AccessRequestHeaderProps {
  websiteName: string
  websiteDomain: string
  websiteLogo?: string
  isTrustedDomain?: boolean
  isDevMode?: boolean
  onBack: () => void
  backButton?: boolean
  purpose?: string
  untrustedOrigin?: string
  isUnverifiedDomain?: boolean
}

export const AccessRequestHeader: React.FC<AccessRequestHeaderProps> = ({
  websiteName,
  websiteDomain,
  websiteLogo,
  isTrustedDomain = false,
  isDevMode = false,
  onBack,
  backButton = false,
  purpose,
  untrustedOrigin,
  isUnverifiedDomain = false,
}) => {
  const { t } = useTranslation()
  const opacity = useRef(new Animated.Value(0)).current
  const devModeOpacity = useRef(new Animated.Value(0)).current

  useEffect(() => {
    Animated.timing(opacity, {
      toValue: isTrustedDomain ? 1 : 0,
      duration: 250,
      useNativeDriver: true,
    }).start()
  }, [isTrustedDomain])

  useEffect(() => {
    Animated.timing(devModeOpacity, {
      toValue: isDevMode ? 1 : 0,
      duration: 250,
      useNativeDriver: true,
    }).start()
  }, [isDevMode])

  const showDomain = websiteDomain !== "" && websiteDomain !== websiteName

  return (
    <View style={styles.container}>
      {backButton && (
        <View style={styles.backButtonContainer}>
          <BackButton onPress={onBack} />
        </View>
      )}

      <View style={styles.identityRow}>
        {websiteLogo ? (
          <View style={styles.logoFrame}>
            <Image source={{ uri: websiteLogo }} style={styles.logo} resizeMode="contain" />
          </View>
        ) : null}

        <View style={styles.identity}>
          <Text style={styles.websiteName} numberOfLines={1}>
            {websiteName}
          </Text>
          {showDomain && (
            <Text style={styles.websiteDomain} numberOfLines={1}>
              {websiteDomain}
            </Text>
          )}
        </View>

        {!backButton && <CloseButton onPress={onBack} style={styles.closeButton} />}
      </View>

      {untrustedOrigin ? (
        <View style={styles.badge}>
          <AlertTriangleIcon width={12} height={12} color="#E6657E" />
          <Text style={styles.untrustedText}>
            {t("AccessRequestHeader.untrustedOrigin", {
              origin: untrustedOrigin,
              domain: websiteDomain,
            })}
          </Text>
        </View>
      ) : isUnverifiedDomain ? (
        <View style={styles.badge}>
          <AlertTriangleIcon width={12} height={12} color="#E6657E" />
          <Text style={styles.untrustedText}>{t("AccessRequestHeader.unverifiedDomain")}</Text>
        </View>
      ) : (
        <Animated.View style={[styles.badge, { opacity }]}>
          <Checkmark width={12} height={12} color="#F5D69B" />
          <Text style={styles.trustedText}>{t("AccessRequestHeader.trustedDomain")}</Text>
        </Animated.View>
      )}

      {isDevMode && (
        <Animated.View style={[styles.badge, { opacity: devModeOpacity }]}>
          <AlertTriangleIcon width={12} height={12} color="#F5D69B" />
          <Text style={styles.devModeText}>{t("AccessRequestHeader.devMode")}</Text>
        </Animated.View>
      )}

      {purpose && (
        <View style={styles.purposeBlock}>
          <Text style={styles.purposeLabel}>{t("purpose")}</Text>
          <Text style={styles.purpose}>{purpose}</Text>
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  container: {},
  backButtonContainer: {
    paddingVertical: 16,
    marginLeft: -16,
    alignSelf: "flex-start",
  },
  identityRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingTop: 12,
  },
  logoFrame: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: "#F4F5FA",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  logo: {
    width: 32,
    height: 32,
  },
  identity: {
    flex: 1,
    minWidth: 0,
  },
  websiteName: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: "600",
    color: "#FFFFFF",
  },
  websiteDomain: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "400",
    color: "#AEB4D6",
  },
  closeButton: {
    padding: 8,
    marginRight: -8,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 10,
  },
  devModeText: {
    fontSize: 12,
    fontWeight: "500",
    color: "#F5D69B",
  },
  untrustedText: {
    flexShrink: 1,
    fontSize: 12,
    fontWeight: "500",
    color: "#E6657E",
  },
  trustedText: {
    fontSize: 12,
    fontWeight: "500",
    color: "#FFFFFF",
    lineHeight: 12,
  },
  purposeBlock: {
    marginTop: 14,
  },
  purposeLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "600",
    letterSpacing: 1,
    textTransform: "uppercase",
    color: "#8E96C2",
    marginBottom: 2,
  },
  purpose: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "500",
    color: "#C7CDEA",
  },
})
