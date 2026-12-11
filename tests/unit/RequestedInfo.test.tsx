import React from "react"
import { render, fireEvent } from "@testing-library/react-native"
import { RequestedInfo } from "@/components/AccessRequest/RequestedInfo"
import { emptyRequestedItems, RequestedItems } from "@/lib/requestedItems"

function renderInfo(items: Partial<RequestedItems>) {
  return render(
    <RequestedInfo items={{ ...emptyRequestedItems(), ...items }} recipient="Test Service" />,
  )
}

describe("RequestedInfo", () => {
  it("shows shared values, checks and attached data together", () => {
    const { getByText } = renderInfo({
      shared: [{ label: "First name", value: "Robert" }],
      checks: [
        { label: "You are 18 or older", status: "met" },
        { label: "You are not on a sanctions list", status: "pending" },
        { label: "Your nationality is accepted", status: "notMet", detail: "Accepted: France" },
      ],
      attached: [{ label: "Wallet", value: "0x1234567890123456789012345678901234567890" }],
    })

    expect(getByText("First name")).toBeTruthy()
    expect(getByText("Robert")).toBeTruthy()
    expect(getByText("You are 18 or older")).toBeTruthy()
    expect(getByText("0x1234567890123456789012345678901234567890")).toBeTruthy()
  })

  it("renders with nothing requested", () => {
    const { queryByText } = renderInfo({})

    expect(queryByText("requested.checksTitle")).toBeNull()
  })

  it("shows only the checks section when nothing is revealed", () => {
    const { getByText, queryByText } = renderInfo({
      checks: [{ label: "You are 18 or older", status: "met" }],
    })

    expect(getByText("requested.checksTitle")).toBeTruthy()
    expect(queryByText("requested.sharedTitle")).toBeNull()
  })

  it("opens a detail on press and starts open for a check that is not met", () => {
    const { getByText, queryByText } = renderInfo({
      checks: [
        { label: "Your nationality is accepted", status: "met", detail: "Accepted: France" },
        { label: "You are 18 or older", status: "notMet", detail: "They ask for 21 or older" },
      ],
    })

    expect(queryByText("Accepted: France")).toBeNull()
    expect(getByText("They ask for 21 or older")).toBeTruthy()

    fireEvent.press(getByText("Your nationality is accepted"))
    expect(getByText("Accepted: France")).toBeTruthy()
  })
})
