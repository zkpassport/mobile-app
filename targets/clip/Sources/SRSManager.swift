import Foundation
import Swoirenberg

/// Owns the one-per-process SRS setup. Both the download AND the ~2s
/// barretenberg `setup_srs` load run once - kicked off at clip launch - so
/// neither appears on the proving critical path. Leaf circuits top out around
/// 600k gates, and a larger SRS proves smaller circuits fine, so a single
/// launch-time setup covers every passport.
actor SRSManager {
    static let shared = SRSManager()

    private var task: Task<UInt32, Error>?
    private var setupSize: UInt32 = 0

    /// Fire-and-forget warmup.
    nonisolated func prewarm(circuitSize: UInt32 = 600_000) {
        NSLog("SRS: prewarm() requested (circuitSize=%u)", circuitSize)
        Task { _ = try? await numPoints(forCircuitSize: circuitSize) }
    }

    /// The bb point count for the SRS, running download + setup at most once
    /// (re-runs only if a larger circuit than any seen so far appears).
    func numPoints(forCircuitSize size: UInt32) async throws -> UInt32 {
        if let task, setupSize >= size {
            return try await task.value
        }
        setupSize = max(size, setupSize)
        let target = setupSize
        let t = Task<UInt32, Error> {
            // Timestamps (NSLog prefixes each line) let us confirm whether this
            // heavy work overlaps the NFC read window in the logs.
            let dl0 = DispatchTime.now()
            NSLog("SRS: download started (target=%u)", target)
            let srs = try await SRSDownloader.downloadG1(
                numPoints: SRSDownloader.pointCount(forCircuitSize: target))
            NSLog("SRS: download finished (%.0f ms)", ms(since: dl0))
            let su0 = DispatchTime.now()
            NSLog("SRS: barretenberg setup_srs started")
            let points = try Swoirenberg.setup_srs(circuit_size: target, srs_path: srs.path)
            NSLog("SRS: barretenberg setup_srs finished (%.0f ms)", ms(since: su0))
            return points
        }
        task = t
        return try await t.value
    }

    private func ms(since t0: DispatchTime) -> Double {
        Double(DispatchTime.now().uptimeNanoseconds - t0.uptimeNanoseconds) / 1_000_000
    }
}
