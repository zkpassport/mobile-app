import {
  latinName,
  parsePrintedDate,
  printedIdExpiry,
  printedIdMrz,
  type PrintedIdText,
} from "@/lib/printedId"

const CHINA: PrintedIdText = {
  issuingStateCode: "CHN",
  nationalityCode: null,
  documentNumber: "11010519491231002X",
  surname: "WANG",
  givenNames: "XIAOMING",
  surnameAndGivenNames: null,
  dateOfBirth: "31.12.1949",
  dateOfExpiry: "长期",
  sex: "M",
}

describe("national IDs read from their printed text", () => {
  it("reads dates as the SDK writes them, partial ones and lifetime ones", () => {
    expect(parsePrintedDate("31.12.1949")).toEqual({ day: 31, month: 12, year: 1949 })
    expect(parsePrintedDate("1949-12-31")).toEqual({ year: 1949, month: 12, day: 31 })
    expect(parsePrintedDate("00.00.1985")).toEqual({ year: 1985 })
    expect(parsePrintedDate("06.2031")).toEqual({ month: 6, year: 2031 })
    expect(parsePrintedDate("1985")).toEqual({ year: 1985 })
    for (const lifetime of ["长期", "SEUMUR HIDUP", "Unlimited", "бессрочно"]) {
      expect(parsePrintedDate(lifetime)).toEqual({ lifetime: true })
    }
    expect(parsePrintedDate("")).toEqual({})
    expect(parsePrintedDate("soon")).toEqual({})
  })

  it("completes only parts the card doesn't print, never ones the scan didn't read", () => {
    // Unread digits come back as "?": the date is missing and the card is refused, rather than
    // completed, so another scan reading the whole date can't give it a second nullifier
    expect(parsePrintedDate("??.03.1985")).toEqual({})
    expect(parsePrintedDate("1?.03.1985")).toEqual({})
    expect(parsePrintedDate("12.??.1985")).toEqual({})
    // "00" is a part the card leaves out, which the SDK writes as zeros
    expect(parsePrintedDate("00.03.1985")).toEqual({ month: 3, year: 1985 })
  })

  it("keeps a name only in Latin script", () => {
    expect(latinName("Wang Xiaoming")).toBe("Wang Xiaoming")
    expect(latinName("José O'Neil-Ruíz")).toBe("José O'Neil-Ruíz")
    expect(latinName("王小明")).toBe("")
    expect(latinName("Иванов")).toBe("")
  })

  it("builds the card's MRZ: a lifetime card gets the fixed far expiry", () => {
    const result = printedIdMrz(CHINA, "issuer")
    expect("mrz" in result && result.mrz.slice(0, 5)).toBe("IDCHN")
    expect("mrz" in result && printedIdExpiry(result.mrz)).toBe("551231")
    expect("mrz" in result && result.mrz.slice(45, 48)).toBe("CHN")
  })

  it("takes the whole name from one field when the card has no separate ones", () => {
    const result = printedIdMrz(
      { ...CHINA, surname: null, givenNames: null, surnameAndGivenNames: "WANG XIAOMING" },
      "issuer",
    )
    expect("mrz" in result && result.mrz.slice(60)).toBe("WANG<XIAOMING".padEnd(30, "<"))
  })

  it("a card also issued to residents takes the nationality it prints", () => {
    const uae = { ...CHINA, issuingStateCode: "ARE", nationalityCode: "IND" }
    const result = printedIdMrz(uae, "printed")
    expect("mrz" in result && result.mrz.slice(45, 48)).toBe("IND")
  })

  it("says why a card can't be used", () => {
    expect(printedIdMrz({ ...CHINA, surname: "王", givenNames: "小明" }, "issuer")).toEqual({
      error: "The ID has no name",
    })
    expect(printedIdMrz({ ...CHINA, dateOfExpiry: null }, "issuer")).toEqual({
      error: "The ID has no expiry date",
    })
    expect(printedIdMrz({ ...CHINA, issuingStateCode: null }, "issuer")).toEqual({
      error: "no issuing country",
    })
  })
})
