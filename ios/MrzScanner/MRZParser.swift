import Foundation

/// Accepts an MRZ only when its check digits pass exactly as read. Nothing is guessed, because a wrong
/// value passes a check digit 1 time in 10. The App Clip checks the same three check digits.
enum MRZParser {
    static let td3LineLength = 44
    static let td1LineLength = 30
    private static let mrzCharacters = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<")
    private static let digitShapes: [Character: Character] = [
        "O": "0", "Q": "0", "D": "0", "I": "1", "L": "1",
        "Z": "2", "B": "8", "S": "5", "G": "6",
    ]

    /// The MRZ lines joined by line breaks, or nil. Lines are read top to bottom and must have the exact length.
    static func parse(_ lines: [String]) -> String? {
        let cleaned = lines.compactMap(clean)
        return parseTD3(cleaned) ?? parseTD1(cleaned)
    }

    /// The line without spaces, or nil when it has a character an MRZ cannot have
    static func clean(_ line: String) -> String? {
        let text = line.uppercased().replacingOccurrences(of: " ", with: "").replacingOccurrences(of: "«", with: "<")
        return text.allSatisfy(mrzCharacters.contains) ? text : nil
    }

    // Line 2: document number at 0-8 with its check digit at 9, birth date at 13-18 with 19,
    // expiry date at 21-26 with 27. Line 1 starts with P.
    private static func parseTD3(_ lines: [String]) -> String? {
        for i in lines.indices.dropFirst() {
            let first = Array(lines[i - 1]), second = Array(lines[i])
            guard first.count == td3LineLength, second.count == td3LineLength, first[0] == "P",
                  let birthDate = date(second[13...18], second[19], unknownParts: true),
                  let expiryDate = date(second[21...26], second[27]),
                  passes(second[0...8], second[9]),
                  // A filler inside the number is a misread: K and < give the same check digit
                  !second[0...8].drop(while: { $0 != "<" }).contains(where: { $0 != "<" }) else { continue }
            let fixedSecond = String(second[0..<13]) + birthDate + String(second[19..<21]) + expiryDate + String(second[27...])
            return lines[i - 1] + "\n" + fixedSecond
        }
        return nil
    }

    // Line 1: document number at 5-13 with its check digit at 14. Line 2: birth date at 0-5 with
    // its check digit at 6, expiry date at 8-13 with 14. Line 3 holds the names.
    private static func parseTD1(_ lines: [String]) -> String? {
        for i in lines.indices.dropFirst().dropLast() {
            let first = Array(lines[i - 1]), second = Array(lines[i]), third = lines[i + 1]
            guard [first.count, second.count, third.count].allSatisfy({ $0 == td1LineLength }),
                  "ACIX".contains(first[0]), hasValidDocumentNumber(first),
                  let birthDate = date(second[0...5], second[6], unknownParts: true),
                  let expiryDate = date(second[8...13], second[14]) else { continue }
            let fixedSecond = birthDate + String(second[6..<8]) + expiryDate + String(second[14...])
            return lines[i - 1] + "\n" + fixedSecond + "\n" + third
        }
        return nil
    }

    private static func hasValidDocumentNumber(_ line: [Character]) -> Bool {
        let number = Array(line[5...13])
        if line[14] != "<" { return passes(number, line[14]) }
        // A number longer than 9 characters goes on in the optional data, followed by its check
        // digit. The check digit covers the whole number (ICAO 9303 part 5).
        let rest = Array(line[15...].prefix { $0 != "<" })
        guard rest.count >= 2, let checkDigit = rest.last else { return false }
        return passes(number + rest.dropLast(), checkDigit)
    }

    /// The date with digit-shaped letters fixed, or nil when it is not 6 digits that pass the check
    private static func date<C: Collection>(_ raw: C, _ checkDigit: Character, unknownParts: Bool = false) -> String? where C.Element == Character {
        let fixed = raw.map { digitShapes[$0] ?? $0 }
        let isDate = parts(fixed).allSatisfy { part in part.allSatisfy(isDigit) || (unknownParts && part == ["<", "<"]) }
        guard fixed.count == 6, isDate, passes(fixed, checkDigit) else { return nil }
        return String(fixed)
    }

    private static func parts(_ date: [Character]) -> [[Character]] {
        stride(from: 0, to: date.count, by: 2).map { Array(date[$0..<min($0 + 2, date.count)]) }
    }

    static func passesCompositeCheck(_ mrz: String) -> Bool {
        let lines = mrz.split(separator: "\n").map(Array.init)
        if lines.count == 2 {
            let data = lines[1]
            return passes(data[0...9] + data[13...19] + data[21...42], data[43])
        }
        let number = lines[0], dates = lines[1]
        return passes(number[5...] + dates[0...6] + dates[8...14] + dates[18...28], dates[29])
    }

    static func withoutNames(_ mrz: String) -> String {
        let lines = mrz.split(separator: "\n")
        return lines.count == 2 ? String(lines[1]) : lines.prefix(2).joined(separator: "\n")
    }

