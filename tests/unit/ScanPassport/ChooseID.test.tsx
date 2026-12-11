import React from "react"
import { render, fireEvent } from "@testing-library/react-native"
import { ChooseIDTypeView } from "@/components/ScanPassport/ChooseID"
import { DocumentType } from "@/types/DocumentInfo"
import { t } from "i18next"
import type { CoverageDecision } from "@zkpassport/utils"
import { VerificationMethod, VerificationTier } from "@zkpassport/utils"

jest.mock("@/assets/images/icons/PassportIcon", () => ({
  PassportIcon: () => "PassportIcon",
}))
jest.mock("@/assets/images/icons/IDCardIcon", () => ({
  IDCardIcon: () => "IDCardIcon",
}))
jest.mock("@/assets/images/icons/ResidencePermitIcon", () => ({
  ResidencePermitIcon: () => "ResidencePermitIcon",
}))
jest.mock(
  "react-native-country-flag",
  () =>
    function CountryFlag({ isoCode, size }: { isoCode: string; size: number }) {
      const { Text } = jest.requireActual("react-native")
      return <Text>{`flag-${isoCode}-${size}`}</Text>
    },
)

const mockDecide = jest.fn()
const mockOptions = jest.fn()
jest.mock("@/lib/documentCoverage", () => ({
  countryOptions: (held: string[] = []) => [
    { code: "IND", name: "India", suggested: held.includes("IND") },
    { code: "GBR", name: "United Kingdom" },
  ],
  countryName: (code: string) => (code === "IND" ? "India" : code),
  coverageTypeOf: jest.requireActual("@/lib/documentCoverage").coverageTypeOf,
  decideForDocument: (...args: unknown[]) => mockDecide(...args),
  documentOptions: (...args: unknown[]) => mockOptions(...args),
}))

const decision = (overrides: Partial<CoverageDecision>): CoverageDecision => ({
  outcome: "proceed",
  paths: [],
  refusedByPolicy: [],
  chip: "unknown",
  chipVerifiable: false,
  documents: [],
  ...overrides,
})
const unknown = decision({ outcome: "unknown" })
const nfc = { method: "nfc" as const, scheme: VerificationMethod.ICAO_CHIP, verifiable: true }
const camera = {
  method: "camera" as const,
  scheme: VerificationMethod.ATTESTED_CAPTURE_IOS,
  verifiable: true,
}
const allOptions = [
  { idType: DocumentType.PASSPORT, name: "Passport", decision: unknown },
  { idType: DocumentType.ID_CARD, name: "National ID", decision: unknown },
  { idType: DocumentType.RESIDENCE_PERMIT, name: "Residence permit", decision: unknown },
]

