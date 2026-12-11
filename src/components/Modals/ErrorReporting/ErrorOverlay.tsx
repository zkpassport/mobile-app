// Error overlay component
import React, { useState, useEffect } from "react"
import { Text } from "react-native"
import { Trans } from "react-i18next"
import { clearProofMemoryCrashData } from "@/lib/errorUtils"
import { useError } from "@/context/ErrorContext"
import { ErrorType, ZKPassportError } from "@/types/Error"
import { AlertModal } from "../AlertModal"
import { t } from "i18next"

export const ErrorOverlay: React.FC = () => {
  const {
    error,
    showErrorOverlay,
    currentErrorLog,
    sendErrorToAPI,
    clearError,
    hasRetriedCircuitError,
  } = useError()

  const [wasReportSent, setWasReportSent] = useState(false)

  useEffect(() => {
    setWasReportSent(false)
  }, [error])

  if (!error || !showErrorOverlay) return null

  // If it's a CircuitError but first time, don't show modal (auto-retry is happening)
  if (
    ((error as ZKPassportError)?.errorType === ErrorType.CIRCUIT_ERROR ||
      (error as ZKPassportError)?.errorType === ErrorType.COMMITMENT_MISMATCH ||
      (error as ZKPassportError)?.errorType === ErrorType.CLOUD_PROVER_ERROR) &&
    !hasRetriedCircuitError
  ) {
    return null
  }

  // A failed download has nothing to report: the user can fix it
  if ((error as ZKPassportError)?.errorType === ErrorType.DOWNLOAD_ERROR) {
    const isNoSpace = (error as ZKPassportError).errorSubType === "no_space"
    return (
      <AlertModal
        visible
        onClose={clearError}
        onAccept={clearError}
        icon={require("@/assets/images/icons/AlertTriangle.png")}
        iconSize={50}
        title={isNoSpace ? t("errors.download.noSpaceTitle") : t("eventPage.title.lostConnection")}
        description={
          isNoSpace ? (
            t("errors.download.noSpace")
          ) : (
            <Trans
              i18nKey="eventPage.secondaryText.lostConnection"
              components={{ bold: <Text style={{ fontWeight: "700" }} /> }}
            />
          )
        }
        buttonText={t("ok")}
      />
    )
  }

  const handleSendReport = async () => {
    if (!currentErrorLog) return

    const wasSent = await sendErrorToAPI(currentErrorLog)

    if ((error as ZKPassportError)?.errorType === ErrorType.APP_QUIT_UNEXPECTEDLY) {
      await clearProofMemoryCrashData()
    }

    if (wasSent) setWasReportSent(true)
  }

  // The user closes this one, so they have time to note down the error id.
  if (wasReportSent) {
    return (
      <AlertModal
        visible
        onClose={clearError}
        onAccept={clearError}
        icon={require("@/assets/images/zkpassport-logo.png")}
        iconSize={50}
        title={t("modals.errorReport.title")}
        description={t("modals.errorReport.description")}
        errorId={currentErrorLog?.error_id}
        buttonText={t("modals.errorReport.dismiss")}
      />
    )
  }

  return (
    <AlertModal
      visible={showErrorOverlay}
      onClose={clearError}
      onAccept={handleSendReport}
      icon={require("@/assets/images/icons/AlertTriangle.png")}
      iconSize={50}
      title={t("somethingWentWrong")}
      description={t("unexpectedErrorDescription")}
      buttonText={t("sendReport")}
      buttonText2={t("dismiss")}
    />
  )
}
