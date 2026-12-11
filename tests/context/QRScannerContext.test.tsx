import React from "react"
import { resetFeaturesForTests } from "@/lib/features"
import { render, act, fireEvent, waitFor } from "@testing-library/react-native"
import type { QRCodeData } from "@zkpassport/utils"
import { router } from "expo-router"
import { QRScannerProvider, useQRScanner } from "@/context/QRScannerContext"
import { reportEvent, RequestBlockedReason } from "@/services/EventReportingService"

const mockScan = jest.fn()
const mockUpdateSettings = jest.fn()
let mockSettings: ReturnType<typeof withPassports>
let mockPathname = "/"

jest.mock("@/context/SettingsContext", () => ({
  useSettings: () => mockSettings,
}))
jest.mock("@/context/WebSocketContext", () => ({
  useWebSocket: () => ({ scan: mockScan }),
}))
jest.mock("@/context/ErrorContext", () => ({
  useError: () => ({ reportError: jest.fn() }),
}))
jest.mock("expo-router", () => ({
  router: { push: jest.fn(), back: jest.fn() },
  usePathname: () => mockPathname,
}))
jest.mock("@/services/EventReportingService", () => ({
  ...jest.requireActual("@/services/EventReportingService"),
  reportEvent: jest.fn(),
}))
jest.mock("@/services/MrzScanService", () => ({
  MrzScanService: {
    getInstance: () => ({ isExpired: (mrz: string) => mrz === "expired" }),
  },
}))
jest.mock("@/lib", () => ({
  getPassportUniqueId: (passport: { id: string }) => passport.id,
}))
jest.mock("@/lib/navigationState", () => ({
  setCurrentDeepLinkTopic: jest.fn(),
}))
jest.mock("@/lib/permissions", () => ({
  checkCameraPermission: jest.fn(),
}))
jest.mock("@/lib/errorUtils", () => ({
  createWebSocketError: jest.fn(),
}))
jest.mock("expo-haptics", () => ({
  impactAsync: jest.fn(),
  ImpactFeedbackStyle: {},
}))
jest.mock("@/components/QRCodeScannerView", () => "QRCodeScannerView")
jest.mock("@/components/Info/EventPage", () => {
  const React = require("react")
  const { Pressable, Text } = require("react-native")
  return {
    __esModule: true,
    EventPageType: {
      NO_ID: "no-id",
      EXPIRED_ID: "expired-id",
      NOT_SUPPORTED_INTENT: "not-supported-intent",
      CREDENTIAL_NOT_ACCEPTED: "credential-not-accepted",
    },
    default: ({ stepType, onContinue, onSecondary }: any) =>
      React.createElement(
        React.Fragment,
        null,
        React.createElement(Text, null, stepType),
        React.createElement(Pressable, { testID: "block-page-continue", onPress: onContinue }),
        React.createElement(Pressable, { testID: "block-page-close", onPress: onSecondary }),
      ),
  }
})

const request = {
  topic: "topic-1",
  pubkey: "pubkey-1",
  domain: "demo.zkpassport.id",
  query: { age: { gte: 18 } },
  service: { name: "Demo" },
  mode: "fast",
} as unknown as QRCodeData

// Chip-read IDs carry a SOD; a camera-read one has none and proves under an attested scheme
const validPassport = { id: "valid", mrz: "valid", sod: {} }
const expiredPassport = { id: "expired", mrz: "expired", sod: {} }
const cameraPassport = { id: "camera", mrz: "camera", sod: undefined }

function withPassports(
  passports: { id: string; mrz: string; sod?: object }[],
  activePassport: string | undefined,
  hasAddedIdBefore = true,
) {
  return {
    settings: { activePassport, hasAddedIdBefore },
    currentPassport: passports.find((p) => p.id === activePassport) ?? null,
    passports: Object.fromEntries(passports.map((p) => [p.id, p])),
    updateSettings: mockUpdateSettings,
    checkUnsupportedId: () => false,
  }
}

let context: ReturnType<typeof useQRScanner>
const Consumer = () => {
  context = useQRScanner()
  return null
}
const tree = () => (
  <QRScannerProvider>
    <Consumer />
  </QRScannerProvider>
)

const expectRequestOpenedWith = (passportId: string) =>
  waitFor(() =>
    expect(router.push).toHaveBeenCalledWith(
      expect.objectContaining({
        pathname: "/access-request",
        params: expect.objectContaining({ topic: request.topic, passportId }),
      }),
    ),
  )

const expectReturnDeepLink = (returnDeepLink: string | undefined) =>
  waitFor(() =>
    expect(router.push).toHaveBeenLastCalledWith(
      expect.objectContaining({ params: expect.objectContaining({ returnDeepLink }) }),
    ),
  )

