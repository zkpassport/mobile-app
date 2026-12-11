import Foundation

/// In-memory download cache that dedupes in-flight requests, so fetches can
/// start the moment the clip launches and the prover reuses them for free.
actor PrefetchCache {
    static let shared = PrefetchCache()

    private var tasks: [String: Task<Data, Error>] = [:]

    func data(for url: String) async throws -> Data {
        if let existing = tasks[url] {
            return try await existing.value
        }
        let task = Task<Data, Error> {
            guard let u = URL(string: url) else {
                throw URLError(.badURL)
            }
            let (data, response) = try await URLSession.shared.data(from: u)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                throw URLError(.badServerResponse)
            }
            return data
        }
        tasks[url] = task
        do {
            return try await task.value
        } catch {
            tasks[url] = nil // allow retry after failures
            throw error
        }
    }

    /// Fire-and-forget warmup.
    nonisolated func prefetch(_ url: String) {
        Task { _ = try? await data(for: url) }
    }
}
