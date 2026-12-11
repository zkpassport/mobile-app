import { Platform } from "react-native"
import { DocumentReader, DocReaderAction, ScannerConfig } from "@regulaforensics/document-reader"
import * as FileSystem from "expo-file-system/legacy"
import { ensureRemoteFile } from "@/lib/remoteFile"
import RegulaScanService, { markedAreas, SCAN_TIMEOUT_MS } from "@/services/RegulaScanService"

jest.mock("@/lib/remoteFile", () => ({
  ensureRemoteFile: jest.fn(async (file: { fileName: string }) => `/mock/cache/${file.fileName}`),
  remoteFilePath: jest.fn((file: { fileName: string }) => `/mock/cache/${file.fileName}`),
}))

jest.mock("expo-asset", () => ({
  Asset: {
    fromModule: jest.fn(() => ({
      downloadAsync: jest.fn().mockResolvedValue(undefined),
      localUri: "file:///bundle/regula.license",
    })),
  },
}))

const reader = DocumentReader.instance as jest.Mocked<typeof DocumentReader.instance>

const line = (title: string, hint = "") => ({ title, hint })
const GUIDE = {
  sides: [
    { step: "1 · FRONT", find: line("Show the front") },
    { step: "2 · BACK", find: line("Now the back") },
  ],
  tilt: (seconds: number) => line("Tilt", `${seconds}s`),
  tiltSlower: (seconds: number) => line("Slower", `${seconds}s`),
  finishing: line("Checking"),
  sdkMessages: { strOcclusionOnDocument: "Fingers on the edge" },
}

/** The texts of the labels the camera screen shows now */
const layerTexts = () =>
  ((reader.customization as any).uiCustomizationLayer?.objects ?? []).map(
    (object: { label?: { text: string } }) => object.label?.text ?? "icon",
  )
const mockEnsureRemoteFile = ensureRemoteFile as jest.MockedFunction<typeof ensureRemoteFile>

const MANIFEST = {
  versions: [
    {
      id: "FullAuthLight",
      url: "https://r/5.1/db.dat",
      compatibleCoreVersion: "5.1",
      version: "142771",
      size: 10,
    },
    {
      id: "FullAuthLight",
      url: "https://r/6.1/323229/db.dat",
      compatibleCoreVersion: "6.1",
      version: "323229",
      size: 20,
    },
    {
      id: "FullAuthLight",
      url: "https://r/6.1/323286/db.dat",
      compatibleCoreVersion: "6.1",
      version: "323286",
      size: 80,
    },
  ],
}

const mockManifest = (ok = true) =>
  jest.spyOn(global, "fetch").mockResolvedValue({
    ok,
    status: ok ? 200 : 503,
    json: async () => MANIFEST,
  } as unknown as Response)

const OK = 1
const ERROR = 0
const NOT_DONE = 2

const passingOptical = () => ({
  overallStatus: OK,
  docType: OK,
  mrz: OK,
  text: OK,
  imageQA: OK,
  expiry: OK,
  security: NOT_DONE,
})

// Security feature types (SecurityFeatureType in the SDK)
const ELECTRONIC_DEVICE = 40
const BLACK_AND_WHITE_COPY = 53
const HOLOGRAM = 8
const OVI = 41
const GEOMETRY = 55

const element = (elementType: number, status: number) => ({
  elementType,
  status,
  elementTypeName: String(elementType),
  elementDiagnoseName: "",
})
const physicalPage = () => [
  {
    typeName: "Liveness",
    pageIndex: 0,
    status: OK,
    elements: [element(ELECTRONIC_DEVICE, OK), element(BLACK_AND_WHITE_COPY, OK)],
  },
]

/** A field whose printed value was misread while its MRZ value is valid */
const misread = (fieldType: number, mrzValue: string, printed: string, probability = 0) => ({
  fieldType,
  validityStatus: ERROR,
  comparisonStatus: NOT_DONE,
  values: [
    { sourceType: 3, value: mrzValue, probability: 100 },
    { sourceType: 17, value: printed, probability },
  ],
  validityList: [
    { sourceType: 3, status: OK },
    { sourceType: 17, status: ERROR },
  ],
})

const fakeResults = (
  fields: Record<number, string | null>,
  portrait: string | null = null,
  optical: Record<string, number> = passingOptical(),
  textFields: {
    fieldType: number
    status?: number
    validityStatus?: number
    comparisonStatus?: number
    values?: { sourceType: number; value: string; probability?: number }[]
    validityList?: { sourceType: number; status: number }[]
  }[] = [],
  checks: any[] = physicalPage(),
  imageQuality: { type: number; result: number }[] = [],
) => ({
  textFieldValueByType: jest.fn(async (field: number) => fields[field] ?? null),
  graphicFieldImageByType: jest.fn(async () => portrait),
  graphicFieldImageByTypeSourcePageIndex: jest.fn(async () => portrait),
  // The portrait the face is matched against, read from the first page
  graphicResult: { fields: [{ fieldType: 201, pageIndex: 0 }] },
  status: { detailsOptical: optical },
  textResult: {
    fields: [
      // The printed name, date of birth and number agree with the MRZ unless a test says otherwise
      ...[8, 5, 2]
        .filter((fieldType) => !textFields.some((f) => f.fieldType === fieldType))
        .map((fieldType) => ({ fieldType })),
      ...textFields,
    ].map((f) => ({ status: OK, validityStatus: OK, comparisonStatus: OK, ...f })),
  },
  authenticityResult: { checks },
  imageQuality: [{ pageIndex: 0, result: OK, imageQualityList: imageQuality }],
  rawResult: "{}",
})

// Image quality check types (ImageQualityCheckType in the SDK)
const GLARES = 0
const RESOLUTION = 2
const OCCLUSION = 10

const PASSPORT_FIELDS = {
  8: "DOE",
  9: "JANE",
  2: "X1234567",
  26: "FRA",
  1: "FRA",
  5: "01/02/1990",
  3: "01/02/2030",
  12: "F",
  51: `${"P<FRADOE<<JANE".padEnd(44, "<")}\n${"X1234567<8FRA9001023F3002010".padEnd(44, "<")}`,
}

// A card: the portrait and printed details on the front (page 0), the TD1 MRZ on the back
const CARD_FIELDS = {
  ...PASSPORT_FIELDS,
  51:
    "I<UTOD231458907<<<<<<<<<<<<<<<\n" +
    "7408122F3204159UTO<<<<<<<<<<<6\n" +
    "ERIKSSON<<ANNA<MARIA<<<<<<<<<<",
}
// The SDK compared the back's MRZ with the printed front: date of birth and surname
const SIDES_COMPARED = [
  { fieldType: 5, comparisonStatus: OK },
  { fieldType: 8, comparisonStatus: OK },
]
const cardResults = ({
  comparisons = SIDES_COMPARED,
  checks = [
    ...physicalPage(),
    { typeName: "Liveness", pageIndex: 1, status: OK, elements: [element(OVI, OK)] },
  ],
  pageQuality = [OK, OK],
}: { comparisons?: any[]; checks?: any[]; pageQuality?: number[] } = {}) => ({
  ...fakeResults(
    CARD_FIELDS,
    "cG9ydHJhaXQ=",
    { ...passingOptical(), security: OK },
    comparisons,
    checks,
  ),
  graphicResult: { fields: [{ fieldType: 201, pageIndex: 0 }] },
  imageQuality: pageQuality.map((result, pageIndex) => ({
    pageIndex,
    result,
    imageQualityList: [],
  })),
})

