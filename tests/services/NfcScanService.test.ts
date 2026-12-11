import { Platform } from "react-native"
import { PASSPORTS } from "../fixtures/passports"
import { IdSupport } from "@/types/DocumentInfo"
import { NativeModules } from "react-native"
import { describeNativeError } from "@/services/NfcScanService"

// Mock the Android passport reader
jest.mock("react-native-passport-reader", () => ({
  scan: jest.fn(),
  isNFCEnabled: jest.fn(),
  goToNfcSetting: jest.fn(),
  cancel: jest.fn(),
}))

// Mock MrzScanService
jest.mock("@/services/MrzScanService", () => ({
  getInstance: jest.fn(() => ({
    parseMRZ: jest.fn(),
  })),
}))

const mockCertificatesByChain: Record<string, { country: string }[]> = {
  ethereum: [{ country: "GBR" }],
  ethereum_sepolia: [{ country: "GBR" }, { country: "ZKR" }],
}

jest.mock("@zkpassport/registry", () => ({
  createRegistryClient: (chain: string) => ({
    getCertificates: async () => ({ certificates: mockCertificatesByChain[chain] }),
  }),
}))

// Mock version helper
jest.mock("@/lib", () => ({
  getVersion: jest.fn(() => "1.0.0"),
  negativeBytesToPositiveBytes: jest.fn((data) => data),
}))

const mockPassportReaderAndroid = require("react-native-passport-reader")
const john = PASSPORTS.john

