import Foundation

// Evaluates a request's checks against the scanned passport data - locally, in plaintext.
// Lets the clip honestly say "you're eligible" (or "not met") before the app generates
// the ZK proof. Checks it can't do locally (facematch, sanctions) are marked `deferred`.
//
// Safety rule: only BLOCK on a condition we can definitively evaluate and that fails.
// If the underlying field couldn't be read, let it pass here and fall through to proving
// - wrongly telling an eligible user "not met" is worse than a rare witness error.
struct EligibilityResult: Identifiable {
    let id: UUID
    let question: String
    let passed: Bool
    let deferred: Bool
    let deferredLabel: String?
    let disclosedValue: String?
}

enum Eligibility {
    static func evaluate(_ request: VerificationRequest, against p: HandoffPayload,
                         proofMade: Bool = false) -> [EligibilityResult] {
        request.items.map { item in
            switch item.check {
            case .validID:
                return r(item, p.passiveAuthPassed)
            case .ageAtLeast(let min):
                return r(item, ageOK(p) { $0 >= min })
            case .ageAtMost(let max):
                return r(item, ageOK(p) { $0 <= max })
            case .ageBetween(let lo, let hi):
                return r(item, ageOK(p) { $0 >= lo && $0 <= hi })
            case .nationalityIn(let allowed):
                return r(item, member(p.nationality, allowed, shouldContain: true))
            case .nationalityOut(let blocked):
                return r(item, member(p.nationality, blocked, shouldContain: false))
            case .issuingCountryIn(let allowed):
                return r(item, member(p.issuingCountry, allowed, shouldContain: true))
            case .issuingCountryOut(let blocked):
                return r(item, member(p.issuingCountry, blocked, shouldContain: false))
            case .genderIs(let want):
                return r(item, genderOK(p, want))
            case .documentValid:
                return r(item, notExpired(p))
            case .disclose(let field):
                // A disclosure is never an eligibility gate - it just reveals a value.
                return EligibilityResult(id: item.id, question: item.question, passed: true,
                                         deferred: false, deferredLabel: nil, disclosedValue: value(field, p))
            case .sanctions:
                // A finished proof includes the sanctions check; without one the full app does it
                return proofMade ? r(item, true) : deferred(item, "Sanctions screening")
            case .deferred(let label):
                // A finished proof includes the face match; without one the full app does it
                return proofMade ? r(item, true) : deferred(item, label)
            }
        }
    }

    // Only the locally-checkable items gate the "eligible" CTA; deferred ones don't block.
    static func canContinue(_ results: [EligibilityResult]) -> Bool {
        results.allSatisfy { $0.deferred || $0.passed }
    }

    private static func deferred(_ item: RequestedItem, _ label: String) -> EligibilityResult {
        EligibilityResult(id: item.id, question: item.question, passed: true,
                          deferred: true, deferredLabel: label, disclosedValue: nil)
    }

    private static func r(_ item: RequestedItem, _ passed: Bool) -> EligibilityResult {
        EligibilityResult(id: item.id, question: item.question, passed: passed,
                          deferred: false, deferredLabel: nil, disclosedValue: nil)
    }

    // MARK: field evaluators (all fail *open* when the field is unreadable)

    private static func ageOK(_ p: HandoffPayload, _ pred: (Int) -> Bool) -> Bool {
        guard let a = ageFrom(yymmdd: p.dateOfBirth) else { return true }
        return pred(a)
    }

    private static func member(_ code: String?, _ list: [String], shouldContain: Bool) -> Bool {
        guard var c = code, !c.isEmpty, c != "?" else { return true }
        // The chip gives Germany as "D<<"; requests use "DEU", as the circuits do
        if c == "D<<" { c = "DEU" }
        let hit = list.contains { $0.caseInsensitiveCompare(c) == .orderedSame }
        return shouldContain ? hit : !hit
    }

    private static func genderOK(_ p: HandoffPayload, _ want: String) -> Bool {
        guard let g = p.gender, !g.isEmpty, g != "?",
              let a = g.first, let b = want.first else { return true }
        return String(a).caseInsensitiveCompare(String(b)) == .orderedSame
    }

    private static func notExpired(_ p: HandoffPayload) -> Bool {
        guard let d = expiryDate(yymmdd: p.dateOfExpiry) else { return true }
        return d >= Calendar(identifier: .gregorian).startOfDay(for: Date())
    }

    private static func value(_ field: Check.Field, _ p: HandoffPayload) -> String {
        switch field {
        case .nationality: return p.nationality
        case .firstName: return p.firstName
        case .lastName: return p.lastName
        case .fullName: return "\(p.firstName) \(p.lastName)".trimmingCharacters(in: .whitespaces)
        case .documentType: return p.documentType == "P" ? "Passport" : p.documentType
        case .documentNumber: return p.documentNumber
        case .gender: return p.gender ?? ""
        case .issuingCountry: return p.issuingCountry ?? ""
        case .age: return ageFrom(yymmdd: p.dateOfBirth).map { "\($0)" } ?? ""
        case .birthdate: return p.dateOfBirth
        case .expiryDate: return p.dateOfExpiry
        }
    }

    static func ageFrom(yymmdd: String) -> Int? {
        guard yymmdd.count == 6, let yy = Int(yymmdd.prefix(2)),
              let mm = Int(yymmdd.dropFirst(2).prefix(2)),
              let dd = Int(yymmdd.suffix(2)) else { return nil }
        let cal = Calendar(identifier: .gregorian)
        let nowYear = cal.component(.year, from: Date())
        let century = (2000 + yy) > nowYear ? 1900 : 2000
        var c = DateComponents(); c.year = century + yy; c.month = mm; c.day = dd
        guard let birth = cal.date(from: c) else { return nil }
        return cal.dateComponents([.year], from: birth, to: Date()).year
    }

    // Expiry years are always 20xx (a passport expiring in 19xx is long invalid).
    private static func expiryDate(yymmdd: String) -> Date? {
        guard yymmdd.count == 6, let yy = Int(yymmdd.prefix(2)),
              let mm = Int(yymmdd.dropFirst(2).prefix(2)),
              let dd = Int(yymmdd.suffix(2)) else { return nil }
        var c = DateComponents(); c.year = 2000 + yy; c.month = mm; c.day = dd
        return Calendar(identifier: .gregorian).date(from: c)
    }
}
