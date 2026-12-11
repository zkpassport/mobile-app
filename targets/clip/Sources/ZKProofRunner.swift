import Foundation
import PassportReader
import Swoir
import Swoirenberg

/// The complete post-scan pipeline. This is the ONLY orchestration code on the
/// Swift side - every decision (URLs, circuit selection, inputs, SRS size)
/// comes from the Rust core; this file just moves bytes and calls the prover.
///
/// The same five steps become the internal runner of the mobile SDK (Kotlin:
/// OkHttp + noir_android; browser: fetch + bb.js).
enum ZKProofRunner {

    /// How proofs reach the verifier:
    /// - `.fast`: send each subproof individually (web verification; default,
    ///   validated). No cloud dependency.
    /// - `.compressed` / `.compressedEvm`: aggregate into one outer proof via
    ///   the cloud prover (`.compressedEvm` is on-chain-verifiable).
    enum Mode { case fast, compressed, compressedEvm
        var isCompressed: Bool { self != .fast }
        var evm: Bool { self == .compressedEvm }
    }

    struct Config {
        var chainId: UInt64 = 1
        /// The circuit release the clip was built for, e.g. "0.22.0".
        var circuitVersion: String
        /// Root of the newest circuit release in the registry (hex).
        var circuitsRoot: String
        /// Certificate registry root (hex).
        var certificatesRoot: String
        /// Registry sanctions root (hex) for this chain - the fetched tree must match it.
        var sanctionsRoot: String
        /// The verifier query JSON (from the QR `c` param).
        var query: [String: Any]
        var mode: Mode = .fast
        var serviceScope: String = ""
        var serviceSubscope: String = ""
        /// The request's `NullifierType`; nil means non-salted.
        var uniqueIdentifierType: Int? = nil
    }

    /// One generated proof, in verifier-send order.
    struct ProofEntry {
        let name: String
        let proof: Data
        /// nil for the base circuits; present for disclosure circuits.
        let committedInputs: [String: Any]?
        let seconds: Double
        /// The circuit's vkey_hash (0x-prefixed) - the SDK/verifier needs it
        /// (fast: per subproof; compressed-evm: the outer circuit's).
        let vkeyHash: String?
    }

    struct ProofResultSet {
        var proofs: [ProofEntry] = []
        /// The QueryResult (built by the core) to send in the `done` message.
        var queryResult: [String: Any] = [:]
        var circuitVersion = ""
    }

    enum RunnerError: LocalizedError {
        case badResponse(String)
        var errorDescription: String? {
            if case .badResponse(let m) = self { return m }
            return nil
        }
    }

    private static func fetch(_ url: String) async throws -> Data {
        try await PrefetchCache.shared.data(for: url)
    }

    static func certificatesURL(_ config: Config) throws -> String {
        try coreURL(zkpassport_certificates_url(config.chainId, config.certificatesRoot), config)
    }

    static func manifestURL(_ config: Config) throws -> String {
        try coreURL(zkpassport_manifest_url(config.chainId, config.circuitVersion), config)
    }

    /// A URL the Rust core built, which is null for a chain the core does not support.
    private static func coreURL(_ url: UnsafeMutablePointer<CChar>?, _ config: Config) throws -> String {
        guard let url else { throw RunnerError.badResponse("unsupported chain \(config.chainId)") }
        defer { zkpassport_free_string(url) }
        return String(cString: url)
    }

    static func newestManifestURL(_ config: Config) throws -> String {
        let base = try circuitBase(config)
        return "\(base)/by-root/\(config.circuitsRoot)/manifest.json"
    }

    /// The manifest of the newest circuit release and its version, when the clip can use that
    /// release. Otherwise those of the release the clip was built for.
    private static func manifest(_ config: Config) async throws -> (json: Data, version: String) {
        if let newest = try? await fetch(newestManifestURL(config)),
           let version = (try? JSONSerialization.jsonObject(with: newest) as? [String: Any])?["version"] as? String,
           isPatch(version, of: config.circuitVersion) {
            return (newest, version)
        }
        return (try await fetch(manifestURL(config)), config.circuitVersion)
    }

    /// Only a patch release (same major and minor version) keeps the circuits compatible,
    /// as in the full app's rule for releases before 1.0.
    private static func isPatch(_ version: String, of builtFor: String) -> Bool {
        guard let lastDot = builtFor.lastIndex(of: ".") else { return false }
        return version.hasPrefix(builtFor[...lastDot])
    }

