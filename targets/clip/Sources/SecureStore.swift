import CryptoKit
import Foundation
import Security

/// AES-256-GCM at-rest storage for the scanned passport (key in Keychain,
/// ciphertext in the App Group) so a returning user re-proves without re-scanning.
enum SecureStore {

    struct StoredPassport: Codable {
        var payload: HandoffPayload
        var sod: Data
        var dg1: Data
        var dg2: Data?
        var faceImage: Data?
    }

    private static let keyTag = "app.zkpassport.zkpassport.storekey"
    private static let filename = "passport.sealed"

    private static var fileURL: URL? {
        FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: HandoffStore.appGroupID)?
            .appendingPathComponent(filename)
    }

    private static func faceScanURL(strict: Bool) -> URL? {
        fileURL?.deletingLastPathComponent()
            .appendingPathComponent(strict ? "facescan-strict.sealed" : "facescan-regular.sealed")
    }

    // MARK: Keychain-held symmetric key

    private static func loadOrCreateKey() -> SymmetricKey? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: keyTag,
            kSecReturnData as String: true,
        ]
        var item: CFTypeRef?
        if SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
           let data = item as? Data {
            return SymmetricKey(data: data)
        }
        let key = SymmetricKey(size: .bits256)
        let keyData = key.withUnsafeBytes { Data($0) }
        let add: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: keyTag,
            kSecValueData as String: keyData,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess ? key : nil
    }

    private static func seal(_ plaintext: Data, to url: URL?) {
        guard let url, let key = loadOrCreateKey(),
              let sealed = try? AES.GCM.seal(plaintext, using: key).combined
        else { return }
        try? sealed.write(to: url, options: .completeFileProtection)
    }

    private static func open(_ url: URL?) -> Data? {
        guard let url, let key = loadOrCreateKey(),
              let sealed = try? Data(contentsOf: url),
              let box = try? AES.GCM.SealedBox(combined: sealed)
        else { return nil }
        return try? AES.GCM.open(box, using: key)
    }

    private static func removeFaceScan(strict: Bool) {
        if let url = faceScanURL(strict: strict) { try? FileManager.default.removeItem(at: url) }
    }

    // MARK: API

    static func save(_ passport: StoredPassport) {
        guard let plaintext = try? JSONEncoder().encode(passport) else { return }
        seal(plaintext, to: fileURL)
        // The stored face scans belong to the ID saved before
        removeFaceScan(strict: false)
        removeFaceScan(strict: true)
    }

    static func load() -> StoredPassport? {
        guard let plaintext = open(fileURL) else { return nil }
        return try? JSONDecoder().decode(StoredPassport.self, from: plaintext)
    }

    /// Keeps the result of a face scan for the saved ID, one per face match mode. It is a file
    /// of its own: as a part of the saved ID it would add 16 KB to the clip.
    static func saveFaceScan(_ faceScan: ZKProofRunner.FacematchLeaf, strict: Bool) {
        let record: [String: Any] = ["attestation": faceScan.attestation, "clientData": faceScan.clientData,
                                     "storedAt": Date()]
        guard let plaintext = try? PropertyListSerialization.data(fromPropertyList: record, format: .binary, options: 0)
        else { return }
        seal(plaintext, to: faceScanURL(strict: strict))
    }

    /// A stored face scan can be used for 30 days, as in the full app.
    static func reusableFaceScan(strict: Bool) -> ZKProofRunner.FacematchLeaf? {
        guard let plaintext = open(faceScanURL(strict: strict)),
              let record = try? PropertyListSerialization.propertyList(from: plaintext, format: nil) as? [String: Any],
              let attestation = record["attestation"] as? Data,
              let clientData = record["clientData"] as? Data,
              let storedAt = record["storedAt"] as? Date,
              storedAt.timeIntervalSinceNow >= -30 * 24 * 60 * 60
        else { return nil }
        return .init(attestation: attestation, clientData: clientData)
    }

    static func clear() {
        if let url = fileURL { try? FileManager.default.removeItem(at: url) }
    }
}
