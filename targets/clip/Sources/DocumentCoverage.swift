import Foundation

/// The ID documents each country issues and whether the clip can read their chip,
/// from the table on the CDN that the full app also uses.
struct DocumentCoverage {
    enum Kind: String, CaseIterable {
        case passport
        case idCard = "id_card"
        case residencePermit = "residence_permit"
        case drivingLicense = "driving_license"
        case aadhaar

        var title: String {
            switch self {
            case .passport: return "Passport"
            case .idCard: return "National ID"
            case .residencePermit: return "Residence Permit"
            case .drivingLicense: return "Driver's License"
            case .aadhaar: return "Aadhaar"
            }
        }

        var canCarryChip: Bool { self == .passport || self == .idCard || self == .residencePermit }
    }

    enum ChipRead { case possible, notPossible, askUser }

    struct Document: Identifiable {
        let kind: Kind
        /// What people in the country call it, e.g. "Personalausweis"
        let name: String
        let chipRead: ChipRead
        var id: Kind { kind }
    }

    struct Country: Identifiable {
        let code: String
        let name: String
        /// Two-letter code, nil for the few countries without one
        let regionCode: String?
        let documents: [Document]
        var id: String { code }

        var flag: String {
            let letters = (regionCode ?? "").unicodeScalars.compactMap { UnicodeScalar(0x1F1A5 + $0.value) }
            return String(String.UnicodeScalarView(letters))
        }
    }

    let countries: [Country]

    /// A country the table does not list: only the user knows whether the ID has a chip
    static let unlistedCountryDocuments = Kind.allCases.filter(\.canCarryChip).map {
        Document(kind: $0, name: $0.title, chipRead: .askUser)
    }

    /// As in the full app, a development build also offers the documents the table holds back
    /// until their release, such as Aadhaar.
    #if DEBUG
    private static let listsUnavailable = true
    #else
    private static let listsUnavailable = false
    #endif

    private static let tableURL = URL(string: "https://cdn.zkpassport.id/coverage/latest.json")!
    @MainActor private static var download: Task<DocumentCoverage?, Never>?

    /// One download serves every caller. A failed download is tried again on the next call.
    @MainActor static func load() async -> DocumentCoverage? {
        let running = download ?? Task { await fetch() }
        download = running
        let coverage = await running.value
        if coverage == nil { download = nil }
        return coverage
    }

    private static func fetch() async -> DocumentCoverage? {
        var request = URLRequest(url: tableURL)
        request.timeoutInterval = 8
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let table = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        return DocumentCoverage(table: table)
    }

    private init?(table: [String: Any]) {
        guard table["schemaVersion"] as? Int == 1,
              let entries = table["countries"] as? [String: [String: Any]] else { return nil }
        countries = entries.compactMap { code, entry -> Country? in
            guard code.count == 3, Self.listedCountries.contains(code),
                  let name = entry["name"] as? String,
                  let series = entry["documents"] as? [[String: Any]] else { return nil }
            let chipVerifiable = (entry["chipCertificates"] as? [String: Any])?["supported"] as? Bool == true
            let localNames = entry["documentNames"] as? [String: String] ?? [:]
            let documents = Kind.allCases.compactMap { kind -> Document? in
                let ofKind = series.filter {
                    $0["type"] as? String == kind.rawValue && (Self.listsUnavailable || $0["available"] as? Bool != false)
                }
                let maintained = ofKind.filter { $0["deprecated"] as? Bool != true }
                let inCirculation = maintained.isEmpty ? ofKind : maintained
                if inCirculation.isEmpty { return nil }
                let withChip = inCirculation.filter { $0["chip"] as? Bool == true }.count
                let chipRead: ChipRead =
                    !chipVerifiable || withChip == 0 || !kind.canCarryChip ? .notPossible
                    : withChip == inCirculation.count ? .possible : .askUser
                return Document(kind: kind, name: localNames[kind.rawValue] ?? kind.title, chipRead: chipRead)
            }
            if documents.isEmpty { return nil }
            // Locale turns a three-letter country code into its two-letter form
            let region = Locale(identifier: "und_" + code).region?.identifier
            return Country(code: code,
                           name: code == "TWN" ? "Taiwan" : name,
                           regionCode: region?.count == 2 ? region : nil,
                           documents: documents)
        }
        .sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
        if countries.isEmpty { return nil }
    }

    /// The table also holds territories and bodies a user would not look for. This list and the
    /// name shown for Taiwan must match the country picker of the full app, which takes them
    /// from the utils package (a cross-repo contract).
    private static let listedCountries = """
        AFG AGO ALB AND ARE ARG ARM ATG AUS AUT AZE BDI BEL BEN BFA BGD BGR BHR BHS BIH BLR BLZ BOL BRA
        BRB BRN BTN BWA CAF CAN CHE CHL CHN CIV CMR COD COG COL COM CPV CRI CUB CYP CZE DEU DJI DMA DNK
        DOM DZA ECU EGY ERI ESP EST ETH FIN FJI FRA FSM GAB GBR GEO GHA GIN GMB GNB GNQ GRC GRD GTM GUY
        HND HRV HTI HUN IDN IND IRL IRN IRQ ISL ISR ITA JAM JOR JPN KAZ KEN KGZ KHM KIR KNA KOR KWT LAO
        LBN LBR LBY LCA LIE LKA LSO LTU LUX LVA MAR MCO MDA MDG MDV MEX MHL MKD MLI MLT MMR MNE MNG MOZ
        MRT MUS MWI MYS NAM NER NGA NIC NLD NOR NPL NRU NZL OMN PAK PAN PER PHL PLW PNG POL PRK PRT PRY
        PSE QAT RKS ROU RUS RWA SAU SDN SEN SGP SLB SLE SLV SMR SOM SRB SSD STP SUR SVK SVN SWE SWZ SYC
        SYR TCD TGO THA TJK TKM TLS TON TTO TUN TUR TUV TWN TZA UGA UKR URY USA UZB VAT VCT VEN VNM VUT
        WSM YEM ZAF ZMB ZWE
        """
}
