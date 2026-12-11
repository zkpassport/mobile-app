import Foundation

// A verification request as shown on the request screen. Parsed from the real App Clip
// invocation URL (https://zkpassport.id/c?c=<base64 Query>&s=<base64 Service>&t&d&p&r),
// the same universal link the app's QR encodes. `/c` is the clip lane (the hosted UI
// opts into it; an App Store Connect Advanced App Clip Experience is scoped to it); `/r`
// is still accepted for backward-compat and local-experience testing. Falls back to a
// demo modeled on the zkpassport-sdk-example request.
struct VerificationRequest: Equatable {
    var verifierName: String
    var domain: String
    var logoSymbol: String
    var logoURL: URL? = nil
    var purpose: String?
    var items: [RequestedItem]

    /// The minimum age this request asks to prove, if any.
    var minAgeRequired: Int? {
        for item in items {
            if case .ageAtLeast(let n) = item.check { return n }
        }
        return nil
    }

    /// SALTED (`nt=1`): the nullifier is blinded through the OPRF nodes, which the clip
    /// does not call, so a salted request can only be completed in the full app.
    var identifierNeedsFullApp: Bool { uniqueIdentifierType == 1 }

    /// The request's `NullifierType` (`nt` param); nil means non-salted.
    var uniqueIdentifierType: Int? = nil

    /// Checks the clip can't complete on its own (facematch or a
    /// salted nullifier) - these must finish in the full app, so their presence
    /// forces an app handoff.
    var deferredLabels: [String] {
        var labels = items.compactMap { if case .deferred(let l) = $0.check { return l } else { return nil } }
        if identifierNeedsFullApp { labels.append("Private identifier") }
        return labels
    }
    var requiresAppHandoff: Bool { !deferredLabels.isEmpty }

    /// Facematch mode from the query (1 regular, 2 strict), or nil if not requested.
    var facematchMode: Int? {
        guard let fm = query["facematch"] else { return nil }
        if let obj = fm as? [String: Any], let m = obj["mode"] as? String { return m == "strict" ? 2 : 1 }
        if let s = fm as? String { return s == "strict" ? 2 : 1 }
        return 1
    }

    /// The clip can complete facematch on-device (capture + match) + cloud-prove the facematch
    /// circuit. Sanctions is also handled in-clip now; only an identifier the clip cannot make forces a handoff.
    var canClipFacematch: Bool {
        facematchMode != nil && !identifierNeedsFullApp
    }
    var rawJSON: String            // original request payload, forwarded to the full app
    var returnDeepLink: String?    // `r` param - full app opens this after proving
    var bridgeTopic: String? = nil    // `t` param - websocket bridge topic
    var verifierPubkey: String? = nil // `p` param - SDK session public key (ECDH)
    var subscope: String? = nil       // service.scope, hashed into the disclosure sub-scope
    var policyId: String? = nil       // service.policyId, echoed into dashboard activity rows
    var queryJSON: String = "{}"      // the raw verifier query (`c` param) as JSON
    var modeRaw: String = "fast"      // `m` param: fast | compressed | compressed-evm
    var devMode: Bool = false         // `dev` param: verifier is in dev mode (mock IDs)
    var acceptedMethods: [Int] = [1]  // `ac` param: tiers (1, 2) and methods (100, 200, ...); tier 1 when absent

    /// Aadhaar records no nationality, so it can pass an exclusion list and nothing else. The
    /// proving core and the SDK refuse the same requests (a cross-repo contract).
    var aadhaarCanAnswer: Bool {
        guard let nationality = query["nationality"] as? [String: Any] else { return true }
        return nationality.allSatisfy { $0.key == "out" || $0.value as? Bool == false }
    }

    func accepts(_ method: VerificationMethod) -> Bool {
        acceptedMethods.contains(method.rawValue) || acceptedMethods.contains(method.rawValue / 100)
    }

    /// The verifier query as a dictionary, for the input generator.
    var query: [String: Any] {
        (try? JSONSerialization.jsonObject(with: Data(queryJSON.utf8))) as? [String: Any] ?? [:]
    }

