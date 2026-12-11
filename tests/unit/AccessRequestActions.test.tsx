import React from "react"
import { render } from "@testing-library/react-native"
import { AccessRequestActions } from "@/components/AccessRequest/AccessRequestActions"
import { t } from "i18next"

jest.mock("expo-haptics", () => ({
  notificationAsync: jest.fn(),
  NotificationFeedbackType: { Success: "success" },
}))

describe("AccessRequestActions", () => {
  it("says the ID stays on the phone above the slider", () => {
    const { getByText } = render(
      <AccessRequestActions
        onConfirm={jest.fn()}
        onCancel={jest.fn()}
        isDomainVerified
        canContinue
      />,
    )

    expect(getByText(t("idNeverLeavesPhone"))).toBeTruthy()
    expect(getByText(t("slideToVerify"))).toBeTruthy()
  })

  it("leaves it out when the request can only be closed", () => {
    const { queryByText, getByText } = render(
      <AccessRequestActions onConfirm={jest.fn()} onCancel={jest.fn()} canContinue={false} />,
    )

    expect(queryByText(t("idNeverLeavesPhone"))).toBeNull()
    expect(getByText(t("close"))).toBeTruthy()
  })
})
