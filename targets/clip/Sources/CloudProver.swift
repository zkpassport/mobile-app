import Foundation

/// Cloud aggregation for the compressed / compressed-evm modes: turns the
/// on-device base + disclosure subproofs into a single outer proof the verifier
/// (or an on-chain contract, for EVM) checks. All decisions come from the Rust
/// core; this file only moves bytes to `cloud-prover.zkpassport.id`.
enum CloudProver {
    static let url = "https://cloud-prover.zkpassport.id/prove"

    struct OuterProof {
        let name: String
        /// Wire proof = public_inputs ‖ proof (both hex, concatenated).
        let proof: Data
        /// The outer circuit's vkey hash (circuit-registry hash) - the SDK needs
        /// it to build the on-chain proofVerificationData.
        let vkeyHash: String
    }

    enum CloudError: LocalizedError {
        case core(String), download(String), cloud(String)
        var errorDescription: String? {
            switch self {
            case .core(let m): return "outer inputs: \(m)"
            case .download(let m): return "outer circuit: \(m)"
            case .cloud(let m): return "cloud prover: \(m)"
            }
        }
    }

    static func generateOuterProof(
        subproofs: [[String: String]],
        manifest: [String: Any],
        mode: ZKProofRunner.Mode,
        chainId: UInt64,
        fetch: (String) async throws -> Data
    ) async throws -> OuterProof {
        // 1. Build the outer circuit inputs (Rust).
        let request: [String: Any] = [
            "subproofs": subproofs, "manifest": manifest,
            "evm": mode.evm, "chain_id": chainId,
        ]
        let reqData = try JSONSerialization.data(withJSONObject: request)
        guard let ptr = zkpassport_build_outer_request(String(data: reqData, encoding: .utf8)!)
        else { throw CloudError.core("null") }
        defer { zkpassport_free_string(ptr) }
        guard let built = try JSONSerialization.jsonObject(with: Data(String(cString: ptr).utf8)) as? [String: Any]
        else { throw CloudError.core("decode") }
        if let err = built["error"] as? String { throw CloudError.core(err) }
        guard let circuitName = built["circuit_name"] as? String,
              let circuitRoot = built["circuit_registry_root"] as? String,
              let outerURL = built["outer_circuit_url"] as? String,
              let inputs = built["inputs"]
        else { throw CloudError.core("missing fields") }

        // 2. Download the outer circuit (bytecode/abi/vkey/bb_version).
        let outerData = try await fetch(outerURL)
        guard let outer = try JSONSerialization.jsonObject(with: outerData) as? [String: Any],
              let bytecode = outer["bytecode"], let abi = outer["abi"],
              let hash = outer["hash"], let vkey = outer["vkey"] as? String,
              let bbVersion = outer["bb_version"]
        else { throw CloudError.download("bad outer circuit JSON") }
        // The SDK's on-chain proofVerificationData needs the outer circuit's
        // vkey_hash (0x-prefixed) - distinct from `hash` (a decimal content hash).
        let vkeyHash = (outer["vkey_hash"] as? String) ?? ""

        // 3. POST to the cloud prover.
        let body: [String: Any] = [
            "bb_version": bbVersion, "inputs": inputs, "vkey": vkey,
            "circuit_root": circuitRoot, "circuit_name": circuitName,
            "recursive": mode == .compressed,
            "evm": mode == .compressedEvm,
            "disable_zk": mode == .compressedEvm,
            "circuit": ["bytecode": bytecode, "abi": abi, "hash": hash],
        ]
        var req = URLRequest(url: URL(string: url)!)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        try setBody(body, on: &req)
        // The circuit is several megabytes to send and the proof takes over a minute
        req.timeoutInterval = 300
        let (data, resp) = try await post(req)
        guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
            let code = (resp as? HTTPURLResponse)?.statusCode ?? -1
            let bodyMsg = String(data: data, encoding: .utf8).map { String($0.prefix(400)) } ?? ""
            NSLog("CloudProver: /prove failed status=%ld bb_version=%@ circuit=%@ body=%@",
                  code, "\(bbVersion)", circuitName, bodyMsg)
            throw CloudError.cloud("status \(code): \(bodyMsg)")
        }
        guard let out = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let proof = out["proof"] as? String,
              let publicInputs = out["public_inputs"] as? String
        else { throw CloudError.cloud("bad response") }