    /// The chain the proof binds to, driving which registry roots + sanctions tree
    /// the clip uses. Mirrors the SDK's `getChainFromQuery` (query.bind.chain, else
    /// mainnet / sepolia in dev) + `getIdFromChain`.
    var boundChainId: UInt64 {
        let chain = (query["bind"] as? [String: Any])?["chain"]
        if let id = chain as? Int { return UInt64(id) }
        if let n = chain as? NSNumber { return n.uint64Value }
        if let name = chain as? String {
            switch name {
            case "ethereum": return 1
            case "base": return 8453
            case "robinhood": return 4663
            case "ethereum_sepolia": return 11155111
            // An Aztec network's id is its rollup version
            case "aztec": return 2070860440
            case "aztec_testnet": return 679261766
            default: break
            }
        }
        return devMode ? 11155111 : 1
    }

    /// The chain whose registry a dev passport (a ZKR mock) proves against, as mocks resolve
    /// only on a test registry: the Aztec testnet's for a request bound to an Aztec network,
    /// Sepolia's for any other.
    var devRegistryChainId: UInt64 {
        let aztecChainIds: Set<UInt64> = [2070860440, 679261766]
        return aztecChainIds.contains(boundChainId) ? 679261766 : 11155111
    }

    /// Proof mode the verifier asked for, mapped to the runner. compressed and
    /// compressed-evm aggregate via the cloud prover; fast sends subproofs.
    var proofMode: ZKProofRunner.Mode {
        switch modeRaw {
        case "compressed": return .compressed
        case "compressed-evm": return .compressedEvm
        default: return .fast
        }
    }

    // Modeled on zkpassport-sdk-example (app/api/register/route.ts):
    // .in(nationality, EU+ZKR).disclose(firstname).gte(age,18).disclose(document_type)
    //  .facematch(strict).sanctions()
    static let demo = VerificationRequest(
        verifierName: "ZKPassport SDK Example",
        domain: "demo.zkpassport.id",
        logoSymbol: "checkmark.shield.fill",
        purpose: "Register an account by proving eligibility - without handing over your passport.",
        items: [
            RequestedItem(question: "First name", check: .disclose(.firstName)),
            RequestedItem(question: "ID type", check: .disclose(.documentType)),
            RequestedItem(question: "You are 3 or older", check: .ageAtLeast(3)),
            RequestedItem(question: "You are a citizen of an accepted country", check: .nationalityIn(["IND", "FRA", "DEU", "D", "ITA", "ESP", "NLD", "ZKR"])),
            // Facematch/sanctions intentionally omitted: the proving PoC is the
            // no-install lane, which only serves facematch-less queries.
        ],
        rawJSON: "{\"demo\":true}",
        returnDeepLink: nil
    )

    /// Parses a real verification request. Returns nil unless the URL carries
    /// the bridge params (t/p) - the clip only operates in the proving flow.
    static func from(url: URL?) -> VerificationRequest? {
        guard let url,
              let comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
              comps.path.hasPrefix("/c") || comps.path.hasPrefix("/r"),
              let qs = comps.queryItems else { return nil }

        func q(_ n: String) -> String? { qs.first { $0.name == n }?.value }
        func b64json(_ v: String?) -> [String: Any]? {
            guard let v, let d = Data(base64Encoded: pad(v)) else { return nil }
            return (try? JSONSerialization.jsonObject(with: d)) as? [String: Any]
        }

        let service = b64json(q("s")) ?? [:]
        let query = b64json(q("c")) ?? [:]

        var req = VerificationRequest.demo
        req.verifierName = (service["name"] as? String) ?? (q("d") ?? "Verifier")
        req.domain = q("d") ?? comps.host ?? req.domain
        req.purpose = service["purpose"] as? String
        req.logoURL = (service["logo"] as? String).flatMap(URL.init(string:))
            .flatMap { ["https", "data"].contains($0.scheme?.lowercased()) ? $0 : nil }
        req.rawJSON = url.absoluteString
        req.returnDeepLink = q("r")
        req.bridgeTopic = q("t")
        req.verifierPubkey = q("p")
        req.subscope = service["scope"] as? String
        req.policyId = service["policyId"] as? String
        req.modeRaw = q("m") ?? "fast"
        req.uniqueIdentifierType = q("nt").flatMap { Int($0) }
        req.devMode = q("dev") == "1"
        if let policy = q("ac"), !policy.isEmpty {
            req.acceptedMethods = policy.split(separator: ",").compactMap { Int($0) }
        }
        guard req.verifierPubkey != nil else { return nil }
        if !query.isEmpty {
            req.items = RequestedItem.from(query: query)
            if let data = try? JSONSerialization.data(withJSONObject: query),
               let s = String(data: data, encoding: .utf8) {
                req.queryJSON = s
            }
        }
        return req
    }

