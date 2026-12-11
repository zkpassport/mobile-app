import Foundation

/// The invocation URL, stashed in the App Group at clip launch so the full app
/// can resume the same request after a handoff - no QR re-scan.
public enum PendingRequestStore {
    private static let fileName = "pending-request.json"

    public struct Pending: Codable {
        public var invocationURL: String
        public var capturedAt: Date
        public var issuingCountry: String?
        public init(invocationURL: String, capturedAt: Date) {
            self.invocationURL = invocationURL
            self.capturedAt = capturedAt
        }
    }

    private static var url: URL? {
        FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: HandoffStore.appGroupID)?
            .appendingPathComponent(fileName)
    }

    public static func save(invocationURL: String, at date: Date = Date()) {
        guard !invocationURL.isEmpty else { return }
        write(Pending(invocationURL: invocationURL, capturedAt: date))
    }

    /// So the full app skips the country step when the user adds an ID there
    public static func saveIssuingCountry(_ code: String?) {
        guard var pending = load() else { return }
        pending.issuingCountry = code
        write(pending)
    }

    private static func write(_ pending: Pending) {
        guard let url, let data = try? JSONEncoder.iso8601.encode(pending) else { return }
        try? data.write(to: url, options: .atomic)
    }

    public static func load() -> Pending? {
        guard let url, let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder.iso8601.decode(Pending.self, from: data)
    }

    public static func clear() {
        if let url { try? FileManager.default.removeItem(at: url) }
    }
}

private extension JSONEncoder {
    static var iso8601: JSONEncoder { let e = JSONEncoder(); e.dateEncodingStrategy = .iso8601; return e }
}
private extension JSONDecoder {
    static var iso8601: JSONDecoder { let d = JSONDecoder(); d.dateDecodingStrategy = .iso8601; return d }
}
