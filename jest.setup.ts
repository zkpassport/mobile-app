import "@testing-library/jest-native/extend-expect"
import { TextEncoder, TextDecoder } from "util"
import { StorageService, DiskStorageService } from "./src/services/StorageService"

// Silence console logs in tests unless LOGGING is set
// To enable, run: LOGGING=1 bun run test
beforeAll(() => {
  if (!process.env.LOGGING) {
    jest.spyOn(console, "log").mockImplementation(() => {})
    jest.spyOn(console, "info").mockImplementation(() => {})
    jest.spyOn(console, "warn").mockImplementation(() => {})
    jest.spyOn(console, "error").mockImplementation(() => {})
  }
})

// Setup for better ES module support
global.TextEncoder = TextEncoder as any
global.TextDecoder = TextDecoder as any

// Ensure fetch exists for libraries that expect it
if (!(global as any).fetch) {
  ;(global as any).fetch = require("cross-fetch")
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
;(global as any).setImmediate =
  (global as any).setImmediate || ((fn: any, ..._args: any[]) => setTimeout(fn, 0))
// eslint-disable-next-line @typescript-eslint/no-explicit-any
;(global as any).clearImmediate = (global as any).clearImmediate || ((id: any) => clearTimeout(id))

// Global InMemoryStorageService fixture
declare global {
  // eslint-disable-next-line no-var
  var __TEST_STORAGE__: StorageService
}

// Create a global instance that persists across all tests
global.__TEST_STORAGE__ = new DiskStorageService()

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
)

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: jest.fn().mockReturnValue({ top: 0, bottom: 0, left: 0, right: 0 }),
}))

// Add setImmediate polyfill for React Native animations
global.setImmediate = global.setImmediate || ((fn: () => void) => setTimeout(fn, 0))

// Mock react-i18next
jest.mock("react-i18next", () => {
  const React = require("react")
  return {
    useTranslation: () => ({
      t: (key: string) => key,
    }),
    Trans: ({ i18nKey, children }: any) => {
      // If i18nKey is provided, return it as text, otherwise return children
      return React.createElement("span", {}, i18nKey || children)
    },
    initReactI18next: {
      type: "3rdParty",
      init: jest.fn(),
    },
  }
})

// Mock expo-video VideoView component
jest.mock("expo-video", () => ({
  VideoView: "VideoView",
  useVideoPlayer: jest.fn().mockReturnValue({
    loop: false,
    play: jest.fn(),
    pause: jest.fn(),
    release: jest.fn(),
  }),
}))

// Mock ModalPortalProvider to avoid context issues
jest.mock("@/components/Modals/ModalPortalProvider", () => {
  const React = require("react")
  return {
    __esModule: true,
    ModalPortalProvider: ({ children }: any) => React.createElement(React.Fragment, null, children),
    useModalPortal: () => ({
      registerModal: jest.fn(),
      unregisterModal: jest.fn(),
      updateModal: jest.fn(),
    }),
    default: ({ children }: any) => React.createElement(React.Fragment, null, children),
  }
})

// Mock ModalWrapper to render children when visible (for testing modals)
jest.mock("@/components/Modals/ModalWrapper", () => {
  const React = require("react")
  const { View } = require("react-native")
  return {
    __esModule: true,
    ModalWrapper: ({ visible, children }: any) => {
      if (!visible) return null
      return React.createElement(View, { testID: "modal-wrapper" }, children)
    },
    default: ({ visible, children }: any) => {
      if (!visible) return null
      return React.createElement(View, { testID: "modal-wrapper" }, children)
    },
  }
})

// Mock expo-file-system/legacy
jest.mock("expo-file-system/legacy", () => ({
  documentDirectory: "/mock/document/directory/",
  cacheDirectory: "/mock/cache/directory/",
  readDirectoryAsync: jest.fn().mockResolvedValue([]),
  readAsStringAsync: jest.fn().mockResolvedValue(""),
  writeAsStringAsync: jest.fn().mockResolvedValue(undefined),
  deleteAsync: jest.fn().mockResolvedValue(undefined),
  getInfoAsync: jest.fn().mockResolvedValue({ exists: false }),
  EncodingType: {
    Base64: "base64",
    UTF8: "utf8",
  },
}))

