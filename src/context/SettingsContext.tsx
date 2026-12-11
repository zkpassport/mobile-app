import React, { createContext, useContext, useState, useEffect, useMemo, useRef } from "react"
import AsyncStorage from "@react-native-async-storage/async-storage"
import type { PassportViewModel, ProofResult } from "@zkpassport/utils"
import { createOperationTimer } from "@/services/TimingService"
import { Alert, AppState, AppStateStatus, InteractionManager, Platform } from "react-native"
import { Binary } from "@zkpassport/utils"
import {
  getRandomBytesHex,
  isMeetingMinVersion,
  sendAnonymousMetadata,
  checkRAMAndWarnUser,
  getPassportUniqueId,
  deriveSecretFromMasterKey,
  setCameraReadIdKey,
} from "@/lib"
import * as FileSystem from "expo-file-system/legacy"
import { getCscaForPassportAsync } from "@zkpassport/utils"
import { isIDSupported } from "@zkpassport/utils"
import { checkDuplicateProofs, checkManifestVersion } from "@/lib/circuit-matcher"
import { decrypt, decryptBuffer, encrypt, sha256Truncate } from "@/lib/encryption"
import { useTranslation } from "react-i18next"
import { sha256 } from "@noble/hashes/sha2.js"
import { bytesToHex } from "@noble/hashes/utils.js"
import { isMockPassport, PASSPORTS } from "@/assets/mock-data/passport"
import { type RegistryClient } from "@zkpassport/registry"
import { shouldAutoReportError, toErrorLog, UnsupportedPassportEnum } from "@/lib/errorUtils"
import {
  ZKPassportError,
  ErrorType,
  MissingCscaError,
  UnsupportedPassportError,
  CertificateModalState,
} from "@/types/Error"
import { DocumentType, IdSupport } from "@/types/DocumentInfo"
import { router } from "expo-router"
import { createBaseSubproofError, createUnsupportedPassportError } from "@/lib/errorUtils"
import {
  convertToPassportViewModel,
  defaultSettings,
  deleteFromSecureStorage,
  saveToSecureStorage,
  getValueFromSecureStorage,
} from "@/lib/settingsUtils"
import { useError } from "@/context/ErrorContext"
import { getOrCreateDeviceUuid } from "@/lib/deviceUuid"
import { getFirstExitAfter, isAppFault } from "@/lib/appExit"
// import { UnsupportedPassportModal } from "@/components/Modals"
import { validatePassportData } from "@/lib/utils/sodUtils"
import { hasSingleBaseProof, isChiplessPassport } from "@/lib/chiplessPassport"
import { isAadhaarPassport } from "@/lib/aadhaar"
import { createAppRegistryClient, setLocalCircuitsUrl } from "@/lib/registry"
import { useStorage } from "./StorageContext"
import {
  AadhaarBaseProofService,
  BaseProofService,
  Tier2BaseProofService,
} from "@/services/ProofService"
import { removeStoredFaceMatchAttestations } from "@/services/facematch/facematch"
import { reportEvent } from "@/services/EventReportingService"
import { baseSubproofNameToStep } from "@/lib/proofSteps"
import { staleProofRunReset } from "@/lib/proofRunState"
import { HistoryItem } from "@/types"
import { MASTER_KEY_DERIVATION_IDS } from "@/lib/constants"
import { AlertModal } from "@/components/Modals"

const MIN_PASSPORT_DATA_STRUCTURE_SUPPORTED_APP_VERSION = "0.6.3"
const ALL_PASSPORTS_KEYCHAIN_SERVICE = "allPassports"
const MASTER_KEY_KEYCHAIN_SERVICE = "zkpassport_master_key"

// Add a constant for the file path
const PASSPORTS_FILE_PATH = FileSystem.documentDirectory + "zkpassport_passports.enc"

// Define types
export type SavedPassport = {
  id: string
}

export type MySettings = {
  userUuid?: string
  activePassport?: string
  unsupportedIds?: string[]
  passports: SavedPassport[]
  showResetDataButton: boolean
  fullProofMode: boolean
  faceMatchDebug?: boolean
  generatingBaseSubproofs: boolean
  circuitBeingProven: string
  startedGeneratingBaseSubproofsAt: number
  baseSubproofs: { [key: string]: ProofResult[] }
  cleanExitDuringProofGeneration: boolean
  memoryTooLow: boolean
  hideIDDetails: boolean
  hasSeenBiometricCheck: boolean
  hasAddedIdBefore: boolean
  /** Developer option: serve circuits from a computer on the same network instead of the CDN */
  localCircuitsUrl?: string
  currentProofGenerationProgress?: ProofGenerationEvent
  history: HistoryItem[]
  requireAuthForVerification: boolean
}

export type ProofGenerationEvent = {
  circuitName: string
  circuitSize?: number
  stage: "start" | "complete"
  proofIndex: number
  totalProofs: number
}

export type SettingsContextType = {
  settings: MySettings
  updateSettings: (newSettings: Partial<MySettings>) => Promise<void>
  deleteSettingsKeys: (keysToDelete: string[]) => Promise<void>
  resetSettings: (passportIds: string[]) => Promise<void>
  loadPassports: () => Promise<void>
  passports: Record<string, PassportViewModel>
  savePassport: (
    passportData: PassportViewModel,
    idSupport?: IdSupport,
    _masterKey?: string,
  ) => Promise<void>
  startBaseProofsInBackground: (
    passportData: PassportViewModel,
    registryClient: RegistryClient,
  ) => void
  saveMockPassports: () => Promise<void>
  deletePassport: (id: string) => Promise<void>
  deleteAllPassports: () => Promise<void>
  deleteUnreadableIds: () => Promise<void>
  getPassportFromId: (passportId: string) => PassportViewModel | undefined
  getPassportIdFromNumber: (passportNumber: string) => string | undefined
  currentPassport: PassportViewModel | null
  getCommitmentSalt: () => Promise<string>
  failedToLoadPassport: boolean
  savedIdsUnreadable: boolean
  passportsLoaded: boolean
  getMrzs: () => Promise<string[]>
  checkUnsupportedId: (id: string) => boolean
  rememberIdSupport: (id: string, idSupport: IdSupport) => Promise<void>
  getBaseSubproofs: (
    id: string,
    passport: PassportViewModel,
    registryClient: RegistryClient,
  ) => Promise<ProofResult[] | undefined>
  canGenerateProofs: () => boolean
  clearBaseProofs: () => Promise<void>
  onProofGenerationEvent?: (event: ProofGenerationEvent) => void
  setProofGenerationEventListener: (listener: (event: ProofGenerationEvent) => void) => void
  getOrCreateUuid: () => Promise<string>
  showCSCANotFoundModal: boolean
  setShowCSCANotFoundModal: (show: boolean) => void
  showUnsupportedPassportModal: boolean
  setShowUnsupportedPassportModal: (show: boolean) => void
  getMasterKey: () => Promise<string | null>
  isDevModeEnabled: boolean
  toggleDevMode: () => Promise<void>
}

