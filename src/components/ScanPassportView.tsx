import React, { useState, useEffect, useCallback, useRef } from "react"
import { View, Platform, StyleSheet, Text } from "react-native"
import { useSettings } from "@/context/SettingsContext"
import { useQRScanner } from "@/context/QRScannerContext"
import { useWebSocket } from "@/context/WebSocketContext"
import NFCModalView from "@/components/NFCModalView"
import { PassportReaderEvent } from "@/types"
import { checkCameraPermission } from "@/lib/permissions"
import { useError } from "@/context/ErrorContext"
import { createMRZReadError, toErrorLog } from "@/lib/errorUtils"
import type { MrzKeyField } from "@/types/Error"
import { AlertModal, CheckPassportModal } from "@/components/Modals"
import { NFC_MAX_ATTEMPTS } from "@/lib/constants"
import MrzScanService from "@/services/MrzScanService"
import { usePassportScanning } from "@/hooks/usePassportScanning"
import {
  getChainFromQuery,
  isVerificationMethodAllowed,
  type CoverageDecision,
  type PassportViewModel,
} from "@zkpassport/utils"
import { DocumentType, IdSupport } from "@/types/DocumentInfo"
import { reportEvent } from "@/services/EventReportingService"
import NfcScanService from "@/services/NfcScanService"
import EventPage, { EventPageType } from "@/components/Info/EventPage"
import {
  PrepareIDView,
  ChooseIDTypeView,
  GetReadyToScan,
  ManualMRZEditor,
  CheckingIDView,
  FaceMatchStep,
  type FaceMatchStepOutcome,
  RegularPassportScan,
} from "./ScanPassport"
import {
  canAttest,
  faceSubjectFromPassport,
  getRequestedFaceMatchMode,
  type FaceSubject,
} from "@/services/facematch/attestation"
import type { RegularPassportData } from "@/services/RegulaScanService"
import {
  chiplessPassportFromScan,
  hasSingleBaseProof,
  isChiplessPassport,
} from "@/lib/chiplessPassport"
import { AadhaarQrScan } from "@/components/ScanPassport/AadhaarQrScan"
import { getPassportUniqueId } from "@/lib"
import { findSameDocument } from "@/lib/sameDocument"
import { attestedCaptureScheme } from "@/lib/verificationMethodPolicy"
import { isSchemeEnabled } from "@/lib/features"
import {
  coverageTypeOf,
  decideForDocument,
  isCoverageDocumentType,
  policyForRequest,
  printedIdReading,
  type DocumentChoice,
} from "@/lib/documentCoverage"
import { logAttestedIdProverToml } from "@/services/tier2/attestedIdInputs"
import { createAppRegistryClient } from "@/lib/registry"
import { faceMatchModelsOnDisk, prefetchFaceMatchModels } from "@/services/facematch/models"
import { Trans, useTranslation } from "react-i18next"

export type ScanPassportNavigationStep =
  | "CHOOSE_ID_TYPE"
  | "GET_READY_TO_SCAN"
  | "MRZ_SUCCESS"
  | "PREPARE_ID"
  | "CHECKING_ID"
  | "NFC_CHIP_SCAN_FAIL"
  | "NFC_SUCCESS"
  | "ID_NOT_SUPPORTED"
  | "EXPIRED_ID"
  | "CHIP_NOT_DETECTED"
  | "DOC_NOT_SUPPORTED"
  | "FACE_MATCH"
  | "SCAN_REGULAR_PASSPORT"
  | "SCAN_AADHAAR"
  | "CHIP_FOUND"

type NFCModalContent = {
  titleKey: string
  descriptionKey: string
  attempt: number
}

/** What the website is told when the user has no ID its request accepts */
const UNSUPPORTED_ID_MESSAGE = "No supported ID for this request"

const NFC_MODAL_CONTENT: NFCModalContent[] = [
  {
    titleKey: "scanning.nfcRetry.attempt1.title",
    descriptionKey: "scanning.nfcRetry.attempt1.description",
    attempt: 1,
  },
  {
    titleKey: "scanning.nfcRetry.attempt2.title",
    descriptionKey: "scanning.nfcRetry.attempt2.description",
    attempt: 2,
  },
  {
    titleKey: "scanning.nfcRetry.attempt3.title",
    descriptionKey: "scanning.nfcRetry.attempt3.description",
    attempt: 3,
  },
]

const NFC_TIMEOUT_MODAL_CONTENT: NFCModalContent[] = [
  {
    titleKey: "scanning.nfcTimeout.attempt1.title",
    descriptionKey: "scanning.nfcTimeout.attempt1.description",
    attempt: 1,
  },
  {
    titleKey: "scanning.nfcTimeout.attempt2.title",
    descriptionKey: "scanning.nfcTimeout.attempt2.description",
    attempt: 2,
  },
  {
    titleKey: "scanning.nfcTimeout.attempt3.title",
    descriptionKey: "scanning.nfcTimeout.attempt3.description",
    attempt: 3,
  },
]

/** The issuing country of an MRZ, as the coverage table keys it */
const issuerOfMrz = (mrz: string) => {
  const code = mrz.slice(2, 5).replaceAll("<", "")
  return code === "D" ? "DEU" : code
}