// Mock @/lib index module to provide deriveSecretFromMasterKey and other utilities
// Note: Use requireActual to preserve unmocked functions
jest.mock("@/lib", () => {
  const actual = jest.requireActual("@/lib")
  // A master key is known, as it is once the app has loaded: camera-read IDs' storage keys need it
  actual.setCameraReadIdKey("c".repeat(128))
  return {
    ...actual,
    deriveSecretFromMasterKey: jest.fn().mockResolvedValue("0x" + "a".repeat(64)),
    getRandomBytesHex: jest.fn().mockReturnValue("0x" + "b".repeat(64)),
    sendAnonymousMetadata: jest.fn().mockResolvedValue(undefined),
    checkRAMAndWarnUser: jest.fn(),
    isMeetingMinVersion: jest.fn().mockReturnValue(true),
    needsLowMemoryProver: jest.fn().mockReturnValue(false),
    getPassportUniqueId: jest.fn().mockImplementation((passport: any) => {
      // Handle mock passports that don't have full sod structure
      if (!passport?.sod?.signedAttributes) {
        return "mock-passport-unique-id"
      }
      const { sha256 } = require("@noble/hashes/sha256")
      const { bytesToHex } = require("@noble/hashes/utils")
      const sod = passport.sod
      const dataToHash = JSON.stringify({
        signedAttributes: sod.signedAttributes,
        dataGroups: passport.dataGroups,
      })
      return bytesToHex(sha256(dataToHash))
    }),
  }
})

// Mock constants that use Binary.from at module load time
jest.mock("@/lib/constants", () => {
  return {
    CIRCUIT_VERSION: "0.16.0",
    CLOUD_PROVER_URL: "https://cloud-prover.zkpassport.id",
    API_URL: "https://api.zkpassport.id/api",
    DASHBOARD_API_URL: "https://dashboard-api.zkpassport.id",
    RPC_URL: "https://eth-mainnet.g.alchemy.com/v2/test",
    NFC_MAX_ATTEMPTS: 3,
    BRIDGE_REQUEST_STORAGE_MAX_REQUESTS: 5,
    OUTER_CONTAINER_TOP_PADDING: 0,
    MASTER_KEY_DERIVATION_IDS: {
      id_data_encryption_key: "test_id_data_encryption_key",
      commitment_salt: "test_commitment_salt",
      oprf_secret: "test_oprf_secret",
    },
    COUNTRIES_ALPHA_2_TO_NAME: { en: {}, fr: {} },
    ID_CARD_CODES: ["I<", "I", "C<", "C", "A<", "A"],
    RESIDENCE_PERMIT_CODES: ["IR", "AR", "CR"],
  }
})

// Mock react-native Keyboard specifically
jest.mock("react-native/Libraries/Components/Keyboard/Keyboard", () => ({
  __esModule: true,
  default: {
    dismiss: jest.fn(),
    addListener: jest.fn(() => ({
      remove: jest.fn(),
    })),
    removeListener: jest.fn(),
    removeAllListeners: jest.fn(),
  },
}))

jest.mock("@expo/vector-icons/Ionicons", () => "Icon")

// VisionCamera's native module is missing under Jest; tests that drive the camera mock it themselves
jest.mock("react-native-vision-camera", () => ({
  Camera: () => null,
  useCameraDevice: () => undefined,
  useCameraFormat: () => undefined,
  useCodeScanner: (scanner: unknown) => scanner,
}))

jest.mock("expo-screen-capture", () => ({
  __esModule: true,
  default: {
    isScreenCaptureEnabled: jest.fn().mockResolvedValue(true),
    setScreenCaptureEnabled: jest.fn().mockResolvedValue(true),
    allowScreenCaptureAsync: jest.fn().mockResolvedValue(true),
    preventScreenCaptureAsync: jest.fn().mockResolvedValue(true),
    getPermissionsAsync: jest.fn().mockResolvedValue({ status: "granted" }),
    isAvailableAsync: jest.fn().mockResolvedValue(true),
  },
}))

jest.mock("expo-device", () => ({
  brand: "Apple",
  modelName: "iPhone 13",
  modelId: "iPhone14,5",
  osName: "iOS",
  osVersion: "15.0",
}))

jest.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en" }],
}))

// Mock i18next
jest.mock("i18next", () => ({
  use: jest.fn().mockReturnThis(),
  init: jest.fn().mockReturnThis(),
  t: (key: string) => key,
}))

// Mock InteractionManager to prevent animation warnings
jest.mock("react-native/Libraries/Interaction/InteractionManager", () => ({
  runAfterInteractions: (callback: any) => callback(),
  createInteractionHandle: jest.fn(),
  clearInteractionHandle: jest.fn(),
  setDeadline: jest.fn(),
}))