    /// Registry base (…/mainnet or …/testnet), derived from the manifest URL so it
    /// tracks the same host/chain. by-hash circuit URLs hang off this.
    static func circuitBase(_ config: Config) throws -> String {
        let m = try manifestURL(config)
        if let r = m.range(of: "/by-version") { return String(m[m.startIndex..<r.lowerBound]) }
        return m
    }

    /// Whether the query asks for a sanctions check, and if so whether strict mode.
    /// nil = no sanctions; false = regular; true = strict.
    private static func sanctionsStrict(_ query: [String: Any]) -> Bool? {
        guard let s = query["sanctions"] else { return nil }
        if let b = s as? Bool { return b ? false : nil }
        if let n = s as? Int { return n != 0 ? false : nil }
        if let obj = s as? [String: Any] { return (obj["strict"] as? Bool) == true }
        return false
    }

    private static func hexData(_ hex: String) -> Data {
        let h = hex.hasPrefix("0x") ? String(hex.dropFirst(2)) : hex
        var d = Data(capacity: h.count / 2)
        var i = h.startIndex
        while i < h.endIndex, let j = h.index(i, offsetBy: 2, limitedBy: h.endIndex) {
            if let b = UInt8(h[i..<j], radix: 16) { d.append(b) }
            i = j
        }
        return d
    }

    /// Warm what needs no registry roots the moment the clip's approval screen
    /// appears: the SRS (sized for the largest leaf circuit - a bigger
    /// file always works for smaller circuits), and, for returning users, the
    /// exact circuits from the last run. Kicking the SRS download + barretenberg
    /// setup off here keeps them off the proving critical path.
    /// (Was briefly deferred while chasing a DG2 read drop; that turned out to be
    /// a faulty passport - fails in the full app too - so the launch warmup is
    /// restored for faster proving.)
    static func prewarm() {
        SRSManager.shared.prewarm()
        for url in UserDefaults.standard.stringArray(forKey: "lastCircuitURLs") ?? [] {
            PrefetchCache.shared.prefetch(url)
        }
    }

    /// Warm the registry files. They start later because they need the roots.
    static func prefetch(config: Config) {
        guard let certificates = try? certificatesURL(config), let manifest = try? newestManifestURL(config) else {
            return
        }
        PrefetchCache.shared.prefetch(certificates)
        PrefetchCache.shared.prefetch(manifest)
    }

    /// A facematch leaf to prove via the cloud (the 2^21 facematch circuit is too big for
    /// on-device). Built by ClipFlowView from the capture+match → client_data → attestation.
    struct FacematchLeaf { let attestation: Data; let clientData: Data }

