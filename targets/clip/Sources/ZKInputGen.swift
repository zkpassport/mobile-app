import Foundation
import PassportReader

/// Bridge to the Rust input-generation core (zkpassport-core via C ABI).
/// Produces the four circuit input sets (dsc, id_data, integrity, age) from
/// the raw chip data, ready to feed into Swoir/barretenberg.
enum ZKInputGen {

    /// One disclosure circuit the query asked for.
    struct Disclosure {
        let name: String
        let inputs: [String: Any]
        let committedInputs: [String: Any]
    }

    struct CircuitInputs {
        /// The base circuits in proving order: three for a chip ID, one for an Aadhaar.
        let base: [(name: String, inputs: [String: Any])]
        /// Query-driven disclosure circuits (0+).
        let disclosures: [Disclosure]
        /// Download plan entries {name, hash, size, url}, base-first then
        /// disclosures - same order as the proving list.
        let planList: [[String: Any]]
        let srsSize: Int
        /// Disclosed field values (firstname/nationality/…) computed by the
        /// core the same way the verifier parses them.
        let disclosedValues: [String: Any]
        /// The QueryResult to send in the bridge `done` message - built by the
        /// core (single source of truth across platforms).
        let queryResult: [String: Any]
    }

    enum InputGenError: LocalizedError {
        case missingDataGroup(String)
        case core(String)

        var errorDescription: String? {
            switch self {
            case .missingDataGroup(let dg): return "Missing data group: \(dg)"
            case .core(let message): return message
            }
        }
    }

    /// One random 31-byte field element as 0x-hex (fits BN254).
    static func randomSalt() -> String {
        var bytes = [UInt8](repeating: 0, count: 31)
        let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        precondition(status == errSecSuccess, "SecRandomCopyBytes failed")
        return "0x" + bytes.map { String(format: "%02x", $0) }.joined()
    }

    /// Generate all four circuit input sets.
    /// - Parameters:
    ///   - passport: the NFC-read passport model (needs SOD, DG1, DG2).
    ///   - packagedCertsJSON: the registry packaged-certificates file (v1)
    ///     as downloaded (must contain `certificates`, `root`, `timestamp`).
    ///   - minAge: the age bound to prove (e.g. 18 for `gte`).
    ///   - serviceScope: verifier domain (hashed like getServiceScopeHash).
    ///   - serviceSubscope: verifier subscope string.
    /// Raw chip data - from a live NFC read or the secure reuse store.
    /// DG2 is optional: the SOD already carries the DG2 hash, so the photo is
    /// never read over NFC (it's the slowest read and the main source of
    /// lost-tag failures).
    struct PassportData {
        let sod: Data
        let dg1: Data
        let dg2: Data?
        /// An Aadhaar has no chip data: the core takes its QR data instead
        var aadhaar: AadhaarQR? = nil

        /// The ID as the core's requests take it.
        var coreFields: [String: Any] {
            if let aadhaar {
                return ["aadhaar": ["signed_data": aadhaar.signedData.base64EncodedString(),
                                    "signature": aadhaar.signature.base64EncodedString()]]
            }
            return ["sod": sod.base64EncodedString(), "dg1": dg1.base64EncodedString()]
        }

        init(aadhaar: AadhaarQR) {
            self.init(sod: Data(), dg1: Data())
            self.aadhaar = aadhaar
        }

        init(sod: Data, dg1: Data, dg2: Data? = nil) {
            self.sod = sod
            self.dg1 = dg1
            self.dg2 = dg2
        }

        init(passport: NFCPassportModel) throws {
            guard let sod = passport.getDataGroup(.SOD)?.data else {
                throw InputGenError.missingDataGroup("SOD")
            }
            guard let dg1 = passport.getDataGroup(.DG1)?.data else {
                throw InputGenError.missingDataGroup("DG1")
            }
            let dg2 = passport.getDataGroup(.DG2)?.data
            self.init(sod: Data(sod), dg1: Data(dg1), dg2: dg2.map { Data($0) })
        }
    }