    // base64 may be URL-safe / unpadded; normalize before decoding.
    private static func pad(_ s: String) -> String {
        var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while t.count % 4 != 0 { t += "=" }
        return t
    }
}

/// The ways of reading an ID other than from its chip. The numbers come from the utils package
/// (a cross-repo contract); a method's tier is its hundreds digit.
enum VerificationMethod: Int {
    case aadhaar = 101
    case cameraReadIOS = 200
}

struct RequestedItem: Equatable, Identifiable {
    var id = UUID()
    /// The line on the request screen, worded as the full app and the website word it
    var question: String
    var detail: String? = nil
    var check: Check

    /// A value handed to the website, rather than a check that only answers yes or no.
    var isShared: Bool { if case .disclose = check { return true } else { return false } }

    // Map a decoded Query object to display rows + local checks. The proof (via
    // the Rust core) always honors the full query; this drives the consent list
    // and the local eligibility pre-check, so it should mirror every condition.
    static func from(query: [String: Any]) -> [RequestedItem] {
        var shared: [RequestedItem] = []
        var checks: [RequestedItem] = []
        func check(_ q: String, _ c: Check, detail: String? = nil) { checks.append(.init(question: q, detail: detail, check: c)) }
        func ints(_ v: Any?) -> Int? { (v as? Int) ?? (v as? NSNumber)?.intValue ?? (v as? String).flatMap { Int($0) } }
        func strs(_ v: Any?) -> [String]? { (v as? [String]) ?? (v as? String).map { [$0] } }
        func config(_ key: String) -> [String: Any]? { query[key] as? [String: Any] }
        func countries(_ codes: [String], few: (String) -> String, many: String, listTitle: String, _ c: Check) {
            let names = codes.map(countryName)
            if names.count <= 3 {
                check(few(joinedWithOr(names)), c)
            } else {
                check(many, c, detail: "\(listTitle) (\(names.count)): \(names.joined(separator: ", "))")
            }
        }

        let sharedFields: [(String, Check.Field, String)] = [
            ("firstname", .firstName, "First name"), ("lastname", .lastName, "Last name"),
            ("fullname", .fullName, "Full name"), ("gender", .gender, "Gender"),
            ("birthdate", .birthdate, "Date of birth"), ("age", .age, "Age"),
            ("document_type", .documentType, "ID type"), ("document_number", .documentNumber, "ID number"),
            ("nationality", .nationality, "Nationality"), ("issuing_country", .issuingCountry, "ID issued by"),
            ("expiry_date", .expiryDate, "ID expiry date"),
        ]
        let sharesFullName = config("fullname")?["disclose"] != nil
        for (key, field, label) in sharedFields where config(key)?["disclose"] != nil {
            if sharesFullName && (field == .firstName || field == .lastName) { continue }
            shared.append(.init(question: label, check: .disclose(field)))
        }

        if let age = config("age") {
            if let n = ints(age["gte"]) { check("You are \(n) or older", .ageAtLeast(n)) }
            if let n = ints(age["gt"]) { check("You are over \(n)", .ageAtLeast(n + 1)) }
            if let n = ints(age["lte"]) { check("You are \(n) or younger", .ageAtMost(n)) }
            if let n = ints(age["lt"]) { check("You are under \(n)", .ageAtMost(n - 1)) }
            if let r = age["range"] as? [Any], r.count == 2, let a = ints(r[0]), let b = ints(r[1]) {
                check("You are between \(a) and \(b) years old", .ageBetween(a, b))
            }
        }
        if let expiry = config("expiry_date") {
            if let date = expiry["gte"] { check("Your ID is valid at least until \(longDate(date))", .documentValid) }
            else if let date = expiry["gt"] { check("Your ID is valid after \(longDate(date))", .documentValid) }
            else if expiry["lte"] != nil || expiry["range"] != nil { check("Your ID is still valid", .documentValid) }
        }
        if let nationality = config("nationality") {
            if let v = nationality["eq"] as? String { check("You are a citizen of \(countryName(v))", .nationalityIn([v])) }
            if let l = strs(nationality["in"]) {
                countries(l, few: { "You are a citizen of \($0)" }, many: "You are a citizen of an accepted country",
                          listTitle: "Accepted countries", .nationalityIn(l))
            }
            if let l = strs(nationality["out"]) {
                countries(l, few: { "You are not a citizen of \($0)" }, many: "Your nationality is not on their blocked list",
                          listTitle: "Blocked countries", .nationalityOut(l))
            }
        }
        if let issuer = config("issuing_country") {
            if let v = issuer["eq"] as? String { check("Your ID was issued by \(countryName(v))", .issuingCountryIn([v])) }
            if let l = strs(issuer["in"]) {
                countries(l, few: { "Your ID was issued by \($0)" }, many: "Your ID was issued by an accepted country",
                          listTitle: "Accepted countries", .issuingCountryIn(l))
            }
            if let l = strs(issuer["out"]) {
                countries(l, few: { "Your ID was not issued by \($0)" }, many: "Your ID was not issued by a blocked country",
                          listTitle: "Blocked countries", .issuingCountryOut(l))
            }
        }
        if let gender = config("gender")?["eq"] as? String {
            let shown = ["M": "Male", "MALE": "Male", "F": "Female", "FEMALE": "Female"][gender.uppercased()] ?? "Other"
            check("Your gender is \(shown)", .genderIs(gender))
        }
        if let sanctions = query["sanctions"] {
            let lists = ((sanctions as? [String: Any])?["countries"] as? [String])?
                .map { Locale.current.localizedString(forRegionCode: $0) ?? $0 }
            check("You are not on a sanctions list", .sanctions,
                  detail: lists.map { "Checked against sanctions lists from: \($0.joined(separator: ", "))" })
        }
        if query["facematch"] != nil {
            check("Your face matches the photo on your ID", .deferred("Face match"))
        }
        // As in the full app, the ID itself is mentioned only when nothing else is asked
        if shared.isEmpty && checks.isEmpty {
            check("You hold a valid, unexpired passport or ID card", .validID)
        }
        return shared + checks
    }

