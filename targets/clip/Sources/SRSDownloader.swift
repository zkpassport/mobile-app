import Foundation

// Downloads the g1 SRS ourselves instead of letting noir_rs's Rust downloader do it.
// The Rust path (netsrs.rs) calls .unwrap() on the HTTP request and *aborts the whole
// process* on any network failure - unacceptable in a shipping app. Here we fetch a
// ranged chunk of g1.dat with URLSession (retries, real errors) and hand noir_rs a
// local .dat path via setupSrs(srs_path:). noir_rs reads the first numPoints*64 bytes
// for g1 and hardcodes g2, so a partial ranged download is exactly what it wants.
enum SRSDownloader {
    enum SRSError: LocalizedError {
        case badStatus(Int)
        case shortData(expected: Int, got: Int)
        var errorDescription: String? {
            switch self {
            case .badStatus(let code): return "SRS server returned HTTP \(code)"
            case .shortData(let expected, let got): return "SRS download too short: got \(got) of \(expected) bytes"
            }
        }
    }

    // noir_rs rounds circuit size up to a power of two (compute_subgroup_size) then uses
    // subgroup + 1 points. Mirror that so the .dat has exactly enough bytes.
    static func pointCount(forCircuitSize circuitSize: UInt32) -> UInt32 {
        let subgroup = UInt32(1) << UInt32(ceil(log2(Double(circuitSize))))
        return subgroup + 1
    }

    static func cachePath(numPoints: UInt32) -> URL {
        let dir = (try? FileManager.default.url(
            for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        return dir.appendingPathComponent("srs_g1_\(numPoints).dat")
    }

    static func downloadG1(numPoints: UInt32, retries: Int = 2) async throws -> URL {
        // Disk cache: the SRS is immutable for a given point count.
        let cached = cachePath(numPoints: numPoints)
        let byteCountNeeded = Int(numPoints) * 64
        if let size = try? FileManager.default.attributesOfItem(atPath: cached.path)[.size] as? Int,
           size >= byteCountNeeded {
            return cached
        }
        let byteCount = Int(numPoints) * 64
        let byteEnd = byteCount - 1
        var request = URLRequest(url: URL(string: "https://crs.aztec.network/g1.dat")!)
        request.setValue("bytes=0-\(byteEnd)", forHTTPHeaderField: "Range")
        request.timeoutInterval = 60

        var lastError: Error?
        for attempt in 0...retries {
            do {
                let (data, response) = try await URLSession.shared.data(for: request)
                if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
                    throw SRSError.badStatus(http.statusCode)
                }
                guard data.count >= byteCount else {
                    throw SRSError.shortData(expected: byteCount, got: data.count)
                }
                let dest = SRSDownloader.cachePath(numPoints: numPoints)
                try data.write(to: dest)
                return dest
            } catch {
                lastError = error
                if attempt < retries {
                    try? await Task.sleep(nanoseconds: 500_000_000)
                }
            }
        }
        throw lastError ?? SRSError.badStatus(-1)
    }
}
