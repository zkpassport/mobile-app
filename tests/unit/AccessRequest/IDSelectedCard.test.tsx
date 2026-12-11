import React from "react"
import { render, fireEvent } from "@testing-library/react-native"
import { t } from "i18next"
import { IDSelectedCard } from "@/components/AccessRequest/IDSelectedCard"

jest.mock("@/services/MrzScanService", () => ({
  MrzScanService: { getInstance: () => ({ isExpired: () => false }) },
}))

const john = { mrz: "P<FRASMITH<<JOHN", name: "John Smith", nationality: "FRA", sod: {} } as any
const jane = { mrz: "I<FRADOE<<JANE", name: "Jane Doe", nationality: "FRA", sod: undefined } as any
const passports = { john, jane }

describe("IDSelectedCard", () => {
  it("marks an ID the request can't use and does not select it", () => {
    const onSelect = jest.fn()
    const { getByText, queryByText } = render(
      <IDSelectedCard
        passport={john}
        passports={passports}
        onSelect={onSelect}
        isAccepted={(p) => p.sod !== undefined}
      />,
    )
    fireEvent.press(getByText("John Smith"))
    expect(getByText(t("IDSelectedCard.notAccepted"))).toBeTruthy()
    fireEvent.press(getByText("Jane Doe"))
    expect(onSelect).not.toHaveBeenCalled()
    expect(queryByText(t("expired"))).toBeNull()
  })

  it("selects an ID the request accepts", () => {
    const onSelect = jest.fn()
    const { getByText, queryByText } = render(
      <IDSelectedCard
        passport={john}
        passports={passports}
        onSelect={onSelect}
        isAccepted={() => true}
      />,
    )
    fireEvent.press(getByText("John Smith"))
    expect(queryByText(t("IDSelectedCard.notAccepted"))).toBeNull()
    fireEvent.press(getByText("Jane Doe"))
    expect(onSelect).toHaveBeenCalledWith("jane")
  })
})
