import Foundation

// Lightweight product analytics for the App Clip. Mirrors the main app's
// EventReportingService: it POSTs plain JSON events to the zkpassport-api
// `/report` endpoint, which forwards them to PostHog server-side. No SDK, no
// keys, fire-and-forget - stays tiny and never blocks the flow.
//
// Every clip event carries `appClip: true` so it's distinguishable in PostHog.
// Event names + property keys match the main app so the two merge seamlessly.
// Only non-PII is ever sent (domain, counts, enum error codes) - never passport
// data or raw error messages (the app keeps those out of PostHog too).
enum ClipAnalytics {
    private static let endpoint = URL(string: "https://api.zkpassport.id/api/report")!

    // Per-launch fallback id, used when there's no request pubkey to group by.
    private static let sessionId = "s-\(Int(Date().timeIntervalSince1970 * 1000))-\(UUID().uuidString.prefix(8))"

    private static var appVersion: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
    }

    /// Fire an event. `distinctId` should be the request pubkey for proving-flow
    /// events (so they group with the main app's for the same request), else nil.
    static func report(_ event: String, distinctId: String? = nil, _ properties: [String: Any] = [:]) {
        // Off until the clip asks for consent: the full app sends these events only after the
        // user opts in. The dashboard activity rows (ClipActivity) need no consent and still go out.
        // var props: [String: Any] = [
        //     "$app_version": appVersion,
        //     "$os": "ios",
        //     "$os_name": "ios",
        //     "$device_type": "Mobile",
        //     "appClip": true,
        // ]
        // props.merge(properties) { _, new in new }
        //
        // let body: [String: Any] = [
        //     "type": "event",
        //     "event": String(event.prefix(64)),
        //     "distinct_id": String((distinctId ?? sessionId).prefix(128)),
        //     "properties": props,
        // ]
        // guard let data = try? JSONSerialization.data(withJSONObject: body) else { return }
        //
        // var req = URLRequest(url: endpoint)
        // req.httpMethod = "POST"
        // req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        // req.timeoutInterval = 5
        // req.httpBody = data
        // URLSession.shared.dataTask(with: req).resume() // fire-and-forget
    }

    /// Shared request context, matching the app's `requestEventProps()`.
    static func requestProps(_ request: VerificationRequest) -> [String: Any] {
        [
            "domain": request.domain,
            "service_name": request.verifierName,
            "field_count": request.items.count,
            "mode": request.modeRaw,
            "dev_mode": request.devMode,
        ]
    }

    /// Map an error to the main app's short enum-style `error_code` (never raw text -
    /// PostHog events don't carry messages). Mirrors ErrorType in the app.
    static func errorCode(_ error: Error) -> String {
        let d = (error as NSError).localizedDescription.lowercased() + " \(error)".lowercased()
        if d.contains("memory") { return "device_memory_too_low" }
        if d.contains("csca") || d.contains("certificate") || d.contains("unsupported") { return "unsupported_passport" }
        if d.contains("download") || d.contains("network") || d.contains("connection") || d.contains("-1009") || d.contains("timed out") { return "download_error" }
        return "circuit_error"
    }
}

/// A failure report the user chooses to send from the failure screen. It goes to the same
/// endpoint as the full app's error reports and carries no ID data: the step, the error with
/// long values cut out, the phone model and what the request asked for.
enum ClipReport {
    struct Failure {
        let message: String
        let stage: String
        let error: Error
    }

    /// The report has the shape of the full app's error reports (`ErrorLog`), which the tools
    /// that read them expect: a cross-repo contract with the app and the API.
    static func send(_ failure: Failure, _ context: [String: Any]) {
        var machine = utsname()
        uname(&machine)
        let model = withUnsafeBytes(of: &machine.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        // A long run without spaces could be a key, a hash or encoded data: none is needed
        let detail = "\(failure.error)".replacingOccurrences(
            of: "[A-Za-z0-9+/=_-]{32,}", with: "[...]", options: .regularExpression)
        let version = ProcessInfo.processInfo.operatingSystemVersion
        var details = context
        details["stage"] = failure.stage
        details["app_clip"] = true
        let body: [String: Any] = [
            "error_id": UUID().uuidString,
            "error_type": detail.contains("cloud") ? "CLOUD_PROVER_ERROR" : ClipActivity.errorCode(failure.error),
            "message": String(detail.prefix(1500)),
            "context": details,
            "id_info": ["document_type": context["document"] ?? ""],
            "device_info": [
                "device_model_id": model,
                "device_brand": "Apple",
                "os_name": "iOS",
                "os_version": "\(version.majorVersion).\(version.minorVersion).\(version.patchVersion)",
                "app_version": (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "") + " (App Clip)",
            ],
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: body),
              let url = URL(string: "https://api.zkpassport.id/api/report") else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = data
        URLSession.shared.dataTask(with: request).resume()
    }
}
