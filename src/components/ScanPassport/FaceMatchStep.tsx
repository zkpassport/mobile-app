import React, { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { useFocusEffect } from "expo-router"
import FaceMatch from "@/components/facematch/FaceMatch"
import EventPage, { EventPageType } from "@/components/Info/EventPage"
import { useError } from "@/context/ErrorContext"
import { checkCameraPermission } from "@/lib/permissions"
import { attestFaceScan, type FaceScan, type FaceSubject } from "@/services/facematch/attestation"
import { closeFaceMatchSessions, prefetchFaceMatchSessions } from "@/services/facematch/sessions"
import type { FaceMatchError } from "@/services/facematch/facematch"
import { ZKPassportError } from "@/types/Error"

type Stage =
  | { name: "intro" }
  | { name: "scanning" }
  | { name: "failed"; scan: FaceScan; message: string }

export type FaceMatchStepOutcome = "attested" | "skipped" | "cancelled"

/**
 * Face scan right after an ID is added, so later face-match requests can skip it. Optional for
 * a chip ID; a required one (a camera read, whose proofs rest on it) offers cancel, not skip.
 */
export const FaceMatchStep: React.FC<{
  subject: FaceSubject
  onDone: (outcome: FaceMatchStepOutcome) => void
  /** The step that led here, confirmed on the intro instead of a page of its own */
  notice?: string
  required?: boolean
}> = ({ subject, onDone, notice, required = false }) => {
  const { t } = useTranslation()
  const { reportError } = useError()
  const [stage, setStage] = useState<Stage>({ name: "intro" })
  const [isAttesting, setIsAttesting] = useState(false)
  // The user is asked to try once; skipping is offered after a try that did not work out
  const [canSkip, setCanSkip] = useState(false)
  const leave = () => onDone(required ? "cancelled" : "skipped")
  const leaveText = required ? t("cancel") : undefined

  // The models are heavy to open, so start while the user is still reading this screen
  useEffect(() => {
    const cancelPrefetch = prefetchFaceMatchSessions()
    return () => {
      cancelPrefetch()
      closeFaceMatchSessions().catch(() => {})
    }
  }, [])

  // A deep link can open a request over this screen, and its own scan needs the camera
  useFocusEffect(
    useCallback(
      () => () =>
        setStage((current) => (current.name === "scanning" ? { name: "intro" } : current)),
      [],
    ),
  )

  const startScan = async () => {
    if (await checkCameraPermission()) {
      setStage({ name: "scanning" })
    } else {
      setCanSkip(true)
    }
  }

  const handleScanCancel = () => {
    setCanSkip(true)
    setStage({ name: "intro" })
  }

  // The face scan screen already shows a spinner, so it stays up while this runs
  const attest = async (scan: FaceScan) => {
    setIsAttesting(true)
    try {
      await attestFaceScan({ subject, scan, mode: "strict" })
      onDone("attested")
    } catch (error) {
      const { message, code, context } = error as FaceMatchError
      setStage({ name: "failed", scan, message })
      // This step shows its own failure page, so skip the global error overlay
      reportError(
        new ZKPassportError(message, code, undefined, context, { showUser: false }),
        null,
        subject.passport ?? null,
      )
    } finally {
      setIsAttesting(false)
    }
  }

  if (stage.name === "scanning") {
    return (
      <FaceMatch
        referencePhoto={subject.photo}
        passport={subject.passport}
        mode="strict"
        onboarding
        onComplete={attest}
        onCancel={handleScanCancel}
      />
    )
  }

  if (stage.name === "intro") {
    return (
      <EventPage
        stepType={EventPageType.FACE_MATCH_INTRO}
        notice={notice}
        descriptionOverride={required ? t("facematch.onboarding.descriptionRequired") : undefined}
        onContinue={startScan}
        onSecondary={leave}
        secondaryTextOverride={leaveText ?? (canSkip ? t("facematch.onboarding.skip") : undefined)}
      />
    )
  }

  return (
    <EventPage
      stepType={EventPageType.FACE_MATCH_FAILED}
      loading={isAttesting}
      descriptionOverride={stage.message}
      onContinue={() => attest(stage.scan)}
      onSecondary={leave}
      secondaryTextOverride={leaveText}
    />
  )
}
