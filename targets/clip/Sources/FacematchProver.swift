import DeviceCheck
import Foundation

// Swift wrapper over the Rust facematch FFI (zkpassport_facematch_*). Builds the
// client_data the clip App-Attest-signs, and derives the attestation witness fields.
// Byte-identical to the app's TS path (validated in the Rust core against an oracle).
enum FacematchProver {
    enum FMError: LocalizedError {
        case core(String)
        var errorDescription: String? { if case .core(let m) = self { return m }; return nil }
    }

    struct ClientData {
        let der: Data            // the ZKPassportAppAttest DER
        let attestHashB64: String // poseidon2 hash to pass to App Attest attestKey
        let dg2FaceprintHash: Data
    }

    private static func requestString(_ request: [String: Any]) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: request)
        guard let str = String(data: data, encoding: .utf8) else { throw FMError.core("encode request") }
        return str
    }

    private static func decode(_ ptr: UnsafeMutablePointer<CChar>?) throws -> [String: Any] {
        guard let ptr else { throw FMError.core("core returned null") }
        defer { zkpassport_free_string(ptr) }
        guard let obj = try JSONSerialization.jsonObject(with: Data(String(cString: ptr).utf8)) as? [String: Any]
        else { throw FMError.core("decode response") }
        if let e = obj["error"] as? String { throw FMError.core(e) }
        return obj
    }

    /// Build client_data from the match result. The DG2 hash (the client_data digest) is
    /// resolved from the SOD in Rust so it matches the circuit's committed value; pass `dg2Hash`
    /// directly only for the dev test. `cosine`/`threshold` are the raw scores in [-1,1].
    static func buildClientData(appVersion: String, mode: Int,
                                sod: Data? = nil, dg2: Data? = nil, dg2Hash: Data? = nil,
                                dg2Faceprint: [Float], cosine: Float, threshold: Float) throws -> ClientData {
        var req: [String: Any] = [
            "appVersion": appVersion,
            "mode": mode,
            "dg2Faceprint": dg2Faceprint,
            "cosine": Int((cosine * 1e8).rounded()),
            "threshold": Int((threshold * 1e8).rounded()),
        ]
        if let dg2Hash { req["dg2Hash"] = dg2Hash.hexString }
        if let sod { req["sod"] = sod.base64EncodedString() }
        if let dg2 { req["dg2"] = dg2.base64EncodedString() }
        let o = try decode(zkpassport_facematch_client_data(requestString(req)))
        guard let cdHex = o["clientData"] as? String, let hashB64 = o["clientDataHashB64"] as? String,
              let fpHex = o["dg2FaceprintHash"] as? String
        else { throw FMError.core("missing client_data fields") }
        return ClientData(der: Data(hex: cdHex), attestHashB64: hashB64, dg2FaceprintHash: Data(hex: fpHex))
    }

    /// Generate the full facematch circuit inputs (base disclosure + attestation).
    static func circuitInputs(document: [String: Any], serviceScope: String,
                              serviceSubscope: String, nullifierSecret: String?, salt: String,
                              timestamp: Int, attestation: Data, clientData: Data) throws -> [String: Any] {
        var req: [String: Any] = [
            "service_scope": serviceScope, "service_subscope": serviceSubscope,
            "current_date_timestamp": timestamp, "salt": salt,
            "attestation": attestation.base64EncodedString(), "clientData": clientData.hexString,
        ]
        req.merge(document) { $1 }
        if let nullifierSecret { req["nullifier_secret"] = nullifierSecret }
        return try decode(zkpassport_facematch_circuit_inputs(requestString(req)))
    }

    /// The proof's public parameters in the form the SDK reads. The hashes are of Apple's root key and of
    /// `YL5MS3Z639.app.zkpassport.zkpassport.clip`, the app id in the clip's attestation: a cross-repo contract.
    static func committedInputs(circuitInputs: [String: Any]) -> [String: Any] {
        [
            "rootKeyLeaf": "0x2532418a107c5306fa8308c22255792cf77e4a290cbce8a840a642a3e591340b",
            "environment": circuitInputs["environment"] as? Int == 1 ? "production" : "development",
            "appIdHash": "0x1409355f7733451c37093c8aac68611b102c0f270c9961d74ef6cfa6f888d3f0",
            "integrityPubkeyHash": "0x0",
            "mode": circuitInputs["facematch_mode"] as? Int == 1 ? "regular" : "strict",
        ]
    }

    /// App-Attest-sign the client_data hash → attestation. Generates a fresh key each call.
    static func attest(clientDataHashB64 hashB64: String) async throws -> Data {
        let svc = DCAppAttestService.shared
        guard svc.isSupported else { throw FMError.core("App Attest unsupported") }
        guard let hash = Data(base64Encoded: hashB64) else { throw FMError.core("bad hash b64") }
        let keyId: String = try await withCheckedThrowingContinuation { c in
            svc.generateKey { id, e in if let e { c.resume(throwing: e) } else { c.resume(returning: id ?? "") } }
        }
        return try await withCheckedThrowingContinuation { c in
            svc.attestKey(keyId, clientDataHash: hash) { o, e in
                if let e { c.resume(throwing: e) } else { c.resume(returning: o ?? Data()) }
            }
        }
    }

    /// Derive the attestation witness fields (hex strings + env/app_id/mode).
    static func attestationInputs(attestation: Data, clientData: Data) throws -> [String: Any] {
        let req: [String: Any] = [
            "attestation": attestation.base64EncodedString(),
            "clientData": clientData.hexString,
        ]
        return try decode(zkpassport_facematch_attestation_inputs(requestString(req)))
    }
}

extension Data {
    var hexString: String { map { String(format: "%02x", $0) }.joined() }

    init(hex: String) {
        var d = Data(capacity: hex.count / 2)
        var idx = hex.startIndex
        while idx < hex.endIndex, let next = hex.index(idx, offsetBy: 2, limitedBy: hex.endIndex) {
            if let b = UInt8(hex[idx..<next], radix: 16) { d.append(b) }
            idx = next
        }
        self = d
    }
}
