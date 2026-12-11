import Foundation

struct MRZScanOutput: Equatable {
    let documentNumber: String
    let dateOfBirth: String   // YYMMDD
    let dateOfExpiry: String  // YYMMDD
    let rawLine: String

    /// Alternate document-number readings for BAC retry. The MRZ 7-3-1
    /// checksum cannot detect confusions whose char values differ by a
    /// multiple of 10 (L↔1 = 21/1, G↔6 = 16/6, I↔8 = 18/8, S↔8 = 28/8,
    /// J↔9, O↔4) - exactly the shapes OCR confuses. If BAC fails with the
    /// primary reading, these candidates are worth one retry each.
    var documentNumberCandidates: [String] {
        let pairs: [Character: Character] = [
            "L": "1", "1": "L", "G": "6", "6": "G", "I": "8", "8": "I",
            "S": "8", "J": "9", "9": "J", "O": "4", "4": "O",
        ]
        let chars = Array(documentNumber)
        // Positions where the char has a checksum-invisible alternate (cap the
        // count so the combination space stays small).
        let positions = chars.indices.filter { pairs[chars[$0]] != nil }.prefix(4)
        guard !positions.isEmpty else { return [] }
        // Every non-empty subset of those positions, fewest swaps first.
        let posArray = Array(positions)
        let masks = (1..<(1 << posArray.count)).sorted { $0.nonzeroBitCount < $1.nonzeroBitCount }
        var variants: [String] = []
        for mask in masks {
            var v = chars
            for (bit, pos) in posArray.enumerated() where mask & (1 << bit) != 0 {
                v[pos] = pairs[v[pos]]!
            }
            variants.append(String(v))
        }
        return variants
    }
}

// Extracts the BAC key fields from OCR'd text lines. Every field carries its own
// MRZ check digit, so a misread frame fails validation and we just keep scanning -
// no OCR error correction needed beyond digit-shape substitutions. Correctness is
// guaranteed by the check digits (wherever we scan) and, ultimately, by BAC: a
// wrong key can't open the chip. So the only job left is *yield* - reading a
// checksum-valid line at all in poor light. `MRZConsensus` (below) handles that.
enum MRZParser {
    fileprivate static let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<")

    static func parse(ocrLines: [String]) -> MRZScanOutput? {
        let candidates = ocrLines.compactMap(cleaned)

        // TD3 (passport, 2×44) AND TD2 (ID/visa, 2×36): the data line alone
        // holds docNo/DOB/expiry, and the BAC-relevant fields sit at the SAME
        // offsets (0-27) in both formats - so one parser covers both. The wrong
        // line (name line) simply fails the check digits.
        for line in candidates where line.count >= 28 {
            if let result = parseDataLine(line) { return result }
        }
        // TD1 (ID card, 3×30): doc number on line 1, dates on line 2
        for (i, first) in candidates.enumerated() where first.count == 30 && "IAC".contains(first.first ?? " ") {
            for second in candidates[(i + 1)...] where second.count == 30 {
                if let result = parseTD1(line1: first, line2: second) { return result }
            }
        }
        return nil
    }

    fileprivate static func cleaned(_ line: String) -> String? {
        let cleaned = line.uppercased()
            .replacingOccurrences(of: " ", with: "")
            .replacingOccurrences(of: "«", with: "<")
        guard cleaned.count >= 28,
              cleaned.unicodeScalars.allSatisfy({ allowed.contains($0) }) else { return nil }
        return cleaned
    }

    // TD3 line 2 / TD2 line 2 (identical prefix per ICAO 9303):
    // docNo[0..8] check[9] nationality[10..12] dob[13..18] check[19]
    // sex[20] expiry[21..26] check[27]. (TD2's line is 36, TD3's 44, but only
    // 0..27 matter here.) Rare TD2 docs with a >9-char number that overflows
    // into the optional field are not handled - the full app covers those.
    private static func parseDataLine(_ line: String) -> MRZScanOutput? {
        let chars = Array(line)
        guard chars.count >= 28 else { return nil }
        let docNumber = String(chars[0...8])
        let dob = digitsOnly(String(chars[13...18]))
        let expiry = digitsOnly(String(chars[21...26]))
        guard validate(docNumber, checkChar: chars[9]),
              validate(dob, checkChar: chars[19]),
              validate(expiry, checkChar: chars[27]) else { return nil }
        return MRZScanOutput(
            documentNumber: docNumber.replacingOccurrences(of: "<", with: ""),
            dateOfBirth: dob,
            dateOfExpiry: expiry,
            rawLine: line
        )
    }

    // TD1 line 1: docType[0..1] issuer[2..4] docNo[5..13] check[14]
    // TD1 line 2: dob[0..5] check[6] sex[7] expiry[8..13] check[14]
    private static func parseTD1(line1: String, line2: String) -> MRZScanOutput? {
        let c1 = Array(line1), c2 = Array(line2)
        let docNumber = String(c1[5...13])
        let dob = digitsOnly(String(c2[0...5]))
        let expiry = digitsOnly(String(c2[8...13]))
        guard validate(docNumber, checkChar: c1[14]),
              validate(dob, checkChar: c2[6]),
              validate(expiry, checkChar: c2[14]) else { return nil }
        return MRZScanOutput(
            documentNumber: docNumber.replacingOccurrences(of: "<", with: ""),
            dateOfBirth: dob,
            dateOfExpiry: expiry,
            rawLine: line1 + "\n" + line2
        )
    }

