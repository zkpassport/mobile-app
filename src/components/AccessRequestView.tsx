import React, { useEffect, useState, useRef, useMemo, useCallback } from "react"
import {
  View,
  StyleSheet,
  Alert,
  ScrollView,
  StatusBar,
  TouchableOpacity,
  NativeSyntheticEvent,
  NativeScrollEvent,
  Animated,
  LayoutChangeEvent,
  Linking,
  Text,
} from "react-native"
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake"
import {
  AccessRequestHeader,
  IDSelectedCard,
  RequestedInfo,
  AccessRequestActions,
  type AccessRequestActionsHandle,
} from "./AccessRequest"
import { UnableToContinue } from "./AccessRequest/UnableToContinue"
import { PrivacySummaryModal } from "./AccessRequest/PrivacySummaryModal"
import {
  CircuitManifest,
  FacematchMode,
  getChainFromQuery,
  NullifierType,
  PassportViewModel,
  ProofResult,
  QRCodeData,
  QueryResult,
} from "@zkpassport/utils"
import { useWebSocket } from "@/context/WebSocketContext"
import { canGenerateProofForCircuit, getPassportFieldsFromQuery } from "@/lib/credentials"
import {
  buildRequestedItems,
  emptyRequestedItems,
  hasUnmetCheck,
  RequestedItems,
} from "@/lib/requestedItems"
import {
  checkManifestVersion,
  clearCachedCircuitManifest,
  getCircuitManifest,
} from "@/lib/circuit-matcher"
import { useSettings } from "@/context/SettingsContext"
import { useError } from "@/context/ErrorContext"
import {
  getVerificationMethodForPassport,
  isIDSupported,
  VerificationMethod,
} from "@zkpassport/utils"
import { useTranslation } from "react-i18next"
import { createOperationTimer, OperationTimer } from "@/services/TimingService"
import { getErrorMessage, getPassportUniqueId } from "@/lib"
import {
  AppAttestNotSupportedError,
  EventType,
  ErrorType,
  ZKPassportError,
  CircuitError,
  CircuitErrorSubType,
  SanctionsFailedError,
  OperationTiming,
} from "@/types/Error"
import {
  createGenericCircuitError,
  // eslint-disable-next-line import/no-unresolved
} from "@/lib/errorUtils"
import { useProofGenerationHandlers } from "@/hooks/proof"
import { reportActivity } from "@/services/ActivityReportingService"
import { reportEvent, RequestBlockedReason } from "@/services/EventReportingService"
import { createStepTimer, ProofStep } from "@/lib/proofSteps"
import BaseProofService, { DisclosureProofService } from "@/services/ProofService"
import { useAnimatedProgress } from "@/hooks/useAnimatedProgress"
import { DisclosureProofErrors, ProofModeEnum, StageEnum } from "@/types/ProofService"
import FaceMatch from "./facematch/FaceMatch"
import {
  ATTESTED_ID_ATTESTATION_RENEWAL_AGE_MS,
  FaceMatchError,
  FaceMatchService,
} from "@/services/facematch/facematch"
import { DiskStorageService } from "@/services/StorageService"
import AppAttest from "../../modules/app-attest-module"
import { FaceMatchMode } from "@/services/facematch/asn"
import { AttestationContainer } from "@/services/facematch/facematch"
import { getLoadingText } from "@/lib/utils/accessReq"
import { LoadingOverlay } from "./AccessRequest/LoadingOverlay"
import { HistoryService } from "@/services/HistoryService"
import { msgFromError } from "@/services/facematch/utils"
import { createAppRegistryClient } from "@/lib/registry"
import { getCertificateRootFromBaseProofs } from "@/lib/certificateRoot"
import { hasSingleBaseProof, isChiplessPassport } from "@/lib/chiplessPassport"
import { isPassportAccepted } from "@/lib/verificationMethodPolicy"
import { isSchemeAllowedFor } from "@/lib/features"
import { prefetchFaceMatchModels } from "@/services/facematch/models"
import { restartSrsDownload, waitForSrsDownload } from "@/lib/noir"
import {
  attestFaceScan,
  faceSubjectFromPassport,
  type FaceScan,
  reportAttestationGenerated,
} from "@/services/facematch/attestation"
import { router } from "expo-router"
import { LinearGrad } from "./ui/Text/LinearGradient"
import { useQRScanner } from "@/context/QRScannerContext"
import { ArrowDown } from "lucide-react-native"
import { LinearGradient } from "expo-linear-gradient"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { authenticateWithBiometrics } from "@/lib/permissions"
import { type RegistryClient } from "@zkpassport/registry"

const getBaseFailure = (error: unknown): { step?: ProofStep; circuit?: string } => {
  if (!(error instanceof ZKPassportError)) return {}
  const circuit = (error.context?.circuit_name as string | undefined) || undefined
  let step: ProofStep | undefined
  if (circuit?.includes("id_data")) step = ProofStep.IdData
  else if (circuit?.includes("dsc")) step = ProofStep.Dsc
  else if (circuit?.includes("integrity")) step = ProofStep.Integrity
  return { step, circuit }
}

const isSafeReturnUrl = (url: string | null | undefined): url is string => {
  if (!url) {
    return false
  }
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(url)
  if (!match) {
    return false
  }
  const scheme = match[1].toLowerCase()
  return !["javascript", "data", "file"].includes(scheme)
}

// Throws "Unsupported chain" when the request is bound to a chain without a registry
const createRequestRegistryClient = (request: QRCodeData | null): RegistryClient =>
  createAppRegistryClient(getChainFromQuery(request?.query ?? {}, request?.devMode ?? false))

interface AccessRequestViewProps {
  onClose: () => void
  credentialsRequest: QRCodeData | null
  passport: PassportViewModel | null
  approved?: boolean
}

