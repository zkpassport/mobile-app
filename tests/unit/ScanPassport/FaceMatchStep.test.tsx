import React from "react"
import { render, fireEvent, waitFor } from "@testing-library/react-native"
import { t } from "i18next"
import { FaceMatchStep } from "@/components/ScanPassport/FaceMatchStep"
import { checkCameraPermission } from "@/lib/permissions"

const mockAttestFaceScan = jest.fn()
const mockReportError = jest.fn()
const mockScan = { faceprint: [], cosineAvgSimilarity: 0.8, cosineThreshold: 0.5 }

jest.mock("@/services/facematch/attestation", () => ({
  attestFaceScan: (...args: any[]) => mockAttestFaceScan(...args),
}))

jest.mock("@/context/ErrorContext", () => ({
  useError: () => ({ reportError: mockReportError }),
}))

jest.mock("@/lib/permissions", () => ({
  checkCameraPermission: jest.fn(),
}))

jest.mock("@/components/facematch/FaceMatch", () => ({
  __esModule: true,
  default: ({ onComplete, onCancel }: any) => {
    const React = require("react")
    const { View, TouchableOpacity, Text } = require("react-native")
    return React.createElement(
      View,
      null,
      React.createElement(
        TouchableOpacity,
        { onPress: () => onComplete(mockScan) },
        React.createElement(Text, null, "Finish scan"),
      ),
      React.createElement(
        TouchableOpacity,
        { onPress: onCancel },
        React.createElement(Text, null, "Close scan"),
      ),
    )
  },
}))

const subject = { id: "passport", photo: "cGhvdG8=", photoHash: new Uint8Array(32) }

const renderStep = (required = false) => {
  const onDone = jest.fn()
  return {
    onDone,
    ...render(<FaceMatchStep subject={subject} onDone={onDone} required={required} />),
  }
}

describe("FaceMatchStep", () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(checkCameraPermission as jest.Mock).mockResolvedValue(true)
  })

  it("confirms the step that led here on its intro", () => {
    const { getByText } = render(
      <FaceMatchStep subject={subject} onDone={jest.fn()} notice="ID read" />,
    )
    expect(getByText("ID read")).toBeTruthy()
    expect(getByText(t("facematch.onboarding.title"))).toBeTruthy()
  })

  it("says why the scan is needed when the ID can't be used without it", () => {
    expect(renderStep(true).getByText(t("facematch.onboarding.descriptionRequired"))).toBeTruthy()
    expect(renderStep(false).getByText(t("facematch.onboarding.description"))).toBeTruthy()
  })

  it("attests a finished scan in strict mode, then ends the step", async () => {
    mockAttestFaceScan.mockResolvedValue({})
    const { getByText, onDone } = renderStep()

    fireEvent.press(getByText(t("facematch.onboarding.start")))
    await waitFor(() => expect(getByText("Finish scan")).toBeDefined())
    fireEvent.press(getByText("Finish scan"))

    await waitFor(() => expect(onDone).toHaveBeenCalledWith("attested"))
    expect(mockAttestFaceScan).toHaveBeenCalledWith({ subject, scan: mockScan, mode: "strict" })
  })

  it("keeps the scan screen up until the attestation finishes", async () => {
    let finishAttestation = () => {}
    mockAttestFaceScan.mockReturnValue(
      new Promise<void>((resolve) => (finishAttestation = () => resolve())),
    )
    const { getByText, onDone } = renderStep()

    fireEvent.press(getByText(t("facematch.onboarding.start")))
    await waitFor(() => expect(getByText("Finish scan")).toBeDefined())
    fireEvent.press(getByText("Finish scan"))

    await waitFor(() => expect(mockAttestFaceScan).toHaveBeenCalled())
    expect(getByText("Finish scan")).toBeDefined()
    expect(onDone).not.toHaveBeenCalled()

    finishAttestation()
    await waitFor(() => expect(onDone).toHaveBeenCalled())
  })

  it("keeps the scan after a failed attestation, so trying again does not scan again", async () => {
    mockAttestFaceScan.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({})
    const { getByText, onDone } = renderStep()

    fireEvent.press(getByText(t("facematch.onboarding.start")))
    await waitFor(() => expect(getByText("Finish scan")).toBeDefined())
    fireEvent.press(getByText("Finish scan"))

    await waitFor(() => expect(getByText(t("facematch.onboarding.failedTitle"))).toBeDefined())
    expect(onDone).not.toHaveBeenCalled()

    fireEvent.press(getByText(t("tryAgain")))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(mockAttestFaceScan).toHaveBeenLastCalledWith({
      subject,
      scan: mockScan,
      mode: "strict",
    })
  })

  it("offers skipping only after the user closes the camera", async () => {
    const { getByText, queryByText, onDone } = renderStep()
    expect(queryByText(t("facematch.onboarding.skip"))).toBeNull()

    fireEvent.press(getByText(t("facematch.onboarding.start")))
    await waitFor(() => expect(getByText("Close scan")).toBeDefined())
    fireEvent.press(getByText("Close scan"))
    fireEvent.press(getByText(t("facematch.onboarding.skip")))

    expect(onDone).toHaveBeenCalledWith("skipped")
    expect(mockAttestFaceScan).not.toHaveBeenCalled()
  })

  it("offers skipping when camera access is denied", async () => {
    ;(checkCameraPermission as jest.Mock).mockResolvedValue(false)
    const { getByText, onDone } = renderStep()

    fireEvent.press(getByText(t("facematch.onboarding.start")))
    await waitFor(() => expect(getByText(t("facematch.onboarding.skip"))).toBeDefined())
    fireEvent.press(getByText(t("facematch.onboarding.skip")))

    expect(onDone).toHaveBeenCalled()
  })

  it("offers cancelling, never skipping, when the face scan is required", async () => {
    mockAttestFaceScan.mockRejectedValueOnce(new Error("offline"))
    const { getByText, queryByText, onDone } = renderStep(true)
    expect(getByText(t("cancel"))).toBeDefined()

    fireEvent.press(getByText(t("facematch.onboarding.start")))
    await waitFor(() => expect(getByText("Close scan")).toBeDefined())
    fireEvent.press(getByText("Close scan"))
    expect(queryByText(t("facematch.onboarding.skip"))).toBeNull()

    fireEvent.press(getByText(t("facematch.onboarding.start")))
    await waitFor(() => expect(getByText("Finish scan")).toBeDefined())
    fireEvent.press(getByText("Finish scan"))
    await waitFor(() => expect(getByText(t("facematch.onboarding.failedTitle"))).toBeDefined())
    expect(queryByText(t("facematch.onboarding.skip"))).toBeNull()

    fireEvent.press(getByText(t("cancel")))
    expect(onDone).toHaveBeenCalledWith("cancelled")
  })
})
