import Foundation

// The payload the App Clip captures and the full app picks up after install.
// Written to the shared App Group container, which survives the clip -> app upgrade.
public struct HandoffPayload: Codable {
    public var requestJSON: String            // the verification request from the invocation URL
    public var mrzKey: String                 // BAC/PACE key (not the raw MRZ)
    public var firstName: String
    public var lastName: String
    public var nationality: String
    public var documentNumber: String
    public var dateOfBirth: String
    public var dateOfExpiry: String
    public var documentType: String
    public var passiveAuthPassed: Bool        // did the clip's integrity check pass
    public var dataGroupsRead: [String]
    public var capturedAt: Date
    // Optional so older persisted payloads still decode; used by the local
    // eligibility check for gender / issuing-country conditions.
    public var gender: String?
    public var issuingCountry: String?

    public init(requestJSON: String, mrzKey: String, firstName: String, lastName: String,
                nationality: String, documentNumber: String, dateOfBirth: String,
                dateOfExpiry: String, documentType: String, passiveAuthPassed: Bool,
                dataGroupsRead: [String], capturedAt: Date,
                gender: String? = nil, issuingCountry: String? = nil) {
        self.requestJSON = requestJSON
        self.mrzKey = mrzKey
        self.firstName = firstName
        self.lastName = lastName
        self.nationality = nationality
        self.documentNumber = documentNumber
        self.dateOfBirth = dateOfBirth
        self.dateOfExpiry = dateOfExpiry
        self.documentType = documentType
        self.passiveAuthPassed = passiveAuthPassed
        self.dataGroupsRead = dataGroupsRead
        self.capturedAt = capturedAt
        self.gender = gender
        self.issuingCountry = issuingCountry
    }
}

// Shared handoff channel over the App Group container. In production the payload
// (which contains passport data) must be encrypted at rest - here we keep it plain
// for the prototype and flag it. The full app consumes then clears it.
public enum HandoffStore {
    public static let appGroupID = "group.app.zkpassport.zkpassport"
    private static let fileName = "handoff.json"

    private static var url: URL? {
        FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: appGroupID)?
            .appendingPathComponent(fileName)
    }

    public static func save(_ payload: HandoffPayload) throws {
        guard var url else { throw HandoffError.noContainer }
        let data = try JSONEncoder.iso.encode(payload)
        // Encrypted at rest by iOS (complete protection) + excluded from backups - this
        // holds passport-derived data in the shared container until the app consumes it.
        try data.write(to: url, options: [.atomic, .completeFileProtection])
        var rv = URLResourceValues(); rv.isExcludedFromBackup = true
        try? url.setResourceValues(rv)
    }

    public static func load() -> HandoffPayload? {
        guard let url, let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder.iso.decode(HandoffPayload.self, from: data)
    }

    public static func clear() {
        if let url { try? FileManager.default.removeItem(at: url) }
    }

    enum HandoffError: Error { case noContainer }
}

private extension JSONEncoder {
    static var iso: JSONEncoder { let e = JSONEncoder(); e.dateEncodingStrategy = .iso8601; return e }
}
private extension JSONDecoder {
    static var iso: JSONDecoder { let d = JSONDecoder(); d.dateDecodingStrategy = .iso8601; return d }
}