describe("ChooseIDTypeView", () => {
  const onBack = jest.fn()
  const onSelectIDType = jest.fn()
  const onNoEPassport = jest.fn()
  const onAddAnyway = jest.fn()

  const renderView = (props: Partial<React.ComponentProps<typeof ChooseIDTypeView>> = {}) =>
    render(
      <ChooseIDTypeView
        onBack={onBack}
        onSelectIDType={onSelectIDType}
        onNoEPassport={onNoEPassport}
        onAddAnyway={onAddAnyway}
        {...props}
      />,
    )

  beforeEach(() => {
    jest.clearAllMocks()
    mockDecide.mockReturnValue(unknown)
    mockOptions.mockReturnValue(allOptions)
  })

  describe("country step", () => {
    it("asks for the issuing country first and lists its documents after", () => {
      const { getByText, queryByText } = renderView()
      expect(getByText(t("scanning.chooseCountry.title"))).toBeTruthy()
      expect(queryByText(t("scanning.chooseIDType.title"))).toBeNull()

      fireEvent.press(getByText("India"))
      expect(mockOptions).toHaveBeenCalledWith("IND", null)
      expect(getByText(t("scanning.chooseIDType.title"))).toBeTruthy()
      expect(getByText("scanning.chooseIDType.issuedBy")).toBeTruthy()
      expect(getByText("Passport")).toBeTruthy()
      expect(getByText("National ID")).toBeTruthy()
      expect(getByText("Residence permit")).toBeTruthy()
    })

    it("lists the IDs verified at the highest tier first, marked as recommended", () => {
      mockOptions.mockReturnValue([
        {
          idType: DocumentType.RESIDENCE_PERMIT,
          name: "Residence permit",
          decision: decision({ paths: [camera], chip: "none" }),
        },
        {
          idType: DocumentType.ID_CARD,
          name: "National ID",
          decision: decision({ outcome: "ask_chip", chip: "mixed" }),
        },
        {
          idType: DocumentType.PASSPORT,
          name: "Passport",
          decision: decision({ paths: [nfc, camera], chip: "all", chipVerifiable: true }),
        },
      ])
      const { getByText, getAllByText, toJSON } = renderView()
      fireEvent.press(getByText("India"))

      expect(getAllByText(t("scanning.chooseIDType.recommended"))).toHaveLength(2)
      const screen = JSON.stringify(toJSON())
      const position = (name: string) => screen.indexOf(`"${name}"`)
      expect(position("National ID")).toBeLessThan(position("Passport"))
      expect(position("Passport")).toBeLessThan(position("Residence permit"))
    })

    it("heads the suggested countries apart from the rest, but not in a search", () => {
      const { getByText, queryByText, getByTestId } = renderView({ heldCountries: ["IND"] })
      expect(getByText(t("scanning.chooseCountry.suggested"))).toBeTruthy()
      expect(getByText(t("scanning.chooseCountry.allCountries"))).toBeTruthy()

      fireEvent.changeText(getByTestId("country-search"), "ind")
      expect(queryByText(t("scanning.chooseCountry.suggested"))).toBeNull()
    })

    it("filters the countries by the search", () => {
      const { getByTestId, queryByText } = renderView()
      fireEvent.changeText(getByTestId("country-search"), "united")
      expect(queryByText("India")).toBeNull()
      expect(queryByText("United Kingdom")).toBeTruthy()
    })

    it("goes back from the country step, and from the list to the country step", () => {
      const { getByText } = renderView()
      fireEvent.press(getByText(t("scanning.back")))
      expect(onBack).toHaveBeenCalled()

      fireEvent.press(getByText("India"))
      fireEvent.press(getByText(t("scanning.back")))
      expect(getByText(t("scanning.chooseCountry.title"))).toBeTruthy()
    })

    it("skips the country step when the hosted page already asked", () => {
      const { getByText } = renderView({ initialChoice: { country: "IND" } })
      expect(getByText(t("scanning.chooseIDType.title"))).toBeTruthy()
    })

    it("marks each document with the country's flag", () => {
      const { getAllByText } = renderView({ initialChoice: { country: "IND" } })
      expect(getAllByText("flag-IN-12")).toHaveLength(allOptions.length)
    })

    it("lists only what can be read, with a way out for the rest", () => {
      mockOptions.mockReturnValue([allOptions[0]])
      const { getByText, queryByText } = renderView()
      fireEvent.press(getByText("India"))
      expect(getByText("Passport")).toBeTruthy()
      expect(queryByText("National ID")).toBeNull()

      fireEvent.press(getByText(t("scanning.chooseIDType.noneOfThese")))
      expect(getByText("scanning.chooseIDType.none.title")).toBeTruthy()
      fireEvent.press(getByText(t("scanning.chooseIDType.none.chooseCountry")))
      expect(getByText(t("scanning.chooseCountry.title"))).toBeTruthy()
    })

    it("says so when none of a country's documents can be read", () => {
      mockOptions.mockReturnValue([])
      const { getByText } = renderView()
      fireEvent.press(getByText("India"))
      expect(getByText("scanning.chooseIDType.none.emptyTitle")).toBeTruthy()
    })

    it("lets a waiting request go when the user has nothing it can use", () => {
      mockOptions.mockReturnValue([allOptions[0]])
      const onNoneForRequest = jest.fn()
      const { getByText } = renderView({ requestDomain: "example.com", onNoneForRequest })
      fireEvent.press(getByText("India"))
      fireEvent.press(getByText(t("scanning.chooseIDType.noneOfThese")))
      fireEvent.press(getByText(t("scanning.chooseIDType.none.close")))
      expect(onNoneForRequest).toHaveBeenCalled()
    })
  })

  describe("passport paths", () => {
    const choose = (view: ReturnType<typeof renderView>) => {
      fireEvent.press(view.getByText("India"))
      fireEvent.press(view.getByText("Passport"))
    }

    it("takes the chip path when the table says so, without the chip question", () => {
      const chosen = decision({ paths: [nfc, camera], chip: "all", chipVerifiable: true })
      mockDecide.mockReturnValue(chosen)
      const view = renderView({ allowedVerificationMethods: [VerificationTier.GOVERNMENT_SIGNED] })
      choose(view)
      expect(mockDecide).toHaveBeenCalledWith(
        { country: "IND", documentType: "passport", hasChip: undefined },
        [VerificationTier.GOVERNMENT_SIGNED],
      )
      expect(onSelectIDType).toHaveBeenCalledWith(DocumentType.PASSPORT, chosen)
      expect(view.queryByText(t("modals.checkPassport.yesIHaveIt"))).toBeNull()
    })

    it("takes the camera path when the passport has no chip", () => {
      const chosen = decision({ paths: [camera], chip: "none" })
      mockDecide.mockReturnValue(chosen)
      const view = renderView()
      choose(view)
      expect(onNoEPassport).toHaveBeenCalledWith(DocumentType.PASSPORT, chosen)
      expect(onSelectIDType).not.toHaveBeenCalled()
    })

    it("asks about the chip when the country has both kinds, and decides with the answer", () => {
      mockDecide.mockReturnValueOnce(decision({ outcome: "ask_chip", chip: "mixed" }))
      const chosen = decision({ paths: [nfc], chip: "all", chipVerifiable: true })
      mockDecide.mockReturnValueOnce(chosen)
      const view = renderView()
      choose(view)
      expect(view.getByText(t("modals.checkPassport.yesIHaveIt"))).toBeTruthy()
      fireEvent.press(view.getByText(t("modals.checkPassport.yesIHaveIt")))
      expect(mockDecide).toHaveBeenLastCalledWith(
        { country: "IND", documentType: "passport", hasChip: true },
        null,
      )
      expect(onSelectIDType).toHaveBeenCalledWith(DocumentType.PASSPORT, chosen)
    })

    it("takes the camera path when the answer is no chip", () => {
      mockDecide.mockReturnValueOnce(decision({ outcome: "ask_chip", chip: "mixed" }))
      const chosen = decision({ paths: [camera], chip: "none" })
      mockDecide.mockReturnValueOnce(chosen)
      const view = renderView()
      choose(view)
      fireEvent.press(view.getByText(t("modals.checkPassport.noIDontHaveIt")))
      expect(mockDecide).toHaveBeenLastCalledWith(
        { country: "IND", documentType: "passport", hasChip: false },
        null,
      )
      expect(onNoEPassport).toHaveBeenCalledWith(DocumentType.PASSPORT, chosen)
    })

    it("skips the chip question when the hosted page already asked", () => {
      const chosen = decision({ paths: [camera], chip: "none" })
      mockDecide.mockReturnValue(chosen)
      const view = renderView({ initialChoice: { country: "IND", hasChip: false } })
      fireEvent.press(view.getByText("Passport"))
      expect(mockDecide).toHaveBeenCalledWith(
        { country: "IND", documentType: "passport", hasChip: false },
        null,
      )
      expect(onNoEPassport).toHaveBeenCalledWith(DocumentType.PASSPORT, chosen)
    })

    it("explains a chipless passport the request can't use and offers to add it anyway", () => {
      const chosen = decision({
        outcome: "rejected_by_policy",
        chip: "none",
        refusedByPolicy: [camera],
      })
      mockDecide.mockReturnValue(chosen)
      const view = renderView({
        allowedVerificationMethods: [VerificationTier.GOVERNMENT_SIGNED],
        requestDomain: "demo.zkpassport.id",
      })
      choose(view)
      expect(view.getByText("scanning.chooseIDType.blocked.chipless.title")).toBeTruthy()
      expect(onSelectIDType).not.toHaveBeenCalled()
      expect(onNoEPassport).not.toHaveBeenCalled()

      fireEvent.press(view.getByText("scanning.chooseIDType.blocked.addAnyway"))
      expect(onAddAnyway).toHaveBeenCalledWith(DocumentType.PASSPORT, chosen)
    })

    it("explains a chip we can't verify when the request wants a chip", () => {
      mockDecide.mockReturnValue(
        decision({ outcome: "rejected_by_policy", chip: "all", chipVerifiable: false }),
      )
      const view = renderView({ allowedVerificationMethods: [VerificationTier.GOVERNMENT_SIGNED] })
      choose(view)
      expect(view.getByText("scanning.chooseIDType.blocked.chipUnverifiable.title")).toBeTruthy()
    })

    it("explains an unsupported passport and leads back to the list", () => {
      mockDecide.mockReturnValue(decision({ outcome: "unsupported" }))
      const view = renderView()
      choose(view)
      expect(view.getByText("scanning.chooseIDType.blocked.unsupported.title")).toBeTruthy()
      expect(view.queryByText("scanning.chooseIDType.blocked.addAnyway")).toBeNull()
      fireEvent.press(view.getByText(t("chooseAnotherID")))
      expect(view.getByText(t("scanning.chooseIDType.title"))).toBeTruthy()
    })

    it("falls back to the chip question for a country the table doesn't know", () => {
      const view = renderView()
      choose(view)
      expect(view.getByText(t("modals.checkPassport.yesIHaveIt"))).toBeTruthy()
      fireEvent.press(view.getByText(t("modals.checkPassport.yesIHaveIt")))
      expect(onSelectIDType).toHaveBeenCalledWith(DocumentType.PASSPORT)
    })

    it("offers every kind and the chip question when the country is not listed", () => {
      const view = renderView()
      fireEvent.press(view.getByText(t("scanning.chooseCountry.notListed")))
      expect(view.queryByText(t("scanning.chooseIDType.noneOfThese"))).toBeNull()
      fireEvent.press(view.getByText(t("scanning.chooseIDType.passport.title")))
      expect(mockDecide).not.toHaveBeenCalled()
      fireEvent.press(view.getByText(t("modals.checkPassport.noIDontHaveIt")))
      expect(onNoEPassport).toHaveBeenCalledWith(DocumentType.PASSPORT)
    })
  })

  describe("cards", () => {
    it("reads a card without a chip by camera, even from a country not listed", () => {
      const view = renderView()
      fireEvent.press(view.getByText(t("scanning.chooseCountry.notListed")))
      fireEvent.press(view.getByText(t("scanning.chooseIDType.idCard.title")))
      fireEvent.press(view.getByText(t("modals.checkPassport.noIDontHaveIt")))
      expect(onNoEPassport).toHaveBeenCalledWith(DocumentType.ID_CARD)
    })

    it("asks about the chip of a card and takes the chip path on yes", () => {
      mockDecide.mockReturnValueOnce(decision({ outcome: "ask_chip", chip: "mixed" }))
      const chosen = decision({ paths: [nfc, camera], chip: "all", chipVerifiable: true })
      mockDecide.mockReturnValueOnce(chosen)
      const { getByText } = renderView()
      fireEvent.press(getByText("India"))
      fireEvent.press(getByText("National ID"))
      expect(getByText(t("modals.checkPassport.title.idCard"))).toBeTruthy()
      fireEvent.press(getByText(t("modals.checkPassport.yesIHaveIt")))
      expect(onSelectIDType).toHaveBeenCalledWith(DocumentType.ID_CARD, chosen)
    })
  })
})
