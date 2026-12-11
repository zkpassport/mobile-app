import CryptoKit
import DeviceCheck
import Foundation

// Dev diagnostic: is App Attest usable in the clip? (verified true on-device)
// Dev-only (invoked from DevPassportSheet's Diagnostics) — stripped from Release
// so it carries no weight against the clip's 15MB budget.
#if DEBUG
enum AppAttestProbe {
    static func run() async -> String {
        var out: [String] = []
        func log(_ s: String) { out.append(s); NSLog("AppAttestProbe: %@", s) }
        let svc = DCAppAttestService.shared
        guard svc.isSupported else { log("isSupported = false → not available"); return out.joined(separator: "\n") }
        log("isSupported = true")
        do {
            let keyId: String = try await withCheckedThrowingContinuation { c in
                svc.generateKey { id, e in if let e { c.resume(throwing: e) } else { c.resume(returning: id ?? "") } }
            }
            log("generateKey OK: \(keyId.prefix(14))…")
            let hash = Data(SHA256.hash(data: Data(UUID().uuidString.utf8)))
            let att: Data = try await withCheckedThrowingContinuation { c in
                svc.attestKey(keyId, clientDataHash: hash) { o, e in if let e { c.resume(throwing: e) } else { c.resume(returning: o ?? Data()) } }
            }
            log("attestKey OK: \(att.count) bytes ✅")
        } catch { log("FAILED: \((error as NSError).localizedDescription)") }
        return out.joined(separator: "\n")
    }
}
#endif
