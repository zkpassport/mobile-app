import Foundation

struct UntrustedWebsiteError: Error {}

/// Decides whether a request really comes from the website it names.
/// The full app applies the same rules; keep the two in step.
enum RequestOrigin {
    private static let projectLookup = "https://dashboard-api.zkpassport.id/public/project"
    private static let nonBrowserOrigins: Set<String> = ["nodejs", "undefined", "null"]
    private static let localhostHosts: Set<String> = ["localhost", "127.0.0.1"]
    // The hosted verification popup opens the bridge from its own origin for any website
    private static let popupHosts: Set<String> = ["verify.zkpassport.id"]

    // What the relay reports when the first connection to a request sent no Origin header
    private static let relayOriginPlaceholder = "none"
    // Domains that hand out subdomains to unrelated parties: a subdomain of one is not the same site
    private static let sharedHostingDomains = [
        "vercel.app", "netlify.app", "pages.dev", "workers.dev", "deno.dev", "github.io", "gitlab.io",
        "web.app", "firebaseapp.com", "appspot.com", "run.app", "herokuapp.com", "onrender.com",
        "fly.dev", "railway.app", "azurewebsites.net", "amplifyapp.com", "cloudfront.net",
        "amazonaws.com", "replit.app", "replit.dev", "glitch.me", "surge.sh", "lovable.app",
        "framer.app", "framer.website", "webflow.io", "myshopify.com", "wixsite.com",
        "squarespace.com", "wordpress.com", "blogspot.com", "substack.com", "notion.site", "carrd.co",
        "ngrok.io", "ngrok.app", "ngrok-free.app", "ngrok-free.dev", "trycloudflare.com", "loca.lt",
        "sslip.io", "nip.io",
    ]

    enum Trust {
        /// The origin is the domain's own site, or the domain's verified project allows it.
        case verified
        /// There is no page origin to check, so nothing contradicts the domain.
        case unverified
        /// The origin is a different site that the domain has not been shown to allow.
        case blocked
    }

    static func trust(origin: String?, domain: String) async -> Trust {
        let originHost = hostname(origin)
        let domainHost = hostname(domain)
        if originHost.isEmpty || originHost == relayOriginPlaceholder { return .unverified }
        if nonBrowserOrigins.contains(originHost) { return .unverified }
        if withoutWww(originHost) == withoutWww(domainHost) { return .verified }
        if localhostHosts.contains(originHost) || popupHosts.contains(originHost) { return .verified }
        if isSubdomainOfOwnSite(originHost, of: domainHost) { return .verified }
        if isSubdomainOfOwnSite(domainHost, of: originHost) { return .verified }

        // Only a project that has proven it owns the domain may vouch for other origins
        guard let allowedOrigins = await verifiedProjectOrigins(for: domainHost) else { return .blocked }
        return allowedOrigins.contains { hostname($0) == originHost } ? .verified : .blocked
    }

    private static func isSubdomainOfOwnSite(_ host: String, of parent: String) -> Bool {
        guard parent.contains("."), host.hasSuffix(".\(parent)") else { return false }
        return !sharedHostingDomains.contains { parent == $0 || parent.hasSuffix(".\($0)") }
    }

    /// The origins a project allows, or nil when no project has proven it owns the domain.
    private static func verifiedProjectOrigins(for domainHost: String) async -> [String]? {
        guard var lookup = URLComponents(string: projectLookup) else { return nil }
        lookup.queryItems = [URLQueryItem(name: "domain", value: domainHost)]
        guard let url = lookup.url else { return nil }
        var request = URLRequest(url: url)
        request.timeoutInterval = 8
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status),
              let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let project = body["project"] as? [String: Any],
              hostname(project["domain"] as? String) == domainHost,
              project["domainVerified"] as? Bool == true else { return nil }
        return project["allowedOrigins"] as? [String] ?? []
    }

    static func hostname(_ value: String?) -> String {
        guard let value else { return "" }
        let withoutScheme = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            .replacingOccurrences(of: "^[a-z]+://", with: "", options: .regularExpression)
        let hostAndPort = withoutScheme.components(separatedBy: "/")[0]
        return hostAndPort.components(separatedBy: ":")[0]
    }

    private static func withoutWww(_ host: String) -> String {
        host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }
}
