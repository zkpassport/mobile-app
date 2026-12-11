import Foundation

// Request activity rows for the customer dashboard, mirroring the main app's
// ActivityReportingService: one "started" row when the request opens, then one
// "success" or "failed" row when it ends. This is the verifier's own request
// history, not product analytics, so (like the app) it is not consent-gated.
// Fire-and-forget: never blocks the flow.
enum ClipActivity {
    private static let endpoint = URL(string: "https://dashboard-api.zkpassport.id/public/activity")!

    enum Status: String {
        case started, success, failed
    }

    /// Error codes shared with the app's activity rows.
    enum ErrorCode {
        static let requestRejected = "request_rejected"
        static let criteriaNotMet = "CRITERIA_NOT_MET_FOR_THIS_PROOF"
        static let domainVerificationFailed = "DOMAIN_VERIFICATION_FAILED"
    }

    static func report(_ request: VerificationRequest, status: Status,
                       errorCode: String? = nil, durationMs: Int? = nil, circuitVersion: String? = nil) {
        guard let requestId = request.verifierPubkey else { return }
        var body: [String: Any] = [
            "requestId": requestId,
            "domain": request.domain,
            "status": status.rawValue,
            "devMode": request.devMode,
        ]
        body["scope"] = request.subscope
        body["policyId"] = request.policyId
        body["errorCode"] = errorCode
        body["durationMs"] = durationMs
        body["circuitVersion"] = circuitVersion
        body["boundData"] = request.query["bind"]
        guard let data = try? JSONSerialization.data(withJSONObject: body) else { return }

        var req = URLRequest(url: endpoint)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 5
        req.httpBody = data
        URLSession.shared.dataTask(with: req).resume()
    }

    /// The app reports proving failures with its uppercase `ErrorType` values
    /// (CIRCUIT_ERROR, DOWNLOAD_ERROR, ...); the clip's analytics codes are the
    /// same names in lowercase.
    static func errorCode(_ error: Error) -> String {
        ClipAnalytics.errorCode(error).uppercased()
    }
}
