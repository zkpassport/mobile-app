import { chiplessPassportFromScan, isChiplessPassport, toMrzDate } from "@/lib/chiplessPassport"
import type { RegularPassportData } from "@/services/RegulaScanService"
import { VerificationMethod } from "@zkpassport/utils"

// The global test setup stubs the id helper; the real one is what the stored id comes from
const { getPassportUniqueId } = jest.requireActual("@/lib")

// A real TD3 MRZ with correct check digits
const MRZ =
  "P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\n" + "L898902C36UTO7408122F1204159ZE184226B<<<<<10"
// The TD1 sample of ICAO 9303 Part 5
const TD1_MRZ =
  "I<UTOD231458907<<<<<<<<<<<<<<<\n" +
  "7408122F1204159UTO<<<<<<<<<<<6\n" +
  "ERIKSSON<<ANNA<MARIA<<<<<<<<<<"

const scan = (overrides: Partial<RegularPassportData> = {}): RegularPassportData => ({
  surname: "DOE",
  givenNames: "JANE MARIE",
  documentNumber: "X1234567",
  nationalityCode: "FRA",
  issuingStateCode: "FRA",
  dateOfBirth: "01.02.1990",
  dateOfExpiry: "03.04.2030",
  sex: "F",
  mrz: MRZ,
  barcode: null,
  portrait: Buffer.from("png").toString("base64"),
  chip: false,
  ...overrides,
})

describe("toMrzDate", () => {
  it("turns the SDK's date formats into YYMMDD", () => {
    expect(toMrzDate("01.02.1990")).toBe("900201")
    expect(toMrzDate("3/4/2030")).toBe("300403")
    expect(toMrzDate("2030-04-03")).toBe("300403")
    expect(toMrzDate("300403")).toBe("300403")
    expect(toMrzDate(null)).toBe("")
    expect(toMrzDate("April 3")).toBe("")
  })
})

describe("chiplessPassportFromScan", () => {
  it("takes every field from the MRZ when one was read", () => {
    const passport = chiplessPassportFromScan(
      scan({ mrz: MRZ, surname: null, givenNames: null, documentNumber: null, sex: null }),
    )

    expect(passport.mrz).toBe(MRZ.replace("\n", ""))
    expect(passport.lastName).toBe("ERIKSSON")
    expect(passport.firstName).toBe("ANNA MARIA")
    expect(passport.name).toBe("ANNA MARIA ERIKSSON")
    expect(passport.passportNumber).toBe("L898902C3")
    expect(passport.nationality).toBe("UTO") // the MRZ is the only source, the printed fields never are
    expect(passport.dateOfBirth).toBe("740812")
    expect(passport.passportExpiry).toBe("120415")
    expect(passport.gender).toBe("F")
  })

  it("reads a card's three-line MRZ and builds its DG1 as a chip would hold it", () => {
    const card = chiplessPassportFromScan(scan({ mrz: TD1_MRZ }))
    expect(card.mrz).toBe(TD1_MRZ.replaceAll("\n", ""))
    expect(card.lastName).toBe("ERIKSSON")
    expect(card.firstName).toBe("ANNA MARIA")
    expect(card.passportNumber).toBe("D23145890")
    expect(card.nationality).toBe("UTO")
    expect(card.dateOfBirth).toBe("740812")
    expect(card.passportExpiry).toBe("120415")
    expect(card.gender).toBe("F")
    const dg1 = card.dataGroups[0].value
    expect(dg1.slice(0, 5)).toEqual([0x61, 0x5d, 0x5f, 0x1f, 0x5a])
    expect(dg1.length).toBe(95)
  })

  it("reads a card number that overflows into the optional data", () => {
    // ICAO 9303 Part 5's example of a 12-character number: 9 in place, the rest after a filler
    const card = chiplessPassportFromScan(
      scan({
        mrz:
          "I<UTOD23145890<7349<<<<<<<<<<<\n" +
          "3407127M9507122UTO<<<<<<<<<<<2\n" +
          "STEVENSON<<PETER<JOHN<<<<<<<<<",
      }),
    )
    expect(card.passportNumber).toBe("D23145890734")
    expect(card.lastName).toBe("STEVENSON")
  })

  it("refuses a scan without a readable MRZ, whatever was printed", () => {
    expect(() => chiplessPassportFromScan(scan({ mrz: null }))).toThrow("MRZ was not read")
    expect(() => chiplessPassportFromScan(scan({ mrz: "P<UTOERIKSSON" }))).toThrow(
      "MRZ was not read",
    )
    // The two-line TD2 layout has no circuit
    expect(() =>
      chiplessPassportFromScan(
        scan({ mrz: "I<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<\nD231458907UTO7408122F1204159<<<<<<<6" }),
      ),
    ).toThrow("MRZ was not read")
  })

  it("stores the portrait for the card and for face matching, and no chip data", () => {
    const passport = chiplessPassportFromScan(scan())

    expect(passport.photo).toBe(`data:image/png;base64,${scan().portrait}`)
    expect(passport.originalPhoto).toBe(scan().portrait)
    expect(passport.sod).toBeUndefined()
    // DG1 is the ICAO header followed by the MRZ, as a chip would hold it
    expect(passport.dataGroups).toHaveLength(1)
    expect(passport.dataGroups[0].groupNumber).toBe(1)
    expect(passport.dataGroups[0].value.slice(0, 5)).toEqual([0x61, 0x5b, 0x5f, 0x1f, 0x58])
    expect(Buffer.from(passport.dataGroups[0].value.slice(5)).toString("ascii")).toBe(passport.mrz)
    expect(passport.dataGroups[0].value).toHaveLength(93)
    expect(passport.chipAuthSupported).toBe(false)
    expect(isChiplessPassport(passport)).toBe(true)
  })

  it("gets the same id on every scan of the same passport", () => {
    const first = getPassportUniqueId(chiplessPassportFromScan(scan()))

    expect(first).toMatch(/^[0-9a-f]{64}$/)
    expect(getPassportUniqueId(chiplessPassportFromScan(scan()))).toBe(first)
    const otherName = MRZ.replace("ANNA<MARIA", "ANNA<MARIB")
    expect(getPassportUniqueId(chiplessPassportFromScan(scan({ mrz: otherName })))).not.toBe(first)
  })

  it("stores it under a key the master key gives, not a hash of the MRZ anyone could check", () => {
    const { sha256 } = jest.requireActual("@noble/hashes/sha2.js")
    const { bytesToHex, utf8ToBytes } = jest.requireActual("@noble/hashes/utils.js")
    const plainHash = (mrz: string) => bytesToHex(sha256(utf8ToBytes(mrz)))
    const passport = chiplessPassportFromScan(scan())
    expect(getPassportUniqueId(passport)).not.toBe(plainHash(passport.mrz))
    // A record saved before keeps the key it is stored under
    const { storageId: _, ...savedBefore } = passport as typeof passport & { storageId: string }
    expect(getPassportUniqueId(savedBefore)).toBe(plainHash(passport.mrz))
  })
})

