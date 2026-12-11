import LocalAuthentication

// Face ID / Touch ID gate for reusing a stored ID. The passport is already encrypted
// at rest (SecureStore, AES-256-GCM); this adds a presence check so a saved ID can't be
// reused for a new verifier without the device owner. Falls back to the passcode, and
// never hard-locks a device with no biometrics/passcode set.
enum Biometrics {
    static func authenticate(reason: String) async -> Bool {
        let ctx = LAContext()
        var err: NSError?
        // Biometrics with passcode fallback; if neither is available, don't block the
        // user (the data is still AES-encrypted on disk).
        guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &err) else { return true }
        return await withCheckedContinuation { cont in
            ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in
                cont.resume(returning: ok)
            }
        }
    }
}