    /// The wallet, network and data the proof is tied to, as the full app lists them.
    static func boundTo(query: [String: Any]) -> [(label: String, value: String)] {
        guard let bind = query["bind"] as? [String: Any] else { return [] }
        var rows: [(label: String, value: String)] = []
        if let address = bind["user_address"] { rows.append(("Wallet", "\(address)")) }
        if let chain = bind["chain"] {
            let names = ["ethereum": "Ethereum", "base": "Base", "robinhood": "Robinhood", "ethereum_sepolia": "Ethereum Sepolia",
                         "aztec": "Aztec", "aztec_testnet": "Aztec Testnet"]
            rows.append(("Network", names["\(chain)"] ?? "\(chain)"))
        }
        if let data = bind["custom_data"] { rows.append(("Data", "\(data)")) }
        return rows
    }

    private static func countryName(_ code: String) -> String {
        let region = code.count == 3 ? Locale(identifier: "und_" + code).region?.identifier : code
        guard let region, region.count == 2 else { return code }
        return Locale.current.localizedString(forRegionCode: region) ?? code
    }

    private static func joinedWithOr(_ values: [String]) -> String {
        guard values.count > 1 else { return values.joined() }
        return values.dropLast().joined(separator: ", ") + " or " + values[values.count - 1]
    }

    private static func longDate(_ value: Any) -> String {
        let text = "\(value)"
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withFullDate]
        guard let date = iso.date(from: String(text.prefix(10))) else { return text }
        return date.formatted(date: .long, time: .omitted)
    }
}

enum Check: Equatable {
    case validID
    case ageAtLeast(Int)               // gte / gt
    case ageAtMost(Int)                // lte / lt
    case ageBetween(Int, Int)          // range
    case nationalityIn([String])       // in / eq
    case nationalityOut([String])      // out
    case issuingCountryIn([String])    // in / eq
    case issuingCountryOut([String])   // out
    case genderIs(String)              // eq
    case documentValid                 // any expiry_date constraint -> not expired
    case disclose(Field)
    case sanctions                     // only the proof can answer it
    case deferred(String)              // checked in the full app unless the clip proved it (facematch)

    enum Field: String {
        case nationality, firstName, lastName, fullName, documentType, documentNumber
        case gender, birthdate, expiryDate, issuingCountry, age
    }
}