// Mock lucide-react-native
jest.mock("lucide-react-native", () => ({
  InfoIcon: "InfoIcon",
  ChevronLeft: "ChevronLeft",
  ChevronRight: "ChevronRight",
  ChevronDown: "ChevronDown",
  ChevronUp: "ChevronUp",
  Check: "Check",
  X: "X",
  ScanFace: "ScanFace",
  Undo2: "Undo2",
  Lock: "Lock",
  ArrowRight: "ArrowRight",
}))

// Mock @react-native-masked-view/masked-view
jest.mock("@react-native-masked-view/masked-view", () => ({
  __esModule: true,
  default: ({ children }: any) => children,
}))

// Mock BackHandler
jest.doMock("react-native/Libraries/Utilities/BackHandler", () => {
  return {
    __esModule: true,
    default: {
      addEventListener: jest.fn(() => ({
        remove: jest.fn(),
      })),
      removeEventListener: jest.fn(),
      exitApp: jest.fn(),
    },
    addEventListener: jest.fn(() => ({
      remove: jest.fn(),
    })),
    removeEventListener: jest.fn(),
    exitApp: jest.fn(),
  }
})

// Mock expo-router
jest.mock("expo-router", () => ({
  router: {
    push: jest.fn(),
    replace: jest.fn(),
    setParams: jest.fn(),
  },
  useLocalSearchParams: jest.fn(() => ({})),
  useGlobalSearchParams: jest.fn(() => ({})),
  useSegments: jest.fn(() => []),
  useFocusEffect: jest.fn(),
  useRouter: jest.fn(() => ({
    push: jest.fn(),
    replace: jest.fn(),
    setParams: jest.fn(),
  })),
}))

// Mock react-native-exception-handler
jest.mock("react-native-exception-handler", () => ({
  setJSExceptionHandler: jest.fn(),
  setNativeExceptionHandler: jest.fn(),
}))

jest.mock("react-native-linear-gradient", () => "LinearGradient")

// Mock expo-linear-gradient
jest.mock("expo-linear-gradient", () => ({
  LinearGradient: "LinearGradient",
}))

// Mock expo-blur
jest.mock("expo-blur", () => ({
  BlurView: ({ children }: any) => children,
}))

// Mock FaceMatch native module
jest.mock("./modules/facematch/src/FaceMatchModule", () => ({
  __esModule: true,
  default: {
    analyzeFace: jest.fn().mockResolvedValue("mock-facematch-result"),
  },
}))

// Mock Dg2Crop native module
jest.mock("./modules/dg2-crop/src/Dg2CropModule", () => ({
  __esModule: true,
  default: {
    trimWhiteBorderBase64: jest
      .fn()
      .mockResolvedValue(JSON.stringify({ result: "mock-trimmed-base64" })),
    removeBackgroundBase64: jest
      .fn()
      .mockResolvedValue(JSON.stringify({ result: "mock-processed-base64" })),
  },
}))

// Mock react-native-worklets
jest.mock("react-native-worklets", () => ({
  __esModule: true,
  default: {},
}))

// Mock react-native-reanimated
jest.mock("react-native-reanimated", () => {
  const { View, Text, Image, ScrollView } = require("react-native")

  const Reanimated = {
    default: {
      View,
      Text,
      Image,
      ScrollView,
      createAnimatedComponent: (component: any) => component,
      call: () => {},
    },
    View,
    Text,
    Image,
    ScrollView,
    Easing: {
      linear: (x: number) => x,
      ease: (x: number) => x,
      quad: (x: number) => x,
      cubic: (x: number) => x,
    },
    Extrapolation: {
      CLAMP: "clamp",
      EXTEND: "extend",
      IDENTITY: "identity",
    },
    createAnimatedComponent: (component: any) => component,
    useSharedValue: (value: any) => ({ value }),
    useAnimatedStyle: (cb: () => any) => cb(),
    useAnimatedScrollHandler: () => ({}),
    useAnimatedGestureHandler: () => ({}),
    useAnimatedRef: () => ({ current: null }),
    useAnimatedReaction: () => {},
    useDerivedValue: (value: any) => ({ value }),
    useAnimatedProps: (cb: () => any) => cb(),
    interpolate: (value: number) => value,
    withTiming: (value: any) => value,
    withSpring: (value: any) => value,
    withDecay: (value: any) => value,
    withDelay: (_delay: number, value: any) => value,
    withRepeat: (value: any) => value,
    withSequence: (...values: any[]) => values[0],
    cancelAnimation: () => {},
    measure: () => ({}),
    runOnJS: (fn: Function) => fn,
    runOnUI: (fn: Function) => fn,
  }

  return Reanimated
})

