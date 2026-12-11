import React from "react"
import { Text } from "react-native"
import { act, render } from "@testing-library/react-native"
import { ModalPortalProvider } from "@/components/Modals/ModalPortalProvider"
import { ModalWrapper } from "@/components/Modals/ModalWrapper"

jest.unmock("@/components/Modals/ModalPortalProvider")
jest.unmock("@/components/Modals/ModalWrapper")

const Screen = ({ visible }: { visible: boolean }) => (
  <ModalPortalProvider>
    <ModalWrapper visible={visible} animationType="slide">
      <Text>Sheet</Text>
    </ModalWrapper>
  </ModalPortalProvider>
)

describe("ModalWrapper", () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  it("stays visible when reopened during its close animation", () => {
    jest.useFakeTimers()
    const { rerender, queryAllByText } = render(<Screen visible />)

    rerender(<Screen visible={false} />)
    rerender(<Screen visible />)
    act(() => {
      jest.runAllTimers()
    })

    expect(queryAllByText("Sheet")).toHaveLength(1)
  })
})