// Create context
const SettingsContext = createContext<SettingsContextType | undefined>(undefined)

// Provider component
export const SettingsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [settings, setSettings] = useState<MySettings>(defaultSettings)

  // Registry clients are also created outside React, so the override lives in a module
  useEffect(() => {
    setLocalCircuitsUrl(settings.localCircuitsUrl)
  }, [settings.localCircuitsUrl])
  const [passports, setPassports] = useState<Record<string, PassportViewModel>>({})
  // Use a ref to store the master key in memory to ensure that always the latest
  // value is read to prevent unnecessary read to the keychain
  const masterKeyRef = useRef<string | undefined>(undefined)
  const [failedToLoadPassport, setFailedToLoadPassport] = useState(false)
  const [savedIdsUnreadable, setSavedIdsUnreadable] = useState(false)
  const [passportsLoaded, setPassportsLoaded] = useState(false)
  const [proofGenerationEventListener, setProofGenerationEventListener] = useState<
    ((event: ProofGenerationEvent) => void) | undefined
  >(undefined)
  const [queuedEvents, setQueuedEvents] = useState<ProofGenerationEvent[]>([])
  const { t } = useTranslation()
  const { reportError, hasErrorReportingConsent, sendErrorToAPI } = useError()
  const storage = useStorage()

  // Simplified modal states
  const [cscaModal, setCSCAModal] = useState<CertificateModalState>({
    visible: false,
    error: null,
    autoReported: false,
  })

  const [unsupportedModal, setUnsupportedModal] = useState<CertificateModalState>({
    visible: false,
    error: null,
    autoReported: false,
  })

  // Shared state for current passport being processed for errors
  const [currentPassportForError, setCurrentPassportForError] = useState<PassportViewModel | null>(
    null,
  )

  const isDevModeEnabled = useMemo(
    () => Object.values(passports).some((passport) => isMockPassport(passport)),
    [passports],
  )

  const toggleDevMode = async () => {
    if (isDevModeEnabled) {
      await deleteMockPassports()
    } else {
      await saveMockPassports()
    }
  }

  const markSavedIdsUnreadable = async (error: unknown) => {
    setSavedIdsUnreadable(true)
    await reportError(
      new ZKPassportError(
        "Error loading IDs: " + error,
        ErrorType.SAVED_IDS_UNREADABLE,
        undefined,
        undefined,
        { showUser: false },
      ),
    )
  }

  /**
   * Get the master key from the keychain or generate a new one if it doesn't exist
   * @returns The master key as a hex string
   */
  const getMasterKey = async () => {
    // If the master key is already available in memory, return it
    if (masterKeyRef.current) {
      return masterKeyRef.current
    }
    // Otherwise, get it from the keychain
    try {
      // Make this throw an error if it fails to get the master key
      // so we can tell whether the biometric check failed or if the user just doesn't have
      // a master key yet
      const masterKeyFromStorage = await getValueFromSecureStorage(
        MASTER_KEY_KEYCHAIN_SERVICE,
        true,
      )
      if (!masterKeyFromStorage) {
        // If it doesn't exist, generate a new one and save it to the keychain
        const newMasterKey = getRandomBytesHex(64)
        // Save the new master key to the keychain
        await saveToSecureStorage(MASTER_KEY_KEYCHAIN_SERVICE, newMasterKey, true)
        // Set the master key in memory and return it
        masterKeyRef.current = newMasterKey
        setCameraReadIdKey(newMasterKey)
        return newMasterKey
      }
      // Otherwise, set the master key in memory and return it
      masterKeyRef.current = masterKeyFromStorage
      setCameraReadIdKey(masterKeyFromStorage)
      return masterKeyFromStorage
    } catch (error) {
      console.log("Error getting master key: " + error)
      // Unlike a cancelled fingerprint check, a stored key that can't be decrypted fails on every retry
      if ((error as { code?: string }).code === "ERR_DECRYPT") await markSavedIdsUnreadable(error)
      return null
    }
  }

  // Simplified helper functions
  const showCSCAModal = (
    error: MissingCscaError,
    passport: PassportViewModel,
    autoReported: boolean,
  ) => {
    setCurrentPassportForError(passport)
    setCSCAModal({
      visible: true,
      error,
      autoReported,
    })
  }

  const showUnsupportedModal = (
    error: UnsupportedPassportError,
    passport: PassportViewModel,
    autoReported: boolean,
  ) => {
    setCurrentPassportForError(passport)
    setUnsupportedModal({
      visible: true,
      error,
      autoReported,
    })
  }

  // The flag list drives the ID card banner and the request block. The latest completed
  // check wins, so a flag can clear again later; a skipped check keeps the old result.
  const rememberIdSupport = async (id: string, idSupport: IdSupport) => {
    if (idSupport === IdSupport.UNKNOWN) return
    const storedSettings = await storage.getItem("settings")
    const flaggedIds: string[] = storedSettings
      ? (JSON.parse(storedSettings).unsupportedIds ?? [])
      : []
    const otherFlaggedIds = flaggedIds.filter((flaggedId) => flaggedId !== id)
    await updateSettings({
      unsupportedIds:
        idSupport === IdSupport.UNSUPPORTED ? [...otherFlaggedIds, id] : otherFlaggedIds,
    })
  }

  const getPassportIdFromNumber = (passportNumber: string) =>
    settings.passports.find((p) => passports[p.id]?.passportNumber === passportNumber)?.id

  const checkUnsupportedId = (id: string) => {
    return settings.unsupportedIds?.includes(id) ?? false
  }

  const resetCSCAModal = () => {
    setCSCAModal({ visible: false, error: null, autoReported: false })
    setCurrentPassportForError(null)
  }

  const resetUnsupportedModal = () => {
    setUnsupportedModal({ visible: false, error: null, autoReported: false })
    setCurrentPassportForError(null)
  }

  // A chip ID we can't prove can be read by camera instead; the camera read replaces it
  const canReadByCamera = !!currentPassportForError?.sod

  const readByCameraInstead = (reset: () => void) => {
    const passport = currentPassportForError as PassportViewModel
    reset()
    router.push({
      pathname: "/scan-passport",
      params: {
        initialStep: "SCAN_REGULAR_PASSPORT",
        documentType: passport.mrz.startsWith("P") ? DocumentType.PASSPORT : DocumentType.ID_CARD,
        replaceId: getPassportUniqueId(passport),
      },
    })
  }

  const certificateModal = (
    modal: CertificateModalState,
    reset: () => void,
    title: string,
    description: string,
  ) => {
    const sendReport = async () => {
      if (modal.error && !modal.autoReported) await sendErrorToAPI(toErrorLog(modal.error))
      await sendAnonymousMetadata(currentPassportForError as PassportViewModel)
      reset()
    }
    return (
      <AlertModal
        visible={modal.visible}
        onClose={reset}
        icon={require("@/assets/images/zkpassport-logo.png")}
        iconSize={50}
        title={title}
        buttonText2={t("modals.certificateMissing.notNow")}
        {...(canReadByCamera
          ? {
              description: `${description} ${t("modals.certificateMissing.cameraInstead")}`,
              buttonText: t("scanning.readPhotoPageInstead"),
              onAccept: () => readByCameraInstead(reset),
              middleButtonText: t("modals.certificateMissing.sendReport"),
              onMiddle: sendReport,
            }
          : {
              description,
              buttonText: t("modals.certificateMissing.sendReport"),
              onAccept: sendReport,
            })}
      />
    )
  }

  const currentPassport = useMemo(
    () =>
      settings.activePassport && passports[settings.activePassport]
        ? passports[settings.activePassport]
        : null,
    [settings.activePassport, passports],
  )

  const clearStaleProofRun = async () => {
    const storedSettings = await storage.getItem("settings")
    if (!storedSettings) return
    const reset = staleProofRunReset(JSON.parse(storedSettings))
    if (reset) await updateSettings(reset)
  }

  useEffect(() => {
    loadPassports()
      .then(clearStaleProofRun)
      .catch((error) => console.warn("Error loading IDs at startup", error))
      .finally(() => setPassportsLoaded(true))
    AppState.addEventListener("change", async (state: AppStateStatus) => {
      // Lifecycle events don't work properly on Android, so we don't use them
      if (Platform.OS === "android") {
        return
      }
      const storedSettings = await storage.getItem("settings")
      if (storedSettings) {
        const parsedSettings = JSON.parse(storedSettings)
        if (state === "background" && parsedSettings.generatingBaseSubproofs) {
          console.log("Going in background")
          updateSettings({
            // Mark as clean exit if going to background while generating proofs
            cleanExitDuringProofGeneration: true,
          })
        } else if (state === "active" && parsedSettings.generatingBaseSubproofs) {
          console.log("Resuming from background")
          updateSettings({
            cleanExitDuringProofGeneration: false,
          })
        }
      }
    })
  }, [])

  const loadSettings = async () => {
    try {
      const storedSettings = await storage.getItem("settings")
      if (storedSettings) {
        console.log("Loading existing settings from storage")
        const parsedSettings = JSON.parse(storedSettings)
        // If the active passport is not set, set it to the first passport
        if (!parsedSettings.activePassport && settings.passports && settings.passports.length > 0) {
          parsedSettings.activePassport = settings.passports[0].id
        }
        // If the active passport points to a passport that doesn't exist, set it to the first passport
        if (
          parsedSettings.activePassport &&
          settings.passports &&
          settings.passports.length > 0 &&
          !settings.passports.some((p) => p.id === parsedSettings.activePassport)
        ) {
          console.log(
            "Active passport points to a passport that doesn't exist, setting it to the first passport",
          )
          parsedSettings.activePassport = settings.passports[0].id
        }
        // Always ensure UUID exists, either from settings or by creating new
        const uuid = parsedSettings.userUuid || (await getOrCreateUuid())
        const hasAddedIdBefore =
          typeof parsedSettings.hasAddedIdBefore === "boolean"
            ? parsedSettings.hasAddedIdBefore
            : Array.isArray(parsedSettings.passports) && parsedSettings.passports.length > 0
        const settingsWithUuid = {
          ...defaultSettings,
          ...parsedSettings,
          hasAddedIdBefore,
          userUuid: uuid,
        }
        setSettings(settingsWithUuid)
        return settingsWithUuid
      } else {
        console.log("First time app launch. Generating new UUID and setting default settings")
        // First time app launch - generate UUID and set default settings
        const uuid = await getOrCreateUuid()
        const initialSettings = { ...defaultSettings, userUuid: uuid }
        setSettings(initialSettings)
        return initialSettings
      }
    } catch (error) {
      console.error("Error loading settings: " + error)
      // Even on error, ensure we have a UUID, maybe overkill
      const uuid = await getOrCreateUuid()
      const fallbackSettings = { ...defaultSettings, userUuid: uuid }
      setSettings(fallbackSettings)
      return fallbackSettings
    }
  }

  const updateSettings = async (newSettings: Partial<MySettings>) => {
    await storage.mergeItem("settings", newSettings)
    try {
      const storedSettings = await storage.getItem("settings")
      if (storedSettings) {
        const parsedSettings = JSON.parse(storedSettings)
        setSettings(parsedSettings as MySettings)
      }
    } catch (error) {
      console.warn("Error persisting settings", error)
    }
  }

  // Helper function to explicitly delete specific keys
  const deleteSettingsKeys = async (keysToDelete: string[]) => {
    await storage.mergeItem(
      "settings",
      {},
      {
        deleteKeys: keysToDelete,
      },
    )
    try {
      const storedSettings = await storage.getItem("settings")
      if (storedSettings) {
        const parsedSettings = JSON.parse(storedSettings)
        setSettings(parsedSettings as MySettings)
      }
    } catch (error) {
      console.warn("Error deleting settings keys", error)
    }
  }

  // Helper function to emit proof generation events
  const emitProofGenerationEvent = (event: ProofGenerationEvent) => {
    // Always update the current progress in settings
    updateSettings({ currentProofGenerationProgress: event })

    if (proofGenerationEventListener) {
      proofGenerationEventListener(event)
    } else {
      // Queue the event if no listener is set
      setQueuedEvents((prev) => [...prev, event])
    }
  }

  // Ids come from the caller: right after app start the settings in memory are still empty
  const resetSettings = async (passportIds: string[]) => {
    if (Platform.OS === "ios") {
      // TODO: remove this later as this should be removed during the migration
      // done in getAllPassportsData
      await deleteFromSecureStorage(ALL_PASSPORTS_KEYCHAIN_SERVICE)

      const fileExists = await FileSystem.getInfoAsync(PASSPORTS_FILE_PATH)
      if (fileExists.exists) {
        await FileSystem.deleteAsync(PASSPORTS_FILE_PATH)
      }
      // Remove any potential legacy passport keys from the keychain
      try {
        for (const id of passportIds) {
          await deleteFromSecureStorage(`passport${id}`)
        }
      } catch (error) {
        console.error("Error resetting IDs: " + error)
      }
    } else {
      // For Android, delete the file if it exists
      try {
        const fileExists = await FileSystem.getInfoAsync(PASSPORTS_FILE_PATH)
        if (fileExists.exists) {
          await FileSystem.deleteAsync(PASSPORTS_FILE_PATH)
        }

        await deleteFromSecureStorage(`${ALL_PASSPORTS_KEYCHAIN_SERVICE}Key`)

        // Remove any potential legacy passport keys from the keychain
        for (const id of passportIds) {
          await deleteFromSecureStorage(`passport${id}Key`)
          await AsyncStorage.removeItem(`passport${id}`)
        }
      } catch (error) {
        console.error("Error resetting IDs: " + error)
      }
    }

    await removeStoredFaceMatchAttestations(passportIds)

    // Preserve the UUID when resetting settings
    const currentUuid = settings.userUuid
    const hasAddedIdBefore = settings.hasAddedIdBefore
    setSettings({ ...defaultSettings, userUuid: currentUuid, hasAddedIdBefore: hasAddedIdBefore })

    try {
      await AsyncStorage.setItem(
        "settings",
        JSON.stringify({ ...defaultSettings, userUuid: currentUuid }),
      )
    } catch (error) {
      console.error("Error resetting settings: " + error)
    }
  }

  /** The settings as stored, which a save earlier in the same handler has already updated */
  const readStoredSettings = async (): Promise<MySettings> => {
    try {
      const stored = await storage.getItem("settings")
      if (stored) return { ...settings, ...(JSON.parse(stored) as Partial<MySettings>) }
    } catch (error) {
      console.warn("Error reading settings", error)
    }
    return settings
  }

  const deletePassport = async (id: string) => {
    setPassports((prev) => {
      const newPassports = { ...prev }
      delete newPassports[id]
      return newPassports
    })
    const current = await readStoredSettings()
    const passportsWithoutDeletedOne = (current.passports ?? []).filter((p) => p.id !== id)
    const newActivePassport =
      current.activePassport === id && passportsWithoutDeletedOne.length > 0
        ? passportsWithoutDeletedOne[0].id
        : passportsWithoutDeletedOne.length > 0
          ? current.activePassport
          : undefined

    // Get existing passports from keychain
    const allPassportsData = await getAllPassportsData()

    // Remove the passport from the dictionary
    if (allPassportsData && allPassportsData[id]) {
      delete allPassportsData[id]

      // Save updated passports dictionary back to keychain
      await saveAllPassportsData(allPassportsData)
    }

    // TODO: Do we remove the history associated with the ID aswell?

    await removeStoredFaceMatchAttestations([id])

    await updateSettings({
      passports: passportsWithoutDeletedOne,
      activePassport: newActivePassport,
      baseSubproofs: {
        [id]: [],
      },
      generatingBaseSubproofs: false,
      startedGeneratingBaseSubproofsAt: 0,
      hasSeenBiometricCheck: !!allPassportsData && Object.keys(allPassportsData).length > 0,
    })
  }

  const deleteMultiplePassports = async (ids: string[]) => {
    setPassports((prev) => {
      const newPassports = { ...prev }
      for (const id of ids) {
        delete newPassports[id]
      }
      return newPassports
    })
    const passportsWithoutDeletedOnes = settings.passports.filter((p) => !ids.includes(p.id))

    // Get existing passports from keychain
    const allPassportsData = await getAllPassportsData()
    for (const id of ids) {
      if (allPassportsData && allPassportsData[id]) {
        delete allPassportsData[id]
      }
    }

    // Save updated passports dictionary back to keychain
    await saveAllPassportsData(allPassportsData || {})

    await removeStoredFaceMatchAttestations(ids)

    // Update settings
    await updateSettings({
      passports: passportsWithoutDeletedOnes,
      activePassport:
        passportsWithoutDeletedOnes.length > 0 ? passportsWithoutDeletedOnes[0].id : undefined,
    })
  }

  const deleteAllPassports = async () => {
    setPassports({})
    const newActivePassport = undefined

    await saveAllPassportsData({})

    await removeStoredFaceMatchAttestations(settings.passports.map((p) => p.id))

    await updateSettings({
      passports: [],
      activePassport: newActivePassport,
      baseSubproofs: undefined,
      generatingBaseSubproofs: false,
      startedGeneratingBaseSubproofsAt: 0,
      hasSeenBiometricCheck: false,
    })
  }

  // The stored master key can't open the saved IDs, so both are replaced
  const deleteUnreadableIds = async () => {
    await deleteFromSecureStorage(MASTER_KEY_KEYCHAIN_SERVICE)
    masterKeyRef.current = undefined
    await deleteAllPassports()
    setFailedToLoadPassport(false)
    setSavedIdsUnreadable(false)
  }

  // By issuing state rather than ID, so mock passports an older release saved go too
  const deleteMockPassports = async () => {
    const allPassportsData = (await getAllPassportsData()) || {}
    const mockPassportIds = Object.keys(allPassportsData).filter((id) =>
      isMockPassport(allPassportsData[id]),
    )
    await deleteMultiplePassports(mockPassportIds)
  }

  const saveMockPassports = async () => {
    const mockPassports = Object.keys(PASSPORTS).map((x) => PASSPORTS[x])

    // Get current passports data
    const allPassportsData = (await getAllPassportsData()) || {}

    for (const passport of mockPassports) {
      try {
        // Generate a deterministic ID from the passport data
        const id = bytesToHex(sha256(passport.sod.signerInfo.signature.toUInt8Array()))

        // Add new passport to dictionary
        allPassportsData[id] = passport
      } catch (error) {
        console.error("Error saving ID data: " + error)
      }
    }

    // Save mock passports dictionary
    await saveAllPassportsData(allPassportsData)

    // Set the first mock passport as the active passport
    const firstMockPassportId = getPassportUniqueId(mockPassports[0])

    await updateSettings({
      activePassport: firstMockPassportId,
      passports: Object.keys(allPassportsData).map((id) => ({ id })),
      hasAddedIdBefore: true,
    })
    setPassports(allPassportsData)

    console.log("Mock passports saved")
  }

  const loadPassports = async () => {
    const storedSettings: MySettings = await loadSettings()
    setFailedToLoadPassport(false)
    if (passports && Object.keys(passports).length > 0) {
      console.log("Already loaded passports, skipping")
      return
    }
    if (storedSettings && storedSettings.passports && storedSettings.passports.length > 0) {
      try {
        const storedPassportIds = storedSettings.passports.map((p) => p.id)
        // Pass it the storedSettings fetched above to make sure to have the latest settings
        // available, otherwise on cold start, there may be empty while they shouldn't
        const allPassportsData = await getAllPassportsData(storedSettings)
        if (!allPassportsData || Object.keys(allPassportsData).length === 0) {
          return
        }

        const _passports: Record<string, PassportViewModel> = {}
        // TODO: Look into fixing this
        /*
        if (storedSettings.passports.length !== Object.keys(allPassportsData).length) {
          // If the number of passports in the settings is different from the number of passports in the keychain,
          // then we need to reset the settings
          await resetSettings(storedPassportIds)
          return
        }*/
        for (const pass of storedSettings.passports) {
          const passportData = allPassportsData[pass.id]
          if (passportData) {
            // Convert serialized passport data to PassportViewModel
            const passport = convertToPassportViewModel(passportData)

            // Remove passports that are not from the minimum supported app version
            // to avoid incompatibility issues
            if (
              !isMeetingMinVersion(
                passport.appVersion,
                MIN_PASSPORT_DATA_STRUCTURE_SUPPORTED_APP_VERSION,
              )
            ) {
              console.log("Passport is not from minimum supported version, deleting")
              // Reset the settings
              await resetSettings(storedPassportIds)
              break
            }
            if (passport.nationality === "ZKR") {
              // Old mock passports had a DG2 hash that was all zeros
              // which is no longer supported by the circuit, it must be non-zeroed
              // So we delete them and let the user load the new ones
              const containsOnlyZeros = passport.dataGroups
                .find((x) => x.groupNumber === 2)
                ?.hash?.every((x) => x === 0)
              if (containsOnlyZeros) {
                console.log("Old unsupported ZKR passport, deleting")
                // Reset the settings
                await resetSettings(storedPassportIds)
                Alert.alert(
                  t("errors.oldUnsupportedZKRPassport"),
                  t("errors.oldUnsupportedZKRPassportDescription"),
                )
                break
              }
            }
            _passports[pass.id] = passport
          } else {
            setFailedToLoadPassport(true)
          }
        }
        setPassports(_passports)
        if (Object.keys(_passports).length > 0 && !settings.hasAddedIdBefore) {
          await updateSettings({ hasAddedIdBefore: true })
        }
        if (
          !!storedSettings.circuitBeingProven &&
          !storedSettings.cleanExitDuringProofGeneration &&
          _passports &&
          storedSettings.activePassport
        ) {
          const actualCurrentPassport = _passports[storedSettings.activePassport]
          if (actualCurrentPassport) {
            const runExit = await getFirstExitAfter(storedSettings.startedGeneratingBaseSubproofsAt)
            // Without Android's answer (iOS, Android < 11) the quit is reported, as it can be a crash
            const shouldReport = !runExit || isAppFault(runExit)
            if (shouldReport) {
              await reportError(
                new ZKPassportError(
                  "The app quit unexpectedly during the generation of the proofs. Failed with this circuit: " +
                    storedSettings.circuitBeingProven,
                  ErrorType.APP_QUIT_UNEXPECTEDLY,
                  undefined,
                  {
                    circuit_name: storedSettings.circuitBeingProven,
                    // The flag can be left over from a run before an app update
                    run_started_at: storedSettings.startedGeneratingBaseSubproofsAt
                      ? new Date(storedSettings.startedGeneratingBaseSubproofsAt).toISOString()
                      : undefined,
                    run_exit: runExit ?? undefined,
                  },
                ),
                null,
                actualCurrentPassport,
              )
            }
            const reportMetadata =
              shouldReport && (await shouldAutoReportError(hasErrorReportingConsent))
            if (reportMetadata) {
              // The Sepolia registry holds the mainnet certificates and the ZKR mock ones, so the
              // CSCA of a mock ID is found too
              const client = createAppRegistryClient("ethereum_sepolia")
              const { certificates } = await client.getCertificates(undefined, {
                validate: false,
              })
              const csc = await getCscaForPassportAsync(
                actualCurrentPassport.sod.certificate,
                certificates,
              )
              await sendAnonymousMetadata(
                actualCurrentPassport,
                csc ?? undefined,
                true,
                settings.memoryTooLow,
              )
            }
            // Clear the base proofs so user can start over
            await clearBaseProofs()
          }
        }
      } catch (error: any) {
        console.log("Error loading IDs: " + error)
        setFailedToLoadPassport(true)
      }
    }
  }

  const getCommitmentSalt = async () => {
    const masterKey = await getMasterKey()
    if (!masterKey) {
      // Better to throw here, cause it shouldn't be possible to get here
      // as when this function is called, the master key should always be in memory
      // so there's no case of failing authentication at this point
      throw new Error("No master key found")
    }
    const salt = await deriveSecretFromMasterKey(
      masterKey,
      MASTER_KEY_DERIVATION_IDS.commitment_salt,
      31,
    )
    return `0x${salt}`
  }

  // New helper function to get all passports data from Keychain
  const getAllPassportsData = async (
    _settings?: MySettings,
    _masterKey?: string,
  ): Promise<Record<string, PassportViewModel> | null> => {
    try {
      const storedSettings = _settings ?? settings
      // If passports have already been loaded from the keychain,
      // we can skip pinging the keychain and return what we have already
      if (passports && Object.keys(passports).length) {
        return passports
      }

      if (!storedSettings.passports || storedSettings.passports.length === 0) {
        // If no passport listed in the setting DEVICE_PASSCODE, then skip
        // the rest and return an empty object straightaway
        return {}
      }

      // Get the encryption key and nonce from the master key
      const masterKey = _masterKey ?? (await getMasterKey())
      if (!masterKey) {
        console.log("No master key found, returning empty object")
        // The authentication failed, so just return an empty object
        // and let the user try again
        setFailedToLoadPassport(true)
        return {}
      }
      const encryptionKey = await deriveSecretFromMasterKey(
        masterKey,
        MASTER_KEY_DERIVATION_IDS.id_data_encryption_key,
        32,
      )
      const nonce = getRandomBytesHex(12)

      // Check if file exists
      const fileExists = await FileSystem.getInfoAsync(PASSPORTS_FILE_PATH)
      // TODO: merge the logic below once we can drop the migration step
      // in a future version
      // Only the migration logic is OS specific, the rest is common

      if (Platform.OS === "ios") {
        const _passports = await getValueFromSecureStorage(ALL_PASSPORTS_KEYCHAIN_SERVICE)

        // If the old data is present in the keychain, we need to migrate it to the file
        if (_passports) {
          // Encrypt the old data with the new encryption key and nonce
          const newEncryptedData = await encrypt(
            _passports,
            Binary.fromHex(encryptionKey!).toUInt8Array(),
            Binary.fromHex(nonce!).toUInt8Array(),
          )

          // Write the encrypted data to the file
          await FileSystem.writeAsStringAsync(
            PASSPORTS_FILE_PATH,
            `${Binary.fromHex(nonce!).toString("base64")}${Buffer.from(newEncryptedData).toString("base64")}`,
            {
              encoding: FileSystem.EncodingType.Base64,
            },
          )

          // Delete the old data from the keychain
          await deleteFromSecureStorage(ALL_PASSPORTS_KEYCHAIN_SERVICE)

          // Return the parsed JSON data
          return JSON.parse(_passports)
        }

        // Otherwise, if the file exists, we need to decrypt the data
        // and return the parsed JSON data
        if (fileExists.exists) {
          const rawData = await FileSystem.readAsStringAsync(PASSPORTS_FILE_PATH, {
            encoding: FileSystem.EncodingType.Base64,
          })

          // 16 base64 characters is 12 bytes, which is the nonce size
          const retrievedNonce = rawData.slice(0, 16)
          // The rest is the encrypted data
          const encryptedData = rawData.slice(16)

          if (encryptedData) {
            const dataBuffer = Buffer.from(encryptedData, "base64")
            const decryptedData = await decrypt(
              dataBuffer,
              Binary.fromHex(encryptionKey).toUInt8Array(),
              // retrievedNonce is the nonce in base64 format
              Binary.fromBase64(retrievedNonce).toUInt8Array(),
            )
            return JSON.parse(decryptedData)
          }
        }
        console.log("No data exists yet, returning empty object")
        // If no data exists yet, return empty object
        return {}
      } else {
        // On Android

        if (fileExists.exists) {
          const rawData = await FileSystem.readAsStringAsync(PASSPORTS_FILE_PATH, {
            encoding: FileSystem.EncodingType.Base64,
          })

          if (rawData) {
            // Get the old encryption key from the keychain
            const oldKey = await getValueFromSecureStorage(`${ALL_PASSPORTS_KEYCHAIN_SERVICE}Key`)
            // oldKey is present, so we need to migrate the data
            if (oldKey) {
              // If the old key is present, it means we need to migrate the data
              let decryptedBuffer: Uint8Array | undefined = undefined
              const dataBuffer = Buffer.from(rawData, "base64")
              // If the old key is 64 characters long, it's the original encryption key format
              // with a static nonce
              if (oldKey.length === 64) {
                decryptedBuffer = await decryptBuffer(
                  dataBuffer,
                  Binary.fromHex(oldKey!).toUInt8Array(),
                  await sha256Truncate(ALL_PASSPORTS_KEYCHAIN_SERVICE),
                )
              } else if (oldKey.length === 88) {
                // If the old key is 88 characters long, it's the more recent encryption key format
                // with a random nonce stored along with the encryption key
                decryptedBuffer = await decryptBuffer(
                  dataBuffer,
                  Binary.fromHex(oldKey.slice(0, 64)).toUInt8Array(),
                  Binary.fromHex(oldKey.slice(64, 88)).toUInt8Array(),
                )
              }
              if (!decryptedBuffer) {
                // We should never reach this point, but just in case
                throw new Error("Failed to decrypt data")
              }

              // Get the stringified JSON data
              const decryptedData = Buffer.from(decryptedBuffer).toString("utf-8")
              // Encrypt the data with the new encryption key and nonce
              const newEncryptedData = await encrypt(
                decryptedData,
                Binary.fromHex(encryptionKey!).toUInt8Array(),
                Binary.fromHex(nonce!).toUInt8Array(),
              )
              // Write the new encrypted data to the file
              await FileSystem.writeAsStringAsync(
                PASSPORTS_FILE_PATH,
                `${Binary.fromHex(nonce!).toString("base64")}${Buffer.from(newEncryptedData).toString("base64")}`,
                {
                  encoding: FileSystem.EncodingType.Base64,
                },
              )
              // Delete the old encryption key from the keychain
              await deleteFromSecureStorage(`${ALL_PASSPORTS_KEYCHAIN_SERVICE}Key`)
              // Return the parsed JSON data
              return JSON.parse(decryptedData)
            } else {
              // 16 base64 characters is 12 bytes, which is the nonce size
              const retrievedNonce = rawData.slice(0, 16)
              // The rest is the encrypted data
              const encryptedData = rawData.slice(16)
              // No old key, just use the master key to decrypt the data
              const dataBuffer = Buffer.from(encryptedData, "base64")
              const decryptedBuffer = await decryptBuffer(
                dataBuffer,
                Binary.fromHex(encryptionKey).toUInt8Array(),
                // retrievedNonce is the nonce in base64 format
                Binary.fromBase64(retrievedNonce).toUInt8Array(),
              )
              return JSON.parse(Buffer.from(decryptedBuffer).toString("utf-8"))
            }
          }
        }
        // If no data exists yet, return empty object
        return {}
      }
    } catch (error: any) {
      await markSavedIdsUnreadable(error)
      setFailedToLoadPassport(true)
      return {}
    }
  }

  const clearBaseProofs = async () => {
    await BaseProofService.clearBaseSubproofs(updateSettings)
  }

  const saveAllPassportsData = async (
    passportsData: Record<string, PassportViewModel>,
    _masterKey?: string,
  ): Promise<void> => {
    try {
      // TODO: Look into fixing this
      /*
      if (Platform.OS !== "ios") {
        const biometricCompatible = await checkBiometricCompatibility()
        if (biometricCompatible) {
          await authenticateWithBiometrics()
        }
      }*/
      const masterKey = _masterKey ?? (await getMasterKey())

      if (!masterKey) {
        throw new Error("No master key found")
      }

      const idDataEncryptionKey = await deriveSecretFromMasterKey(
        masterKey,
        MASTER_KEY_DERIVATION_IDS.id_data_encryption_key,
        32,
      )
      const idDataEncryptionNonce = getRandomBytesHex(12)

      // Encrypt the data
      const encryptedData = await encrypt(
        JSON.stringify(passportsData),
        Binary.fromHex(idDataEncryptionKey).toUInt8Array(),
        Binary.fromHex(idDataEncryptionNonce).toUInt8Array(),
      )

      const base64EncryptedData = Buffer.from(encryptedData).toString("base64")

      // Write encrypted data to file instead of AsyncStorage
      await FileSystem.writeAsStringAsync(
        PASSPORTS_FILE_PATH,
        // Append the nonce before the encrypted data
        `${Binary.fromHex(idDataEncryptionNonce).toString("base64")}${base64EncryptedData}`,
        {
          encoding: FileSystem.EncodingType.Base64,
        },
      )
    } catch (error) {
      console.error("Error saving IDs: " + error)
      throw error
    }
  }

  const hasPassportId = async (id: string) => {
    const allPassportsData = await getAllPassportsData()
    return !!allPassportsData && !!allPassportsData[id]
  }

  // Run one at a time: a caller that arrives mid-run waits, then finds the saved proofs
  const baseSubproofQueueRef = useRef<Promise<unknown>>(Promise.resolve())

  const getBaseSubproofs = (
    id: string,
    passport: PassportViewModel,
    registryClient: RegistryClient,
  ) => {
    const run = baseSubproofQueueRef.current.then(() =>
      loadOrGenerateBaseSubproofs(id, passport, registryClient),
    )
    // Drop the result: the queue only needs to know the run ended, either way
    baseSubproofQueueRef.current = run.then(
      () => {},
      () => {},
    )
    return run
  }

  const loadOrGenerateBaseSubproofs = async (
    id: string,
    passport: PassportViewModel,
    registryClient: RegistryClient,
  ) => {
    const storedSettings: MySettings = await loadSettings()
    let { circuitManifest, circuitVersion } = await checkManifestVersion(registryClient)
    let baseSubproofs = await checkDuplicateProofs(circuitVersion, storedSettings, id, passport)
    // A chip passport has three base proofs; a camera read or an Aadhaar has one
    const expectedBaseProofCount = hasSingleBaseProof(passport) ? 1 : 3
    if (baseSubproofs && baseSubproofs.length === expectedBaseProofCount) {
      return baseSubproofs
    } else if (canGenerateProofs()) {
      if (!passport) {
        await updateSettings({
          generatingBaseSubproofs: false,
          startedGeneratingBaseSubproofsAt: 0,
        })
        return
      }
      let currentCircuit = ""
      const proofGenerationTimer = createOperationTimer("proof_generation")
      // A passport read by camera is "supported" through its attested ID proof
      if (hasSingleBaseProof(passport) || isIDSupported(passport)) {
        try {
          baseSubproofs = []
          await updateSettings({
            baseSubproofs: {
              [id]: [],
            },
            generatingBaseSubproofs: true,
            startedGeneratingBaseSubproofsAt: Date.now(),
            cleanExitDuringProofGeneration: false,
          })
          let salt: string | undefined
          try {
            salt = await getCommitmentSalt()
          } catch (error) {
            // Can fail if the user refuses to go through the OS authentication flow (such as Face ID)
            console.error("Error getting ID secret: " + error)
            await updateSettings({
              generatingBaseSubproofs: false,
              startedGeneratingBaseSubproofsAt: 0,
            })
            return
          }
          console.log("Generating base subproofs...")
          const proofService = isAadhaarPassport(passport)
            ? AadhaarBaseProofService.getInstance()
            : isChiplessPassport(passport)
              ? Tier2BaseProofService.getInstance()
              : BaseProofService.getInstance()

          // Create handler functions inline (since we can't use hooks here)
          const baseProofProgressHandler = (stage: string, details: any) => {
            if (stage === "start" || stage === "complete") {
              emitProofGenerationEvent(details)
            }
          }

          const baseProofTimingHandler = (proofType: string, isEnd?: boolean) => {
            if (isEnd) {
              proofGenerationTimer.endSubOperation(proofType)
            } else {
              proofGenerationTimer.startSubOperation(proofType)
            }
          }

          const baseProofErrorHandler = async (_error: any, proofType: string) => {
            proofGenerationTimer.endSubOperation(proofType)
            currentCircuit = proofType
            // errors handled in catch block
            return { handled: false, shouldReturn: true }
          }

          // Call BaseProofService with handlers
          baseSubproofs = await proofService.generateBaseSubproofs({
            passport,
            circuitManifest,
            salt,
            onProgress: baseProofProgressHandler,
            onTimingOperation: baseProofTimingHandler,
            onError: baseProofErrorHandler,
            checkRAM: async () => checkRAMAndWarnUser(t),
            updateSettings,
            registryClient,
          })

          const proofTiming = proofGenerationTimer.end()
          console.log("Total base subproofs generation time:", proofTiming.time_elapsed_ms)

          await updateSettings({
            baseSubproofs: {
              [id]: baseSubproofs,
            },
            generatingBaseSubproofs: false,
            startedGeneratingBaseSubproofsAt: 0,
            circuitBeingProven: "",
            currentProofGenerationProgress: undefined,
          })

          reportEvent(
            "base_proof_generation_succeeded",
            {
              // Variant names reveal the document's signature/hash algorithms
              circuits: baseSubproofs.map((p) => p.name),
              circuit_version: circuitVersion,
            },
            null,
            { passport, operationTiming: proofTiming },
          )
          return baseSubproofs
        } catch (error) {
          console.log("Error generating base subproofs:", error, (error as any)?.stack)
          // End the proof generation timer to capture partial timing
          const proofTiming = proofGenerationTimer.end()

          const failedStep = baseSubproofNameToStep(currentCircuit)
          reportEvent(
            "base_proof_generation_failed",
            {
              failed_step: failedStep,
              failed_circuit: currentCircuit || undefined,
              error_code:
                error instanceof ZKPassportError ? error.errorType : ErrorType.CIRCUIT_ERROR,
              circuit_version: circuitVersion,
            },
            null,
            { passport, operationTiming: proofTiming },
          )

          // Clean up settings first
          await updateSettings({
            generatingBaseSubproofs: false,
            startedGeneratingBaseSubproofsAt: 0,
            baseSubproofs: {
              [id]: [],
            },
            circuitBeingProven: "",
            currentProofGenerationProgress: undefined,
          })

          // Handle errors with proper type checking
          if (error instanceof MissingCscaError) {
            // Handle missing CSCA error with modal
            setCurrentPassportForError(passport)
            const autoReported = await reportError(error, null, passport)
            showCSCAModal(error, passport, autoReported)
            throw error
          } else if (error instanceof UnsupportedPassportError) {
            setCurrentPassportForError(passport)
            const autoReported = await reportError(error, null, passport)
            showUnsupportedModal(error, passport, autoReported)
            // The onboarding check may have skipped this ID (for example offline),
            // so remember the result here as well.
            await rememberIdSupport(id, IdSupport.UNSUPPORTED)
            throw error
          } else if (
            error instanceof ZKPassportError &&
            error.errorType === ErrorType.DOWNLOAD_ERROR
          ) {
            // The caller shows it: a run in the background must not interrupt the screen
            throw error
          } else if (error instanceof ZKPassportError) {
            // Already a properly typed error - just report and re-throw
            // Add timing context to the error
            if (error.context) {
              error.context.timing = proofTiming
            }
            await reportError(error, null, passport)
            throw error
          } else if (error instanceof Error) {
            // Wrap generic errors with context
            const enhancedError = createBaseSubproofError(
              error,
              baseSubproofs,
              currentCircuit,
              circuitVersion,
              proofTiming,
            )
            await reportError(enhancedError, null, passport)
            throw enhancedError
          } else {
            // Handle non-Error objects
            const wrappedError = createBaseSubproofError(
              new Error(String(error)),
              baseSubproofs,
              currentCircuit,
              circuitVersion,
              proofTiming,
            )
            await reportError(wrappedError, null, passport)
            throw wrappedError
          }
        }
      } else {
        const unsupportedError = createUnsupportedPassportError(
          UnsupportedPassportEnum.NOT_SUPPORTED,
          undefined,
          "Getting DSC circuit for unsupported ID",
        )

        setCurrentPassportForError(passport)

        const autoReported = await reportError(unsupportedError, null, passport)
        showUnsupportedModal(unsupportedError, passport, autoReported)
        throw unsupportedError
      }
    }
  }

  // Helper to get country code from passportId (used in history)
  const getPassportFromId = (passportId: string): PassportViewModel | undefined => {
    return passports[passportId]
  }

  const startBaseProofsInBackground = (
    passportData: PassportViewModel,
    registryClient: RegistryClient,
  ) => {
    // Proofs come from the chip's signed data, which a passport read by camera doesn't have
    if (isChiplessPassport(passportData)) return
    // Wait for the screen change to finish: proving during it has crashed the drawing code
    InteractionManager.runAfterInteractions(() => {
      getBaseSubproofs(getPassportUniqueId(passportData), passportData, registryClient).catch(
        (error) => console.log("Error generating base subproofs in background:", error),
      )
    })
  }

  const savePassport = async (
    passportData: PassportViewModel,
    idSupport: IdSupport = IdSupport.UNKNOWN,
    _masterKey?: string,
  ) => {
    let id: string
    try {
      id = getPassportUniqueId(passportData)
      // Runs even when the ID is already stored, so a rescan can update the flag
      await rememberIdSupport(id, idSupport)
      if (await hasPassportId(id)) {
        if (passports[id]) {
          // Update the active passport to the one that was just scanned
          updateSettings({ activePassport: id })
          return
        } else {
          // Delete the passport from the keychain
          await deletePassport(id)
        }
      }

      // Get current passports data
      const allPassportsData = passports || (await getAllPassportsData(undefined, _masterKey)) || {}

      // Add new passport to dictionary
      allPassportsData[id] = passportData

      // Save updated passports dictionary
      await saveAllPassportsData(allPassportsData, _masterKey)

      // Update state
      setPassports((prev) => ({ ...prev, [id]: passportData }))

      // Ensure we have a valid array to work with
      const currentPassports = Array.isArray(settings.passports) ? settings.passports : []
      // Check if passport already exists in the list
      const passportExists = currentPassports.some((p) => p.id === id)

      // TODO: Review this with  theo, without this i get an error locally
      await updateSettings({
        activePassport: id,
        passports: passportExists ? currentPassports : [...currentPassports, { id: id }],
        hasAddedIdBefore: true,
      })
    } catch (error) {
      console.error("Error saving ID data: " + error)
      // Implement error handling here
    }

    // Validate passport data; a camera read or an Aadhaar has no SOD to validate
    if (passportData.sod) validatePassportData(passportData)
  }

  const canGenerateProofs = () => {
    // Check that the device is not marked as having
    // not enough RAM
    return !settings.memoryTooLow
  }

  const getOrCreateUuid = async (): Promise<string> => {
    if (settings.userUuid) {
      return settings.userUuid
    }

    const deviceUuid = await getOrCreateDeviceUuid(storage)
    await updateSettings({ userUuid: deviceUuid })
    return deviceUuid
  }

  const getMrzs = async (): Promise<string[]> => {
    // for each of the stored passports, get the mrz
    const mrzs = []

    // Check if passports object exists and is defined
    // was causing exception on android
    if (!passports || typeof passports !== "object") {
      return []
    }

    // Check if settings.passports array exists and is defined
    // was causing exception on android
    if (!settings.passports || !Array.isArray(settings.passports)) {
      console.log("settings.passports is undefined or not an array", settings.passports)
      return []
    }

    for (const passport of settings.passports) {
      // Check if passport data exists before accessing mrz
      const passportData = passports[passport.id]
      if (passportData && passportData.mrz) {
        mrzs.push(passportData.mrz)
      }
    }
    return mrzs
  }

  return (
    <SettingsContext.Provider
      value={{
        settings,
        updateSettings,
        deleteSettingsKeys,
        resetSettings,
        loadPassports,
        passports,
        savePassport,
        startBaseProofsInBackground,
        saveMockPassports,
        deletePassport,
        deleteAllPassports,
        deleteUnreadableIds,
        getCommitmentSalt,
        getMasterKey,
        getMrzs,
        checkUnsupportedId,
        rememberIdSupport,
        getPassportFromId,
        getPassportIdFromNumber,
        currentPassport,
        failedToLoadPassport,
        savedIdsUnreadable,
        passportsLoaded,
        getBaseSubproofs,
        canGenerateProofs,
        clearBaseProofs,
        onProofGenerationEvent: proofGenerationEventListener,
        setProofGenerationEventListener: (listener: (event: ProofGenerationEvent) => void) => {
          setProofGenerationEventListener(() => listener)

          // Replay queued events to the new listener
          if (queuedEvents.length > 0) {
            queuedEvents.forEach((event) => listener(event))
            setQueuedEvents([])
          }
        },
        getOrCreateUuid,
        showCSCANotFoundModal: cscaModal.visible,
        setShowCSCANotFoundModal: (show: boolean) => {
          if (!show) resetCSCAModal()
        },
        showUnsupportedPassportModal: unsupportedModal.visible,
        setShowUnsupportedPassportModal: (show: boolean) => {
          if (!show) resetUnsupportedModal()
        },
        isDevModeEnabled,
        toggleDevMode,
      }}
    >
      {children}
      {certificateModal(
        cscaModal,
        resetCSCAModal,
        t("modals.certificateMissing.title"),
        t("modals.certificateMissing.description"),
      )}
      {certificateModal(
        unsupportedModal,
        resetUnsupportedModal,
        t("modals.unsupportedId.title"),
        t("modals.unsupportedId.description"),
      )}
    </SettingsContext.Provider>
  )
}

// Custom hook to use the settings context
export const useSettings = () => {
  const context = useContext(SettingsContext)
  if (context === undefined) {
    throw new Error("useSettings must be used within a SettingsProvider")
  }
  return context
}