    private static func passes<C: Collection>(_ field: C, _ checkDigit: Character) -> Bool where C.Element == Character {
        isDigit(checkDigit) && checkDigitOf(field) == checkDigit.wholeNumberValue
    }

    private static func isDigit(_ char: Character) -> Bool {
        ("0"..."9").contains(char)
    }

    /// ICAO 9303 check digit: character values weighted 7, 3, 1 in turn, sum modulo 10
    static func checkDigitOf<C: Collection>(_ field: C) -> Int where C.Element == Character {
        let weights = [7, 3, 1]
        return field.enumerated().reduce(0) { sum, item in sum + value(of: item.element) * weights[item.offset % 3] } % 10
    }

    private static func value(of char: Character) -> Int {
        switch char {
        case "0"..."9": return char.wholeNumberValue!
        case "A"..."Z": return Int(char.asciiValue! - Character("A").asciiValue!) + 10
        default: return 0
        }
    }

    /// True when the line could be an MRZ line with dates at these positions, even if misread
    static func hasDates(_ line: [Character], birthDateAt: Int, expiryDateAt: Int) -> Bool {
        looksLikeDate(line[birthDateAt..<birthDateAt + 6], unknownParts: true) && looksLikeDate(line[expiryDateAt..<expiryDateAt + 6])
    }

    private static func looksLikeDate(_ raw: ArraySlice<Character>, unknownParts: Bool = false) -> Bool {
        let date = parts(raw.map { digitShapes[$0] ?? $0 })
        func inRange(_ part: [Character], _ range: ClosedRange<Int>) -> Bool {
            if unknownParts && part == ["<", "<"] { return true }
            guard part.allSatisfy(isDigit), let value = Int(String(part)) else { return false }
            return range.contains(value)
        }
        return date.count == 3 && inRange(date[0], 0...99) && inRange(date[1], 1...12) && inRange(date[2], 1...31)
    }
}

/// When no single frame passes (often in poor light), takes the most common character at each place
/// over the last reads of each line. The voted lines must pass the same checks.
final class MRZConsensus {
    static let minReads = 3
    private static let maxReads = 12
    private var td3Names: [[Character]] = []
    private var td3Data: [[Character]] = []
    private var td1Number: [[Character]] = []
    private var td1Dates: [[Character]] = []
    private var td1Names: [[Character]] = []

    /// How many reads of the line with the dates the vote has, to show progress
    var dateLineReads: Int { max(td3Data.count, td1Dates.count) }

    private var unconfirmed: String?

    func reset() {
        td3Names = []; td3Data = []; td1Number = []; td1Dates = []; td1Names = []
        unconfirmed = nil
    }

    /// Adds the lines of one frame, top to bottom. Returns the MRZ once the vote passes the checks.
    func offer(_ lines: [String]) -> String? {
        guard let mrz = MRZParser.parse(lines) ?? addAndVote(lines) else { return nil }
        if MRZParser.passesCompositeCheck(mrz) { return mrz }
        let data = MRZParser.withoutNames(mrz)
        if data == unconfirmed { return mrz }
        unconfirmed = data
        return nil
    }

    private func addAndVote(_ lines: [String]) -> String? {
        // The line with the dates is found by its shape; the other lines by their place next to it
        let cleaned = lines.compactMap(MRZParser.clean).map(Array.init)
        for (i, line) in cleaned.enumerated() {
            let above = i > 0 ? cleaned[i - 1] : nil
            let below = i + 1 < cleaned.count ? cleaned[i + 1] : nil
            if line.count == MRZParser.td3LineLength, MRZParser.hasDates(line, birthDateAt: 13, expiryDateAt: 21) {
                add(&td3Data, line)
                if let above, above.count == MRZParser.td3LineLength { add(&td3Names, above) }
            } else if line.count == MRZParser.td1LineLength, MRZParser.hasDates(line, birthDateAt: 0, expiryDateAt: 8) {
                add(&td1Dates, line)
                if let above, above.count == MRZParser.td1LineLength { add(&td1Number, above) }
                if let below, below.count == MRZParser.td1LineLength { add(&td1Names, below) }
            }
        }
        return voteAndParse([td3Names, td3Data]) ?? voteAndParse([td1Number, td1Dates, td1Names])
    }

    private func add(_ reads: inout [[Character]], _ line: [Character]) {
        reads.append(line)
        if reads.count > Self.maxReads { reads.removeFirst() }
    }

    private func voteAndParse(_ lineReads: [[[Character]]]) -> String? {
        var lines: [String] = []
        for reads in lineReads {
            guard let line = vote(reads) else { return nil }
            lines.append(line)
        }
        return MRZParser.parse(lines)
    }

    private func vote(_ reads: [[Character]]) -> String? {
        guard reads.count >= Self.minReads else { return nil }
        return String(reads[0].indices.map { i in
            var counts: [Character: Int] = [:]
            for read in reads { counts[read[i], default: 0] += 1 }
            let topCount = counts.values.max()!
            return reads.first { counts[$0[i]] == topCount }![i]
        })
    }
}