    static func generateInputs(
        data: PassportData,
        packagedCertsJSON: Data,
        manifestJSON: Data?,
        query: [String: Any],
        evm: Bool,
        serviceScope: String,
        serviceSubscope: String,
        chainId: UInt64,
        // Shared with a facematch leaf so comm_in/commitments chain; defaults preserve
        // the standalone behaviour.
        salt: String? = nil,
        currentDateTimestamp: Int? = nil,
        uniqueIdentifierType: Int? = nil
    ) throws -> CircuitInputs {
        let certsFile = try JSONSerialization.jsonObject(with: packagedCertsJSON) as? [String: Any]
        guard let certsFile,
              let certificates = certsFile["certificates"],
              let root = certsFile["root"],
              let timestamp = certsFile["timestamp"],
              let version = certsFile["version"]
        else {
            throw InputGenError.core("Invalid packaged certificates file")
        }

        var request: [String: Any] = [
            "certificates": certificates,
            "certs_meta": [
                "version": version, "root": root, "timestamp": timestamp,
                "revocations": certsFile["revocations"] ?? [],
                "masterlists": certsFile["masterlists"] ?? [],
            ],
            "query": query,
            "evm": evm,
            "service_scope": serviceScope,
            "service_subscope": serviceSubscope,
            "chain_id": chainId,
            "current_date_timestamp": currentDateTimestamp ?? Int(Date().timeIntervalSince1970),
            // ONE master salt - the core derives all base + disclosure salts
            // so the proof commitments chain and verify.
            "salt": salt ?? randomSalt(),
        ]
        request.merge(data.coreFields) { $1 }
        if let uniqueIdentifierType { request["unique_identifier_type"] = uniqueIdentifierType }
        // DG2 is deliberately NOT sent to the core: base + disclosure proofs use
        // the SOD's DG2 hash (no facematch in the clip), and passing the bytes
        // breaks disclosure witness-solving. It still reaches the app via the
        // handoff export (PassportExport reads it straight off the passport).
        if let manifestJSON,
           let manifest = try JSONSerialization.jsonObject(with: manifestJSON) as? [String: Any] {
            request["manifest"] = manifest
        }

        let requestData = try JSONSerialization.data(withJSONObject: request)
        guard let requestString = String(data: requestData, encoding: .utf8) else {
            throw InputGenError.core("Could not encode request")
        }
        guard let resultPtr = zkpassport_generate_inputs(requestString) else {
            throw InputGenError.core("Core returned null")
        }
        defer { zkpassport_free_string(resultPtr) }

        guard let resultData = String(cString: resultPtr).data(using: .utf8),
              let result = try JSONSerialization.jsonObject(with: resultData) as? [String: Any]
        else {
            throw InputGenError.core("Could not decode core response")
        }
        if let error = result["error"] as? String {
            throw InputGenError.core(error)
        }
        let baseKeys = data.aadhaar != nil ? ["aadhaar_id"] : ["dsc", "id_data", "integrity"]
        let base = baseKeys.compactMap { key -> (name: String, inputs: [String: Any])? in
            guard let name = (result["base_circuits"] as? [String: String])?[key],
                  let inputs = result[key] as? [String: Any] else { return nil }
            return (name, inputs)
        }
        guard base.count == baseKeys.count,
              let discsRaw = result["disclosures"] as? [[String: Any]],
              let circuits = result["circuits"] as? [String: Any],
              let planList = circuits["list"] as? [[String: Any]],
              let srsSize = circuits["srs_size"] as? Int
        else {
            throw InputGenError.core("Core response missing fields")
        }
        let disclosures = discsRaw.map {
            Disclosure(
                name: $0["name"] as? String ?? "",
                inputs: $0["inputs"] as? [String: Any] ?? [:],
                committedInputs: $0["committedInputs"] as? [String: Any] ?? [:])
        }
        let disclosedValues = result["disclosed"] as? [String: Any] ?? [:]
        let queryResult = result["query_result"] as? [String: Any] ?? [:]
        return CircuitInputs(
            base: base, disclosures: disclosures, planList: planList, srsSize: srsSize,
            disclosedValues: disclosedValues, queryResult: queryResult)
    }
}
