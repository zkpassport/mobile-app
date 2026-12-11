import Foundation

/// Thin websocket transport for the bridge. All protocol logic (ECDH, AES-GCM,
/// envelopes, handshake) lives in the Rust zkpassport-bridge crate - this file
/// only moves strings and answers pings.
/// `@unchecked Sendable`: `task` is assigned once in `connect()` before any
/// callback can run, and the state the socket callback writes is guarded by `stateLock` below.
final class BridgeClient: @unchecked Sendable {
    private let verifierPubkey: String
    private let secretHex: String
    private var handshake = ""
    private var websiteSaidHello: Bool
    private var task: URLSessionWebSocketTask?

    /// The website accepts one key per request. A connection that follows an earlier one
    /// for the same request keeps that key and does not repeat a handshake that arrived.
    init(verifierPubkey: String, continuing previous: BridgeClient? = nil) {
        self.verifierPubkey = verifierPubkey
        if let previous {
            self.secretHex = previous.secretHex
        } else {
            var bytes = [UInt8](repeating: 0, count: 32)
            _ = SecRandomCopyBytes(kSecRandomDefault, 32, &bytes)
            self.secretHex = bytes.map { String(format: "%02x", $0) }.joined()
        }
        self.websiteSaidHello = previous?.websiteHasHandshake ?? false
    }

    var isOpen: Bool { task?.state == .running }

    private func entropyHex() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, 32, &bytes)
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    private func rust(_ call: () -> UnsafeMutablePointer<CChar>?) throws -> String {
        guard let ptr = call() else { throw URLError(.cannotParseResponse) }
        defer { zkbridge_free(ptr) }
        let s = String(cString: ptr)
        if s.hasPrefix("{\"error\"") { throw NSError(domain: "bridge", code: 1, userInfo: [NSLocalizedDescriptionKey: s]) }
        return s
    }

    /// Opens the connection without the handshake, so the website does not see this phone yet.
    func connect() throws {
        let url = try rust {
            zkbridge_connect_url("wss://bridge.zkpassport.id", verifierPubkey, secretHex, entropyHex())
        }
        guard var parts = URLComponents(string: url),
              let handshakeBase64 = parts.queryItems?.first(where: { $0.name == "moc" })?.value,
              let handshakeJSON = Data(base64Encoded: handshakeBase64) else { throw URLError(.badURL) }
        handshake = String(decoding: handshakeJSON, as: UTF8.self)
        parts.queryItems = parts.queryItems?.filter { $0.name != "moc" }
        guard let u = parts.url else { throw URLError(.badURL) }
        task = URLSession.shared.webSocketTask(with: u)
        task?.resume()
        listen()
    }

    /// Introduces this phone to the website. From then on the website accepts no other phone.
    /// A handshake written to a dying connection can be lost, so a later attempt sends it again
    /// until the website has answered. The website ignores a repeat.
    func sendHandshake() async throws {
        if websiteHasHandshake { return }
        try await task?.send(.string(handshake))
        await waitForSecureChannel()
    }

    private var websiteHasHandshake: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return websiteSaidHello
    }

    private var helloContinuation: CheckedContinuation<Void, Never>?
    private var relayReportedOrigin: String?
    private let stateLock = NSLock()

    /// The website's origin as the relay saw it; nil until the relay has reported it.
    var websiteOrigin: String? {
        stateLock.lock()
        defer { stateLock.unlock() }
        return relayReportedOrigin
    }

    /// The relay adds the sender's origin to every frame it forwards, so a frame
    /// without one comes from the relay itself and the website cannot fake it.
    private func storeWebsiteOrigin(from frame: String) {
        guard let json = (try? JSONSerialization.jsonObject(with: Data(frame.utf8))) as? [String: Any],
              json["method"] as? String == "ooc", json["origin"] == nil,
              let origin = (json["params"] as? [String: Any])?["origin"] as? String else { return }
        stateLock.lock()
        if relayReportedOrigin == nil { relayReportedOrigin = origin }
        stateLock.unlock()
    }

    /// Resume the hello continuation at most once. The socket callback and the
    /// timeout below race for it, and resuming a CheckedContinuation twice traps.
    private func resumeHello(isAnswerToHandshake: Bool = false) {
        stateLock.lock()
        if isAnswerToHandshake { websiteSaidHello = true }
        let c = helloContinuation
        helloContinuation = nil
        stateLock.unlock()
        c?.resume()
    }

    private func listen() {
        task?.receive { [weak self] result in
            guard let self, case .success(let msg) = result else { return }
            if case .string(let text) = msg,
               let inner = try? self.rust({ zkbridge_decrypt(self.verifierPubkey, self.secretHex, text) }) {
                if inner.contains("\"ping\"") {
                    self.task?.send(.string(#"{"jsonrpc":"2.0","method":"pong","params":{},"nocache":true}"#)) { _ in }
                }
                self.storeWebsiteOrigin(from: text)
                // `hello` (or `ooc`) = the SDK confirmed the secure channel.
                if inner.contains("\"hello\"") || inner.contains("\"ooc\"") {
                    self.resumeHello(isAnswerToHandshake: inner.contains("\"hello\""))
                }
            }
            self.listen()
        }
    }

    /// Wait (max `seconds`) for the SDK's hello before sending messages -
    /// guarantees the socket is open and the peer is listening.
    func waitForSecureChannel(seconds: Double = 5) async {
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            stateLock.lock()
            helloContinuation = c
            stateLock.unlock()
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
                self?.resumeHello()
            }
        }
    }

    func send(method: String, params: Any) async throws {
        let json = try JSONSerialization.data(withJSONObject: params)
        let framesJSON = try rust {
            zkbridge_encrypt(verifierPubkey, secretHex, method,
                             String(data: json, encoding: .utf8)!, entropyHex())
        }
        // zkbridge_encrypt returns a JSON array of frames (multi-chunk for
        // large payloads like proofs) - send each as its own ws message.
        // Small inter-frame pause: the relay drops frames when firehosed.
        let frames = try JSONSerialization.jsonObject(with: framesJSON.data(using: .utf8)!) as? [String] ?? []
        for frame in frames {
            try await task?.send(.string(frame))
            try? await Task.sleep(nanoseconds: 150_000_000)
        }
    }

    func close() {
        task?.cancel(with: .normalClosure, reason: nil)
    }
}