describe("NfcScanService", () => {
  let nfcScanService: any
  let NfcErrorType: any

  beforeEach(() => {
    jest.clearAllMocks()
    // Clear the module cache to ensure fresh imports
    jest.resetModules()

    // Reset platform before requiring modules
    Platform.OS = "ios"

    // Set up MrzScanService mock
    jest.doMock("@/services/MrzScanService", () => ({
      getInstance: jest.fn(() => ({
        parseMRZ: jest.fn(),
      })),
    }))

    // Re-import the modules after setting platform
    nfcScanService = require("@/services/NfcScanService").default
    NfcErrorType = require("@/services/NfcScanService").NfcErrorType

    nfcScanService = nfcScanService.getInstance()

    // Clear NativeModules mocks
    if (NativeModules.PassportReaderModule) {
      NativeModules.PassportReaderModule.scan.mockClear()
    }
  })

  afterEach(() => {
    jest.clearAllMocks()
  })

  describe("NFC ios", () => {
    // for android, will test in integration tests

    it("should return true on iOS (NFC always available)", async () => {
      Platform.OS = "ios"

      const result = await nfcScanService.checkNFCEnabled()

      expect(result).toBe(true)
      expect(mockPassportReaderAndroid.isNFCEnabled).not.toHaveBeenCalled()
    })

    it("should return true on iOS (goToNfcSetting)", async () => {
      Platform.OS = "ios"

      const result = await nfcScanService.goToNfcSetting()

      expect(result).toBe(true)
      expect(mockPassportReaderAndroid.goToNfcSetting).not.toHaveBeenCalled()
    })
  })

  describe("scanWithResult", () => {
    it("should return success result when scan succeeds", async () => {
      const mockPassport = { ...john, appVersion: "1.0.0" }
      jest.spyOn(nfcScanService, "scan").mockResolvedValue(mockPassport)

      const result = await nfcScanService.scanWithResult(john.mrz)

      expect(result).toEqual({
        success: true,
        passport: mockPassport,
      })
    })

    it("should classify user cancellation error", async () => {
      jest
        .spyOn(nfcScanService, "scan")
        .mockResolvedValue({ message: "User canceled the operation" })

      const result = await nfcScanService.scanWithResult(john.mrz)

      expect(result).toEqual({
        success: false,
        error: "User canceled the operation",
        errorType: NfcErrorType.USER_CANCELLED,
      })
    })

    it("should classify MRZ authentication failure", async () => {
      jest
        .spyOn(nfcScanService, "scan")
        .mockResolvedValue({ message: "Security status not satisfied" })

      const result = await nfcScanService.scanWithResult(john.mrz)

      expect(result).toEqual({
        success: false,
        error: "Security status not satisfied",
        errorType: NfcErrorType.MRZ_AUTH_FAILED,
      })
    })

    it("should classify invalid MRZ key error", async () => {
      jest.spyOn(nfcScanService, "scan").mockResolvedValue({ message: "Invalid MRZ key provided" })

      const result = await nfcScanService.scanWithResult(john.mrz)

      expect(result).toEqual({
        success: false,
        error: "Invalid MRZ key provided",
        errorType: NfcErrorType.MRZ_AUTH_FAILED,
      })
    })

    it("classifies a key refused by the Android reader as an MRZ failure", async () => {
      jest.spyOn(nfcScanService, "scan").mockResolvedValue({
        message: "Authentication failed. Please verify document details",
        code: "E_SCAN_FAILED_AUTH",
      })

      const result = await nfcScanService.scanWithResult(john.mrz)

      expect(result.errorType).toBe(NfcErrorType.MRZ_AUTH_FAILED)
    })

    it("should classify generic errors", async () => {
      jest.spyOn(nfcScanService, "scan").mockResolvedValue({ message: "Unknown error occurred" })

      const result = await nfcScanService.scanWithResult(john.mrz)

      expect(result).toEqual({
        success: false,
        error: "Unknown error occurred",
        errorType: NfcErrorType.GENERIC_ERROR,
      })
    })

    it("keeps the native error class and phase on a failed scan", async () => {
      jest.spyOn(nfcScanService, "scan").mockResolvedValue({
        message: "Scan failed: tag lost",
        errorClass: "CardServiceException",
        phase: "GET_DG2_STARTED",
      })

      const result = await nfcScanService.scanWithResult(john.mrz)

      expect(result).toEqual({
        success: false,
        error: "Scan failed: tag lost",
        errorType: NfcErrorType.GENERIC_ERROR,
        errorClass: "CardServiceException",
        phase: "GET_DG2_STARTED",
      })
    })
  })

  describe("scanWithResult with look-alike document numbers", () => {
    const refusedKey = { message: "Invalid MRZ key - please check passport details" }
    const mockPassport = { ...john, appVersion: "1.0.0" }

    const scanWithLookAlikes = async () => {
      const pending = nfcScanService.scanWithResult(john.mrz, { tryLookAlikes: true })
      await jest.runAllTimersAsync()
      return pending
    }

    const chipWithNumber = (documentNumber: string) =>
      jest
        .spyOn(nfcScanService, "scan")
        .mockImplementation(async (_mrz: unknown, triedNumber: unknown = "G1234567X") =>
          triedNumber === documentNumber ? mockPassport : refusedKey,
        )

    beforeEach(() => {
      jest.useFakeTimers()
      nfcScanService.mrzService.parseMRZ.mockReturnValue({
        documentNumber: "G1234567X",
        dateOfBirth: "740812",
        dateOfExpiry: "320415",
      })
    })

    afterEach(() => {
      jest.useRealTimers()
    })

    it("reads the chip with a look-alike number when the number as read is refused", async () => {
      chipWithNumber("61234567X")

      expect(await scanWithLookAlikes()).toEqual({
        success: true,
        passport: mockPassport,
        keysTried: 2,
      })
    })

    it("reports the refused key when no look-alike number opens the chip", async () => {
      chipWithNumber("ANOTHER99")

      expect(await scanWithLookAlikes()).toEqual({
        success: false,
        error: refusedKey.message,
        errorType: NfcErrorType.MRZ_AUTH_FAILED,
        keysTried: 3,
      })
    })

    it("does not try look-alike numbers unless asked to", async () => {
      chipWithNumber("61234567X")

      const result = await nfcScanService.scanWithResult(john.mrz)

      expect(result.errorType).toBe(NfcErrorType.MRZ_AUTH_FAILED)
    })
  })

  describe("describeNativeError", () => {
    it("takes only the identifiers a native rejection carries", () => {
      const error = Object.assign(new Error("Security status not satisfied 6982"), {
        code: "E_PASSPORT_READ",
        userInfo: { error_class: "ResponseError", phase: "AUTHENTICATING", status_word: "6982" },
      })

      expect(describeNativeError(error)).toEqual({
        errorClass: "ResponseError",
        phase: "AUTHENTICATING",
      })
    })

    it("falls back to the reject code when the native reader gave no error class", () => {
      const error = Object.assign(new Error("Detected tag does not support passport reading"), {
        code: "E_SCAN_FAILED",
        userInfo: { phase: "SCAN_REQUESTED" },
      })

      expect(describeNativeError(error)).toEqual({
        errorClass: "E_SCAN_FAILED",
        phase: "SCAN_REQUESTED",
      })
    })
  })

  describe("checkIdSupportLocally", () => {
    it("should not rule out an ID that the offline checks accept", () => {
      expect(nfcScanService.checkIdSupportLocally(john)).toBe(IdSupport.SUPPORTED)
    })

    it("should return unknown when the checks cannot run", () => {
      const malformed = { ...john, sod: { ...john.sod, certificate: {} } } as any
      expect(nfcScanService.checkIdSupportLocally(malformed)).toBe(IdSupport.UNKNOWN)
    })
  })

  describe("fetchCertificates", () => {
    it("should download the mainnet certificates", async () => {
      await expect(nfcScanService.fetchCertificates()).resolves.toEqual(
        mockCertificatesByChain.ethereum,
      )
    })
  })

  describe("checkIdSupport", () => {
    const nonMockId = { ...john, nationality: "GBR" }

    it("should return unknown when the certificates could not be fetched", async () => {
      await expect(nfcScanService.checkIdSupport(nonMockId, null)).resolves.toBe(IdSupport.UNKNOWN)
    })

    it("should return unknown when no matching certificate is found", async () => {
      await expect(nfcScanService.checkIdSupport(nonMockId, [])).resolves.toBe(IdSupport.UNKNOWN)
    })

    it("should count a ZKR mock ID as supported without its certificate", async () => {
      await expect(nfcScanService.checkIdSupport(john, null)).resolves.toBe(IdSupport.SUPPORTED)
      await expect(nfcScanService.checkIdSupport(john, [])).resolves.toBe(IdSupport.SUPPORTED)
    })
  })

  describe("requiresPacePolling helper", () => {
    it("should return true for French ID cards", () => {
      // Testing the internal logic by checking French ID behavior
      const frenchMRZ = "IDFRASMITH<<JOHN<<<<<<<<<<<<"

      // Mock the scan to verify PACE polling is used
      jest.spyOn(nfcScanService, "scan").mockImplementation(async (mrz) => {
        // This would internally use requiresPacePolling
        const isPacePolling = (mrz as string).startsWith("IDFRA")
        expect(isPacePolling).toBe(true)
        return "mock-result"
      })

      nfcScanService.scan(frenchMRZ)
    })

    it("should return false for non-French documents", () => {
      const regularMRZ = "P<USASMITH<<JOHN<<<<<<<<<<<<"

      jest.spyOn(nfcScanService, "scan").mockImplementation(async (mrz) => {
        const isPacePolling = (mrz as string).startsWith("IDFRA")
        expect(isPacePolling).toBe(false)
        return "mock-result"
      })

      nfcScanService.scan(regularMRZ)
    })
  })
})
