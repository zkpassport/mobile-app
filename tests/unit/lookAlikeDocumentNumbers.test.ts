import { lookAlikeDocumentNumbers } from "@/lib/lookAlikeDocumentNumbers"
import MrzScanService from "@/services/MrzScanService"

describe("lookAlikeDocumentNumbers", () => {
  it("gives the readings with one changed character first", () => {
    expect(lookAlikeDocumentNumbers("G2X6")).toEqual(["62X6", "G2XG", "62XG"])
  })

  it("gives only readings with the same check digit", () => {
    const mrzService = MrzScanService.getInstance()
    const documentNumber = "L8G8S02J4"
    const readings = lookAlikeDocumentNumbers(documentNumber)

    expect(readings.length).toBeGreaterThan(0)
    expect(new Set(readings.map((reading) => mrzService.calculateCheckDigit(reading)))).toEqual(
      new Set([mrzService.calculateCheckDigit(documentNumber)]),
    )
  })
})
