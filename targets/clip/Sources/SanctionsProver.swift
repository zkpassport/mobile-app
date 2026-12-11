import Foundation

// Swift wrapper for the sanctions exclusion flow: download the sanctions merkle tree
// (per-root, chain-specific - mirrors the JS registry client), then build the
// `exclusion_check_sanctions` circuit inputs via the Rust FFI (merkle non-membership
// proofs). The core validates the fetched tree's root against the registry root
// before proving. Proven on-device like the other disclosures.
enum SanctionsProver {
    enum SError: LocalizedError {
        case core(String), download(String)
        var errorDescription: String? {
            switch self {
            case .core(let m): return "sanctions inputs: \(m)"
            case .download(let m): return "sanctions tree: \(m)"
            }
        }
    }

    /// The sanctions tree of a root, on the CDN folder of the chain's network. The Rust core
    /// builds the URL, as it does for the certificates and the circuits. The server sends the
    /// `.gz` file with `Content-Encoding: gzip`, so `URLSession` hands back the decompressed JSON.
    static func treeURL(chainId: UInt64, root: String) throws -> URL {
        guard let address = zkpassport_sanctions_tree_url(chainId, root) else {
            throw SError.core("unsupported chain \(chainId)")
        }
        defer { zkpassport_free_string(address) }
        return URL(string: String(cString: address))!
    }

    private static let cacheFolder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    private static let treeFilePrefix = "sanctions_"

    private static func cachePath(root: String) -> URL {
        // Keyed by root so a registry root change re-downloads the matching tree.
        let suffix = String(root.lowercased().replacingOccurrences(of: "0x", with: "").prefix(16))
        return cacheFolder.appendingPathComponent("\(treeFilePrefix)\(suffix).json")
    }

    /// A tree is about 36 MB and every registry root has its own, so only the newest is kept.
    private static func removeCachedTrees() {
        let cachedFiles = (try? FileManager.default.contentsOfDirectory(at: cacheFolder, includingPropertiesForKeys: nil)) ?? []
        for file in cachedFiles where file.lastPathComponent.hasPrefix(treeFilePrefix) {
            try? FileManager.default.removeItem(at: file)
        }
    }

    /// Download the per-root sanctions tree (cached) and return its local file path.
    static func ensureTree(chainId: UInt64, root: String) async throws -> String {
        let path = cachePath(root: root)
        if !FileManager.default.fileExists(atPath: path.path) {
            let (data, resp) = try await URLSession.shared.data(from: try treeURL(chainId: chainId, root: root))
            guard (resp as? HTTPURLResponse)?.statusCode == 200 else {
                throw SError.download("status \((resp as? HTTPURLResponse)?.statusCode ?? -1)")
            }
            removeCachedTrees()
            try data.write(to: path, options: .atomic)
        }
        return path.path
    }

    /// Build the exclusion_check_sanctions circuit inputs. `treePath` from `ensureTree()`;
    /// `expectedRoot` is the registry sanctions root the core validates the tree against.
    static func circuitInputs(document: [String: Any], serviceScope: String, serviceSubscope: String,
                              nullifierSecret: String?, salt: String, timestamp: Int,
                              treePath: String, isStrict: Bool, expectedRoot: String,
                              uniqueIdentifierType: Int? = nil) throws -> [String: Any] {
        var req: [String: Any] = [
            "service_scope": serviceScope, "service_subscope": serviceSubscope,
            "current_date_timestamp": timestamp, "salt": salt,
            "tree_path": treePath, "is_strict": isStrict, "expected_root": expectedRoot,
        ]
        req.merge(document) { $1 }
        if let uniqueIdentifierType { req["unique_identifier_type"] = uniqueIdentifierType }
        if let nullifierSecret { req["nullifier_secret"] = nullifierSecret }
        let data = try JSONSerialization.data(withJSONObject: req)
        guard let str = String(data: data, encoding: .utf8) else { throw SError.core("encode request") }
        guard let ptr = zkpassport_sanctions_circuit_inputs(str) else { throw SError.core("core returned null") }
        defer { zkpassport_free_string(ptr) }
        guard let obj = try JSONSerialization.jsonObject(with: Data(String(cString: ptr).utf8)) as? [String: Any]
        else { throw SError.core("decode response") }
        if let e = obj["error"] as? String { throw SError.core(e) }
        return obj
    }
}