const AccessRequestView = ({
  onClose,
  credentialsRequest,
  passport,
  approved = false,
}: AccessRequestViewProps) => {
  const { t } = useTranslation()
  const {
    isDomainVerified,
    domainTrust,
    notifyAccept,
    notifyReject,
    notifyError,
    notifyProof,
    notifyDone,
    closeConnection,
  } = useWebSocket()
  const {
    settings,
    getCommitmentSalt,
    getBaseSubproofs,
    canGenerateProofs,
    updateSettings,
    passports,
    clearBaseProofs,
    deleteAllPassports,
  } = useSettings()

  const { reportError, resetCircuitErrorRetry, setRetryProofGeneration } = useError()
  const { closeScanner } = useQRScanner()

  // Use the active passport from settings, falling back to the prop
  const activePassport =
    settings.activePassport && passports[settings.activePassport]
      ? passports[settings.activePassport]
      : passport
  const [isLoading, setIsLoading] = useState(false)
  const [isComplete, setIsComplete] = useState(false)
  const circuitManifestRef = useRef<CircuitManifest | null>(null)
  const [domainVerifying, setDomainVerifying] = useState(false)
  const [queryResults, setQueryResults] = useState<QueryResult | null>(null)
  const [loadingText, setLoadingText] = useState(t("accessRequest.verifying"))
  const accessRequestTimerRef = useRef<OperationTimer | null>(null)
  const [showFaceMatch, setShowFaceMatch] = useState(false)
  const [srsDownloadProgress, setSrsDownloadProgress] = useState(1)
  // Cache FaceMatch attestation for retries when base proofs are still generating
  const facematchAttestationRef = useRef<AttestationContainer | null>(null)
  const closeModalScheduledRef = useRef(false)
  const areBaseSubproofsCachedRef = useRef(false)
  const startedActivityReportedRef = useRef<string | null>(null)
  const finalActivityReportedRef = useRef<string | null>(null)
  const activityFields = (requestId: string) => ({
    requestId,
    domain: credentialsRequest?.domain ?? "",
    scope: credentialsRequest?.service?.scope,
    policyId: credentialsRequest?.service?.policyId,
    devMode: credentialsRequest?.devMode ?? false,
    boundData: credentialsRequest?.query?.bind,
  })
  const reportFinalActivity = (
    requestId: string,
    fields: {
      status: "success" | "failed"
      errorCode?: string
      durationMs?: number
      circuitVersion?: string
    },
  ) => {
    // Failures report once, but a success always passes: a retry can succeed after a failure
    if (finalActivityReportedRef.current === requestId && fields.status !== "success") return
    finalActivityReportedRef.current = requestId
    reportActivity({ ...activityFields(requestId), ...fields })
  }
  useEffect(() => {
    const pubkey = credentialsRequest?.pubkey
    if (!pubkey || startedActivityReportedRef.current === pubkey) return
    startedActivityReportedRef.current = pubkey
    reportActivity({ ...activityFields(pubkey), status: "started" })
  }, [credentialsRequest])
  const approvedRequestRef = useRef<string | null>(null)
  const notifiedAcceptRef = useRef<string | null | undefined>(undefined)
  const unapprovedRequestRef = useRef<string | null>(null)
  const proofOutcomeReportedRef = useRef<string | null>(null)
  const requestEventProps = () => ({
    domain: credentialsRequest?.domain ?? undefined,
    service_name: credentialsRequest?.service?.name ?? undefined,
    field_count: credentialsRequest?.query
      ? Object.keys(credentialsRequest.query).length
      : undefined,
    mode: credentialsRequest?.mode ?? undefined,
    dev_mode: credentialsRequest?.devMode ?? false,
    sdk_version: credentialsRequest?.sdkVersion ?? undefined,
  })
  const reportProofOutcome = (
    requestId: string,
    event: "proof_generation_succeeded" | "proof_generation_failed" | "proof_generation_cancelled",
    properties: Record<string, unknown>,
    operationTiming?: OperationTiming,
  ) => {
    if (proofOutcomeReportedRef.current === requestId && event !== "proof_generation_succeeded")
      return
    proofOutcomeReportedRef.current = requestId
    reportEvent(
      event,
      {
        ...requestEventProps(),
        ...properties,
      },
      requestId,
      { operationTiming },
    )
  }
  const [showPrivacyModal, setShowPrivacyModal] = useState(false)
  // Salted nullifier -> Maximum Privacy Mode (1), otherwise Standard Privacy Mode (0)
  const privacyMode: 0 | 1 =
    credentialsRequest?.uniqueIdentifierType === NullifierType.SALTED ||
    credentialsRequest?.uniqueIdentifierType === NullifierType.SALTED_MOCK
      ? 1
      : 0

  // // Add refs to track the position of the purpose icon
  // const purposeIconRef = useRef<View>(null)
  // const [iconPosition, setIconPosition] = useState({ x: 0, y: 0 })
  const [progress, setProgress] = useState(0)
  const [isScrolledToBottom, setIsScrolledToBottom] = useState(false)
  const [isSliderActive, setIsSliderActive] = useState(false)
  const scrollViewRef = useRef<ScrollView>(null)
  const actionsRef = useRef<AccessRequestActionsHandle>(null)
  const scrollIndicatorAnim = useRef(new Animated.Value(1)).current
  const safeAreaInsets = useSafeAreaInsets()

  // TODO: Make the back gesutre do nothing when the loading overlay is visible

  // Function to measure and update icon position
  // const measureIconPosition = () => {
  //   if (purposeIconRef.current) {
  //     purposeIconRef.current.measure((_fx, _fy, _width, _height, px, py) => {
  //       setIconPosition({ x: px, y: py })
  //     })
  //   }
  // }

  const getBaseProofProgressShare = () => {
    if (credentialsRequest?.mode === "fast") {
      return areBaseSubproofsCachedRef.current ? 10 : 85
    } else {
      return areBaseSubproofsCachedRef.current ? 10 : 50
    }
  }

  // Use the animated progress hook
  const { animateProgress, clearProgressAnimation } = useAnimatedProgress({
    onProgressChange: setProgress,
  })

  useEffect(() => {
    if (!credentialsRequest?.topic) {
      return
    }

    setIsLoading(false)
    setIsComplete(false)
    // setShowPassportSelector(false)
    setQueryResults(null)
    setLoadingText(t("accessRequest.verifying"))
    setProgress(0)
    setShowFaceMatch(false)
    setIsScrolledToBottom(false)
    startedBaseProofGenerationRef.current = false
    closeModalScheduledRef.current = false

    if (accessRequestTimerRef.current?.isRunning()) {
      accessRequestTimerRef.current.end()
    }
    accessRequestTimerRef.current = null

    clearProgressAnimation()
    setRetryProofGeneration(null)
  }, [credentialsRequest?.topic, t])

  useEffect(() => {
    ;(async () => {
      if (activePassport && credentialsRequest?.query) {
        setQueryResults(getPassportFieldsFromQuery(credentialsRequest?.query!, activePassport))
      }
    })()
  }, [activePassport, credentialsRequest])

  // One registry client per request. For a request bound to a chain without a registry, this keeps
  // the "Unsupported chain" error instead, which handleAccept reports when the user accepts
  const requestRegistry = useMemo(() => {
    try {
      return { client: createRequestRegistryClient(credentialsRequest) }
    } catch (error) {
      return { error }
    }
  }, [credentialsRequest])

  useEffect(() => {
    // Prefetch the circuit manifest so the user doesn't have to wait for it to be fetched
    // when clicking on confirm
    if (!requestRegistry.client) {
      return
    }
    getCircuitManifest(requestRegistry.client).then((manifest) => {
      circuitManifestRef.current = manifest
    })
  }, [requestRegistry])

  useEffect(() => {
    if (!credentialsRequest?.topic) {
      return
    }

    if (credentialsRequest.devMode) {
      console.log("dev mode is enabled, skipping domain verification")
      setDomainVerifying(false)
      return
    }

    setDomainVerifying(true)
    const timeout = setTimeout(() => {
      // If the domain is not verified after 30 seconds, we consider it as not verified
      setDomainVerifying(false)
    }, 30000)

    return () => clearTimeout(timeout)
  }, [credentialsRequest?.topic])

  useEffect(() => {
    if (isDomainVerified || domainTrust?.status === "unverified") {
      setDomainVerifying(false)
    }
  }, [isDomainVerified, domainTrust])

  // Animate scroll indicator appearance/disappearance
  useEffect(() => {
    Animated.timing(scrollIndicatorAnim, {
      toValue: isScrolledToBottom ? 0 : 1,
      duration: 250,
      useNativeDriver: true,
    }).start()
  }, [isScrolledToBottom, scrollIndicatorAnim])

  // Use custom hook for proof generation handlers
  const {
    integrityProofNestedOperationHandler,
    accessRequestProgressHandler,
    startedBaseProofGenerationRef,
  } = useProofGenerationHandlers({
    accessRequestTimerRef,
    animateProgress,
    clearProgressAnimation,
    setLoadingText,
    getLoadingText,
    getBaseProofProgressShare,
    isLoading,
    credentialsRequest,
    notifyError,
    setProgress,
    settings,
    t,
  })

  const closeModal = useCallback(() => {
    if (closeModalScheduledRef.current) {
      return
    }

    closeModalScheduledRef.current = true

    // Close the modal immediately for better UX
    onClose()

    // Do cleanup in the background
    setTimeout(() => {
      closeConnection()
      setIsLoading(false)
      setIsComplete(false)
      setProgress(0)
      startedBaseProofGenerationRef.current = false
      facematchAttestationRef.current = null
      closeModalScheduledRef.current = false
    }, 1000)
  }, [closeConnection, onClose, setIsComplete, setIsLoading, setProgress])

  const handleComplete = useCallback(() => {
    const returnDeepLink = credentialsRequest?.returnDeepLink
    if (isSafeReturnUrl(returnDeepLink)) {
      Linking.openURL(returnDeepLink).catch((error) => {
        console.log("Failed to open returnDeepLink:", error)
      })
    }
    closeModal()
  }, [credentialsRequest?.returnDeepLink, closeModal])

  // Keep the screen awake when loading
  useEffect(() => {
    if (isLoading) {
      activateKeepAwakeAsync("verification")
    } else {
      deactivateKeepAwake("verification")
    }

    // Cleanup: deactivate keep awake when component unmounts
    return () => {
      deactivateKeepAwake("verification")
    }
  }, [isLoading])

  // Cleanup progress animation and timer on unmount
  useEffect(() => {
    return () => {
      clearProgressAnimation()
      // End timer if component unmounts while timer is running
      if (accessRequestTimerRef.current?.isRunning()) {
        accessRequestTimerRef.current.end()
      }
    }
  }, [])

  const clearProofCaches = async () => {
    await clearBaseProofs()
    await clearCachedCircuitManifest()
  }

  const confirmWithBiometrics = async (): Promise<boolean> => {
    // Wait so Face ID does not cut off the slider's haptic feedback
    await new Promise((resolve) => setTimeout(resolve, 300))
    if (await authenticateWithBiometrics()) return true
    actionsRef.current?.resetSlider()
    return false
  }

  const handleAccept = async (isRetry = false, facematchAttestation?: AttestationContainer) => {
    let currentCircuit = ""
    let attemptedCircuits: string[] = []
    let reportedCircuitVersion: string | undefined
    const stepTimer = createStepTimer()
    const succeededDisclosureCircuits: string[] = []
    const failedDisclosureCircuits: { name: string; error: string }[] = []
    const disclosureProofCountRef = { current: 0 }
    if (!queryResults) {
      return
    }

    // Validate FaceMatch attestation is provided when required
    if (queryResults?.facematch && !facematchAttestation) {
      throw new CircuitError(
        CircuitErrorSubType.MissingAttestation,
        "FaceMatch attestation is required but was not provided",
        { circuit_name: "facematch, at handle accept" },
      )
    }

    // Start access request timer
    if (!isRetry) {
      // With an attestation, don't prompt again: a fresh scan is a stronger
      // check than Face ID, and the stored-attestation path runs its own check
      if (settings.requireAuthForVerification && !facematchAttestation) {
        if (!(await confirmWithBiometrics())) return
      }
      accessRequestTimerRef.current = createOperationTimer("access_request")

      if (credentialsRequest?.pubkey && approvedRequestRef.current !== credentialsRequest.pubkey) {
        approvedRequestRef.current = credentialsRequest.pubkey
        reportEvent("request_approved", requestEventProps(), credentialsRequest.pubkey)
      }
    }

    areBaseSubproofsCachedRef.current = await BaseProofService.areBaseSubproofsCached(settings)
    accessRequestTimerRef.current?.addMetadata({
      baseproofs_cached: areBaseSubproofsCachedRef.current,
    })

    try {
      if (!activePassport) {
        return
      }
      // The app only opens a request for an accepted ID, but the user can switch IDs after. A
      // camera-read ID is also checked against the feature flags here, whichever way the request came in
      const credentialAccepted =
        isPassportAccepted(
          activePassport,
          credentialsRequest?.allowedVerificationMethods,
          credentialsRequest?.query,
          {
            mode: credentialsRequest?.mode,
            sdkVersion: credentialsRequest?.sdkVersion,
            uniqueIdentifierType: credentialsRequest?.uniqueIdentifierType,
          },
        ) &&
        (!isChiplessPassport(activePassport) ||
          (await isSchemeAllowedFor(
            getVerificationMethodForPassport(activePassport),
            credentialsRequest?.domain,
          )))
      if (
        (hasSingleBaseProof(activePassport) || isIDSupported(activePassport)) &&
        credentialAccepted &&
        canGenerateProofs()
      ) {
        setIsLoading(true)
        const { client: registryClient, error: registryError } = requestRegistry
        if (!registryClient) {
          // No proof for a chain without a registry could be verified, so none is generated
          await notifyError(getErrorMessage(registryError))
          throw registryError
        }
        if (!isRetry && !settings.generatingBaseSubproofs) {
          animateProgress(0, 5, 10000)
        }
        let baseSubproofs: ProofResult[] | undefined
        const acceptKey = credentialsRequest?.pubkey ?? null
        if (notifiedAcceptRef.current !== acceptKey) {
          if (await notifyAccept()) {
            notifiedAcceptRef.current = acceptKey
          }
        }

        try {
          await waitForSrsDownload(setSrsDownloadProgress)

          // Start base subproofs timer
          if (accessRequestTimerRef.current) {
            accessRequestTimerRef.current.startSubOperation("base_subproof_generation")
          }

          // This is equivalent to using settings.activePassport,
          // but to make sure there isn't a state issue with the active passport
          // we use the passport data itself to generate the unique id
          // and make sure the passport and active passport match
          const passportId = getPassportUniqueId(activePassport)
          // If there's a mismatch between the selected passport and the active passport, log it
          if (passportId !== settings.activePassport) {
            console.log(
              "Passport ID mismatch, expected: " +
                settings.activePassport +
                ", actual: " +
                passportId,
            )
          }
          const results = await getBaseSubproofs(passportId, activePassport, registryClient)
          // An attested ID proof has no certificate root to check
          if (results && isChiplessPassport(activePassport)) {
            baseSubproofs = results
          } else if (results) {
            // Check if the cached proof was generated against the request's chain
            const certificateRoot = getCertificateRootFromBaseProofs(results)

            const latestCertificateRoot = await registryClient.getLatestCertificateRoot()
            const latestCertificateRootBigInt = BigInt(latestCertificateRoot)
            if (latestCertificateRootBigInt !== certificateRoot) {
              console.log(
                `Cached proof was generated against the wrong certificate root, resetting cache. Expected: ${certificateRoot}, Actual: ${latestCertificateRoot}`,
              )
              // Face attestations do not depend on the certificate registry, so they are kept
              await clearProofCaches()
              await handleAccept(true, facematchAttestationRef.current ?? undefined)
              return
            }

            baseSubproofs = results
            if (!isRetry && !startedBaseProofGenerationRef.current) {
              animateProgress(5, getBaseProofProgressShare(), 15000)
            }
          }
        } catch (error) {
          setIsLoading(false)
          actionsRef.current?.resetSlider()

          if (
            error instanceof CircuitError &&
            error.errorSubType === CircuitErrorSubType.ProofGenerationFailed &&
            (error.context?.circuit_name?.includes("id_data") ||
              error.context?.circuit_name?.includes("dsc") ||
              error.context?.circuit_name?.includes("integrity")) &&
            activePassport &&
            activePassport.nationality === "ZKR"
          ) {
            // If the base proofs generation failed for a mock passport,
            // we should erase all the passports and redirect the user to the start screen
            // This is because it likely indicates that old unsupported mock passports are still present
            await deleteAllPassports()
            Alert.alert(
              t("errors.oldUnsupportedZKRPassport"),
              t("errors.oldUnsupportedZKRPassportDescription"),
            )
            if (router.canGoBack()) {
              router.back()
            } else {
              router.replace("/")
            }

            if (accessRequestTimerRef.current) {
              accessRequestTimerRef.current.endSubOperation(StageEnum.BaseSubproofGeneration)
            }
            // Return here and don't throw or report the error
            return
          }

          // End timers on error
          if (accessRequestTimerRef.current) {
            accessRequestTimerRef.current.endSubOperation(StageEnum.BaseSubproofGeneration)
            const timing = accessRequestTimerRef.current.end()

            // Set retry callback for proof generation
            setRetryProofGeneration(async () => {
              console.log("Retrying proof generation")
              await clearProofCaches()
              await handleAccept(true, facematchAttestationRef.current ?? undefined)
            })

            // Report the enhanced error to API if it's a ZKPassportError
            if (error instanceof ZKPassportError) {
              if (error.context) {
                error.context.timing = timing
              }
              await reportError(error, null, activePassport)
            } else {
              const enhancedError = createGenericCircuitError(
                error,
                currentCircuit,
                attemptedCircuits,
                timing,
              )
              await reportError(enhancedError, null, activePassport)
            }

            if (credentialsRequest?.pubkey) {
              const errorCode =
                error instanceof ZKPassportError ? error.errorType : ErrorType.CIRCUIT_ERROR
              const baseFailure = getBaseFailure(error)
              reportProofOutcome(
                credentialsRequest.pubkey,
                "proof_generation_failed",
                {
                  failed_step: baseFailure.step,
                  failed_circuit: baseFailure.circuit,
                  circuits_completed_count: succeededDisclosureCircuits.length,
                  error_code: errorCode,
                },
                timing,
              )
              reportFinalActivity(credentialsRequest.pubkey, {
                status: "failed",
                errorCode,
                durationMs: timing.time_elapsed_ms,
              })
            }
          }

          return
        }
        if (!baseSubproofs) {
          setIsLoading(false)
          return
        }

        // End base subproofs timer
        if (accessRequestTimerRef.current) {
          accessRequestTimerRef.current.endSubOperation(StageEnum.BaseSubproofGeneration)
        }

        if (accessRequestTimerRef.current) {
          accessRequestTimerRef.current.addMetadata({
            identity_proof_regenerated: false, // Default to false, will be overridden if regeneration occurs
          })
        }

        // Track base subproofs
        baseSubproofs.forEach((proof) => {
          if (proof.name) {
            attemptedCircuits.push(proof.name)
          }
        })
        const salt = await getCommitmentSalt()
        // Use the prefetched circuit manifest if available, otherwise fetch it
        const manifestRef = circuitManifestRef.current ?? undefined
        const { circuitManifest, circuitVersion } = await checkManifestVersion(
          registryClient,
          manifestRef,
        )
        reportedCircuitVersion = circuitVersion

        // Initialize DisclosureProofService
        const disclosureProofService = DisclosureProofService.getInstance()

        console.log("Generating access request proofs")

        // Start disclosure proofs timer when we begin disclosure proof generation
        const disclosureProofsTimerStartedRef = { current: false }

        const progressHandler = accessRequestProgressHandler(
          disclosureProofCountRef,
          succeededDisclosureCircuits,
          failedDisclosureCircuits,
          attemptedCircuits,
          disclosureProofsTimerStartedRef,
          t,
        )

        try {
          const result = await disclosureProofService.generateAccessRequestProofs({
            passport: activePassport,
            baseSubproofs,
            query: credentialsRequest?.query!,
            credentialsRequest: credentialsRequest as QRCodeData,
            salt,
            circuitManifest,
            registryClient,
            circuitVersion,
            facematchAttestation: facematchAttestation ?? undefined,
            updateSettings,
            canGenerateProofForCircuit,
            onProgress: (stage, details) => {
              stepTimer.onStage(stage)
              progressHandler(stage, details)
            },
            /* onProofGenerated: async (proof) => {
              // Send proof to the service
              await notifyProof({
                ...proof,
                version: circuitVersion,
              })
            },*/
            onNestedOperation: integrityProofNestedOperationHandler(),
          })

          // Update attemptedCircuits with the results
          attemptedCircuits = result.attemptedCircuits ?? []

          // Update baseSubproofs with validated ones
          baseSubproofs = result.baseSubproofs

          // Update currentCircuit if available
          if (result.currentCircuit) {
            currentCircuit = result.currentCircuit
          }

          // If an outer proof was generated, send it to the service
          if (!!result.outerProof) {
            await notifyProof({
              ...result.outerProof,
              version: circuitVersion,
              index: 0,
              total: 1,
            })
          } else {
            let index = 0
            const total = result.baseSubproofs.length + result.disclosureProofs.length
            // If no outer proof was generated, send directly the base subproofs to the service
            for (const proof of result.baseSubproofs) {
              await notifyProof({
                ...proof,
                version: circuitVersion,
                index: index,
                total: total,
              })
              index += 1
            }

            // ... and the disclosure proofs
            for (const proof of result.disclosureProofs) {
              await notifyProof({
                ...proof,
                version: circuitVersion,
                index: index,
                total: total,
              })
              index += 1
            }
          }

          // End disclosure proofs timer if it was started
          if (disclosureProofsTimerStartedRef.current && accessRequestTimerRef.current) {
            accessRequestTimerRef.current.endSubOperation(StageEnum.DisclosureProofs)
          }

          // Handle mode-specific final progress
          if (credentialsRequest?.mode === ProofModeEnum.Fast) {
            animateProgress(98, 100, 2000)
            setLoadingText(t("accessRequest.sendingProof"))
          }
        } catch (error) {
          // End disclosure proofs timer if error occurred
          if (disclosureProofsTimerStartedRef.current && accessRequestTimerRef.current) {
            accessRequestTimerRef.current.endSubOperation(StageEnum.DisclosureProofs)
          }

          console.log("Error generating proofs: " + error + "\nCircuit version: " + circuitVersion)

          // Check if this is a cloud prover error that needs timer cleanup
          if (error instanceof ZKPassportError && error.errorType === "CLOUD_PROVER_ERROR") {
            // End outer compression timers if they were started
            if (accessRequestTimerRef.current) {
              // Check if we started the outer compression operation
              try {
                accessRequestTimerRef.current.endNestedSubOperation(
                  StageEnum.OuterCompression,
                  StageEnum.CloudProverRequest,
                )
                accessRequestTimerRef.current.endSubOperation(StageEnum.OuterCompression)
              } catch (e) {
                // Timer might not have been started if error occurred early
                console.log("Timer cleanup error (non-critical):", e)
              }
            }
          }

          // The error is already properly typed from the service layer, just re-throw it
          throw error
        }

        // End access request timer and get timing
        const accessRequestTiming = accessRequestTimerRef.current?.end()
        setLoadingText(t("accessRequest.sendingProof"))

        resetCircuitErrorRetry()

        if (credentialsRequest?.pubkey) {
          reportProofOutcome(
            credentialsRequest.pubkey,
            "proof_generation_succeeded",
            {
              circuit_count: succeededDisclosureCircuits.length,
              circuit_version: circuitVersion,
              used_cloud_prover_for_outer: credentialsRequest?.mode !== ProofModeEnum.Fast,
              ...stepTimer.durations,
            },
            accessRequestTiming,
          )
          reportFinalActivity(credentialsRequest.pubkey, {
            status: "success",
            durationMs: accessRequestTiming?.time_elapsed_ms,
            circuitVersion,
          })
        }

        const sanctionPassed =
          succeededDisclosureCircuits.includes("exclusion_check_sanctions") ||
          succeededDisclosureCircuits.includes("exclusion_check_sanctions_evm")
        const facematchPassed = succeededDisclosureCircuits.some((circuit) =>
          circuit.startsWith("facematch"),
        )
        const finalQueryResult = getPassportFieldsFromQuery(
          credentialsRequest?.query!,
          activePassport!,
          sanctionPassed,
          facematchPassed,
        )
        setQueryResults(finalQueryResult)
        const historyRequestedItems = collectRequestedItems(finalQueryResult, true)

        await HistoryService.addItem(
          { settings, updateSettings },
          {
            passportId: settings.activePassport!,
            passport: activePassport!,
            credentialsRequest: credentialsRequest as QRCodeData,
            requestedItems: historyRequestedItems,
          },
        )

        setTimeout(async () => {
          setIsLoading(false)
          setIsComplete(true)
          await notifyDone(finalQueryResult)
        }, 2000)
      } else {
        setIsLoading(true)

        const deviceCanGenerateProofs = canGenerateProofs()
        if (!deviceCanGenerateProofs) {
          await notifyError("The user's device does not have enough memory to proceed")
        } else if (!credentialAccepted) {
          await notifyError("This service does not accept the way this ID was verified")
        } else {
          await notifyError("This ID is not supported yet")
        }

        if (credentialsRequest?.pubkey) {
          const errorCode = deviceCanGenerateProofs
            ? ErrorType.UNSUPPORTED_PASSPORT
            : ErrorType.DEVICE_MEMORY_TOO_LOW
          const timing = accessRequestTimerRef.current?.isRunning()
            ? accessRequestTimerRef.current.end()
            : undefined
          reportProofOutcome(
            credentialsRequest.pubkey,
            "proof_generation_failed",
            { error_code: errorCode },
            timing,
          )
          reportFinalActivity(credentialsRequest.pubkey, {
            status: "failed",
            errorCode,
            durationMs: timing?.time_elapsed_ms,
          })
        }

        setIsLoading(false)
        const [title, message] = !deviceCanGenerateProofs
          ? [t("memoryWarningTitle"), t("accessRequest.memoryTooLow")]
          : !credentialAccepted
            ? [
                t("eventPage.title.credentialNotAccepted"),
                t("scanning.chooseIDType.blocked.policy.title"),
              ]
            : [t("eventPage.title.notSupported"), t("eventPage.description.notSupportedIntent")]
        Alert.alert(title, message, [{ text: t("ok"), onPress: closeModal }])
      }
    } catch (error) {
      console.log(
        t("errors.proofGenerationError") +
          "\nCircuit: " +
          currentCircuit +
          "\nError: " +
          JSON.stringify(error),
      )
      setIsLoading(false)

      if (error instanceof SanctionsFailedError) {
        await notifyError("Sanctions check failed")
      }

      // End timer and get timing for error context
      const errorTiming = accessRequestTimerRef.current?.end()

      // Set retry callback for proof generation
      setRetryProofGeneration(async () => {
        console.log("Retrying proof generation")
        await clearProofCaches()
        // Use cached FaceMatch attestation if available (required for FaceMatch flows)
        await handleAccept(true, facematchAttestationRef.current ?? undefined)
      })

      // Report error to API with proper error type
      if (error instanceof ZKPassportError) {
        if (error.context && errorTiming) {
          error.context.timing = errorTiming
        }
        await reportError(error, null, activePassport)
      } else {
        const enhancedError = createGenericCircuitError(
          error,
          currentCircuit,
          attemptedCircuits,
          errorTiming,
        )
        await reportError(enhancedError, null, activePassport)
      }

      // Base-subproof failures are reported in their own catch above and return before here.
      if (credentialsRequest?.pubkey) {
        const errorCode =
          error instanceof ZKPassportError ? error.errorType : ErrorType.CIRCUIT_ERROR
        reportProofOutcome(
          credentialsRequest.pubkey,
          "proof_generation_failed",
          {
            failed_step: stepTimer.runningStep() ?? ProofStep.DisclosureProofs,
            failed_circuit: currentCircuit || undefined,
            circuits_completed_count: succeededDisclosureCircuits.length,
            circuit_version: reportedCircuitVersion,
            error_code: errorCode,
            ...stepTimer.durations,
          },
          errorTiming,
        )
        reportFinalActivity(credentialsRequest.pubkey, {
          status: "failed",
          errorCode,
          durationMs: errorTiming?.time_elapsed_ms,
          circuitVersion: reportedCircuitVersion,
        })
      }
    }
  }

  const handleCancel = async () => {
    // End the proving timer first so the cancel event can report how long the user waited
    let cancelTiming
    if (accessRequestTimerRef.current?.isRunning()) {
      cancelTiming = accessRequestTimerRef.current.end()
    }

    if (credentialsRequest?.pubkey) {
      const pubkey = credentialsRequest.pubkey
      if (approvedRequestRef.current === pubkey) {
        reportProofOutcome(pubkey, "proof_generation_cancelled", {}, cancelTiming)
        reportFinalActivity(pubkey, {
          status: "failed",
          errorCode: EventType.PROOF_GENERATION_CANCELLED,
        })
      } else {
        if (unapprovedRequestRef.current !== pubkey) {
          unapprovedRequestRef.current = pubkey
          reportEvent("request_rejected", requestEventProps(), pubkey)
        }
        reportFinalActivity(pubkey, {
          status: "failed",
          errorCode: EventType.REQUEST_REJECTED,
        })
      }
    }

    // clean up the state
    try {
      // Don't fail if the reject notification fails
      await notifyReject()
    } catch (error) {
      console.log("Error notifying reject:", error)
    }
    closeConnection()
    setRetryProofGeneration(null)
    setIsLoading(false)
    setIsComplete(false)
    // Clear cached FaceMatch attestation
    facematchAttestationRef.current = null
    closeScanner() // TESTING, ensures cleanup of the scanner

    // close the modal
    onClose()
  }

  // Nothing contradicts the domain, there was just no page origin to check it against
  const isDomainUnverified = domainTrust?.status === "unverified"

  const untrustedOrigin =
    credentialsRequest?.devMode && domainTrust && !domainTrust.trusted
      ? domainTrust.originHost
      : undefined

  const handleConfirm = () => {
    if (!activePassport) return
    const proceed = async () => {
      renewsAttestedIdRef.current = await attestedIdNeedsRenewal()
      if (queryResults?.facematch || renewsAttestedIdRef.current) startFaceMatch()
      else handleAccept(false)
    }
    if (isDomainVerified || isDomainUnverified) return proceed()
    if (!credentialsRequest?.devMode) return handleDomainNotVerified()
    if (!untrustedOrigin) return proceed()
    Alert.alert(
      t("accessRequest.untrustedOriginTitle"),
      t("accessRequest.untrustedOriginMessage", {
        origin: untrustedOrigin,
        domain: credentialsRequest.domain,
      }),
      [
        {
          text: t("cancel"),
          style: "cancel",
          onPress: () => {
            setApprovedStartGaveUp(true)
            actionsRef.current?.resetSlider()
          },
        },
        { text: t("continue"), style: "destructive", onPress: proceed },
      ],
    )
  }

  const handleDomainNotVerified = () => {
    if (domainVerifying) {
      Alert.alert(t("accessRequest.domainVerifyingTitle"), t("accessRequest.domainVerifying"))
      return
    } else {
      Alert.alert(t("accessRequest.domainNotVerifiedTitle"), t("accessRequest.domainNotVerified"))
    }
  }

  // Passport selection handler
  const handlePassportSelect = (passportId: string) => {
    updateSettings({ activePassport: passportId })
  }

  const collectRequestedItems = useCallback(
    (result: QueryResult | null, resultsKnown = false): RequestedItems =>
      result && credentialsRequest?.query
        ? buildRequestedItems({
            query: credentialsRequest.query,
            result,
            t,
            passport: activePassport ?? undefined,
            resultsKnown,
          })
        : emptyRequestedItems(),
    [credentialsRequest?.query, t, activePassport],
  )

  const requestedItems = useMemo(
    () => collectRequestedItems(queryResults),
    [collectRequestedItems, queryResults],
  )

  const allCriteriaPassed = useMemo(() => !hasUnmetCheck(requestedItems), [requestedItems])

  const recipientName = credentialsRequest?.service?.name || t("requested.thisWebsite")

  const confirmedApprovedRequestRef = useRef<string | null>(null)
  useEffect(() => {
    const pubkey = credentialsRequest?.pubkey
    if (!approved || !pubkey || confirmedApprovedRequestRef.current === pubkey) return
    if (!activePassport || !queryResults || !allCriteriaPassed) return
    // Dev mode allows an untrusted origin, but the website can't be told about the approval until
    // the channel to it is up, which is when the trust result arrives
    if (!isDomainVerified && !(credentialsRequest.devMode && domainTrust)) return
    // A website that could not be verified is shown on the approval screen first, so its warning
    // is seen before anything is sent
    if (isDomainUnverified) return
    confirmedApprovedRequestRef.current = pubkey
    handleConfirm()
  }, [
    approved,
    credentialsRequest,
    activePassport,
    queryResults,
    allCriteriaPassed,
    isDomainVerified,
    isDomainUnverified,
    domainTrust,
  ])

  // An approved request goes from the ID scan to proving with no approval screen in between,
  // unless it can't start by itself
  const [hasStartedProving, setHasStartedProving] = useState(false)
  const [approvedStartGaveUp, setApprovedStartGaveUp] = useState(false)
  useEffect(() => {
    if (isLoading || isComplete || showFaceMatch) setHasStartedProving(true)
  }, [isLoading, isComplete, showFaceMatch])
  useEffect(() => {
    if (!approved || hasStartedProving) return
    const timeout = setTimeout(() => setApprovedStartGaveUp(true), 15000)
    return () => clearTimeout(timeout)
  }, [approved, hasStartedProving])
  const isStartingApprovedRequest =
    approved &&
    !isDomainUnverified &&
    allCriteriaPassed &&
    !hasStartedProving &&
    !approvedStartGaveUp

  // The request can't be satisfied, so no proof will run; report a failure. The criteria default
  // to passed until results load, so this can't fire before they are known.
  useEffect(() => {
    const pubkey = credentialsRequest?.pubkey
    if (!pubkey || allCriteriaPassed) return
    if (unapprovedRequestRef.current !== pubkey) {
      unapprovedRequestRef.current = pubkey
      reportEvent(
        "request_blocked",
        { ...requestEventProps(), reason: RequestBlockedReason.CriteriaNotMet },
        pubkey,
      )
    }
    reportFinalActivity(pubkey, {
      status: "failed",
      errorCode: DisclosureProofErrors.CriteriaNotMet,
    })
  }, [allCriteriaPassed, credentialsRequest])

  const requestedFaceMatchMode = (): FacematchMode =>
    credentialsRequest?.query?.facematch?.mode ?? "strict"

  // A camera-read ID proves with its strict face scan attestation, which the verifier takes for
  // 30 days. Once it is older, a strict face scan renews it before the request is proven.
  const renewsAttestedIdRef = useRef(false)

  const attestedIdNeedsRenewal = async (): Promise<boolean> => {
    if (!activePassport || !isChiplessPassport(activePassport)) return false
    try {
      const facematch = new FaceMatchService({
        storage: new DiskStorageService(),
        appAttest: AppAttest,
      })
      const stored = await facematch.getStoredAttestation(
        getPassportUniqueId(activePassport),
        FaceMatchMode.strict,
        ATTESTED_ID_ATTESTATION_RENEWAL_AGE_MS,
      )
      return !stored
    } catch {
      return true
    }
  }

  // Strict when it renews a camera-read ID's attestation, whatever the request asks
  const faceScanMode = (): FacematchMode =>
    renewsAttestedIdRef.current ? "strict" : requestedFaceMatchMode()

  const handleFaceMatchComplete = async (scan: FaceScan) => {
    try {
      const subject = faceSubjectFromPassport(activePassport!)
      const scanMode = faceScanMode()
      const attestation = await attestFaceScan({
        subject,
        scan,
        mode: scanMode,
        requestId: credentialsRequest?.pubkey,
      })
      // A strict scan that renewed the ID also stands for a regular face match the request asks
      const requestedMode = queryResults?.facematch ? requestedFaceMatchMode() : null
      const forRequest =
        requestedMode && requestedMode !== scanMode
          ? await attestFaceScan({
              subject,
              scan,
              mode: requestedMode,
              requestId: credentialsRequest?.pubkey,
            })
          : attestation
      renewsAttestedIdRef.current = false

      // Cache the attestation for retries (in case base proofs are still generating)
      facematchAttestationRef.current = forRequest

      setShowFaceMatch(false)
      handleAccept(false, forRequest)
    } catch (error) {
      // Typed with its code, like the onboarding face scan
      const reportedError =
        error instanceof FaceMatchError
          ? new ZKPassportError(error.message, error.code, undefined, error.context)
          : (error as Error)
      await reportError(reportedError, null, activePassport)
      // Close the scan overlay and give the slider back so the user can retry
      setShowFaceMatch(false)
      actionsRef.current?.resetSlider()
    }
  }

  const scrollViewLayoutRef = useRef<{ height: number }>({ height: 0 })

  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { layoutMeasurement, contentOffset, contentSize } = event.nativeEvent
    const paddingToBottom = 150 // Threshold for "close enough" to bottom
    const isAtBottom =
      layoutMeasurement.height + contentOffset.y >= contentSize.height - paddingToBottom
    setIsScrolledToBottom(isAtBottom)
  }, [])

  const handleScrollViewLayout = useCallback((event: LayoutChangeEvent) => {
    scrollViewLayoutRef.current.height = event.nativeEvent.layout.height
  }, [])

  const handleContentSizeChange = useCallback((_width: number, contentHeight: number) => {
    const paddingToBottom = 150
    const layoutHeight = scrollViewLayoutRef.current.height
    if (layoutHeight > 0 && contentHeight <= layoutHeight + paddingToBottom) {
      setIsScrolledToBottom(true)
    }
  }, [])

  const scrollToBottom = useCallback(() => {
    scrollViewRef.current?.scrollToEnd({ animated: true })
  }, [])

  const getStoredAttestationForRequest = async (facematch: FaceMatchService) => {
    if (!activePassport) return null
    return await facematch.getStoredAttestation(
      getPassportUniqueId(activePassport),
      FaceMatchMode[requestedFaceMatchMode()],
    )
  }

  // Start the model download while the user reads the request, unless a stored
  // attestation will skip the face scan. The request object is rebuilt each render.
  const wantsFaceMatch = !!credentialsRequest?.query?.facematch
  const activePassportId = activePassport ? getPassportUniqueId(activePassport) : null
  useEffect(() => {
    if (!allCriteriaPassed || !activePassport) return
    if (!wantsFaceMatch) {
      // A camera-read ID whose attestation needs renewing will scan the face too
      attestedIdNeedsRenewal().then((renew) => {
        if (renew) prefetchFaceMatchModels()
      })
      return
    }
    const facematch = new FaceMatchService({
      storage: new DiskStorageService(),
      appAttest: AppAttest,
    })
    getStoredAttestationForRequest(facematch)
      .catch(() => null)
      .then((stored) => {
        if (!stored) prefetchFaceMatchModels()
      })
  }, [wantsFaceMatch, allCriteriaPassed, activePassportId])

  const startFaceMatch = async () => {
    const storage = new DiskStorageService()
    const facematch = new FaceMatchService({ storage, appAttest: AppAttest })

    if (!(await facematch.isSupported())) {
      console.warn("App Attest is not supported!")
      await reportError(
        new AppAttestNotSupportedError(t("errors.facematch.appAttestNotSupported")),
        null,
        activePassport,
      )
      actionsRef.current?.resetSlider()
      return
    }

    // The attestation is the only scan output proving uses, so a valid stored
    // one lets us skip the face scan entirely, unless the ID's own one needs renewing
    let storedAttestation: AttestationContainer | null = null
    const attestationReadStartedAtMs = Date.now()
    try {
      if (!renewsAttestedIdRef.current) {
        storedAttestation = await getStoredAttestationForRequest(facematch)
      }
    } catch (error) {
      console.warn(`Failed reading stored facematch attestation: ${msgFromError(error)}`)
    }

    if (storedAttestation) {
      const attestationReadDurationMs = Date.now() - attestationReadStartedAtMs
      console.log("Using stored facematch attestation, skipping the face scan")
      // The face scan normally stands in for device auth; when we skip it,
      // the auth setting must still be honored
      if (settings.requireAuthForVerification && !(await confirmWithBiometrics())) return
      reportAttestationGenerated(
        storedAttestation,
        attestationReadDurationMs,
        true,
        credentialsRequest?.pubkey,
      )
      facematchAttestationRef.current = storedAttestation
      handleAccept(false, storedAttestation)
      return
    }

    setShowFaceMatch(true)
  }

  return (
    <>
      <PrivacySummaryModal
        visible={showPrivacyModal}
        onClose={() => setShowPrivacyModal(false)}
        mode={privacyMode}
      />
      {showFaceMatch && activePassport && (
        <FaceMatch
          referencePhoto={activePassport.originalPhoto}
          passport={activePassport}
          onComplete={handleFaceMatchComplete}
          onCancel={() => {
            renewsAttestedIdRef.current = false
            setShowFaceMatch(false)
            // Reset slider active state to restore scroll functionality
            setIsSliderActive(false)
          }}
          mode={faceScanMode()}
          requestId={credentialsRequest?.pubkey}
        />
      )}
      {(!showFaceMatch || !activePassport) && (
        <View style={styles.fullScreenContainer}>
          <StatusBar barStyle="light-content" backgroundColor="#0D1742" />
          <View style={styles.newGradientBackground}>
            {isLoading || isComplete || isStartingApprovedRequest ? (
              <View style={styles.loadingOverlayContainer}>
                <LoadingOverlay
                  isLoading={isLoading || isStartingApprovedRequest}
                  isComplete={isComplete}
                  progress={isComplete ? 100 : progress}
                  downloadProgress={srsDownloadProgress}
                  onRestartDownload={restartSrsDownload}
                  loadingText={loadingText}
                  onComplete={handleComplete}
                  returnDeepLink={credentialsRequest?.returnDeepLink}
                  serviceName={credentialsRequest?.service?.name}
                />
              </View>
            ) : (
              <>
                <View style={styles.scrollArea}>
                  <ScrollView
                    ref={scrollViewRef}
                    style={styles.scrollView}
                    contentContainerStyle={[
                      styles.scrollViewContent,
                      { paddingTop: safeAreaInsets.top },
                    ]}
                    showsVerticalScrollIndicator={false}
                    onScroll={handleScroll}
                    scrollEventThrottle={16}
                    scrollEnabled={!isSliderActive}
                    onLayout={handleScrollViewLayout}
                    onContentSizeChange={handleContentSizeChange}
                  >
                    <>
                      <View style={styles.headerContainer}>
                        {/* Header */}
                        <AccessRequestHeader
                          purpose={credentialsRequest?.service?.purpose || ""}
                          websiteName={credentialsRequest?.service?.name || ""}
                          websiteLogo={credentialsRequest?.service?.logo}
                          websiteDomain={credentialsRequest?.domain || ""}
                          isTrustedDomain={isDomainVerified}
                          isDevMode={!!credentialsRequest?.devMode}
                          untrustedOrigin={untrustedOrigin}
                          isUnverifiedDomain={isDomainUnverified}
                          onBack={handleCancel}
                        />
                      </View>

                      {/* Divider */}
                      <View style={styles.divider} />

                      <IDSelectedCard
                        passport={activePassport!}
                        passports={passports}
                        onSelect={handlePassportSelect}
                        isAccepted={(p) =>
                          isPassportAccepted(
                            p,
                            credentialsRequest?.allowedVerificationMethods,
                            credentialsRequest?.query,
                            {
                              mode: credentialsRequest?.mode,
                              uniqueIdentifierType: credentialsRequest?.uniqueIdentifierType,
                              sdkVersion: credentialsRequest?.sdkVersion,
                            },
                          )
                        }
                      />

                      {isChiplessPassport(activePassport!) && (
                        // The service learns how the ID was verified, which also tells it the phone's OS
                        <Text style={styles.verificationNote}>
                          {t(
                            getVerificationMethodForPassport(activePassport!) ===
                              VerificationMethod.ATTESTED_CAPTURE_ANDROID
                              ? "accessRequest.cameraReadAndroid"
                              : "accessRequest.cameraReadIos",
                            { recipient: recipientName },
                          )}
                        </Text>
                      )}

                      <View style={styles.requestedInfo}>
                        {!allCriteriaPassed && <UnableToContinue />}

                        <RequestedInfo items={requestedItems} recipient={recipientName} />
                      </View>

                      {/* Privacy Link */}
                      <TouchableOpacity
                        style={styles.privacyLink}
                        onPress={() => setShowPrivacyModal(true)}
                      >
                        <LinearGrad
                          text={t("accessRequest.privacyLinkText")}
                          colors={["#F2DCB0", "#F6D38F"]}
                          textStyle={styles.privacyLinkText}
                        />
                      </TouchableOpacity>
                    </>
                  </ScrollView>

                  {/* Keeps scrolled content from showing through the status bar */}
                  <View
                    style={[styles.statusBarCover, { height: safeAreaInsets.top }]}
                    pointerEvents="none"
                  />

                  {/* Scroll Down Indicator - fixed at bottom, animates in/out */}
                  <Animated.View
                    style={[
                      styles.scrollIndicator,
                      {
                        transform: [
                          {
                            translateY: scrollIndicatorAnim.interpolate({
                              inputRange: [0, 1],
                              outputRange: [90, 0],
                            }),
                          },
                        ],
                      },
                    ]}
                    pointerEvents={isScrolledToBottom ? "none" : "auto"}
                  >
                    <LinearGradient
                      colors={["#142262", "#1422627B", "#14226200"]}
                      start={{ x: 0, y: 1 }}
                      end={{ x: 0, y: 0 }}
                      style={styles.scrollIndicatorContent}
                    >
                      <TouchableOpacity onPress={scrollToBottom}>
                        <LinearGradient
                          colors={["#F2DCB0", "#F6D38F"]}
                          start={{ x: 0, y: 0 }}
                          end={{ x: 0, y: 1 }}
                          style={styles.scrollIndicatorIcon}
                        >
                          <ArrowDown size={24} color="#000000" />
                        </LinearGradient>
                      </TouchableOpacity>
                    </LinearGradient>
                  </Animated.View>
                </View>

                <View style={[styles.footer, { paddingBottom: safeAreaInsets.bottom + 8 }]}>
                  <AccessRequestActions
                    ref={actionsRef}
                    onConfirm={handleConfirm}
                    onCancel={handleCancel}
                    confirmText={t("continue")}
                    isDomainVerified={
                      isDomainVerified || isDomainUnverified || !!credentialsRequest?.devMode
                    }
                    domainVerifying={domainVerifying}
                    isLoading={!activePassport}
                    canContinue={allCriteriaPassed}
                    onSlideStart={() => setIsSliderActive(true)}
                    onSlideEnd={() => setIsSliderActive(false)}
                  />
                </View>
              </>
            )}
          </View>
        </View>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  fullScreenContainer: {
    flex: 1,
    width: "100%",
  },
  divider: {
    height: 1,
    backgroundColor: "#27315C",
  },
  newGradientBackground: {
    flex: 1,
    width: "100%",
    height: "100%",
    backgroundColor: "#0D1742",
  },
  headerContainer: {
    backgroundColor: "#0D1742",
    marginBottom: 20,
  },
  scrollArea: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  scrollViewContent: {
    paddingHorizontal: 24,
    paddingBottom: 16,
  },
  footer: {
    paddingHorizontal: 8,
    backgroundColor: "#0D1742",
  },
  loadingOverlayContainer: {
    flex: 1,
    width: "100%",
    justifyContent: "center",
  },
  statusBarCover: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    backgroundColor: "#0D1742",
  },
  verificationNote: {
    fontSize: 13,
    lineHeight: 18,
    color: "#C9CEE6",
    textAlign: "center",
    paddingTop: 12,
    paddingHorizontal: 8,
  },
  requestedInfo: {
    gap: 28,
    paddingTop: 12,
    paddingBottom: 32,
  },
  privacyLink: {
    alignSelf: "center",
    paddingBottom: 24,
  },
  privacyLinkText: {
    fontSize: 14,
    fontWeight: "500",
    color: "#FFFFFF",
    textDecorationLine: "underline",
  },
  scrollIndicator: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  scrollIndicatorContent: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 32,
    justifyContent: "center",
  },
  scrollIndicatorIcon: {
    borderRadius: 9999,
    padding: 16,
  },
})

export default AccessRequestView