const LICENSE_BARCODE =
  "@\n\x1e\rANSI 636014080102DL00410288ZC03290024DLDAQD1234567\nDCSDOE\nDACJANE\nDADMARIE\nDBB01151990\nDBA01152099\nDBC2\nDAJCA\nDCGUSA\r\nZCZCAA\r"

// A licence: the portrait and printed details on the front, the AAMVA barcode on the back
const licenseResults = (
  barcode: string | null = LICENSE_BARCODE,
  comparisons = SIDES_COMPARED,
) => ({
  ...cardResults({ comparisons }),
  textFieldValueByType: jest.fn(async (field: number) =>
    field === 51 ? null : ((PASSPORT_FIELDS as Record<number, string>)[field] ?? null),
  ),
  barcodeResult: {
    fields: barcode
      ? [{ barcodeType: 5, status: 0, pageIndex: 1, data: Buffer.from(barcode).toString("base64") }]
      : [],
  },
})

// A national ID without an MRZ: everything on its printed sides, the name in Latin too
const PRINTED_ID_FIELDS: Record<number, string | null> = {
  1: "CHN",
  2: "11010519491231002X",
  5: "31.12.1949",
  3: "长期",
  8: "王",
  9: "小明",
  12: "M",
  51: null,
}
const PRINTED_ID_LATIN: Record<number, string> = { 8: "WANG", 9: "XIAOMING" }
const PRINTED_ID_TEMPLATE = 1234
/** The number, date of birth and name as read off a side, surely */
const printedOn = (pageIndex: number, probability = 100) =>
  [
    [2, "11010519491231002X"],
    [5, "31.12.1949"],
    [8, "王"],
  ].map(([fieldType, value]) => ({
    fieldType: fieldType as number,
    values: [{ sourceType: 17, value: value as string, probability, pageIndex }],
  }))
const printedIdResults = (
  fields: Record<number, string | null> = PRINTED_ID_FIELDS,
  { template = PRINTED_ID_TEMPLATE, page = 0, probability = 100 } = {},
) => ({
  ...cardResults({ comparisons: printedOn(page, probability) }),
  status: { detailsOptical: { ...passingOptical(), mrz: NOT_DONE, security: OK } },
  documentType: [{ id: template }],
  textFieldValueByType: jest.fn(async (field: number) => fields[field] ?? null),
  textFieldValueByTypeLcid: jest.fn(async (field: number) => PRINTED_ID_LATIN[field] ?? null),
})