// The Regula SDK is a native module; the camera-only passport path is exercised through this stub
jest.mock("@regulaforensics/document-reader", () => ({
  DocumentReader: {
    instance: {
      _availableScenarios: [] as { name: string }[],
      get availableScenarios() {
        return this._availableScenarios
      },
      isReady: jest.fn().mockResolvedValue(false),
      initialize: jest.fn().mockResolvedValue([true, null]),
      prepareDatabase: jest.fn().mockResolvedValue([true, null]),
      startScanner: jest.fn(),
      stopScanner: jest.fn(),
      startNewPage: jest.fn(),
      startNewSession: jest.fn(),
      deinitializeReader: jest.fn(),
      processParams: {
        authenticityParams: { livenessParams: {} },
        imageQA: {},
        toJson: () => ({}),
      },
      functionality: { toJson: () => ({}), _set: jest.fn() },
      customization: { images: {} },
      version: { database: { databaseID: "FullAuthLight", version: "323286" } },
      removeDatabase: jest.fn().mockResolvedValue(true),
    },
  },
  CheckResult: { ERROR: 0, OK: 1, WAS_NOT_DONE: 2 },
  CheckDiagnose: {
    FINISHED_BY_TIMEOUT: 186,
    DOC_LIVENESS_DOCUMENT_NOT_LIVE: 238,
    DOC_LIVENESS_VIRTUAL_CAMERA_DETECTED: 242,
  },
  ImageQualityCheckType: {
    IMAGE_GLARES: 0,
    IMAGE_FOCUS: 1,
    IMAGE_RESOLUTION: 2,
    PERSPECTIVE: 4,
    BOUNDS: 5,
    OCCLUSION: 10,
  },
  FrameShapeType: { LINE: 0, CORNER: 1 },
  ViewContentMode: { SCALE_ASPECT_FIT: 1, SCALE_ASPECT_FILL: 2 },
  OcclusionCheckParams: jest
    .fn()
    .mockImplementation((options: { maxOcclusionPart: number }) => ({ ...options })),
  DocReaderFrame: { SCENARIO_DEFAULT: "id1", MAX: "max", NONE: "none", DOCUMENT: "document" },
  SecurityFeatureType: {
    HOLO_SIMPLE: 5,
    HOLO_VERIFY_STATIC: 6,
    HOLO_VERIFY_MULTI_STATIC: 7,
    HOLO_VERIFY_DINAMIC: 8,
    LIVENESS_ELECTRONIC_DEVICE: 40,
    LIVENESS_OVI: 41,
    LIVENESS_MLI: 44,
    LIVENESS_BLACK_AND_WHITE_COPY_CHECK: 53,
    LIVENESS_DYNAPRINT: 54,
    LIVENESS_GEOMETRY_CHECK: 55,
  },
  InitConfig: jest.fn().mockImplementation((license: string) => ({ license, licenseUpdate: true })),
  ScannerConfig: { withScenario: jest.fn((scenario: string) => ({ scenario })) },
  Scenario: {
    FULL_AUTH: "FullAuth",
    FULL_PROCESS: "FullProcess",
    LOCATE_VISUAL_AND_MRZ_OR_OCR: "LocateVisual_And_MrzOrOcr",
    MRZ_OR_OCR: "MrzOrOcr",
    OCR: "Ocr",
    MRZ: "Mrz",
  },
  DocReaderAction: {
    COMPLETE: 0,
    PROCESS: 1,
    MORE_PAGES_AVAILABLE: 2,
    CANCEL: 3,
    PROCESS_WHITE_FLASHLIGHT: 5,
    ERROR: 4,
    TIMEOUT: 6,
    stopped: (action: number) => [0, 3, 4, 6].includes(action),
  },
  FieldType: {
    ISSUING_STATE_CODE: 1,
    DOCUMENT_NUMBER: 2,
    PERSONAL_NUMBER: 7,
    IDENTITY_CARD_NUMBER: 142,
    DATE_OF_EXPIRY: 3,
    DATE_OF_BIRTH: 5,
    SURNAME: 8,
    GIVEN_NAMES: 9,
    SEX: 12,
    SURNAME_AND_GIVEN_NAMES: 25,
    NATIONALITY_CODE: 26,
    MRZ_STRINGS: 51,
  },
  GraphicFieldType: { PORTRAIT: 201, DOCUMENT_IMAGE: 207 },
  ResultType: { RAW_IMAGE: 1, MRZ_OCR_EXTENDED: 3, VISUAL_OCR_EXTENDED: 17 },
  Authenticity: { IMAGE_PATTERN: 4 },
  BarcodeType: { PDF417: 5 },
  BarcodeStatus: { NO_ERR: 0 },
  LCID: { LATIN: 0 },
}))
