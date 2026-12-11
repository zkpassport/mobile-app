import React, { useMemo } from "react"
import { ScrollView, StyleSheet, Text, View } from "react-native"
import { useTranslation } from "react-i18next"
import type { QRCodeData } from "@zkpassport/utils"
import { AccessRequestHeader, RequestedInfo } from "@/components/AccessRequest"
import { buildRequestPreviewItems } from "@/lib/requestedItems"

interface RequestPreviewProps {
  request: QRCodeData
  onDismiss: () => void
}

const RequestPreview: React.FC<RequestPreviewProps> = ({ request, onDismiss }) => {
  const { t } = useTranslation()
  const items = useMemo(
    () => buildRequestPreviewItems({ query: request.query ?? {}, t }),
    [request.query, t],
  )

  return (
    <ScrollView
      style={styles.scrollView}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <AccessRequestHeader
        purpose={request.service?.purpose || ""}
        websiteName={request.service?.name || request.domain || ""}
        websiteLogo={request.service?.logo}
        websiteDomain={request.domain || ""}
        isDevMode={!!request.devMode}
        onBack={onDismiss}
      />
      <View style={styles.divider} />
      <RequestedInfo
        items={items}
        recipient={request.service?.name || t("requested.thisWebsite")}
      />
      <Text style={styles.addId}>{t("homeView.requestPreview.addId")}</Text>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  scrollView: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 4,
    paddingBottom: 24,
  },
  divider: {
    height: 1,
    backgroundColor: "rgba(255, 255, 255, 0.07)",
    marginVertical: 20,
  },
  addId: {
    marginTop: 24,
    fontSize: 14,
    lineHeight: 20,
    color: "rgba(255, 255, 255, 0.8)",
    textAlign: "center",
  },
})

export default RequestPreview
