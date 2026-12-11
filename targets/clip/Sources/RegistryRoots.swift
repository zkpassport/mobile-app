import Foundation

/// The latest certificate, circuit and sanctions roots of the registry on one chain.
struct RegistryRoots {
    let certificates: String
    let circuits: String
    let sanctions: String

    struct DownloadError: LocalizedError {
        let reason: String
        var errorDescription: String? { "registry roots download: \(reason)" }
    }

    /// The Rust core builds each request and checks the replies; this only sends them. An EVM
    /// chain's registry takes one request, an Aztec network's takes two.
    static func latest(chainId: UInt64) async throws -> RegistryRoots {
        var replies: [String] = []
        while true {
            let repliesJSON = String(decoding: try JSONEncoder().encode(replies), as: UTF8.self)
            let step = try coreFields(zkpassport_latest_roots_step(chainId, repliesJSON))
            if let certificates = step["certificates_root"], let circuits = step["circuits_root"],
               let sanctions = step["sanctions_root"] {
                return RegistryRoots(certificates: certificates, circuits: circuits, sanctions: sanctions)
            }

            guard let address = step["url"], let url = URL(string: address), let body = step["body"] else {
                throw DownloadError(reason: "core returned no request")
            }
            replies.append(String(decoding: try await post(body, to: url), as: UTF8.self))
        }
    }

    /// The time of Ethereum's latest block, or nil when the read fails.
    /// It serves a request on any chain, as in the full app.
    static func ethereumBlockTime() async -> Int? {
        // getCurrentBlockTimestamp of the Multicall contract
        let call = #"{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":"0xcA11bde05977b3631167028862bE2a173976CA11","data":"0x0f28c97d"},"latest"]}"#
        guard let address = try? coreFields(zkpassport_latest_roots_request(1))["url"],
              let url = URL(string: address),
              let reply = try? await post(call, to: url),
              let json = try? JSONSerialization.jsonObject(with: reply) as? [String: Any],
              let blockTimeHex = json["result"] as? String else { return nil }
        return Int(blockTimeHex.dropFirst(2), radix: 16)
    }

    private static func post(_ body: String, to url: URL) async throws -> Data {
        var post = URLRequest(url: url, timeoutInterval: 10)
        post.httpMethod = "POST"
        post.setValue("application/json", forHTTPHeaderField: "Content-Type")
        post.httpBody = Data(body.utf8)
        return try await URLSession.shared.data(for: post).0
    }

    private static func coreFields(_ coreJSON: UnsafeMutablePointer<CChar>) throws -> [String: String] {
        defer { zkpassport_free_string(coreJSON) }
        let json = Data(String(cString: coreJSON).utf8)
        let fields = try JSONSerialization.jsonObject(with: json) as? [String: String] ?? [:]
        if let error = fields["error"] { throw DownloadError(reason: error) }
        return fields
    }
}