const ScanPassportView = ({
  initialStep,
  initialDocumentType,
  replaceId,
  onFinish,
  onCancel,
}: {
  initialStep: ScanPassportNavigationStep
  /** The document being scanned, when the flow starts past the chooser */
  initialDocumentType?: DocumentType
  /** A stored chip ID that can't be proven, which a camera read of the same document replaces */
  replaceId?: string
  onFinish: () => void
  onCancel: () => void
}) => {
  const { t } = useTranslation()
  const { savePassport, startBaseProofsInBackground, getMasterKey, passports, deletePassport } =
    useSettings()
  const { reportError } = useError()
  const { heldRequest, dismissHeldRequest } = useQRScanner()
  const { failRequest } = useWebSocket()
  const allowedVerificationMethods = policyForRequest(heldRequest)
  // What the user said on the hosted page or in the App Clip, if they were asked there
  const initialChoice: Partial<DocumentChoice> | null = heldRequest?.params.issuingCountry
    ? {
        country: heldRequest.params.issuingCountry,
        documentType: isCoverageDocumentType(heldRequest.params.documentType)
          ? heldRequest.params.documentType
          : undefined,
        issueYear: heldRequest.params.issueYear ?? undefined,
        hasChip: heldRequest.params.hasChip ?? undefined,
      }
    : null
  // The reads the coverage table decided for the chosen passport
  const [decision, setDecision] = useState<CoverageDecision | null>(null)
  // Kept here so coming back from a later step lands on the document list, not the country step
  const [chosenCountry, setChosenCountry] = useState<string | null | undefined>(undefined)
  const chooserChoice =
    chosenCountry === undefined
      ? initialChoice
      : { ...initialChoice, country: chosenCountry ?? undefined }
  const mrzService = MrzScanService.getInstance()
  const nfcService = NfcScanService.getInstance()

  const [scannedPassport, setScannedPassport] = useState<PassportViewModel | null>(null)
  const [passportSaved, setPassportSaved] = useState(false)
  const [shouldContinue, setShouldContinue] = useState(false)
  const [idSupport, setIdSupport] = useState(IdSupport.UNKNOWN)
  const nfcSuccessPage =
    idSupport === IdSupport.UNKNOWN ? EventPageType.NFC_SUPPORT_UNKNOWN : EventPageType.NFC
  const [savingId, setSavingId] = useState(false)
  // What the optional face scan matches against: the chip photo, or a camera-read portrait
  const [faceSubject, setFaceSubject] = useState<FaceSubject | null>(null)
  const savingIDRef = useRef(false)
  const nfcScanInProgressRef = useRef(false)
  // A camera read held while the document's chip is read instead, for when the chip fails
  const [cameraRead, setCameraRead] = useState<RegularPassportData | null>(null)
  // Replacing a chip ID means its chip was read already and can't be proven
  const chipTriedRef = useRef(!!replaceId)
  // A document chosen afresh is a new attempt: an earlier camera read and chip try don't carry over
  const forgetCameraRead = useCallback(() => {
    setCameraRead(null)
    chipTriedRef.current = !!replaceId
  }, [replaceId])

  const handleIdCheckStarted = () => {
    setShowNFCModal(false)
    setCurrentEvent(null)
    setCurrentStep("CHECKING_ID")
  }

  const shouldOfferFaceMatch = async () => {
    if (idSupport !== IdSupport.SUPPORTED) return false
    if (heldRequest && getRequestedFaceMatchMode(heldRequest.params.query) !== "strict") {
      return false
    }
    if (!(await canAttest())) return false
    return !!(await faceMatchModelsOnDisk())
  }

  const saveScannedPassport = async (passport: PassportViewModel) => {
    setSavingId(true)
    savingIDRef.current = true
    try {
      // Check if the master key is defined to avoid trying to save the ID if it's undefined
      const masterKey = await getMasterKey()
      if (!masterKey) {
        console.log("Master key is undefined, user cannot continue")
        return false
      }
      const cameraReads = hasSingleBaseProof(passport)
        ? []
        : sameDocument(passport.mrz).filter((stored) => stored.cameraRead)
      // A chip read upgrades a camera read of the same document only when it can be proven;
      // otherwise the camera read, which can, is kept and the chip read is not added
      if (cameraReads.length > 0 && idSupport !== IdSupport.SUPPORTED) {
        setPassportSaved(true)
        return true
      }
      await savePassport(passport, idSupport, masterKey)
      // Only the chip ID of this same document: a camera read of another one is added beside it
      if (replaceId && isChiplessPassport(passport) && replacedBy(passport.mrz)) {
        await deletePassport(replaceId)
      }
      for (const stored of cameraReads) await deletePassport(stored.id)
      await new Promise((resolve) => setTimeout(resolve, 100))
      setPassportSaved(true)
      return true
    } finally {
      setSavingId(false)
      savingIDRef.current = false
    }
  }

  const handleNfcSuccessPageContinue = async () => {
    if (savingIDRef.current || !scannedPassport) {
      return
    }
    if (!passportSaved) {
      if (!(await saveScannedPassport(scannedPassport))) return
      if (await shouldOfferFaceMatch()) {
        setFaceSubject(faceSubjectFromPassport(scannedPassport))
        setCurrentStep("FACE_MATCH")
        return
      }
    }
    setShouldContinue(true)
  }

  // A camera read is kept only with its attested face scan, which its proofs rest on: it is
  // saved once the scan is attested, and dropped if the user leaves the face step
  const handleCameraReadFaceDone = async (outcome: FaceMatchStepOutcome) => {
    if (outcome !== "attested" || !scannedPassport) {
      resetFlowState()
      onCancel()
      return
    }
    if (savingIDRef.current || !(await saveScannedPassport(scannedPassport))) return
    // A dev build prints the attested ID circuit's inputs, for running it with nargo
    if (__DEV__ && isChiplessPassport(scannedPassport)) logAttestedIdProverToml(scannedPassport)
    setShouldContinue(true)
  }

  // Every path out of the scan ends here. Starting earlier would slow down the face screens.
  useEffect(() => {
    if (shouldContinue && passportSaved) {
      // The base proofs need the chip's signed data, so a camera-read passport skips them
      if (scannedPassport && !isChiplessPassport(scannedPassport)) {
        try {
          // Build the base proofs on the waiting request's chain, so accepting it reuses them
          const chain = getChainFromQuery(
            heldRequest?.params.query ?? {},
            heldRequest?.params.devMode ?? false,
          )
          startBaseProofsInBackground(scannedPassport, createAppRegistryClient(chain))
        } catch (error) {
          // The request is bound to a chain without a registry, and accepting it reports that
          console.log("Base subproofs not started:", error)
        }
      }
      resetFlowState()
      onFinish()
    }
  }, [shouldContinue, passportSaved])

  useEffect(() => {
    prefetchFaceMatchModels()
    if (initialDocumentType) setDocumentType(initialDocumentType)
  }, [])

  const handleOnMrzSuccess = (scannedMrz: string, scannedDocType: string) => {
    // Extract MRZ data and convert dates to display format
    const extracted = mrzService.extractMrzData(scannedMrz, scannedDocType as DocumentType)
    if (extracted) {
      setExtractedMrzData({
        documentNumber: extracted.documentNumber,
        dateOfBirth: convertMRZDateToDisplay(extracted.dateOfBirth),
        dateOfExpiry: convertMRZDateToDisplay(extracted.dateOfExpiry),
      })
    }
    // Show manual MRZ editor in confirmation mode after MRZ scan
    setShowManualMrzEditor(true)
    setShowMrzConfirmationMode(true)
  }

  const handleMrzSuccessPageContinue = () => {
    // After showing success page, move to PREPARE_ID
    setCurrentStep("PREPARE_ID")
    setScanStep("PREPARE_ID")
  }

  // Use the scanning hook
  const {
    // Core scanning state
    mrz,
    documentType,
    nfcAttempts,
    scanMrz,
    scanNfc,
    cancelScan,
    openNfcSettings,
    setDocumentType,
    setMrz,
    showNfcDisabledModal,
    setShowNfcDisabledModal,
    pendingNfcScan,
    setPendingNfcScan,
    showMrzTimeoutModal,
    setShowMrzTimeoutModal,
    setCurrentStep: setScanStep,
    startManualMrzEntry,
    endManualMrzEntry,
    setEditedMrzFields,
    initializeOnboardingTimer,
  } = usePassportScanning({
    maxNfcAttempts: NFC_MAX_ATTEMPTS,
    reportError,
    onMrzSuccess: handleOnMrzSuccess,
    onIdCheckStarted: handleIdCheckStarted,
    initialStep,
  })

  // Local UI state
  const [currentStep, setCurrentStep] = useState(initialStep)
  const [showNFCModal, setShowNFCModal] = useState(false)
  const [currentEvent, setCurrentEvent] = useState<PassportReaderEvent | null>(null)
  const [showManualMrzEditor, setShowManualMrzEditor] = useState(false)
  const [showNfcRetryModal, setShowNfcRetryModal] = useState(false)
  const [showNfcTimeoutModal, setShowNfcTimeoutModal] = useState(false)
  const [showMrzErrorModal, setShowMrzErrorModal] = useState(false)
  const [currentMrzError, setCurrentMrzError] = useState<Error | string | null>(null)
  const [showNfcReadyModal, setShowNfcReadyModal] = useState(false)
  const [showDuplicateModal, setShowDuplicateModal] = useState(false)
  // The document is stored already with its chip, so a camera read of it adds nothing
  const [duplicateHasChip, setDuplicateHasChip] = useState(false)
  const [showCheckPassportModal, setShowCheckPassportModal] = useState(false)
  const [userWentToNfcSettings, setUserWentToNfcSettings] = useState(false)
  const [showManualEntryOnGetReady, setShowManualEntryOnGetReady] = useState(false)
  const [showNfcSystemFailureModal, setShowNfcSystemFailureModal] = useState(false)
  const [showWifiInterferenceModal, setShowWifiInterferenceModal] = useState(false)

  const [showMrzConfirmationMode, setShowMrzConfirmationMode] = useState(false)
  const [extractedMrzData, setExtractedMrzData] = useState<
    | {
        documentNumber: string | null
        dateOfBirth: string | null
        dateOfExpiry: string | null
      }
    | undefined
  >(undefined)
  const { sendErrorToAPI } = useError()

  // Helper to return to a clean slate
  const resetFlowState = useCallback(() => {
    setCurrentStep(initialStep)
    setScanStep(initialStep)
    setScannedPassport(null)
    setFaceSubject(null)
    forgetCameraRead()
    setIdSupport(IdSupport.UNKNOWN)
    setCurrentEvent(null)
    setShowManualMrzEditor(false)
    setShowNfcRetryModal(false)
    setShowNfcTimeoutModal(false)
    setShowMrzErrorModal(false)
    setCurrentMrzError(null)
    setShowNfcReadyModal(false)
    setShowDuplicateModal(false)
    setShowCheckPassportModal(false)
    setUserWentToNfcSettings(false)
    setShowManualEntryOnGetReady(false)
    setShowMrzConfirmationMode(false)
    setExtractedMrzData(undefined)
    setPendingNfcScan(false)
    setShowNFCModal(false)
    endManualMrzEntry(false)
  }, [initialStep, endManualMrzEntry, setPendingNfcScan, setScanStep, forgetCameraRead])

  // Helper function to convert MRZ date (YYMMDD) to display format (DDMMYYYY)
  const convertMRZDateToDisplay = (mrzDate: string): string => {
    if (mrzDate.length !== 6) return mrzDate
    mrzDate = mrzDate.replaceAll("<", "0")
    const yy = mrzDate.substring(0, 2)
    const mm = mrzDate.substring(2, 4)
    const dd = mrzDate.substring(4, 6)
    const year = parseInt(yy) < 40 ? `20${yy}` : `19${yy}`
    return `${dd}${mm}${year}`
  }

  const handleManualMrzEntry = async (
    documentNumber: string,
    dateOfBirth: string,
    dateOfExpiry: string,
    docType: DocumentType,
  ) => {
    const scanned = mrz ? mrzService.extractMrzData(mrz, docType as DocumentType) : null
    const asScanned = (scannedDate: string | undefined, date: string) =>
      scannedDate?.replaceAll("<", "0") === date ? scannedDate : date
    dateOfBirth = asScanned(scanned?.dateOfBirth, dateOfBirth)
    dateOfExpiry = asScanned(scanned?.dateOfExpiry, dateOfExpiry)
    const editedFields: MrzKeyField[] = scanned
      ? (["documentNumber", "dateOfBirth", "dateOfExpiry"] as const).filter(
          (field) => scanned[field] !== { documentNumber, dateOfBirth, dateOfExpiry }[field],
        )
      : []
    const constructedMrz = mrzService.constructMrzFromManualInput(
      documentNumber,
      dateOfBirth,
      dateOfExpiry,
      docType,
      mrz,
    )
    // This can return null, but is caught by conditional check below
    const parsedMrz = mrzService.parseMRZ(constructedMrz)

    // If in confirmation mode, don't end timer (it's part of MRZ scan flow)
    // End manual MRZ timer with success/failure only for manual entry
    const manualMrzTiming = showMrzConfirmationMode ? null : endManualMrzEntry(!!parsedMrz)

    if (parsedMrz) {
      // Only a chip ID of the same document stops a chip read; a camera-read one is upgraded
      if (sameDocument(constructedMrz).some((stored) => !stored.cameraRead)) {
        setDuplicateHasChip(false)
        setShowDuplicateModal(true)
        setShowManualMrzEditor(false)
        setShowMrzConfirmationMode(false)
        return
      }

      // Check if the ID is expired
      /* const isExpired = mrzService.isExpired(constructedMrz)
      if (isExpired) {
        setShowManualMrzEditor(false)
        setShowMrzConfirmationMode(false)
        setCurrentStep("EXPIRED_ID")
        setScanStep("EXPIRED_ID")
        return
      }*/

      // Update document type
      setDocumentType(docType)

      // Set the MRZ
      if (mrz) {
        if (scanned && editedFields.length > 0) {
          // Only set new manual MRZ if it's different from the original MRZ data
          // This way we can keep the extra details of the original MRZ such as issuing country
          // which is useful to detect document using PACE polling
          console.log("Manual MRZ data is different from original MRZ data")
          setMrz(constructedMrz)
          setEditedMrzFields(editedFields)
        } else {
          console.log(
            "Manual MRZ data is the same as original MRZ data, not setting new manual MRZ",
          )
        }
      } else {
        console.log("No original MRZ data, setting new manual MRZ")
        setMrz(constructedMrz)
      }

      setShowManualMrzEditor(false)
      setShowMrzConfirmationMode(false)

      // Move to PREPARE_ID to start NFC scan
      setCurrentStep("PREPARE_ID")
      setScanStep("PREPARE_ID")

      // Report manual MRZ success (non-blocking) - only if it's true manual entry
      if (!showMrzConfirmationMode) {
        reportEvent(
          "mrz_scan_succeeded",
          {
            manual_entry: true,
            document_type: docType,
          },
          null,
          { mrz: constructedMrz, operationTiming: manualMrzTiming ?? undefined },
        )
      }
    } else {
      // Create manual MRZ entry error with timing
      const mrzError = createMRZReadError(
        constructedMrz,
        true,
        documentType,
        undefined,
        manualMrzTiming || undefined,
      )

      // Show MRZ error modal with the specific error
      setCurrentMrzError(mrzError)
      setShowMrzErrorModal(true)
    }
  }

  const handleBack = () => {
    if (currentStep === "CHOOSE_ID_TYPE") {
      onCancel()
    } else {
      setCurrentStep((prevStep) => {
        switch (prevStep) {
          case "GET_READY_TO_SCAN":
            // Go back to ID type selection
            return "CHOOSE_ID_TYPE"
          case "MRZ_SUCCESS":
            // Go back to GetReadyToScan (step 1)
            return "GET_READY_TO_SCAN"
          case "PREPARE_ID":
            // Go back to MRZ success page
            return "GET_READY_TO_SCAN"
          default:
            return prevStep
        }
      })
    }
  }

  const handleSelectIDType = (idType: DocumentType, chosen?: CoverageDecision) => {
    // Start the onboarding timer now, so that we make sure the user
    // confirmed their ID has the ICAO icon on it
    initializeOnboardingTimer()
    forgetCameraRead()
    setDocumentType(idType)
    setDecision(chosen ?? null)
    setExtractedMrzData(undefined)
    setShowMrzConfirmationMode(false)
    setCurrentStep("GET_READY_TO_SCAN")
    setScanStep("GET_READY_TO_SCAN")
    setShowManualEntryOnGetReady(false)
  }

  // Camera reading for a document without a chip we can verify, or whose chip failed to read
  const handleNoEPassport = (idType: DocumentType, chosen?: CoverageDecision) => {
    // From the chooser it is a new attempt; as the fallback after a chip, the chip was tried
    if (chosen) {
      setDecision(chosen)
      forgetCameraRead()
    }
    setDocumentType(idType)
    setCurrentStep("SCAN_REGULAR_PASSPORT")
    setScanStep("SCAN_REGULAR_PASSPORT")
  }

  // The user adds the document although the waiting request can't use it; the request is let go
  const handleAddAnyway = (idType: DocumentType, chosen: CoverageDecision) => {
    dismissHeldRequest()
    if (chosen.refusedByPolicy.some((path) => path.method === "camera")) {
      handleNoEPassport(idType, chosen)
    } else {
      handleSelectIDType(idType, chosen)
    }
  }

  // The user has nothing the waiting request can use: the website hears so, and the flow ends
  const handleNoneForRequest = () => {
    const request = heldRequest?.params
    dismissHeldRequest()
    onCancel()
    if (!request?.domain || !request.topic || !request.pubkey) return
    failRequest(
      request.domain,
      request.topic,
      request.pubkey,
      { bridgeUrl: request.service?.bridgeUrl, devMode: request.devMode ?? false },
      UNSUPPORTED_ID_MESSAGE,
    ).catch((error) => console.log("The request could not be told about the missing ID:", error))
  }

  /**
   * Whether a document whose chip can't be read or verified may be read by camera instead: the
   * table's decision when there is one, else the request's policy on this device's camera read.
   */
  const cameraDocumentType = coverageTypeOf(documentType as DocumentType)
  const cameraFallback =
    cameraDocumentType !== null &&
    (decision
      ? decision.paths.some((path) => path.method === "camera")
      : isSchemeEnabled(attestedCaptureScheme()) &&
        (!heldRequest ||
          isVerificationMethodAllowed(
            attestedCaptureScheme(),
            allowedVerificationMethods ?? undefined,
          )))
  const cameraFallbackProps = cameraRead
    ? {
        secondaryTextOverride: t("scanning.useCameraRead"),
        onSecondary: () => acceptCameraRead(cameraRead),
      }
    : cameraFallback
      ? {
          secondaryTextOverride: t("scanning.readPhotoPageInstead"),
          onSecondary: () => handleNoEPassport(documentType as DocumentType),
        }
      : {}

  const handleSelectAadhaar = () => {
    initializeOnboardingTimer()
    forgetCameraRead()
    setCurrentStep("SCAN_AADHAAR")
    setScanStep("SCAN_AADHAAR")
  }
  const handleAadhaarRead = (passport: PassportViewModel) => {
    if (passports?.[getPassportUniqueId(passport)]) {
      setDuplicateHasChip(false)
      setShowDuplicateModal(true)
      return
    }
    setScannedPassport(passport)
    setIdSupport(IdSupport.SUPPORTED)
    setFaceSubject(faceSubjectFromPassport(passport))
    setCurrentStep("FACE_MATCH")
    setScanStep("FACE_MATCH")
  }

  const handleRegularPassportBack = () => {
    setCurrentStep("CHOOSE_ID_TYPE")
    setScanStep("CHOOSE_ID_TYPE")
  }

  /**
   * Whether the chip of a camera-read document should be read instead: its template carries a
   * chip or every series of its country does, the chip wasn't tried yet in this flow, and the
   * table says we can verify that chip under the waiting request's policy. The user may still
   * keep the camera read from there, whatever they answered to the chip question.
   */
  const chipFirst = (data: RegularPassportData, mrz: string) => {
    if (chipTriedRef.current) return false
    const choice = { country: issuerOfMrz(mrz), documentType: cameraDocumentType ?? "passport" }
    if (!data.chip && decideForDocument(choice, allowedVerificationMethods).chip !== "all")
      return false
    const chosen = decideForDocument({ ...choice, hasChip: true }, allowedVerificationMethods)
    return chosen.paths[0]?.method === "nfc" && chosen.paths[0].verifiable
  }

  const handleRegularPassportDone = async (data: RegularPassportData) => {
    // The camera-read ID's storage key is derived under the master key, which saving it needs too
    await getMasterKey()
    const passport = chiplessPassportFromScan(data)
    if (chipFirst(data, passport.mrz)) {
      setCameraRead(data)
      setMrz(passport.mrz)
      setCurrentStep("CHIP_FOUND")
      setScanStep("CHIP_FOUND")
      return
    }
    await acceptCameraRead(data)
  }

  const sameDocument = (mrz: string) =>
    findSameDocument(mrz, passports, (value) => mrzService.extractMrzData(value, "passport"))

  /** The stored chip ID this camera read replaces: the one asked for, of the same document */
  const replacedBy = (mrz: string) => {
    const replaced = replaceId ? passports?.[replaceId] : undefined
    if (!replaced) return false
    const ours = mrzService.extractMrzData(mrz, "passport")
    const theirs = mrzService.extractMrzData(replaced.mrz, "passport")
    return (
      !!ours &&
      !!theirs &&
      ours.documentNumber === theirs.documentNumber &&
      ours.dateOfBirth === theirs.dateOfBirth
    )
  }

  // From here a camera-read passport goes to the face scan, required whatever the waiting request
  // asks for (the face screen fetches the models itself), and is saved after it
  const acceptCameraRead = async (data: RegularPassportData) => {
    await getMasterKey()
    const passport = chiplessPassportFromScan(data)
    const stored = replacedBy(passport.mrz) ? [] : sameDocument(passport.mrz)
    if (stored.length > 0) {
      setDuplicateHasChip(stored.some((match) => !match.cameraRead))
      setShowDuplicateModal(true)
      return
    }
    setScannedPassport(passport)
    setIdSupport(IdSupport.UNKNOWN)
    setFaceSubject(faceSubjectFromPassport(passport))
    setCurrentStep("FACE_MATCH")
    setScanStep("FACE_MATCH")
  }

  const handleChipFoundContinue = () => {
    setCurrentStep("PREPARE_ID")
    setScanStep("PREPARE_ID")
  }

  const handleManualEntryFromGetReady = () => {
    setShowManualMrzEditor(true)
    startManualMrzEntry()
  }

  const handlePrepareIdScan = () => {
    // Start NFC scan directly
    checkNfcAndScanPassport()
  }

  const handleNfcReadyAccept = () => {
    setShowNfcReadyModal(false)
    // Reset the settings flag since user is now scanning
    setUserWentToNfcSettings(false)
    // Clear pending scan flag
    if (pendingNfcScan) {
      setPendingNfcScan(false)
    }
    // Small delay before starting scan
    setTimeout(() => {
      checkNfcAndScanPassport()
    }, 100)
  }

  const handleNfcReadyCancel = () => {
    setShowNfcReadyModal(false)
  }

  const checkNfcAndScanPassport = async () => {
    // Users often double-tap; never run two scans at once
    if (nfcScanInProgressRef.current) {
      return
    }
    nfcScanInProgressRef.current = true
    try {
      await runNfcScan()
    } finally {
      nfcScanInProgressRef.current = false
    }
  }

  const runNfcScan = async () => {
    chipTriedRef.current = true
    if (Platform.OS !== "ios") {
      setShowNFCModal(true)
    }

    // Setup event listener
    const eventListener = nfcService.addPassportReaderListener((event: PassportReaderEvent) => {
      setCurrentEvent(event)
      // iOS's own sheet is gone while a new session opens to continue the read: say so meanwhile
      if (Platform.OS === "ios") {
        console.log("[ScanPassportView] Reader event", event)
        setShowNFCModal(event === "SCAN_CONTINUING")
      }
    })
    let result = await scanNfc()
    console.log("NFC scan result:", result.error, result.success)

    if (result.success && result.passport) {
      const isUnsupported = result.idSupport === IdSupport.UNSUPPORTED
      setScannedPassport(result.passport)
      setIdSupport(result.idSupport ?? IdSupport.UNKNOWN)
      setCurrentEvent(null)
      setShowNFCModal(false)
      setCurrentStep(isUnsupported ? "ID_NOT_SUPPORTED" : "NFC_SUCCESS")
    } else if (result.cancelled) {
      setCurrentEvent(null)
      setShowNFCModal(false)
    } else if (result.nfcSystemFailure) {
      // Critical NFC system failure - device restart required
      setCurrentEvent(null)
      setShowNFCModal(false)
      setShowNfcSystemFailureModal(true)
    } else if (result.wifiInterference) {
      // WiFi interference - show modal
      setCurrentEvent(null)
      setShowNFCModal(false)
      setShowWifiInterferenceModal(true)
    } else if (result.mrzError) {
      // MRZ authentication error
      setCurrentEvent(null)
      setShowNFCModal(false)
      setCurrentStep("GET_READY_TO_SCAN")
      setScanStep("GET_READY_TO_SCAN")
      setCurrentMrzError(result.error)
      setShowMrzErrorModal(true)
    } else if (result.nfcDisabled) {
      // NFC disabled modal is handled by the hook
    } else if (result.isTimeout && result.canRetry) {
      // Show timeout-specific retry modal
      setShowNFCModal(false)
      setShowNfcTimeoutModal(true)
    } else if (result.canRetry) {
      setShowNFCModal(false)
      setShowNfcRetryModal(true)
    } else if (result.canRetry === false) {
      setShowNFCModal(false)
      setCurrentStep("NFC_CHIP_SCAN_FAIL")
      setScanStep("NFC_CHIP_SCAN_FAIL")
    } else {
      // Max attempts reached or other error
      setShowNFCModal(false)
    }

    // Cleanup
    if (eventListener && eventListener.remove) {
      eventListener.remove()
    }
  }

  // NFC state monitoring is handled by the hook
  const onScanMRZ = useCallback(async () => {
    const canUseCamera = await checkCameraPermission()
    if (!canUseCamera) {
      return
    }

    const result = await scanMrz(documentType)

    if (result.success) {
      // Success is already handled by the hook
      setShowManualEntryOnGetReady(false)
    } else if (result.cancelled) {
      console.log("User cancelled MRZ scan")
      setShowManualEntryOnGetReady(true)
      // User can try again by clicking "Start scan" again
    } else if (result.manualEntry) {
      // If the user closes the form by mistake, Get Ready still offers manual entry
      setShowManualEntryOnGetReady(true)
      setShowManualMrzEditor(true)
      startManualMrzEntry()
    } else if (result.timeout) {
      setShowManualEntryOnGetReady(true)
    } else if (result.error) {
      setCurrentMrzError(result.error)

      // TODO: Checksum errors (CHECKSUM_ERROR subtype) may need different handling in the future
      // For now, showing alert modal for all MRZ errors
      setShowMrzErrorModal(true)
    }
  }, [documentType, scanMrz, startManualMrzEntry, mrz])

  const onCancelScan = () => {
    cancelScan()
    setShowNFCModal(false)
    setCurrentEvent(null)
  }

  const handleNfcRetry = async () => {
    setShowNfcRetryModal(false)
    // Reset state before retry
    setCurrentEvent(null)
    // Cancel any ongoing NFC operation
    await cancelScan()
    // Small delay to ensure modal is fully closed before starting new scan
    setTimeout(() => {
      checkNfcAndScanPassport()
    }, 300)
  }

  const handleNfcRetryCancel = async () => {
    setShowNfcRetryModal(false)
    setCurrentEvent(null)
    await cancelScan()
  }

  const handleNfcTimeoutRetry = async () => {
    setShowNfcTimeoutModal(false)
    // Reset state before retry
    setCurrentEvent(null)
    // Cancel any ongoing NFC operation
    await cancelScan()
    // Small delay to ensure modal is fully closed before starting new scan
    setTimeout(() => {
      checkNfcAndScanPassport()
    }, 300)
  }

  const handleNfcTimeoutCancel = async () => {
    setShowNfcTimeoutModal(false)
    setCurrentEvent(null)
    await cancelScan()
  }

  const handleShowCheckPassportModal = () => {
    setShowNfcTimeoutModal(false)
    setShowCheckPassportModal(true)
  }

  const handleCheckPassportConfirm = () => {
    // User confirms they have NFC symbol -> show CHIP_NOT_DETECTED
    setShowCheckPassportModal(false)
    setCurrentStep("CHIP_NOT_DETECTED")
    setScanStep("CHIP_NOT_DETECTED")
  }

  const handleCheckPassportDecline = () => {
    // User says they don't have NFC symbol -> show DOC_NOT_SUPPORTED
    setShowCheckPassportModal(false)
    setCurrentStep("DOC_NOT_SUPPORTED")
    setScanStep("DOC_NOT_SUPPORTED")
  }

  const handleCheckPassportClose = () => {
    setShowCheckPassportModal(false)
  }

  const handleNfcSystemFailureClose = () => {
    setShowNfcSystemFailureModal(false)
    // Go back to choose ID type after dismissing the error
    setCurrentStep("CHOOSE_ID_TYPE")
    setScanStep("CHOOSE_ID_TYPE")
  }

  const handleWifiInterferenceRetry = async () => {
    setShowWifiInterferenceModal(false)
    // Reset state before retry
    setCurrentEvent(null)
    // Cancel any ongoing NFC operation
    await cancelScan()
    // Small delay to ensure modal is fully closed before starting new scan
    setTimeout(() => {
      checkNfcAndScanPassport()
    }, 300)
  }

  const handleWifiInterferenceCancel = () => {
    setShowWifiInterferenceModal(false)
  }

  const handleMrzErrorClose = () => {
    setShowMrzErrorModal(false)
    setCurrentMrzError(null)
    setShowManualMrzEditor(true)
    startManualMrzEntry()
    setShowMrzConfirmationMode(false)
  }

  const handleDuplicateClose = () => {
    setShowDuplicateModal(false)
    if (currentStep === "SCAN_REGULAR_PASSPORT") return
    setExtractedMrzData(undefined)
    setShowMrzConfirmationMode(false)
    setCurrentStep("GET_READY_TO_SCAN")
    setScanStep("GET_READY_TO_SCAN")
  }

  const handleTimeout = () => {
    setShowMrzErrorModal(false)
    setCurrentMrzError(null)
    setShowManualMrzEditor(true)
    startManualMrzEntry()
  }

  const handleManualMrzClose = () => {
    setShowManualMrzEditor(false)
    setShowMrzConfirmationMode(false)
    // Only end timer if not in confirmation mode
    if (!showMrzConfirmationMode) {
      const timing = endManualMrzEntry(false)
      if (timing) {
        reportEvent("manual_mrz_cancelled", undefined, null, { operationTiming: timing })
      }
    }
  }

  const handleNfcScanFailedPageContinue = () => {
    setCurrentStep("CHOOSE_ID_TYPE")
    setScanStep("CHOOSE_ID_TYPE")
  }

  const handleExpiredIdPageContinue = () => {
    setExtractedMrzData(undefined)
    setShowMrzConfirmationMode(false)
    setCurrentStep("CHOOSE_ID_TYPE")
    setScanStep("CHOOSE_ID_TYPE")
  }

  const handleChipNotDetectedPageContinue = () => {
    setCurrentStep("CHOOSE_ID_TYPE")
    setScanStep("CHOOSE_ID_TYPE")
  }

  const handleDocNotSupportedPageContinue = () => {
    setCurrentStep("CHOOSE_ID_TYPE")
    setScanStep("CHOOSE_ID_TYPE")
  }

  // Monitor for NFC being re-enabled after user goes to settings
  // Only show the ready modal on Android when user manually enabled NFC through settings
  useEffect(() => {
    if (
      Platform.OS === "android" &&
      userWentToNfcSettings &&
      !showNfcDisabledModal &&
      pendingNfcScan &&
      mrz
    ) {
      // NFC was re-enabled after user went to settings, show ready modal
      setShowNfcReadyModal(true)
    }
  }, [showNfcDisabledModal, pendingNfcScan, mrz, userWentToNfcSettings])

  return (
    <View style={styles.container}>
      <NFCModalView
        visible={showNFCModal}
        currentEvent={currentEvent}
        onClose={() => onCancelScan()}
      />
      {/* Duplicate alert modal */}
      <AlertModal
        visible={showDuplicateModal}
        onClose={handleDuplicateClose}
        onAccept={handleDuplicateClose}
        icon={require("@/assets/images/icons/AlertTriangle.png")}
        iconSize={64}
        title={t(
          duplicateHasChip
            ? "scanning.modals.duplicateWithChip.title"
            : "scanning.modals.duplicate.title",
        )}
        description={t(
          duplicateHasChip
            ? "scanning.modals.duplicateWithChip.description"
            : "scanning.modals.duplicate.description",
        )}
        buttonText={t("scanning.modals.duplicate.chooseAnother")}
        buttonText2={t("cancel")}
      />
      {/* NFC retry alert modal */}
      <AlertModal
        visible={showNfcRetryModal}
        onClose={handleNfcRetryCancel}
        onAccept={handleNfcRetry}
        icon={require("@/assets/images/icons/RedCross.png")}
        iconSize={64}
        title={
          nfcAttempts > 0 && nfcAttempts - 1 < NFC_MODAL_CONTENT.length
            ? t(NFC_MODAL_CONTENT[nfcAttempts - 1].titleKey)
            : ""
        }
        description={
          nfcAttempts > 0 && nfcAttempts - 1 < NFC_MODAL_CONTENT.length ? (
            <Trans
              i18nKey={NFC_MODAL_CONTENT[nfcAttempts - 1]?.descriptionKey ?? ""}
              components={{ bold: <Text style={{ fontWeight: "700" }} /> }}
            />
          ) : (
            ""
          )
        }
        disclaimer={t("scanning.attemptOf", {
          attempt:
            nfcAttempts > 0 && nfcAttempts - 1 < NFC_MODAL_CONTENT.length
              ? (NFC_MODAL_CONTENT[nfcAttempts - 1]?.attempt ?? 0)
              : 0,
          max: NFC_MAX_ATTEMPTS,
        })}
        buttonText={t("scanning.tryAgain")}
        buttonText2={t("cancel")}
      />
      {/* NFC timeout retry alert modal */}
      <AlertModal
        visible={showNfcTimeoutModal}
        onClose={handleNfcTimeoutCancel}
        onAccept={handleNfcTimeoutRetry}
        icon={require("@/assets/images/icons/RedCross.png")}
        iconSize={64}
        title={
          nfcAttempts > 0 && nfcAttempts - 1 < NFC_TIMEOUT_MODAL_CONTENT.length
            ? t(NFC_TIMEOUT_MODAL_CONTENT[nfcAttempts - 1]?.titleKey ?? "")
            : ""
        }
        description={
          nfcAttempts > 0 && nfcAttempts - 1 < NFC_TIMEOUT_MODAL_CONTENT.length
            ? t(NFC_TIMEOUT_MODAL_CONTENT[nfcAttempts - 1]?.descriptionKey ?? "")
            : ""
        }
        disclaimer={t("scanning.attemptOf", {
          attempt:
            nfcAttempts > 0 && nfcAttempts - 1 < NFC_TIMEOUT_MODAL_CONTENT.length
              ? (NFC_TIMEOUT_MODAL_CONTENT[nfcAttempts - 1]?.attempt ?? 0)
              : 0,
          max: NFC_MAX_ATTEMPTS,
        })}
        buttonText={t("scanning.tryAgain")}
        buttonText2={t("cancel")}
        linkText={nfcAttempts === 2 ? t("scanning.howToCheck") : undefined}
        onLinkPress={nfcAttempts === 2 ? handleShowCheckPassportModal : undefined}
      />
      {/* NFC system failure alert modal - device restart required */}
      <AlertModal
        visible={showNfcSystemFailureModal}
        onClose={handleNfcSystemFailureClose}
        onAccept={handleNfcSystemFailureClose}
        icon={require("@/assets/images/icons/RedCross.png")}
        iconSize={64}
        title={t("scanning.modals.nfcSystemFailure.title")}
        description={
          <Trans
            i18nKey="scanning.modals.nfcSystemFailure.description"
            components={{ bold: <Text style={{ fontWeight: "700" }} /> }}
          />
        }
      />
      {/* WiFi interference alert modal - iOS only */}
      <AlertModal
        visible={showWifiInterferenceModal}
        onClose={handleWifiInterferenceCancel}
        onAccept={handleWifiInterferenceRetry}
        icon={require("@/assets/images/icons/RedCross.png")}
        iconSize={64}
        title={t("scanning.modals.wifiInterference.title")}
        description={
          <Trans
            i18nKey="scanning.modals.wifiInterference.description"
            components={{ bold: <Text style={{ fontWeight: "700" }} /> }}
          />
        }
        buttonText={t("scanning.tryAgain")}
        buttonText2={t("cancel")}
      />
      {/* Check passport modal */}
      <CheckPassportModal
        visible={showCheckPassportModal}
        onClose={handleCheckPassportClose}
        onConfirm={handleCheckPassportConfirm}
        onDecline={handleCheckPassportDecline}
        idType={documentType as DocumentType}
      />
      {/* MRZ timeout alert modal - Code not detected */}
      <AlertModal
        visible={showMrzTimeoutModal}
        onClose={() => setShowMrzTimeoutModal(false)}
        onAccept={() => {
          setShowMrzTimeoutModal(false)
          // Retry scan
          handleTimeout()
        }}
        icon={require("@/assets/images/icons/RedCross.png")}
        iconSize={64}
        title={t("scanning.modals.mrzTimeout.title")}
        description={t("scanning.modals.mrzTimeout.description")}
        buttonText={t("scanning.modals.mrzTimeout.enterManually")}
        buttonText2={t("cancel")}
      />
      {/* NFC disabled alert modal - Android */}
      <AlertModal
        visible={showNfcDisabledModal}
        onClose={() => setShowNfcDisabledModal(false)}
        onAccept={async () => {
          setShowNfcDisabledModal(false)
          // Mark that user is being sent to settings to enable NFC
          setUserWentToNfcSettings(true)
          try {
            await openNfcSettings()
          } catch (error) {
            console.error("Error opening NFC settings:", error)
          }
        }}
        icon={require("@/assets/images/icons/nfc-icon.png")}
        iconSize={64}
        title={t("scanning.modals.nfcDisabled.title")}
        description={t("scanning.modals.nfcDisabled.description")}
        disclaimer={t("scanning.modals.nfcDisabled.disclaimer")}
        buttonText={t("scanning.modals.nfcDisabled.enableNFC")}
        buttonText2={t("cancel")}
      />
      {/* NFC ready alert modal - Only shown on Android after user enables NFC in settings */}
      <AlertModal
        visible={showNfcReadyModal}
        onClose={handleNfcReadyCancel}
        onAccept={handleNfcReadyAccept}
        icon={require("@/assets/images/icons/nfc-icon.png")}
        iconSize={64}
        title={t("scanning.modals.nfcReady.title")}
        description={t("scanning.modals.nfcReady.description")}
        buttonText={t("scanning.modals.nfcReady.startScan")}
        buttonText2={t("cancel")}
      />
      {/* TODO: Change to the new modal
      <MRZErrorModal
        visible={showMrzErrorModal}
        onClose={handleMrzErrorClose}
        error={currentMrzError || ""}
        onManualEntry={handleMrzErrorManualEntry}
      /> */}
      {/* Not sure if this one is needed or if it is legacy */}
      <AlertModal
        visible={showMrzErrorModal}
        onClose={handleMrzErrorClose}
        onAccept={async () => {
          if (currentMrzError) await sendErrorToAPI(toErrorLog(currentMrzError))
          handleMrzErrorClose()
        }}
        icon={require("@/assets/images/icons/RedCross.png")}
        iconSize={64}
        title={t("scanning.modals.mrzScanFailed.title")}
        description={t("scanning.modals.mrzScanFailed.description")}
        buttonText={t("scanning.modals.mrzScanFailed.sendReport")}
        buttonText2={t("scanning.modals.mrzScanFailed.enterManually")}
      />
      {/* TODO: Change to the new modal, hook this in */}
      <ManualMRZEditor
        visible={showManualMrzEditor}
        onClose={handleManualMrzClose}
        onConfirm={handleManualMrzEntry}
        documentType={documentType as DocumentType}
        initialMrz={showMrzConfirmationMode ? extractedMrzData : undefined}
        confirmationMode={showMrzConfirmationMode}
      />
      {currentStep === "CHOOSE_ID_TYPE" && (
        <ChooseIDTypeView
          onBack={handleBack}
          onSelectIDType={handleSelectIDType}
          onNoEPassport={handleNoEPassport}
          onAddAnyway={handleAddAnyway}
          onNoneForRequest={handleNoneForRequest}
          allowedVerificationMethods={allowedVerificationMethods}
          requestDomain={heldRequest?.params.domain ?? null}
          initialChoice={chooserChoice}
          onCountryChange={setChosenCountry}
          onSelectAadhaar={handleSelectAadhaar}
          heldCountries={Object.values(passports ?? {}).map((passport) =>
            issuerOfMrz(passport.mrz),
          )}
        />
      )}
      {currentStep === "SCAN_AADHAAR" && (
        <AadhaarQrScan onBack={handleRegularPassportBack} onDone={handleAadhaarRead} />
      )}
      {currentStep === "SCAN_REGULAR_PASSPORT" && (
        <RegularPassportScan
          onBack={handleRegularPassportBack}
          onDone={handleRegularPassportDone}
          requireAuthenticity={!__DEV__}
          idType={documentType as DocumentType}
          printedId={decision ? printedIdReading(decision.documents) : null}
        />
      )}
      {currentStep === "GET_READY_TO_SCAN" && (
        <GetReadyToScan
          onBack={handleBack}
          onStartScan={onScanMRZ}
          onManualEntry={handleManualEntryFromGetReady}
          showManualEntry={showManualEntryOnGetReady}
          idType={documentType as DocumentType}
        />
      )}
      {currentStep === "MRZ_SUCCESS" && (
        <EventPage
          onContinue={handleMrzSuccessPageContinue}
          stepType={EventPageType.MRZ}
          initialCountdown={5}
        />
      )}
      {currentStep === "PREPARE_ID" && (
        <PrepareIDView
          onBack={handleBack}
          onScan={handlePrepareIdScan}
          // onDebugManualMRZ={handleDebugManualMRZ}
          documentType={documentType as DocumentType}
          key={documentType}
        />
      )}
      {currentStep === "NFC_CHIP_SCAN_FAIL" && (
        <EventPage
          onContinue={handleNfcScanFailedPageContinue}
          stepType={EventPageType.NFC_FAILED}
          {...cameraFallbackProps}
        />
      )}
      {currentStep === "CHECKING_ID" && <CheckingIDView />}
      {currentStep === "NFC_SUCCESS" && (
        <EventPage
          onContinue={handleNfcSuccessPageContinue}
          stepType={nfcSuccessPage}
          initialCountdown={5}
          loading={savingId}
          descriptionOverride={
            heldRequest && nfcSuccessPage === EventPageType.NFC
              ? t("eventPage.description.successWithRequest", {
                  domain: heldRequest.params.domain,
                })
              : undefined
          }
        />
      )}
      {currentStep === "ID_NOT_SUPPORTED" && (
        <EventPage
          onContinue={handleNfcSuccessPageContinue}
          stepType={EventPageType.NOT_SUPPORTED}
          {...cameraFallbackProps}
        />
      )}
      {currentStep === "EXPIRED_ID" && (
        <EventPage onContinue={handleExpiredIdPageContinue} stepType={EventPageType.EXPIRED_ID} />
      )}
      {currentStep === "CHIP_NOT_DETECTED" && (
        <EventPage
          onContinue={handleChipNotDetectedPageContinue}
          stepType={EventPageType.CHIP_NOT_DETECTED}
          {...cameraFallbackProps}
        />
      )}
      {currentStep === "DOC_NOT_SUPPORTED" && (
        <EventPage
          onContinue={handleDocNotSupportedPageContinue}
          stepType={EventPageType.DOC_NOT_SUPPORTED}
          {...cameraFallbackProps}
        />
      )}
      {currentStep === "FACE_MATCH" &&
        faceSubject &&
        (scannedPassport && hasSingleBaseProof(scannedPassport) ? (
          <FaceMatchStep
            subject={faceSubject}
            notice={t("scanning.idRead")}
            required
            onDone={handleCameraReadFaceDone}
          />
        ) : (
          <FaceMatchStep
            subject={faceSubject}
            notice={t("scanning.idAdded")}
            onDone={() => setShouldContinue(true)}
          />
        ))}
      {currentStep === "CHIP_FOUND" && (
        <EventPage
          stepType={EventPageType.CHIP_FOUND}
          onContinue={handleChipFoundContinue}
          // The template can be a chip version of a document that has none: keep the camera read
          onSecondary={() => cameraRead && acceptCameraRead(cameraRead)}
          secondaryTextOverride={t("scanning.noChip")}
        />
      )}
    </View>
  )
}

export default ScanPassportView

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#000000",
  },
})