    // Vision confuses digit shapes in numeric-only fields; dates are all digits.
    fileprivate static func digitsOnly(_ value: String) -> String {
        let map: [Character: Character] = ["O": "0", "Q": "0", "D": "0", "I": "1", "L": "1", "Z": "2", "B": "8", "S": "5", "G": "6"]
        return String(value.map { map[$0] ?? $0 })
    }

    private static func validate(_ field: String, checkChar: Character) -> Bool {
        guard let expected = checkChar.wholeNumberValue else { return false }
        return MRZKey.checksum(field) == expected
    }

    /// A confusion-tolerant date check used only to tell MRZ lines apart for
    /// consensus (which line is the data line vs the name line). Applies the
    /// digit-shape map, then requires MM∈01…12 and DD∈01…31.
    fileprivate static func plausibleDate<C: Collection>(_ raw: C) -> Bool where C.Element == Character {
        let d = Array(digitsOnly(String(raw)))
        guard d.count == 6, d.allSatisfy({ $0.isNumber }) else { return false }
        let mm = Int(String(d[2...3])) ?? 0
        let dd = Int(String(d[4...5])) ?? 0
        return (1...12).contains(mm) && (1...31).contains(dd)
    }
}

/// Multi-frame per-position voting. The camera hands every frame's OCR lines
/// here. Fast path: if a single frame already parses (good light), we return
/// immediately with zero added latency. Otherwise we accumulate lines by their
/// structural role and, once enough frames agree, assemble a consensus line
/// from the modal character at each position - rescuing the case where no
/// single frame is clean but the errors are scattered across frames.
///
/// Lines are separated by role (not just length) so a passport's name line and
/// data line - both 44 chars - never get voted together. The data/date lines
/// are identified by a plausible-date structure, which the name line won't
/// satisfy; the final `MRZParser.parse` still enforces the real check digits,
/// so a mis-bucketed line just fails to parse rather than yielding bad data.
final class MRZConsensus {
    private var td3Data: [[Character]] = []   // TD3/TD2 data line (passport / ID / visa)
    private var td1Line1: [[Character]] = []  // TD1 line 1 (doc number)
    private var td1Line2: [[Character]] = []  // TD1 line 2 (dates)
    private let cap = 12
    private let quorum = 3

    func reset() { td3Data = []; td1Line1 = []; td1Line2 = [] }

    /// Feed one frame. Returns a result on the first frame - or accumulated
    /// consensus - that passes every check digit.
    func offer(ocrLines: [String]) -> MRZScanOutput? {
        if let direct = MRZParser.parse(ocrLines: ocrLines) { return direct }

        for line in ocrLines.compactMap(MRZParser.cleaned) {
            let c = Array(line)
            if c.count >= 28, MRZParser.plausibleDate(c[13...18]), MRZParser.plausibleDate(c[21...26]) {
                push(&td3Data, c)                       // TD3 data line
            } else if c.count == 30, MRZParser.plausibleDate(c[0...5]), MRZParser.plausibleDate(c[8...13]) {
                push(&td1Line2, c)                       // TD1 line 2 (dates)
            } else if c.count == 30, "IAC".contains(c.first ?? " ") {
                push(&td1Line1, c)                       // TD1 line 1 (doc number)
            }
        }

        if let line = vote(td3Data), let r = MRZParser.parse(ocrLines: [line]) { return r }
        if let l1 = vote(td1Line1), let l2 = vote(td1Line2),
           let r = MRZParser.parse(ocrLines: [l1, l2]) { return r }
        return nil
    }

    private func push(_ pool: inout [[Character]], _ line: [Character]) {
        pool.append(line)
        if pool.count > cap { pool.removeFirst() }
    }

    /// Majority character per position, over rows of the pool's modal length.
    private func vote(_ pool: [[Character]]) -> String? {
        guard pool.count >= quorum else { return nil }
        let lengths = pool.map(\.count)
        guard let modalLen = lengths.mostCommon() else { return nil }
        let rows = pool.filter { $0.count == modalLen }
        guard rows.count >= quorum else { return nil }
        var merged: [Character] = []
        merged.reserveCapacity(modalLen)
        for i in 0..<modalLen {
            var counts: [Character: Int] = [:]
            for row in rows { counts[row[i], default: 0] += 1 }
            guard let best = counts.max(by: { $0.value < $1.value })?.key else { return nil }
            merged.append(best)
        }
        return String(merged)
    }
}

private extension Array where Element: Hashable {
    func mostCommon() -> Element? {
        var counts: [Element: Int] = [:]
        for e in self { counts[e, default: 0] += 1 }
        return counts.max(by: { $0.value < $1.value })?.key
    }
}
