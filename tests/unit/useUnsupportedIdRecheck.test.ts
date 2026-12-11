import { renderHook, waitFor } from "@testing-library/react-native"
import { useUnsupportedIdRecheck } from "@/hooks/useUnsupportedIdRecheck"
import { useSettings } from "@/context/SettingsContext"
import NfcScanService from "@/services/NfcScanService"
import { IdSupport } from "@/types/DocumentInfo"

jest.mock("@/context/SettingsContext", () => ({ useSettings: jest.fn() }))
jest.mock("@/services/NfcScanService")

describe("useUnsupportedIdRecheck", () => {
  // Chip passports: a camera-read one (no SOD) is never re-checked
  const passports = {
    stillBad: { id: "stillBad", sod: {} },
    nowGood: { id: "nowGood", sod: {} },
  }
  const rememberIdSupport = jest.fn().mockResolvedValue(undefined)
  const nfcService = {
    fetchCertificates: jest.fn(),
    checkIdSupport: jest.fn(),
  }

  const mockSettings = (unsupportedIds: string[], passportsLoaded = true) => {
    ;(useSettings as jest.Mock).mockReturnValue({
      settings: { unsupportedIds },
      passports,
      passportsLoaded,
      rememberIdSupport,
    })
  }

  beforeEach(() => {
    jest.clearAllMocks()
    ;(NfcScanService.getInstance as jest.Mock).mockReturnValue(nfcService)
    nfcService.fetchCertificates.mockResolvedValue([{}])
    nfcService.checkIdSupport.mockImplementation(async (passport: { id: string }) =>
      passport.id === "nowGood" ? IdSupport.SUPPORTED : IdSupport.UNSUPPORTED,
    )
  })

  it("clears the flag only for IDs the check now finds supported", async () => {
    mockSettings(["stillBad", "nowGood", "deletedId"])

    const { rerender } = renderHook(() => useUnsupportedIdRecheck())

    await waitFor(() => {
      expect(rememberIdSupport).toHaveBeenCalledWith("nowGood", IdSupport.SUPPORTED)
    })
    expect(rememberIdSupport).toHaveBeenCalledTimes(1)
    expect(nfcService.checkIdSupport).toHaveBeenCalledTimes(2)

    rerender(undefined)
    expect(nfcService.fetchCertificates).toHaveBeenCalledTimes(1)
  })

  it("waits until the stored IDs are loaded", () => {
    mockSettings(["stillBad"], false)
    renderHook(() => useUnsupportedIdRecheck())
    expect(nfcService.fetchCertificates).not.toHaveBeenCalled()
  })
})

describe("useUnsupportedIdRecheck for passports read by camera", () => {
  it("lifts the flag an earlier build put on a camera-read passport", async () => {
    const rememberIdSupport = jest.fn()
    const { useSettings } = jest.requireMock("@/context/SettingsContext")
    useSettings.mockReturnValue({
      settings: { unsupportedIds: ["cam"] },
      passports: { cam: { id: "cam", sod: undefined } },
      passportsLoaded: true,
      rememberIdSupport,
    })
    const NfcScanService = jest.requireMock("@/services/NfcScanService").default
    const fetchCertificates = jest.fn()
    NfcScanService.getInstance.mockReturnValue({ fetchCertificates })

    renderHook(() => useUnsupportedIdRecheck())

    await waitFor(() => expect(rememberIdSupport).toHaveBeenCalledWith("cam", IdSupport.SUPPORTED))
    expect(fetchCertificates).not.toHaveBeenCalled()
  })
})