describe("a driving licence", () => {
  const BARCODE =
    "@\n\x1e\rANSI 636014080102DL00410288ZC03290024DLDAQD1234567\nDCSDOE\nDACJANE\nDADMARIE\nDBB01151990\nDBA01152099\nDBC2\nDAJCA\nDCGUSA\r"

  it("is stored with the TD1 MRZ its barcode converts to, and no nationality", () => {
    const passport = chiplessPassportFromScan(scan({ mrz: null, barcode: BARCODE }))
    expect(passport.mrz.startsWith("DLUSAD1234567<<")).toBe(true)
    expect(passport.mrz).toHaveLength(90)
    expect(passport.passportNumber).toBe("D1234567")
    expect(passport.lastName).toBe("DOE")
    expect(passport.firstName).toBe("JANE MARIE")
    expect(passport.dateOfBirth).toBe("900115")
    // 2099 is past the lifetime date, so it is written as it and stays in the circuits' window
    expect(passport.passportExpiry).toBe("551231")
    expect(passport.nationality).toBe("")
    expect(passport.dataGroups[0].value.slice(0, 5)).toEqual([0x61, 0x5d, 0x5f, 0x1f, 0x5a])
    expect(passport.dataGroups[0].value).toHaveLength(95)
  })
})

describe("verification method of a camera-read passport", () => {
  it("records the attested capture scheme of this platform, iOS under jest", () => {
    const passport = chiplessPassportFromScan(scan())
    expect(passport.verificationMethod).toBe(VerificationMethod.ATTESTED_CAPTURE_IOS)
    expect(isChiplessPassport(passport)).toBe(true)
  })

  it("stores a national ID read from its printed text by the MRZ that text converts to", () => {
    const mrz =
      "IDCHN110105194<91231002X3<<<<<" +
      "4912311M5512315CHN<<<<<<<<<<<0" +
      "WANG<<XIAOMING<<<<<<<<<<<<<<<<"
    const passport = chiplessPassportFromScan({
      surname: "王",
      givenNames: "小明",
      documentNumber: "11010519491231002X",
      nationalityCode: null,
      issuingStateCode: "CHN",
      dateOfBirth: "31.12.1949",
      dateOfExpiry: "长期",
      sex: "M",
      mrz: null,
      barcode: null,
      printedMrz: mrz,
      portrait: null,
      chip: false,
    })
    expect(passport.mrz).toBe(mrz)
    expect(passport.passportNumber).toBe("11010519491231002X")
    expect(passport.nationality).toBe("CHN")
    expect(passport.lastName).toBe("WANG")
    expect(passport.passportExpiry).toBe("551231")
  })
})
