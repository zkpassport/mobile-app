import React from "react"
import { AppState, Platform } from "react-native"
import { render, waitFor } from "@testing-library/react-native"
import { t } from "i18next"
import { RegularPassportScan } from "@/components/ScanPassport/RegularPassportScan"
import { DocumentType } from "@/types/DocumentInfo"

const mockPrepare = jest.fn()
const mockScan = jest.fn()
const mockStop = jest.fn()
jest.mock("@/services/RegulaScanService", () => ({
  __esModule: true,
  default: {
    getInstance: () => ({
      prepare: (...args: unknown[]) => mockPrepare(...args),
      scanPassport: (...args: unknown[]) => mockScan(...args),
      stopScan: () => mockStop(),
    }),
  },
}))

const mockPermission = jest.fn()
jest.mock("@/lib/permissions", () => ({
  checkCameraPermission: () => mockPermission(),
}))

describe("RegularPassportScan", () => {
  const onBack = jest.fn()
  const onDone = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    mockPermission.mockResolvedValue(true)
    mockPrepare.mockResolvedValue(undefined)
    mockScan.mockReturnValue(new Promise(() => {}))
  })

  it("opens the camera on arrival with a step for each side of a card", async () => {
    render(<RegularPassportScan onBack={onBack} onDone={onDone} idType={DocumentType.ID_CARD} />)
    await waitFor(() => expect(mockScan).toHaveBeenCalledTimes(1))
    const { guide, twoSided } = mockScan.mock.calls[0][0]
    expect(twoSided).toBe(true)
    expect(guide.sides.map((side: { step: string }) => side.step)).toEqual([
      t("scanning.regularPassport.camera.card.frontStep"),
      t("scanning.regularPassport.camera.card.backStep"),
    ])
    expect(guide.sides[1].find).toEqual({
      title: t("scanning.regularPassport.camera.card.back.title"),
      hint: t("scanning.regularPassport.camera.card.back.hint"),
    })
    expect(guide.tilt(12).hint).toBe(
      t("scanning.regularPassport.camera.card.tilt.hint", { seconds: 12 }),
    )
  })

  it("guides a passport's photo page as a single step", async () => {
    render(<RegularPassportScan onBack={onBack} onDone={onDone} />)
    await waitFor(() => expect(mockScan).toHaveBeenCalledTimes(1))
    const { guide, twoSided } = mockScan.mock.calls[0][0]
    expect(twoSided).toBe(false)
    expect(guide.sides).toEqual([
      {
        step: t("scanning.regularPassport.camera.passport.step"),
        find: {
          title: t("scanning.regularPassport.camera.passport.find.title"),
          hint: t("scanning.regularPassport.camera.passport.find.hint"),
        },
      },
    ])
  })

  it("goes back when the camera is closed", async () => {
    mockScan.mockResolvedValue({ status: "cancelled" })
    render(<RegularPassportScan onBack={onBack} onDone={onDone} />)
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1))
  })

  it("goes back without a scan when the camera is not allowed", async () => {
    mockPermission.mockResolvedValue(false)
    render(<RegularPassportScan onBack={onBack} onDone={onDone} />)
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1))
    expect(mockScan).not.toHaveBeenCalled()
  })

  it("closes the camera when the screen goes away mid-scan", async () => {
    const { unmount } = render(<RegularPassportScan onBack={onBack} onDone={onDone} />)
    await waitFor(() => expect(mockScan).toHaveBeenCalledTimes(1))
    unmount()
    expect(mockStop).toHaveBeenCalledTimes(1)
  })

  it("closes the camera when the app goes to the background mid-scan", async () => {
    const listeners: ((state: string) => void)[] = []
    jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener: any) => {
      listeners.push(listener)
      return { remove: jest.fn() } as any
    })
    render(<RegularPassportScan onBack={onBack} onDone={onDone} />)
    await waitFor(() => expect(mockScan).toHaveBeenCalledTimes(1))
    listeners.forEach((listener) => listener("inactive"))
    expect(mockStop).not.toHaveBeenCalled()
    listeners.forEach((listener) => listener("background"))
    expect(mockStop).toHaveBeenCalledTimes(1)
  })

  it("keeps scanning on Android, where opening the camera reports the background", async () => {
    const platform = jest.replaceProperty(Platform, "OS", "android")
    const listeners: ((state: string) => void)[] = []
    jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener: any) => {
      listeners.push(listener)
      return { remove: jest.fn() } as any
    })
    render(<RegularPassportScan onBack={onBack} onDone={onDone} />)
    await waitFor(() => expect(mockScan).toHaveBeenCalledTimes(1))
    listeners.forEach((listener) => listener("background"))
    expect(mockStop).not.toHaveBeenCalled()
    platform.restore()
  })
})