        // Final proof = public_inputs ‖ proof (hex concat) → bytes.
        return OuterProof(name: circuitName, proof: hexToData(publicInputs + proof), vkeyHash: vkeyHash)
    }

    /// Cloud-prove a single leaf circuit too big for on-device (the 2^21 facematch circuit).
    /// Returns a subproof `{name, proof, vkey}` in the same wire format as the on-device
    /// leaves (proof = public_inputs‖proof hex), ready for `generateOuterProof`, + vkey_hash.
    static func proveLeaf(
        circuitName: String, circuitRoot: String, circuitJSON: [String: Any], inputs: Any,
        recursive: Bool = true
    ) async throws -> (subproof: [String: String], vkeyHash: String) {
        guard let bytecode = circuitJSON["bytecode"], let abi = circuitJSON["abi"],
              let hash = circuitJSON["hash"], let vkey = circuitJSON["vkey"] as? String,
              let bbVersion = circuitJSON["bb_version"]
        else { throw CloudError.download("bad circuit JSON") }
        let vkeyHash = (circuitJSON["vkey_hash"] as? String) ?? ""
        let body: [String: Any] = [
            "bb_version": bbVersion, "inputs": inputs, "vkey": vkey,
            "circuit_root": circuitRoot, "circuit_name": circuitName,
            "recursive": recursive, "evm": false, "disable_zk": false,
            "circuit": ["bytecode": bytecode, "abi": abi, "hash": hash],
        ]
        var req = URLRequest(url: URL(string: url)!)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        try setBody(body, on: &req)
        // The circuit is several megabytes to send and the proof takes over a minute
        req.timeoutInterval = 300
        let (data, resp) = try await post(req)
        guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
            let code = (resp as? HTTPURLResponse)?.statusCode ?? -1
            let bodyMsg = String(data: data, encoding: .utf8).map { String($0.prefix(400)) } ?? ""
            NSLog("CloudProver: /prove(leaf) failed status=%ld circuit=%@ body=%@", code, circuitName, bodyMsg)
            throw CloudError.cloud("status \(code): \(bodyMsg)")
        }
        guard let out = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let proof = out["proof"] as? String, let publicInputs = out["public_inputs"] as? String
        else { throw CloudError.cloud("bad response") }
        let pi = publicInputs.hasPrefix("0x") ? String(publicInputs.dropFirst(2)) : publicInputs
        let pf = proof.hasPrefix("0x") ? String(proof.dropFirst(2)) : proof
        return (["name": circuitName, "proof": pi + pf, "vkey": vkey], vkeyHash)
    }

    /// Sends the request compressed. The circuit in it is several megabytes, and a long
    /// upload is what a weak connection drops. The server takes the zlib format: a two-byte
    /// header, the deflated data and the Adler-32 checksum of the original.
    private static func setBody(_ body: [String: Any], on request: inout URLRequest) throws {
        let json = try JSONSerialization.data(withJSONObject: body)
        guard let deflated = try? (json as NSData).compressed(using: .zlib) as Data else {
            request.httpBody = json
            return
        }
        var low: UInt32 = 1, high: UInt32 = 0
        for byte in json {
            low = (low + UInt32(byte)) % 65521
            high = (high + low) % 65521
        }
        request.httpBody = Data([0x78, 0x9c]) + deflated
            + Data([UInt8(high >> 8), UInt8(high & 0xff), UInt8(low >> 8), UInt8(low & 0xff)])
        request.setValue("deflate", forHTTPHeaderField: "Content-Encoding")
    }

    /// What each connection of a request did, for the report of a failure.
    private final class Trace: NSObject, URLSessionTaskDelegate {
        var notes: [String] = []
        func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
            for transaction in metrics.transactionMetrics {
                notes.append("\(transaction.networkProtocolName ?? "?") sent \(transaction.countOfRequestBodyBytesSent)")
            }
        }
    }

    /// A dropped connection is tried again: the same request gives the same proof. Each try
    /// has a session of its own, so it starts on a new connection.
    private static func post(_ request: URLRequest) async throws -> (Data, URLResponse) {
        var attempts: [String] = []
        while true {
            let trace = Trace()
            let session = URLSession(configuration: .ephemeral)
            defer { session.finishTasksAndInvalidate() }
            let start = Date()
            do {
                return try await session.data(for: request, delegate: trace)
            } catch let error as URLError where error.code == .networkConnectionLost {
                attempts.append("\(Int(Date().timeIntervalSince(start)))s \(trace.notes.joined(separator: "/"))")
                NSLog("CloudProver: connection lost (%@)", attempts.joined(separator: "; "))
                if attempts.count == 3 {
                    throw CloudError.cloud("connection lost on each try: \(attempts.joined(separator: "; ")); "
                        + "body \(request.httpBody?.count ?? 0) bytes")
                }
            }
        }
    }

    private static func hexToData(_ hex: String) -> Data {
        let h = hex.hasPrefix("0x") ? String(hex.dropFirst(2)) : hex
        var data = Data(capacity: h.count / 2)
        var i = h.startIndex
        while i < h.endIndex, let j = h.index(i, offsetBy: 2, limitedBy: h.endIndex) {
            if let b = UInt8(h[i..<j], radix: 16) { data.append(b) }
            i = j
        }
        return data
    }
}