    static func run(
        passportData: ZKInputGen.PassportData,
        config: Config,
        facematch: FacematchLeaf? = nil,
        progress: @escaping (String) -> Void
    ) async throws -> ProofResultSet {
        // 1. Fetch registry data (URLs come from the Rust core; usually
        // already warm from the launch prefetch)
        progress("Getting ready…")
        let certificates = try certificatesURL(config)
        async let certsData = fetch(certificates)
        async let circuitManifest = manifest(config)

        // 2. Generate all inputs + the download plan (one Rust call). The master salt +
        // timestamp are shared with the facematch leaf so comm_in/commitments chain.
        progress("Checking your ID…")
        let (manifestBytes, circuitVersion) = try await circuitManifest
        let masterSalt = ZKInputGen.randomSalt()
        // An on-chain verifier rejects a proof time ahead of its block time, and a phone's clock can run ahead
        let blockTime = config.mode.evm ? await RegistryRoots.ethereumBlockTime() : nil
        let timestamp = blockTime ?? Int(Date().timeIntervalSince1970)
        if config.mode.evm {
            NSLog("ZKProofRunner: Ethereum block time %@", blockTime.map { "\($0)" } ?? "not read, using the phone clock")
        }
        let inputs = try ZKInputGen.generateInputs(
            data: passportData,
            packagedCertsJSON: try await certsData,
            manifestJSON: manifestBytes,
            query: config.query,
            evm: config.mode.evm,
            serviceScope: config.serviceScope,
            serviceSubscope: config.serviceSubscope,
            chainId: config.chainId,
            salt: masterSalt,
            currentDateTimestamp: timestamp,
            uniqueIdentifierType: config.uniqueIdentifierType
        )

        // Proving jobs in verifier-send order: base three (no committedInputs)
        // then the query-driven disclosures. This matches planList's order.
        // Disclosure committedInputs are pre-keyed by circuit name (ready to
        // send, and to merge for the outer proof).
        struct Job { let name: String; let inputs: [String: Any]; let committed: [String: Any]? }
        var jobs = inputs.base.map { Job(name: $0.name, inputs: $0.inputs, committed: nil) }
        for d in inputs.disclosures {
            jobs.append(Job(name: d.name, inputs: d.inputs, committed: [d.name: d.committedInputs]))
        }
        guard inputs.planList.count == jobs.count else {
            throw RunnerError.badResponse("plan/job count mismatch")
        }

        // 3+4. Download every circuit AND set up the SRS concurrently.
        progress("Downloading what's needed…")
        let urls = inputs.planList.map { $0["url"] as? String ?? "" }
        UserDefaults.standard.set(urls, forKey: "lastCircuitURLs")
        async let srsNumPoints = SRSManager.shared.numPoints(forCircuitSize: UInt32(inputs.srsSize))
        var circuitData = [Data?](repeating: nil, count: jobs.count)
        try await withThrowingTaskGroup(of: (Int, Data).self) { group in
            for (i, url) in urls.enumerated() {
                group.addTask { (i, try await fetch(url)) }
            }
            for try await (i, data) in group {
                circuitData[i] = data
            }
        }
        let globalNumPoints = try await srsNumPoints

        // 5. Prove each in order.
        var result = ProofResultSet(queryResult: inputs.queryResult, circuitVersion: circuitVersion)
        // For the outer proof: {name, proof hex, vkey b64} per subproof.
        var subproofsForOuter: [[String: String]] = []
        let proofCount = jobs.count
        for (i, job) in jobs.enumerated() {
            // Circuit name only in the log; the UI shows a plain count.
            NSLog("CircuitProve: proving %@ (%d of %d)", job.name, i + 1, proofCount)
            progress("Checking your ID (\(i + 1) of \(proofCount))…")
            let data = circuitData[i]!
            let size = inputs.planList[i]["size"] as? Int ?? 0
            let circuit = try Circuit(backend: Swoirenberg.self, manifestData: data, size: UInt32(size))
            circuit.num_points = globalNumPoints
            let circuitJSON = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            let vkeyB64 = circuitJSON?["vkey"] as? String
            let circuitVkeyHash = circuitJSON?["vkey_hash"] as? String
            let vkey = vkeyB64.flatMap { Data(base64Encoded: $0) }
            let start = Date()
            do {
                let proof = try circuit.prove(job.inputs, proof_type: "ultra_honk", vkey: vkey)
                // Strip noir_rs's 4-byte public-input-count prefix → wire format
                // publicInputs‖proof (also exactly what getProofData consumes).
                let stripped = Data(proof.dropFirst(4))
                let hex = stripped.map { String(format: "%02x", $0) }.joined()
                subproofsForOuter.append(["name": job.name, "proof": hex, "vkey": vkeyB64 ?? ""])
                result.proofs.append(ProofEntry(
                    name: job.name, proof: stripped,
                    committedInputs: job.committed, seconds: Date().timeIntervalSince(start),
                    vkeyHash: circuitVkeyHash))
            } catch {
                let stage = (try? circuit.execute(job.inputs)) != nil
                    ? "proving failed (backend)" : "witness solving failed (inputs)"
                if let j = try? JSONSerialization.data(withJSONObject: job.inputs, options: [.sortedKeys]),
                   let s = String(data: j, encoding: .utf8) {
                    NSLog("ZKProofRunner: FAILED job=%@ stage=%@ error=%@\ninputs=%@", job.name, stage, "\(error)", s)
                }
                throw RunnerError.badResponse("\(job.name): \(stage) - \(error)")
            }
        }

        // 5a. Sanctions: download the merkle tree + prove exclusion_check_sanctions ON-DEVICE
        // (121k gates — fits the base SRS). Shared salt → comm_in chains with the base.
        if let strict = sanctionsStrict(config.query) {
            progress("Checking sanctions lists…")
            // Fetch the per-root, chain-specific tree (mirrors the JS registry client) and
            // validate its root against the registry sanctions root inside the core.
            let treePath = try await SanctionsProver.ensureTree(chainId: config.chainId, root: config.sanctionsRoot)
            let sInputs = try SanctionsProver.circuitInputs(
                document: passportData.coreFields,
                serviceScope: config.serviceScope, serviceSubscope: config.serviceSubscope,
                nullifierSecret: nil, salt: masterSalt, timestamp: timestamp,
                treePath: treePath, isStrict: strict, expectedRoot: config.sanctionsRoot,
                uniqueIdentifierType: config.uniqueIdentifierType)
            let manifestObj = (try? JSONSerialization.jsonObject(with: manifestBytes)) as? [String: Any] ?? [:]
            guard let circuits = manifestObj["circuits"] as? [String: Any] else {
                throw RunnerError.badResponse("manifest missing circuits")
            }
            let sName = config.mode.evm ? "exclusion_check_sanctions_evm" : "exclusion_check_sanctions"
            guard let sEntry = circuits[sName] as? [String: Any], let sHash = sEntry["hash"] as? String,
                  let sSize = sEntry["size"] as? Int
            else { throw RunnerError.badResponse("manifest missing \(sName)") }
            let sBase = try circuitBase(config)
            let sData = try await fetch("\(sBase)/by-hash/\(sHash).json")
            let circuit = try Circuit(backend: Swoirenberg.self, manifestData: sData, size: UInt32(sSize))
            circuit.num_points = globalNumPoints
            let sJSON = (try? JSONSerialization.jsonObject(with: sData)) as? [String: Any]
            let vkeyB64 = sJSON?["vkey"] as? String
            let vkeyHash = sJSON?["vkey_hash"] as? String
            let start = Date()
            let proof = try circuit.prove(sInputs, proof_type: "ultra_honk", vkey: vkeyB64.flatMap { Data(base64Encoded: $0) })
            let stripped = Data(proof.dropFirst(4))
            subproofsForOuter.append(["name": sName, "proof": stripped.map { String(format: "%02x", $0) }.joined(), "vkey": vkeyB64 ?? ""])
            result.proofs.append(ProofEntry(
                name: sName, proof: stripped,
                committedInputs: [sName: ["rootHash": sInputs["root"] ?? "", "isStrict": strict]],
                seconds: Date().timeIntervalSince(start), vkeyHash: vkeyHash))
        }

        // 5b. Facematch leaf: too big for on-device, so generate its inputs (shared salt +
        // timestamp → comm_in chains with the base) and cloud-prove it.
        if let fm = facematch {
            progress("Matching your face to your ID photo…")
            let manifestObj = (try? JSONSerialization.jsonObject(with: manifestBytes)) as? [String: Any] ?? [:]
            guard let circuits = manifestObj["circuits"] as? [String: Any],
                  let regRoot = manifestObj["root"] as? String
            else { throw RunnerError.badResponse("manifest missing root/circuits") }
            let fmName = config.mode.evm ? "facematch_ios_evm" : "facematch_ios"
            guard let fmEntry = circuits[fmName] as? [String: Any], let fmHash = fmEntry["hash"] as? String
            else { throw RunnerError.badResponse("manifest missing \(fmName)") }
            let fmInputs = try FacematchProver.circuitInputs(
                document: passportData.coreFields,
                serviceScope: config.serviceScope, serviceSubscope: config.serviceSubscope,
                nullifierSecret: nil, salt: masterSalt, timestamp: timestamp,
                attestation: fm.attestation, clientData: fm.clientData)
            let fmBase = try circuitBase(config)
            let fmURL = "\(fmBase)/by-hash/\(fmHash).json"
            let fmData = try await fetch(fmURL)
            guard let fmJSON = try JSONSerialization.jsonObject(with: fmData) as? [String: Any]
            else { throw RunnerError.badResponse("bad facematch circuit JSON") }
            let (subproof, vkeyHash) = try await CloudProver.proveLeaf(
                circuitName: fmName, circuitRoot: regRoot, circuitJSON: fmJSON,
                inputs: fmInputs, recursive: config.mode.isCompressed)
            subproofsForOuter.append(subproof)
            // The SDK reads these under a fixed key, not under the circuit's name
            let committedName = config.mode.evm ? "facematch_evm" : "facematch"
            result.proofs.append(ProofEntry(
                name: fmName, proof: hexData(subproof["proof"] ?? ""),
                committedInputs: [committedName: FacematchProver.committedInputs(circuitInputs: fmInputs)],
                seconds: 0, vkeyHash: vkeyHash))
        }

        // 6. Compressed modes: aggregate the subproofs into one outer proof via
        // the cloud prover (the only step that isn't on-device).
        if config.mode.isCompressed {
            progress("Finishing up…")
            let manifestObj = (try? JSONSerialization.jsonObject(with: manifestBytes)) as? [String: Any] ?? [:]
            let merged = result.proofs.compactMap { $0.committedInputs }
                .reduce(into: [String: Any]()) { acc, c in c.forEach { acc[$0.key] = $0.value } }
            let outer = try await CloudProver.generateOuterProof(
                subproofs: subproofsForOuter, manifest: manifestObj,
                mode: config.mode, chainId: config.chainId, fetch: fetch)
            result = ProofResultSet(
                proofs: [ProofEntry(name: outer.name, proof: outer.proof, committedInputs: merged, seconds: 0,
                                    vkeyHash: outer.vkeyHash)],
                queryResult: result.queryResult, circuitVersion: circuitVersion)
        }
        return result
    }
}