describe("RegulaScanService", () => {
  const service = RegulaScanService.getInstance()

  beforeEach(() => {
    jest.restoreAllMocks()
    jest.clearAllMocks()
    reader.isReady.mockResolvedValue(false)
    reader.prepareDatabase.mockResolvedValue([true, null])
    reader.initialize.mockResolvedValue([true, null])
    ;(reader as any)._availableScenarios = [
      { name: "Mrz" },
      { name: "Ocr" },
      { name: "FullProcess" },
    ]
    ;(FileSystem.readAsStringAsync as jest.Mock).mockResolvedValue("bGljZW5zZQ==")
    ;(FileSystem.readDirectoryAsync as jest.Mock).mockResolvedValue([])
    mockManifest()
  })

  describe("prepare on iOS", () => {
    it("downloads the newest database for the installed Core and hands its path to the SDK", async () => {
      const progress = jest.fn()
      mockEnsureRemoteFile.mockImplementation(async (file, onProgress) => {
        onProgress?.(0.5)
        return `/mock/cache/${file.fileName}`
      })

      await service.prepare(progress)

      expect(mockEnsureRemoteFile).toHaveBeenCalledWith(
        {
          url: "https://r/6.1/323286/db.dat",
          fileName: "regula-db-fullauthlight-323286.dat",
          bytes: 80,
        },
        expect.any(Function),
      )
      expect(progress).toHaveBeenCalledWith({
        stage: "database",
        progress: 50,
        downloadedBytes: 40,
        totalBytes: 80,
      })
      expect(progress).toHaveBeenCalledWith({ stage: "initializing" })
      expect(reader.prepareDatabase).not.toHaveBeenCalled()
      expect(reader.initialize).toHaveBeenCalledWith(
        expect.objectContaining({
          license: "bGljZW5zZQ==",
          licenseUpdate: false,
          databasePath: "/mock/cache/regula-db-fullauthlight-323286.dat",
        }),
      )
    })

    it("drops database builds that are no longer the newest, and builds of another database", async () => {
      ;(FileSystem.readDirectoryAsync as jest.Mock).mockResolvedValue([
        "regula-db-fullauthlight-323229.dat",
        "regula-db-fullauthlight-323286.dat",
        "regula-db-fullauthlight-323286.dat.part",
        // The "Full" database an earlier build downloaded, which has no authenticity checks
        "regula-db-323286.dat",
        "other.bin",
      ])

      await service.prepare()

      expect(FileSystem.deleteAsync).toHaveBeenCalledTimes(2)
      expect(FileSystem.deleteAsync).toHaveBeenCalledWith(
        "/mock/cache/directory/regula-db-fullauthlight-323229.dat",
        { idempotent: true },
      )
      expect(FileSystem.deleteAsync).toHaveBeenCalledWith(
        "/mock/cache/directory/regula-db-323286.dat",
        { idempotent: true },
      )
    })

    it("uses the newest database already on disk when the manifest can't be fetched", async () => {
      mockManifest(false)
      ;(FileSystem.readDirectoryAsync as jest.Mock).mockResolvedValue([
        "regula-db-fullauthlight-323229.dat",
        "regula-db-fullauthlight-323286.dat",
      ])

      await service.prepare()

      expect(mockEnsureRemoteFile).not.toHaveBeenCalled()
      expect(reader.initialize).toHaveBeenCalledWith(
        expect.objectContaining({ databasePath: "/mock/cache/regula-db-fullauthlight-323286.dat" }),
      )
    })

    it("fails when offline with no database on disk", async () => {
      mockManifest(false)

      await expect(service.prepare()).rejects.toThrow("HTTP 503")
      expect(reader.initialize).not.toHaveBeenCalled()
    })
  })

  describe("prepare on Android", () => {
    beforeEach(() => {
      jest.replaceProperty(Platform, "OS", "android")
    })

    it("lets the SDK download the database, then initialises with the bundled licence", async () => {
      const progress = jest.fn()
      reader.prepareDatabase.mockImplementation(async (_id, onProgress) => {
        onProgress?.({ downloadedBytes: 40, totalBytes: 80, progress: 50 })
        return [true, null]
      })

      await service.prepare(progress)

      expect(reader.prepareDatabase).toHaveBeenCalledWith("FullAuthLight", expect.any(Function))
      expect(mockEnsureRemoteFile).not.toHaveBeenCalled()
      expect(progress).toHaveBeenCalledWith({
        stage: "database",
        progress: 50,
        downloadedBytes: 40,
        totalBytes: 80,
      })
      expect(progress).toHaveBeenCalledWith({ stage: "initializing" })
      expect(reader.initialize).toHaveBeenCalledWith(
        expect.objectContaining({ license: "bGljZW5zZQ==", licenseUpdate: false }),
      )
      // The database must be on disk before the reader loads
      expect(reader.prepareDatabase.mock.invocationCallOrder[0]).toBeLessThan(
        reader.initialize.mock.invocationCallOrder[0],
      )
    })

    it("reports a database failure with the SDK's error", async () => {
      reader.prepareDatabase.mockResolvedValue([false, { code: 5, message: "offline" } as any])

      await expect(service.prepare()).rejects.toThrow("offline (code 5)")
      expect(reader.initialize).not.toHaveBeenCalled()
    })
  })

  describe("prepare", () => {
    it("skips the work when the reader is ready and the scenario is known", async () => {
      await service.prepare()
      jest.clearAllMocks()
      reader.isReady.mockResolvedValue(true)

      await service.prepare()

      expect(mockEnsureRemoteFile).not.toHaveBeenCalled()
      expect(reader.initialize).not.toHaveBeenCalled()
      expect(reader.deinitializeReader).not.toHaveBeenCalled()
    })

    it("re-initialises a reader left over from before a JS reload, to learn its scenarios", async () => {
      ;(reader as any)._availableScenarios = []
      await expect(service.prepare()).rejects.toThrow()
      jest.clearAllMocks()
      reader.isReady.mockResolvedValue(true)
      ;(reader as any)._availableScenarios = [{ name: "FullProcess" }]

      await service.prepare()

      expect(reader.stopScanner).toHaveBeenCalledTimes(1)
      expect(reader.deinitializeReader).toHaveBeenCalledTimes(1)
      expect(reader.initialize).toHaveBeenCalledTimes(1)
      reader.startScanner.mockImplementation((_config, completion) =>
        completion(DocReaderAction.CANCEL, null, null),
      )
      await service.scanPassport()
      expect(ScannerConfig.withScenario).toHaveBeenCalledWith("FullProcess")
    })

    it("shares one run between concurrent callers", async () => {
      await Promise.all([service.prepare(), service.prepare()])

      expect(mockEnsureRemoteFile).toHaveBeenCalledTimes(1)
      expect(reader.initialize).toHaveBeenCalledTimes(1)
    })

    it("tells a caller joining a run in flight where it stands, then what follows", async () => {
      let finishDownload: (path: string) => void = () => {}
      mockEnsureRemoteFile.mockImplementationOnce(async (file, onProgress) => {
        onProgress?.(0.25)
        return new Promise((resolve) => {
          finishDownload = () => resolve(`/mock/cache/${file.fileName}`)
        })
      })
      const warmUp = service.warmUp()
      await new Promise((resolve) => setImmediate(resolve))

      const progress = jest.fn()
      const later = service.prepare(progress)
      await new Promise((resolve) => setImmediate(resolve))
      expect(progress).toHaveBeenCalledWith(
        expect.objectContaining({ stage: "database", progress: 25 }),
      )

      finishDownload("")
      await Promise.all([warmUp, later])

      expect(progress).toHaveBeenCalledWith({ stage: "initializing" })
      expect(mockEnsureRemoteFile).toHaveBeenCalledTimes(1)
      expect(reader.initialize).toHaveBeenCalledTimes(1)
    })

    it("warms up with the download when no database is on disk, and keeps a failure for the scan", async () => {
      mockEnsureRemoteFile.mockRejectedValueOnce(new Error("offline"))
      const log = jest.spyOn(console, "log").mockImplementation(() => {})

      await expect(service.warmUp()).resolves.toBeUndefined()

      expect(mockEnsureRemoteFile).toHaveBeenCalledTimes(1)
      expect(reader.initialize).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith("Regula warm-up failed:", expect.any(Error))
    })

    it("picks the best passport scenario the licence and Core allow", async () => {
      ;(reader as any)._availableScenarios = [
        { name: "Mrz" },
        { name: "FullProcess" },
        { name: "FullAuth" },
      ]
      await service.prepare()

      reader.startScanner.mockImplementation((_config, completion) =>
        completion(DocReaderAction.CANCEL, null, null),
      )
      await service.scanPassport()

      expect(ScannerConfig.withScenario).toHaveBeenCalledWith("FullAuth")
    })

    it("refuses scenarios that read less than the whole data page", async () => {
      ;(reader as any)._availableScenarios = [{ name: "Mrz" }, { name: "MrzOrOcr" }]

      await expect(service.prepare()).rejects.toThrow("no passport reading scenario")
    })

    it("drops the SDK's copy of another database and starts again with the right one", async () => {
      ;(reader as any).version = { database: { databaseID: "Full", version: "323286" } }
      reader.initialize
        .mockImplementationOnce(async () => [true, null])
        .mockImplementationOnce(async () => {
          ;(reader as any).version = {
            database: { databaseID: "FullAuthLight", version: "323286" },
          }
          return [true, null]
        })

      await service.prepare()

      expect(reader.removeDatabase).toHaveBeenCalledTimes(1)
      expect(reader.deinitializeReader).toHaveBeenCalledTimes(1)
      expect(reader.initialize).toHaveBeenCalledTimes(2)
    })

    it("drops the SDK's copy of an older build once a newer one is downloaded", async () => {
      ;(reader as any).version = { database: { databaseID: "FullAuthLight", version: "323000" } }
      reader.initialize
        .mockImplementationOnce(async () => [true, null])
        .mockImplementationOnce(async () => {
          ;(reader as any).version = {
            database: { databaseID: "FullAuthLight", version: "323286" },
          }
          return [true, null]
        })

      await service.prepare()

      expect(reader.removeDatabase).toHaveBeenCalledTimes(1)
      expect(reader.initialize).toHaveBeenCalledTimes(2)
    })

    it("fails when no passport scenario is available", async () => {
      ;(reader as any)._availableScenarios = [{ name: "Barcode" }]

      await expect(service.prepare()).rejects.toThrow("available: Barcode")
    })

    it("reports an initialisation failure", async () => {
      reader.initialize.mockResolvedValue([false, { code: 13, message: "bad licence" } as any])

      await expect(service.prepare()).rejects.toThrow("bad licence (code 13)")
    })
  })

  describe("scanPassport", () => {
    // The scanner only runs after a successful prepare, which picks the scenario; the default
    // licence here offers FullProcess but not FullAuth, so the physical checks never run
    beforeEach(() => service.prepare())

    const completeWith = (action: number, results: any, error: any = null) => {
      reader.startScanner.mockImplementation((_config, completion) => {
        completion(action, results, error)
      })
    }

    it("extracts the passport fields and the portrait on completion", async () => {
      completeWith(DocReaderAction.COMPLETE, fakeResults(PASSPORT_FIELDS, "cG9ydHJhaXQ="))

      const outcome = await service.scanPassport({ requireAuthenticity: false })

      expect(outcome).toEqual({
        status: "success",
        data: {
          surname: "DOE",
          givenNames: "JANE",
          documentNumber: "X1234567",
          nationalityCode: "FRA",
          issuingStateCode: "FRA",
          dateOfBirth: "01/02/1990",
          dateOfExpiry: "01/02/2030",
          sex: "F",
          mrz: PASSPORT_FIELDS[51],
          barcode: null,
          portrait: "cG9ydHJhaXQ=",
          chip: false,
        },
      })
    })

    it("ignores intermediate frames and waits for the SDK to stop", async () => {
      reader.startScanner.mockImplementation((_config, completion) => {
        completion(
          DocReaderAction.PROCESS,
          fakeResults({ ...PASSPORT_FIELDS, 8: "PARTIAL" }) as any,
          null,
        )
        completion(
          DocReaderAction.COMPLETE,
          fakeResults({ ...PASSPORT_FIELDS, 8: "FINAL" }) as any,
          null,
        )
      })

      const outcome = await service.scanPassport({ requireAuthenticity: false })

      expect(outcome.status).toBe("success")
      expect(outcome.status === "success" && outcome.data.surname).toBe("FINAL")
    })

    it("turns a card over on the camera screen and reads both sides into one session", async () => {
      reader.startScanner.mockImplementation((_config, completion) => {
        completion(DocReaderAction.MORE_PAGES_AVAILABLE, null, null)
        completion(DocReaderAction.COMPLETE, cardResults() as any, null)
      })
      const outcome = await service.scanPassport({
        twoSided: true,
        requireAuthenticity: false,
        guide: GUIDE,
      })
      expect(outcome.status).toBe("success")
      expect(reader.startNewSession).toHaveBeenCalledTimes(1)
      expect(reader.startNewPage).toHaveBeenCalledTimes(1)
      expect(reader.processParams.multipageProcessing).toBe(true)
      expect((reader.functionality as any).manualMultipageMode).toBe(false)
      expect(layerTexts()).toEqual(["2 · BACK", "Now the back"])
    })

    it("draws the side to show inside the frame, and the back once the front is read", async () => {
      jest.mocked(FileSystem.readAsStringAsync).mockResolvedValue("guide-png")
      let frontShown: unknown
      reader.startScanner.mockImplementation((_config, completion) => {
        frontShown = (reader.customization as any).borderBackgroundImage
        ;(reader.customization as any).borderBackgroundImage = undefined
        completion(DocReaderAction.MORE_PAGES_AVAILABLE, null, null)
        completion(DocReaderAction.COMPLETE, cardResults() as any, null)
      })
      await service.scanPassport({
        twoSided: true,
        requireAuthenticity: false,
        guide: GUIDE,
      })
      const overlay = reader.customization as any
      expect(frontShown).toBe("guide-png")
      expect(overlay.borderBackgroundImage).toBe("guide-png")
      expect(overlay.borderBackgroundImageTransformsIOS).toBe(2)
      expect(overlay.livenessAnimationImage).toBe("guide-png")
      expect(overlay.multipageAnimationBackImage).toBe("guide-png")
      expect(overlay.cameraFrameBorderWidth).toBe(0)
    })

    it("refuses an MRZ in a layout the circuits don't read", async () => {
      // A two-line card (TD2, 2 x 36) passes the SDK's checks but has no circuit
      const td2 = `${"I<UTOERIKSSON<<ANNA<MARIA".padEnd(36, "<")}\n${"D231458907UTO7408122F3204159".padEnd(36, "<")}`
      reader.startScanner.mockImplementation((_config, completion) => {
        completion(
          DocReaderAction.COMPLETE,
          fakeResults({ ...PASSPORT_FIELDS, 51: td2 }) as any,
          null,
        )
      })
      const outcome = await service.scanPassport({ requireAuthenticity: false })
      expect(outcome.status === "rejected" && outcome.reasons).toEqual(["mrz_format"])
    })

    it("refuses a visa, whose MRZ is as long as a passport's", async () => {
      const visa = PASSPORT_FIELDS[51]!.replace(/^P/, "V")
      reader.startScanner.mockImplementation((_config, completion) => {
        completion(
          DocReaderAction.COMPLETE,
          fakeResults({ ...PASSPORT_FIELDS, 51: visa }) as any,
          null,
        )
      })
      const outcome = await service.scanPassport({ requireAuthenticity: false })
      expect(outcome.status === "rejected" && outcome.reasons).toEqual(["mrz_format"])
    })

    it("refuses a scan without a portrait to match the face against", async () => {
      reader.startScanner.mockImplementation((_config, completion) => {
        completion(
          DocReaderAction.COMPLETE,
          { ...fakeResults(PASSPORT_FIELDS), graphicResult: { fields: [] } } as any,
          null,
        )
      })
      const outcome = await service.scanPassport({ requireAuthenticity: false })
      expect(outcome.status === "rejected" && outcome.reasons).toEqual(["portrait_missing"])
    })

    describe("when the SDK does not report after it is stopped", () => {
      beforeEach(() => {
        jest.useFakeTimers()
        reader.startScanner.mockImplementation(() => {})
      })
      afterEach(() => jest.useRealTimers())

      it("settles a closed scan as cancelled", async () => {
        const outcome = service.scanPassport({ requireAuthenticity: false })
        await jest.advanceTimersByTimeAsync(0)
        service.stopScan()
        expect(reader.stopScanner).toHaveBeenCalledTimes(1)
        await jest.advanceTimersByTimeAsync(3_000)
        await expect(outcome).resolves.toEqual({ status: "cancelled" })
      })

      it("settles a scan that found no acceptable frame as a rejection", async () => {
        const outcome = service.scanPassport({ requireAuthenticity: false })
        await jest.advanceTimersByTimeAsync(SCAN_TIMEOUT_MS + 3_000)
        await expect(outcome).resolves.toEqual({
          status: "rejected",
          reasons: ["no_clean_read"],
          capture: null,
        })
      })

      it("stops a tilt that outlives its own timeout and says the tilt did not finish", async () => {
        let completion: any
        reader.startScanner.mockImplementation((_config, done) => {
          completion = done
        })
        const outcome = service.scanPassport({ requireAuthenticity: false, guide: GUIDE })
        await jest.advanceTimersByTimeAsync(0)
        completion(DocReaderAction.PROCESS_WHITE_FLASHLIGHT, null, null)
        await jest.advanceTimersByTimeAsync(34_000)
        expect(reader.stopScanner).not.toHaveBeenCalled()
        await jest.advanceTimersByTimeAsync(1_000)
        expect(reader.stopScanner).toHaveBeenCalledTimes(1)
        await jest.advanceTimersByTimeAsync(3_000)
        await expect(outcome).resolves.toEqual({
          status: "rejected",
          reasons: ["authenticity_timeout"],
          capture: null,
        })
        expect(jest.getTimerCount()).toBe(0)
      })
    })

    it("closes a camera screen a reload left open, and nothing else", async () => {
      reader.isReady.mockResolvedValue(false)
      await service.closeLeftoverScanner()
      expect(reader.stopScanner).not.toHaveBeenCalled()
      reader.isReady.mockResolvedValue(true)
      await service.closeLeftoverScanner()
      expect(reader.stopScanner).toHaveBeenCalledTimes(1)
    })

    it("counts the tilt down, asks for a slower one after a while, and says when it ends", async () => {
      jest.useFakeTimers()
      try {
        let completion: any
        reader.startScanner.mockImplementation((_config, done) => {
          completion = done
        })
        const outcome = service.scanPassport({ requireAuthenticity: false, guide: GUIDE })
        await jest.advanceTimersByTimeAsync(0)
        expect(layerTexts()).toEqual(["1 · FRONT", "Show the front"])
        expect((reader.customization as any).showStatusMessages).toBe(true)

        completion(DocReaderAction.PROCESS_WHITE_FLASHLIGHT, null, null)
        expect(layerTexts()).toEqual(["1 · FRONT", "Tilt", "25s", "icon"])
        expect((reader.customization as any).showStatusMessages).toBe(false)
        await jest.advanceTimersByTimeAsync(9_000)
        expect(layerTexts()).toEqual(["1 · FRONT", "Tilt", "16s", "icon"])
        await jest.advanceTimersByTimeAsync(1_000)
        expect(layerTexts()).toEqual(["1 · FRONT", "Slower", "15s", "icon"])
        await jest.advanceTimersByTimeAsync(15_000)
        expect(layerTexts()).toEqual(["1 · FRONT", "Checking", "icon"])

        completion(DocReaderAction.COMPLETE, fakeResults(PASSPORT_FIELDS) as any, null)
        expect((await outcome).status).toBe("success")
        expect(jest.getTimerCount()).toBe(0)
      } finally {
        jest.useRealTimers()
      }
    })

    it("rewrites the SDK's own messages the guide replaces", async () => {
      completeWith(DocReaderAction.COMPLETE, fakeResults(PASSPORT_FIELDS))
      await service.scanPassport({ requireAuthenticity: false, guide: GUIDE })
      expect((reader as any).localizationDictionary).toEqual({
        strOcclusionOnDocument: "Fingers on the edge",
      })
    })

    it("reports a cancelled scan", async () => {
      completeWith(DocReaderAction.CANCEL, null)

      await expect(service.scanPassport()).resolves.toEqual({ status: "cancelled" })
    })

    it("reports an error when the SDK stops without results", async () => {
      completeWith(DocReaderAction.ERROR, null, { code: 3, message: "no result" })

      await expect(service.scanPassport()).resolves.toEqual({
        status: "error",
        message: "no result (code 3)",
      })
    })

    it("refuses a document whose checks the SDK did not run or did not pass", async () => {
      const rejectedWith = async (results: any) => {
        completeWith(DocReaderAction.COMPLETE, results)
        const outcome = await service.scanPassport({ requireAuthenticity: false })
        return outcome.status === "rejected" ? outcome.reasons : outcome.status
      }
      expect(await rejectedWith({ ...fakeResults(PASSPORT_FIELDS), status: undefined })).toEqual([
        "verification_missing",
      ])
      expect(await rejectedWith(fakeResults({ ...PASSPORT_FIELDS, 51: null }))).toEqual([
        "mrz_missing",
      ])
      // Regula found the phone jailbroken, or the camera virtual
      const tampered = fakeResults(PASSPORT_FIELDS)
      expect(
        await rejectedWith({
          ...tampered,
          status: { ...tampered.status, captureProcessIntegrity: ERROR },
        }),
      ).toEqual(["device_integrity"])
      expect(
        await rejectedWith(fakeResults(PASSPORT_FIELDS, null, { ...passingOptical(), mrz: ERROR })),
      ).toEqual(["mrz_invalid"])
      expect(
        await rejectedWith(
          fakeResults(PASSPORT_FIELDS, null, { ...passingOptical(), mrz: NOT_DONE }),
        ),
      ).toEqual(["mrz_invalid"])
      expect(
        await rejectedWith(
          fakeResults(PASSPORT_FIELDS, null, { ...passingOptical(), docType: ERROR, text: ERROR }),
        ),
      ).toEqual(["document_type", "text_invalid"])
      expect(
        await rejectedWith(
          fakeResults(PASSPORT_FIELDS, null, {
            ...passingOptical(),
            imageQA: ERROR,
          }),
        ),
      ).toEqual(["image_quality"])
    })

    it("refuses a stored field that fails validity or disagrees with another zone", async () => {
      // The surname printed on the page differs from the MRZ
      completeWith(
        DocReaderAction.COMPLETE,
        fakeResults(PASSPORT_FIELDS, null, passingOptical(), [
          { fieldType: 8, comparisonStatus: ERROR },
        ]),
      )
      expect(await service.scanPassport({ requireAuthenticity: false })).toEqual({
        status: "rejected",
        reasons: ["text_invalid"],
        capture: null,
      })

      // A field the app never stores may fail without consequence
      completeWith(
        DocReaderAction.COMPLETE,
        fakeResults(PASSPORT_FIELDS, null, passingOptical(), [
          { fieldType: 999, validityStatus: ERROR },
        ]),
      )
      expect((await service.scanPassport({ requireAuthenticity: false })).status).toBe("success")
    })

    it("lets details other than the name, birth date and number come out unread", async () => {
      // An Indian passport: the printed sex and nationality read as blank
      completeWith(
        DocReaderAction.COMPLETE,
        fakeResults(PASSPORT_FIELDS, null, { ...passingOptical(), text: ERROR }, [
          misread(12, "M", " "),
          {
            fieldType: 11,
            validityStatus: ERROR,
            values: [{ sourceType: 17, value: " ", probability: 0 }],
            validityList: [{ sourceType: 17, status: ERROR }],
          },
        ]),
      )
      expect((await service.scanPassport({ requireAuthenticity: false })).status).toBe("success")
    })

    it("asks for another read, naming them, when the birth date or number weren't read clearly", async () => {
      // The same passport another time: the printed date of birth blank, and the number read as
      // ZC107273 at 90% where the MRZ has Z6107273
      completeWith(
        DocReaderAction.COMPLETE,
        fakeResults(PASSPORT_FIELDS, null, { ...passingOptical(), text: ERROR }, [
          misread(5, "03/31/1991", " "),
          { ...misread(2, "Z6107273", "ZC107273", 90), comparisonStatus: ERROR },
        ]),
      )
      expect(await service.scanPassport({ requireAuthenticity: false })).toEqual({
        status: "rejected",
        reasons: ["text_unread"],
        capture: null,
        unread: ["dateOfBirth", "documentNumber"],
      })
    })

    it("judges expiry by the MRZ's date, not a misread printed one", async () => {
      completeWith(
        DocReaderAction.COMPLETE,
        fakeResults(PASSPORT_FIELDS, null, { ...passingOptical(), expiry: ERROR }),
      )
      expect((await service.scanPassport({ requireAuthenticity: false })).status).toBe("success")

      const expired = `${"P<FRADOE<<JANE".padEnd(44, "<")}\n${"X1234567<8FRA9001023F2002010".padEnd(44, "<")}`
      completeWith(DocReaderAction.COMPLETE, fakeResults({ ...PASSPORT_FIELDS, 51: expired }))
      const outcome = await service.scanPassport({ requireAuthenticity: false })
      expect(outcome.status === "rejected" && outcome.reasons).toEqual(["expired"])
    })

    it("leaves an MRZ expiry it can't read to the SDK's verdict", async () => {
      const unreadable = `${"P<FRADOE<<JANE".padEnd(44, "<")}\n${"X1234567<8FRA9001023F<<<<<<0".padEnd(44, "<")}`
      completeWith(DocReaderAction.COMPLETE, fakeResults({ ...PASSPORT_FIELDS, 51: unreadable }))
      expect((await service.scanPassport({ requireAuthenticity: false })).status).toBe("success")
      completeWith(
        DocReaderAction.COMPLETE,
        fakeResults({ ...PASSPORT_FIELDS, 51: unreadable }, null, {
          ...passingOptical(),
          expiry: ERROR,
        }),
      )
      const outcome = await service.scanPassport({ requireAuthenticity: false })
      expect(outcome.status === "rejected" && outcome.reasons).toEqual(["expired"])
    })

    it("judges every printed value of a field, not only the first side's", async () => {
      completeWith(
        DocReaderAction.COMPLETE,
        fakeResults(PASSPORT_FIELDS, null, { ...passingOptical(), text: ERROR }, [
          {
            fieldType: 5,
            comparisonStatus: ERROR,
            values: [
              { sourceType: 3, value: "01/02/1990" },
              // One side's date came out unread, the other's was read surely and differs
              { sourceType: 17, value: "01/0?/1990" },
              { sourceType: 17, value: "01/02/1991" },
            ],
          },
        ] as any),
      )
      const outcome = await service.scanPassport({ requireAuthenticity: false })
      expect(outcome.status === "rejected" && outcome.reasons).toEqual(["text_invalid"])
    })

    it("still refuses a printed value that disagrees, even beside blank ones", async () => {
      completeWith(
        DocReaderAction.COMPLETE,
        fakeResults(PASSPORT_FIELDS, null, { ...passingOptical(), text: ERROR }, [
          {
            fieldType: 12,
            validityStatus: ERROR,
            values: [
              { sourceType: 3, value: "M" },
              { sourceType: 17, value: " " },
            ],
            validityList: [{ sourceType: 17, status: ERROR }],
          },
          {
            fieldType: 5,
            comparisonStatus: ERROR,
            values: [
              { sourceType: 3, value: "01/02/1990" },
              { sourceType: 17, value: "01/02/1991" },
            ],
          },
        ] as any),
      )
      const outcome = await service.scanPassport({ requireAuthenticity: false })
      expect(outcome.status === "rejected" && outcome.reasons).toEqual(["text_invalid"])
    })

    it("needs the physical checks unless a development build waives them", async () => {
      completeWith(DocReaderAction.COMPLETE, fakeResults(PASSPORT_FIELDS))

      expect(await service.scanPassport()).toEqual({
        status: "rejected",
        reasons: ["authenticity_unavailable"],
        capture: null,
      })
      expect((await service.scanPassport({ requireAuthenticity: false })).status).toBe("success")
    })
  })

  describe("scanPassport with FullAuth", () => {
    beforeEach(async () => {
      ;(reader as any)._availableScenarios = [{ name: "FullProcess" }, { name: "FullAuth" }]
      await service.prepare()
    })

    const completeWith = (results: any) => {
      reader.startScanner.mockImplementation((_config, completion) => {
        completion(DocReaderAction.COMPLETE, results, null)
      })
    }

    it("turns on every check a phone camera can do", () => {
      expect(service.authenticityAvailable).toBe(true)
      expect(reader.processParams.checkRequiredTextFields).toBe(true)
      expect(reader.processParams.strictImageQuality).toBe(true)
      expect(reader.processParams.checkCaptureProcessIntegrity).toBe(true)
      expect(reader.processParams.imageQA.occlusionCheck).toBe(true)
      expect(reader.processParams.imageQA.occlusionCheckParams).toEqual({
        maxOcclusionPart: 0.02,
      })
      expect(reader.processParams.imageQA.angleThreshold).toBe(15)
      expect(reader.processParams.customParams).toEqual({ checkDocLivenessNN: true })
      expect(reader.processParams.authenticityParams.useLivenessCheck).toBe(true)
      expect(reader.processParams.authenticityParams.checkImagePatterns).toBe(true)
      expect(reader.processParams.authenticityParams.livenessParams.checkHolo).toBe(true)
    })

    it("reads the ID on the device, with no server processing", async () => {
      completeWith(fakeResults(PASSPORT_FIELDS, null, { ...passingOptical(), security: OK }))
      await service.scanPassport()
      expect(reader.processParams.backendProcessingConfig).toBeUndefined()
      expect(reader.processParams.shouldReturnPackageForReprocess).toBe(false)
      expect(ScannerConfig.withScenario).toHaveBeenCalledWith("FullAuth")
    })

    it("doesn't take a passed geometry check for the tilt when the hologram ran out of time", async () => {
      // A flat colour print passes the geometry check: the passport's OVI must really pass
      const tilt = (ovi: object) =>
        fakeResults(
          PASSPORT_FIELDS,
          null,
          { ...passingOptical(), security: OK },
          [],
          [
            ...physicalPage(),
            {
              typeName: "Liveness",
              pageIndex: 0,
              status: OK,
              elements: [ovi, element(GEOMETRY, OK)],
            },
          ],
        )
      completeWith(tilt({ ...element(OVI, ERROR), elementDiagnose: 186 }))
      const outcome = await service.scanPassport()
      expect(outcome.status === "rejected" && outcome.reasons).toEqual(["authenticity_timeout"])
      completeWith(tilt(element(OVI, OK)))
      expect((await service.scanPassport()).status).toBe("success")
    })

    it("accepts a document whose required elements passed and no element failed", async () => {
      completeWith(fakeResults(PASSPORT_FIELDS, null, { ...passingOptical(), security: OK }))
      expect((await service.scanPassport()).status).toBe("success")

      // The overall status is "not done" when any enabled element could not run; the document
      // still passes when the required elements did
      completeWith(
        fakeResults(
          PASSPORT_FIELDS,
          null,
          { ...passingOptical(), security: NOT_DONE },
          [],
          [
            ...physicalPage(),
            {
              typeName: "Photo embedding type",
              pageIndex: 0,
              status: NOT_DONE,
              elements: [element(2, NOT_DONE)],
            },
          ],
        ),
      )
      expect((await service.scanPassport()).status).toBe("success")
    })

    it("refuses any failed element, or a required element that did not run", async () => {
      const rejected = async (checks: any[], security = NOT_DONE) => {
        completeWith(
          fakeResults(PASSPORT_FIELDS, null, { ...passingOptical(), security }, [], checks),
        )
        return service.scanPassport({ requireAuthenticity: false })
      }
      // A hologram the template defines was not found
      expect(
        await rejected(
          [
            ...physicalPage(),
            {
              typeName: "Liveness",
              pageIndex: 0,
              status: ERROR,
              elements: [element(HOLOGRAM, ERROR)],
            },
          ],
          ERROR,
        ),
      ).toEqual({ status: "rejected", reasons: ["authenticity_failed"], capture: null })
      // A tilt check that ran out of time asks for another go rather than doubting the document
      expect(
        await rejected(
          [
            ...physicalPage(),
            {
              typeName: "Liveness",
              pageIndex: 1,
              status: ERROR,
              elements: [{ ...element(HOLOGRAM, ERROR), elementDiagnose: 186 }],
            },
          ],
          ERROR,
        ),
      ).toEqual({ status: "rejected", reasons: ["authenticity_timeout"], capture: null })
      // One tilt check that passed vouches for the ones that ran out of time
      completeWith(
        fakeResults(
          PASSPORT_FIELDS,
          null,
          { ...passingOptical(), security: ERROR },
          [],
          [
            ...physicalPage(),
            {
              typeName: "Liveness",
              pageIndex: 1,
              status: ERROR,
              elements: [element(OVI, OK), { ...element(GEOMETRY, ERROR), elementDiagnose: 186 }],
            },
          ],
        ),
      )
      expect((await service.scanPassport({ requireAuthenticity: false })).status).toBe("success")
      // The screen check could not run, so a screen capture cannot be ruled out
      expect(
        await rejected([
          {
            typeName: "Liveness",
            pageIndex: 0,
            status: NOT_DONE,
            elements: [element(ELECTRONIC_DEVICE, NOT_DONE), element(BLACK_AND_WHITE_COPY, OK)],
          },
        ]),
      ).toEqual({ status: "rejected", reasons: ["authenticity_failed"], capture: null })
      // No authenticity result at all
      expect(await rejected([])).toEqual({
        status: "rejected",
        reasons: ["authenticity_failed"],
        capture: null,
      })
      // Only the neural-network check saw a re-captured page, as flickering light makes it see
      const notLive = { ...element(0, ERROR), elementDiagnose: 238 }
      expect(
        await rejected([
          {
            ...physicalPage()[0],
            status: ERROR,
            elements: [...physicalPage()[0].elements, notLive],
          },
        ]),
      ).toEqual({ status: "rejected", reasons: ["document_not_live"], capture: null })
      // A virtual camera fed the scan
      expect(
        await rejected([
          {
            ...physicalPage()[0],
            status: ERROR,
            elements: [notLive, { ...element(0, ERROR), elementDiagnose: 242 }],
          },
        ]),
      ).toEqual({ status: "rejected", reasons: ["device_integrity"], capture: null })
    })

    describe("a driving licence", () => {
      const scanLicense = async (results: any) => {
        completeWith(results)
        return service.scanPassport({ license: true })
      }

      it("is read from the barcode on its back, with no MRZ", async () => {
        const outcome = await scanLicense(licenseResults())
        expect(outcome.status).toBe("success")
        expect(outcome.status === "success" && outcome.data.barcode).toBe(LICENSE_BARCODE)
      })

      it("refuses a licence whose barcode was not read, or can't be used", async () => {
        const reasons = async (barcode: string | null) => {
          const outcome = await scanLicense(licenseResults(barcode))
          return outcome.status === "rejected" && outcome.reasons
        }
        expect(await reasons(null)).toEqual(["barcode_missing"])
        expect(await reasons(LICENSE_BARCODE.replace("DAQD1234567", "DAQ"))).toEqual([
          "barcode_invalid",
        ])
        expect(await reasons(LICENSE_BARCODE.replace("DBA01152099", "DBA01152020"))).toEqual([
          "expired",
        ])
      })

      it("refuses a back the SDK could not tie to the front", async () => {
        // The barcode's date of birth was not compared with the printed one
        const outcome = await scanLicense(
          licenseResults(LICENSE_BARCODE, [
            { fieldType: 8, comparisonStatus: OK },
            { fieldType: 5, comparisonStatus: NOT_DONE },
          ]),
        )
        expect(outcome.status === "rejected" && outcome.reasons).toEqual(["sides_mismatch"])
      })
    })

    describe("a national ID without an MRZ", () => {
      const scanPrinted = async (
        results: any,
        printedId: any = {
          regulaIds: [PRINTED_ID_TEMPLATE],
          nationalities: { [PRINTED_ID_TEMPLATE]: "issuer" },
        },
      ) => {
        completeWith(results)
        return service.scanPassport({ twoSided: true, printedId })
      }

      it("is read from its printed text, its name in Latin script", async () => {
        const outcome = await scanPrinted(printedIdResults())
        expect(outcome.status).toBe("success")
        const mrz = outcome.status === "success" ? outcome.data.printedMrz : null
        expect(mrz?.slice(0, 5)).toBe("IDCHN")
        expect(mrz?.slice(60)).toBe("WANG<<XIAOMING".padEnd(30, "<"))
        // Valid for life
        expect(mrz?.slice(38, 44)).toBe("551231")
      })

      it("takes its nationality from the rule of the template it was recognised as", async () => {
        const printedId = {
          regulaIds: [PRINTED_ID_TEMPLATE, 99],
          nationalities: { [PRINTED_ID_TEMPLATE]: "none", 99: "issuer" },
        }
        const older = await scanPrinted(printedIdResults(), printedId)
        const olderMrz = older.status === "success" ? older.data.printedMrz : null
        expect(olderMrz?.slice(45, 48)).toBe("<<<")
        const newer = await scanPrinted(
          printedIdResults(PRINTED_ID_FIELDS, { template: 99 }),
          printedId,
        )
        const newerMrz = newer.status === "success" ? newer.data.printedMrz : null
        expect(newerMrz?.slice(45, 48)).toBe("CHN")
      })

      it("refuses a card missing a detail it needs", async () => {
        const outcome = await scanPrinted(printedIdResults({ ...PRINTED_ID_FIELDS, 3: null }))
        expect(outcome.status === "rejected" && outcome.reasons).toEqual(["printed_unread"])
      })

      it("refuses a card the coverage table doesn't read from its text", async () => {
        const outcome = await scanPrinted(printedIdResults(PRINTED_ID_FIELDS, { template: 99 }))
        expect(outcome.status === "rejected" && outcome.reasons).toEqual(["printed_unsupported"])
      })

      it("needs the details read surely, on the side with the portrait", async () => {
        // Read off the back: another card's details could stand beside this face
        const back = await scanPrinted(printedIdResults(PRINTED_ID_FIELDS, { page: 1 }))
        expect(back.status === "rejected" && back.reasons).toEqual(["printed_unread"])
        // An unsure read could give the card another nullifier on the next scan
        const unsure = await scanPrinted(printedIdResults(PRINTED_ID_FIELDS, { probability: 60 }))
        expect(unsure.status === "rejected" && unsure.reasons).toEqual(["printed_unread"])
      })

      it("refuses an expired card", async () => {
        const outcome = await scanPrinted(
          printedIdResults({ ...PRINTED_ID_FIELDS, 3: "01.01.2020" }),
        )
        expect(outcome.status === "rejected" && outcome.reasons).toEqual(["expired"])
      })

      it("still needs the security checks", async () => {
        const results = {
          ...printedIdResults(),
          authenticityResult: { checks: [] },
        }
        const outcome = await scanPrinted(results)
        expect(outcome.status === "rejected" && outcome.reasons).toEqual(["authenticity_failed"])
      })

      it("needs an MRZ when the country's cards aren't read from their text", async () => {
        completeWith(printedIdResults())
        const outcome = await service.scanPassport({ twoSided: true })
        expect(outcome.status === "rejected" && outcome.reasons).toContain("mrz_missing")
      })
    })

    describe("a two-sided card", () => {
      const scanCard = async (results: any) => {
        completeWith(results)
        return service.scanPassport({ twoSided: true })
      }

      it("accepts a back on which the SDK skipped the screen and photocopy checks", async () => {
        // On a real card the back ran only OVI and geometry; the front, with the portrait, ran all
        expect((await scanCard(cardResults())).status).toBe("success")
      })

      it("asks for the back again when its screen or photocopy check ran but didn't finish", async () => {
        const back = (status: number) =>
          cardResults({
            checks: [
              ...physicalPage(),
              {
                typeName: "Liveness",
                pageIndex: 1,
                status: OK,
                elements: [element(OVI, OK), element(ELECTRONIC_DEVICE, status)],
              },
            ],
          })
        const outcome = await scanCard(back(NOT_DONE))
        expect(outcome.status === "rejected" && outcome.reasons).toEqual(["authenticity_timeout"])
        expect((await scanCard(back(OK))).status).toBe("success")
      })

      it("needs the screen and photocopy checks on the side with the portrait", async () => {
        const outcome = await scanCard(
          cardResults({
            checks: [
              {
                typeName: "Liveness",
                pageIndex: 1,
                status: OK,
                elements: [element(ELECTRONIC_DEVICE, OK), element(BLACK_AND_WHITE_COPY, OK)],
              },
            ],
          }),
        )
        expect(outcome.status === "rejected" && outcome.reasons).toEqual(["authenticity_failed"])
      })

      it("refuses a failed check on either side", async () => {
        const outcome = await scanCard(
          cardResults({
            checks: [
              ...physicalPage(),
              {
                typeName: "Liveness",
                pageIndex: 1,
                status: ERROR,
                elements: [element(OVI, ERROR)],
              },
            ],
          }),
        )
        expect(outcome.status === "rejected" && outcome.reasons).toEqual(["authenticity_failed"])
      })

      it("refuses a back the SDK could not tie to the front", async () => {
        // The date of birth was not compared: the MRZ could belong to another card
        const outcome = await scanCard(
          cardResults({
            comparisons: [
              { fieldType: 8, comparisonStatus: OK },
              { fieldType: 5, comparisonStatus: NOT_DONE },
            ],
          }),
        )
        expect(outcome.status === "rejected" && outcome.reasons).toEqual(["sides_mismatch"])
      })

      it("refuses a card on which only the checks any page gets ran", async () => {
        const outcome = await scanCard(
          cardResults({
            checks: [
              ...physicalPage(),
              { typeName: "Liveness", pageIndex: 1, status: OK, elements: [element(GEOMETRY, OK)] },
            ],
          }),
        )
        expect(outcome.status === "rejected" && outcome.reasons).toEqual(["authenticity_unchecked"])
      })

      it("accepts a card whose image patterns passed", async () => {
        const outcome = await scanCard(
          cardResults({
            checks: [
              ...physicalPage(),
              {
                type: 4,
                typeName: "Image patterns",
                pageIndex: 0,
                status: OK,
                elements: [element(0, OK)],
              },
            ],
          }),
        )
        expect(outcome.status).toBe("success")
      })

      it("asks for another tilt when the card's own checks only ran out of time", async () => {
        const outcome = await scanCard(
          cardResults({
            checks: [
              ...physicalPage(),
              {
                typeName: "Liveness",
                pageIndex: 1,
                status: ERROR,
                elements: [{ ...element(OVI, ERROR), elementDiagnose: 186 }, element(GEOMETRY, OK)],
              },
            ],
          }),
        )
        expect(outcome.status === "rejected" && outcome.reasons).toEqual(["authenticity_timeout"])
      })

      it("tells whether the card's template carries a chip", async () => {
        const outcome = await scanCard({ ...cardResults(), chipPage: 1 })
        expect(outcome.status === "success" && outcome.data.chip).toBe(true)
      })

      it("shows the side that failed with a rejection", async () => {
        const results = cardResults({ pageQuality: [OK, ERROR] })
        results.status.detailsOptical.imageQA = ERROR
        const outcome = await scanCard(results)
        expect(outcome.status === "rejected" && outcome.reasons).toEqual(["image_quality"])
        expect(results.graphicFieldImageByTypeSourcePageIndex).toHaveBeenCalledWith(207, 1, 1)
      })
    })

    it("leaves the SDK no timeout of its own to end a scan on the wrong page", () => {
      expect(reader.processParams.timeout).toBe(0)
      expect(reader.processParams.timeoutFromFirstDetect).toBe(0)
      expect(reader.processParams.timeoutFromFirstDocType).toBe(0)
    })

    it("says the document wasn't found when nothing was recognised, not every check it failed", async () => {
      completeWith(
        fakeResults({ ...PASSPORT_FIELDS, 51: null }, null, {
          ...passingOptical(),
          docType: ERROR,
          mrz: NOT_DONE,
          imageQA: ERROR,
        }),
      )
      const outcome = await service.scanPassport({ requireAuthenticity: false })
      expect(outcome.status === "rejected" && outcome.reasons).toEqual(["not_found"])
    })

    it("makes the scanner wait for a frame the image quality checks accept", () => {
      expect(reader.processParams.imageQA.expectedPass).toEqual([2, 1, 4, 5, 10])
    })

    it("dresses the SDK's camera screen and shows the guide it was given", async () => {
      completeWith(fakeResults(PASSPORT_FIELDS))
      await service.scanPassport({
        guide: { ...GUIDE, sides: [{ step: "PHOTO PAGE", find: line("Show the page", "Flat") }] },
      })
      const overlay = reader.customization as any
      expect(layerTexts()).toEqual(["PHOTO PAGE", "Show the page", "Flat"])
      expect(overlay.customLabelStatus).toBe("")
      expect(overlay.showStatusMessages).toBe(true)
      expect(overlay.statusPositionMultiplier).toBeGreaterThan(1)
      expect(overlay.showHelpAnimation).toBe(false)
      expect(overlay.cameraPreviewBackgroundColor).toBe(0xff142262)
      const buttons = reader.functionality as any
      expect(buttons.showCaptureButton).toBe(false)
      expect(buttons.showCameraSwitchButton).toBe(false)
      expect(buttons.showTorchButton).toBe(true)
    })

    it("gives up a scan that never gets an acceptable frame, showing the last page", async () => {
      jest.useFakeTimers()
      try {
        const lastFrame = fakeResults(
          PASSPORT_FIELDS,
          "page-png",
          passingOptical(),
          [],
          physicalPage(),
          [{ type: OCCLUSION, result: ERROR }],
        )
        lastFrame.rawResult = JSON.stringify({
          ContainerList: {
            List: [
              {
                result_type: 30,
                ImageQualityCheckList: {
                  List: [
                    {
                      type: 10,
                      result: 0,
                      areas: { List: [{ left: 10, top: 20, right: 30, bottom: 40 }] },
                    },
                    {
                      type: 0,
                      result: 1,
                      areas: { List: [{ left: 0, top: 0, right: 5, bottom: 5 }] },
                    },
                  ],
                },
              },
            ],
          },
        })
        // The scanner only reports once it is stopped
        reader.startScanner.mockImplementation((_config, completion) => {
          reader.stopScanner.mockImplementationOnce(() =>
            completion(DocReaderAction.COMPLETE, lastFrame as any, null),
          )
        })
        const outcome = service.scanPassport()
        await jest.advanceTimersByTimeAsync(SCAN_TIMEOUT_MS)
        expect(reader.stopScanner).toHaveBeenCalledTimes(1)
        await expect(outcome).resolves.toEqual({
          status: "rejected",
          reasons: ["no_clean_read"],
          capture: {
            image: "page-png",
            areas: [{ kind: "occlusion", left: 10, top: 20, right: 30, bottom: 40 }],
          },
        })
      } finally {
        jest.useRealTimers()
      }
    })

    it("hands a rejection the captured page with the glare and covered areas marked", async () => {
      const results = fakeResults(
        PASSPORT_FIELDS,
        "page-png",
        passingOptical(),
        [],
        physicalPage(),
        [{ type: OCCLUSION, result: ERROR }],
      )
      results.rawResult = JSON.stringify({
        ContainerList: {
          List: [
            {
              result_type: 30,
              ImageQualityCheckList: {
                List: [
                  {
                    type: 0,
                    result: 0,
                    areas: { List: [{ left: 1, top: 2, right: 3, bottom: 4 }] },
                  },
                  {
                    type: 10,
                    result: 0,
                    areas: { List: [{ left: 5, top: 6, right: 7, bottom: 8 }] },
                  },
                  {
                    type: 4,
                    result: 0,
                    areas: { List: [{ left: 9, top: 9, right: 9, bottom: 9 }] },
                  },
                ],
              },
            },
          ],
        },
      })
      completeWith(results)
      expect(await service.scanPassport()).toEqual({
        status: "rejected",
        reasons: ["occluded"],
        capture: {
          image: "page-png",
          areas: [
            { kind: "glare", left: 1, top: 2, right: 3, bottom: 4 },
            { kind: "occlusion", left: 5, top: 6, right: 7, bottom: 8 },
          ],
        },
      })
    })

    it("refuses a page with something covering part of it", async () => {
      completeWith(
        fakeResults(PASSPORT_FIELDS, null, passingOptical(), [], physicalPage(), [
          { type: RESOLUTION, result: OK },
          { type: OCCLUSION, result: ERROR },
        ]),
      )
      expect(await service.scanPassport()).toEqual({
        status: "rejected",
        reasons: ["occluded"],
        capture: null,
      })

      completeWith(
        fakeResults(PASSPORT_FIELDS, null, passingOptical(), [], physicalPage(), [
          { type: OCCLUSION, result: OK },
        ]),
      )
      expect((await service.scanPassport()).status).toBe("success")
    })

    it("leaves a glare the scenario's verdict accepts to that verdict", async () => {
      completeWith(
        fakeResults(PASSPORT_FIELDS, null, passingOptical(), [], physicalPage(), [
          { type: GLARES, result: ERROR },
          { type: OCCLUSION, result: OK },
        ]),
      )
      expect((await service.scanPassport()).status).toBe("success")
    })

    it("leaves the checks a phone camera cannot run switched off", () => {
      const authenticity = reader.processParams.authenticityParams
      expect(authenticity.checkExtMRZ).toBe(false)
      expect(authenticity.checkExtOCR).toBe(false)
      expect(authenticity.checkPhotoComparison).toBe(false)
      expect(authenticity.checkUVLuminiscence).toBe(false)
    })
  })
})

describe("markedAreas", () => {
  it("reads nothing from a raw result that is not JSON or has no image quality list", () => {
    expect(markedAreas("not json")).toEqual([])
    expect(markedAreas("{}")).toEqual([])
  })
})