describe("QRScannerProvider", () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.restoreAllMocks()
    resetFeaturesForTests()
    mockPathname = "/"
  })

  it("holds a request until a usable ID exists and the home screen is back", async () => {
    mockSettings = withPassports([], undefined)
    const view = render(tree())

    await act(() => context.handleScannedCode(request, "qr"))

    expect(reportEvent).toHaveBeenCalledWith(
      "request_blocked",
      expect.objectContaining({ reason: RequestBlockedReason.NoId, entry_method: "qr_code" }),
      request.pubkey,
    )
    expect(mockScan).not.toHaveBeenCalled()
    expect(view.getByText("no-id")).toBeTruthy()
    expect(context.heldRequest).toEqual({ params: request, source: "qr" })

    // ID saved while the scan screen is still open
    mockSettings = withPassports([validPassport], validPassport.id)
    mockPathname = "/scan-passport"
    view.rerender(tree())
    await act(async () => {})
    expect(mockScan).not.toHaveBeenCalled()

    mockPathname = "/"
    view.rerender(tree())

    await expectRequestOpenedWith(validPassport.id)
    expect(mockScan).toHaveBeenCalledWith(
      request.domain,
      request.topic,
      request.pubkey,
      expect.anything(),
      expect.any(Function),
    )
    expect(reportEvent).toHaveBeenCalledWith(
      "request_opened",
      expect.objectContaining({ entry_method: "qr_code" }),
      request.pubkey,
    )
    expect(context.heldRequest).toBeNull()
  })

  it("blocks a request whose policy does not accept the user's only ID", async () => {
    mockSettings = withPassports([cameraPassport], cameraPassport.id)
    const view = render(tree())

    await act(() => context.handleScannedCode(request, "qr"))

    expect(reportEvent).toHaveBeenCalledWith(
      "request_blocked",
      expect.objectContaining({ reason: RequestBlockedReason.CredentialNotAccepted }),
      request.pubkey,
    )
    expect(view.getByText("credential-not-accepted")).toBeTruthy()
    expect(mockScan).not.toHaveBeenCalled()
  })

  it("lets a held request go when asked", async () => {
    mockSettings = withPassports([cameraPassport], cameraPassport.id)
    const view = render(tree())

    await act(() => context.handleScannedCode(request, "qr"))
    expect(view.getByText("credential-not-accepted")).toBeTruthy()

    act(() => context.dismissHeldRequest())
    expect(context.heldRequest).toBeNull()
    expect(view.queryByText("credential-not-accepted")).toBeNull()
  })

  it("gives a service not on the tier 2 list tier 1 only", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ verificationMethods: [1, 2], tier2Domains: [] }),
    } as Response)
    const cameraRequest = { ...request, allowedVerificationMethods: [1, 200] } as QRCodeData
    mockSettings = withPassports([cameraPassport], cameraPassport.id)
    const view = render(tree())

    await act(() => context.handleScannedCode(cameraRequest, "qr"))

    expect(reportEvent).toHaveBeenCalledWith(
      "request_blocked",
      expect.objectContaining({ reason: RequestBlockedReason.CredentialNotAccepted }),
      request.pubkey,
    )
    expect(view.getByText("credential-not-accepted")).toBeTruthy()
    expect(router.push).not.toHaveBeenCalled()
  })

  it("opens a request that accepts camera-read IDs with the camera-read ID", async () => {
    // The service is on the tier 2 list
    jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({
        verificationMethods: [1, 2],
        tier2Domains: ["demo.zkpassport.id"],
      }),
    } as Response)
    const cameraRequest = { ...request, allowedVerificationMethods: [1, 200] } as QRCodeData
    mockSettings = withPassports([cameraPassport], cameraPassport.id)
    render(tree())

    await act(() => context.handleScannedCode(cameraRequest, "qr"))

    await expectRequestOpenedWith(cameraPassport.id)
    await waitFor(() =>
      expect(router.push).toHaveBeenLastCalledWith(
        expect.objectContaining({
          params: expect.objectContaining({ allowedVerificationMethods: "1,200" }),
        }),
      ),
    )
  })

  it("switches to an accepted ID when the selected one is not accepted", async () => {
    mockSettings = withPassports([cameraPassport, validPassport], cameraPassport.id)
    render(tree())

    await act(() => context.handleScannedCode(request, "qr"))

    await expectRequestOpenedWith(validPassport.id)
    expect(mockUpdateSettings).toHaveBeenCalledWith({ activePassport: validPassport.id })
  })

  it("drops the held request when the user closes the block page", async () => {
    mockSettings = withPassports([expiredPassport], expiredPassport.id)
    const view = render(tree())

    await act(() => context.handleScannedCode(request, "deeplink"))
    expect(view.getByText("expired-id")).toBeTruthy()

    fireEvent.press(view.getByTestId("block-page-close"))
    expect(context.heldRequest).toBeNull()

    mockSettings = withPassports([expiredPassport, validPassport], expiredPassport.id)
    view.rerender(tree())
    await act(async () => {})
    expect(mockScan).not.toHaveBeenCalled()
  })

  it("holds silently for first-time users, who add their ID from the onboarding screen", async () => {
    mockSettings = withPassports([], undefined, false)
    const view = render(tree())

    await act(() => context.handleScannedCode(request, "install_referrer"))

    expect(view.queryByText("no-id")).toBeNull()
    expect(context.heldRequest).toEqual({ params: request, source: "install_referrer" })
  })

  it("keeps the return link unless the request came from a QR code on another device", async () => {
    const returnDeepLink = "https://demo.zkpassport.id/verified"
    const requestWithReturnLink = { ...request, returnDeepLink }
    mockSettings = withPassports([validPassport], validPassport.id)
    render(tree())

    await act(() => context.handleScannedCode(requestWithReturnLink, "install_referrer"))
    await expectReturnDeepLink(returnDeepLink)

    await act(() => context.handleScannedCode(requestWithReturnLink, "deeplink"))
    await expectReturnDeepLink(returnDeepLink)

    await act(() => context.handleScannedCode(requestWithReturnLink, "qr"))
    await expectReturnDeepLink(undefined)
  })

  it("opens the request with the first usable ID when the selected one is expired", async () => {
    mockSettings = withPassports([expiredPassport, validPassport], expiredPassport.id)
    render(tree())

    await act(() => context.handleScannedCode(request, "qr"))

    expect(mockUpdateSettings).toHaveBeenCalledWith({ activePassport: validPassport.id })
    await expectRequestOpenedWith(validPassport.id)
  })
})
