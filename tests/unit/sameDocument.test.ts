import { findSameDocument } from "@/lib/sameDocument"

const td3 = (country: string, number: string, dob: string, expiry: string) =>
  `P<${country}DOE<<JANE${"<".repeat(34)}${number}0${country}${dob}0F${expiry}0${"<".repeat(15)}0`

const extract = (mrz: string) => ({
  documentNumber: mrz.slice(44, 53),
  dateOfBirth: mrz.slice(57, 63),
})

describe("findSameDocument", () => {
  const passport = td3("UTO", "X12345678", "900201", "300403")

  it("matches a stored ID of the same document whichever way it was read", () => {
    const stored = {
      chip: { mrz: passport, sod: {} },
      camera: { mrz: td3("UTO", "X12345678", "900201", "300408") },
    } as any
    expect(findSameDocument(passport, stored, extract)).toEqual([
      { id: "chip", passport: stored.chip, cameraRead: false },
      { id: "camera", passport: stored.camera, cameraRead: true },
    ])
  })

  it("keeps documents with another number, birth date or issuer apart", () => {
    const stored = {
      renewed: { mrz: td3("UTO", "Y98765432", "900201", "350403") },
      other: { mrz: td3("UTO", "X12345678", "910201", "300403") },
      abroad: { mrz: td3("FRA", "X12345678", "900201", "300403") },
    } as any
    expect(findSameDocument(passport, stored, extract)).toEqual([])
  })
})
