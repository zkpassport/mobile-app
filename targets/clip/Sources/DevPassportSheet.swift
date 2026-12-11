import CryptoKit
import SwiftUI
import UIKit

// Hidden dev-only picker: choose a bundled test ID to skip MRZ+NFC and prove the
// live invocation request against a known SOD. Reached via 5 taps on the entry
// screen (see ClipApp). Also hosts on-device dev diagnostics (App Attest, face capture).
// Debug builds only, so it carries no weight against the clip's 15MB budget.
#if DEBUG
struct DevPassportSheet: View {
    let onPick: (DevPassport) -> Void
    @Environment(\.dismiss) private var dismiss
    // Diagnostics are dev-only (Xcode) and stripped from Release so they don't
    // weigh on the clip's 15MB budget; the dev-passport picker stays available.
    #if DEBUG
    @State private var attestResult: String?
    @State private var attestRunning = false
    @State private var faceResult: String?
    @State private var firstCap: Data?
    @State private var matchResult: String?
    @State private var faceSheet: FaceSheet?
    @State private var rawImg: UIImage?
    @State private var alignedImg: UIImage?

    @State private var fmResult: String?
    private enum FaceSheet: Int, Identifiable { case capture, match, align, fmtest; var id: Int { rawValue } }
    #endif

    var body: some View {
        NavigationView {
            List {
                Section("Dev passports") {
                    ForEach(DevPassports.all) { dev in
                        Button {
                            onPick(dev)
                        } label: {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(dev.displayName)
                                    .font(.system(size: 16, weight: .semibold)).foregroundColor(.white)
                                Text(dev.sigType)
                                    .font(.system(size: 12)).foregroundColor(ZK.textMuted)
                            }
                        }
                        .listRowBackground(ZK.cardSurface)
                    }
                }

                #if DEBUG
                Section("Diagnostics") {
                    Button {
                        attestRunning = true
                        attestResult = nil
                        Task {
                            let r = await AppAttestProbe.run()
                            await MainActor.run { attestResult = r; attestRunning = false }
                        }
                    } label: {
                        HStack {
                            Text(attestRunning ? "Testing App Attest…" : "Test App Attest")
                                .foregroundColor(.white)
                            Spacer()
                            if attestRunning { ProgressView() }
                        }
                    }
                    .disabled(attestRunning)
                    .listRowBackground(ZK.cardSurface)

                    if let attestResult {
                        Text(attestResult)
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundColor(ZK.textMuted)
                            .textSelection(.enabled)
                            .listRowBackground(ZK.cardSurface)
                    }

                    Button {
                        faceResult = nil
                        faceSheet = .capture
                    } label: {
                        Text("Test Face Capture + Attest").foregroundColor(.white)
                    }
                    .listRowBackground(ZK.cardSurface)

                    if let faceResult {
                        Text(faceResult)
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundColor(ZK.textMuted)
                            .textSelection(.enabled)
                            .listRowBackground(ZK.cardSurface)
                    }

                    Button {
                        firstCap = nil; matchResult = nil; faceSheet = .match
                    } label: {
                        Text("Face Match (two captures)").foregroundColor(.white)
                    }
                    .listRowBackground(ZK.cardSurface)

                    if let matchResult {
                        Text(matchResult)
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundColor(ZK.textMuted)
                            .textSelection(.enabled)
                            .listRowBackground(ZK.cardSurface)
                    }

                    Button {
                        rawImg = nil; alignedImg = nil; faceSheet = .align
                    } label: {
                        Text("Align preview (debug)").foregroundColor(.white)
                    }
                    .listRowBackground(ZK.cardSurface)

                    if rawImg != nil || alignedImg != nil {
                        HStack(spacing: 16) {
                            VStack { Text("captured").font(.system(size: 11)).foregroundColor(ZK.textMuted)
                                if let r = rawImg { Image(uiImage: r).resizable().scaledToFit().frame(height: 160) } }
                            VStack { Text("aligned 112").font(.system(size: 11)).foregroundColor(ZK.textMuted)
                                if let a = alignedImg { Image(uiImage: a).resizable().scaledToFit().frame(height: 160) }
                                else { Text("—").foregroundColor(ZK.textMuted) } }
                        }
                        .frame(maxWidth: .infinity)
                        .listRowBackground(ZK.cardSurface)
                    }

                    Button {
                        fmResult = nil; faceSheet = .fmtest
                    } label: {
                        Text("Test Facematch Rust (build→attest→inputs)").foregroundColor(.white)
                    }
                    .listRowBackground(ZK.cardSurface)

                    if let fmResult {
                        Text(fmResult)
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundColor(ZK.textMuted)
                            .textSelection(.enabled)
                            .listRowBackground(ZK.cardSurface)
                    }
                }
                #endif
            }
            .scrollContentBackground(.hidden)
            .background(ZK.bgNavy.ignoresSafeArea())
            .navigationTitle("Dev tools")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }.foregroundStyle(ZK.gold)
                }
            }
            #if DEBUG
            .fullScreenCover(item: $faceSheet) { which in
                FaceCaptureView { result in
                    faceSheet = nil
                    switch which {
                    case .capture: handleCapture(result)
                    case .match: handleMatch(result)
                    case .align: handleAlign(result)
                    case .fmtest: handleFmTest(result)
                    }
                }
                .ignoresSafeArea()
            }
            #endif
        }
    }

    #if DEBUG
    private func handleCapture(_ result: Result<AttestedCapture, Error>) {
        switch result {
        case .success(let cap):
            faceResult = "✅ jpeg \(cap.jpeg.count)B · attestation \(cap.attestation.count)B · embedding…"
            Task {
                let msg: String
                do {
                    let v = try await FaceMatcher().embed(cap.jpeg)
                    msg = "✅ attestation \(cap.attestation.count)B · embedding \(v.count)-d"
                } catch { msg = "✅ attest \(cap.attestation.count)B · match model: \((error as NSError).localizedDescription)" }
                await MainActor.run { faceResult = msg }
            }
        case .failure(let e):
            faceResult = "❌ \(e.localizedDescription)"
        }
    }

    private func handleAlign(_ result: Result<AttestedCapture, Error>) {
        guard case .success(let cap) = result else {
            if case .failure(let e) = result { matchResult = "❌ \(e.localizedDescription)" }; return
        }
        rawImg = UIImage(data: cap.jpeg)
        Task {
            do {
                let (d, pts, size) = try await FaceMatcher().debugAlign(cap.jpeg)
                let annotated = annotate(cap.jpeg, pointsTL: pts, size: size)
                let aligned = UIImage(data: d)
                await MainActor.run { rawImg = annotated ?? rawImg; alignedImg = aligned }
            } catch {
                await MainActor.run { matchResult = "align ❌ \((error as NSError).localizedDescription)" }
            }
        }
    }

    // Draw the 5 detected landmarks (top-left px) on the capture: L-eye red, R-eye green,
    // nose cyan, L-mouth yellow, R-mouth magenta. Dots must sit on eyes/nose/mouth.
    private func annotate(_ data: Data, pointsTL: [CGPoint], size: CGSize) -> UIImage? {
        guard let base = UIImage(data: data) else { return nil }
        let colors: [UIColor] = [.red, .green, .cyan, .yellow, .magenta]
        return UIGraphicsImageRenderer(size: size).image { ctx in
            base.draw(in: CGRect(origin: .zero, size: size))
            for (i, p) in pointsTL.enumerated() {
                colors[min(i, 4)].setFill()
                ctx.cgContext.fillEllipse(in: CGRect(x: p.x - 16, y: p.y - 16, width: 32, height: 32))
            }
        }
    }

    // Full Rust↔Swift↔App Attest chain: embed face → build client_data (Rust) →
    // App-Attest-sign its poseidon2 hash → derive witness fields (Rust). Prints sizes.
    private func handleFmTest(_ result: Result<AttestedCapture, Error>) {
        guard case .success(let cap) = result else {
            if case .failure(let e) = result { fmResult = "❌ \(e.localizedDescription)" }; return
        }
        fmResult = "running…"
        Task {
            let msg: String
            do {
                let fp = try await FaceMatcher().embed(cap.jpeg)
                let dg2Hash = Data(SHA256.hash(data: cap.jpeg)) // stand-in for the committed DG2 hash
                let cd = try FacematchProver.buildClientData(
                    appVersion: "1.5.0", mode: 1, dg2Hash: dg2Hash,
                    dg2Faceprint: fp, cosine: 0.87, threshold: 0.5)
                let att = try await FacematchProver.attest(clientDataHashB64: cd.attestHashB64)
                let inputs = try FacematchProver.attestationInputs(attestation: att, clientData: cd.der)
                func len(_ k: String) -> Int { ((inputs[k] as? String)?.count ?? 0) / 2 }
                msg = "✅ client_data \(cd.der.count)B · attestation \(att.count)B\n"
                    + "itbs \(len("intermediate_tbs"))B · ctbs \(len("credential_tbs"))B · auth \(len("auth_data"))B\n"
                    + "env \(inputs["environment"] as? String ?? "?") · mode \(inputs["facematch_mode"] ?? "?") · app_id \(inputs["app_id"] as? String ?? "?")"
            } catch { msg = "❌ \((error as NSError).localizedDescription)" }
            await MainActor.run { fmResult = msg }
        }
    }

    private func handleMatch(_ result: Result<AttestedCapture, Error>) {
        guard case .success(let cap) = result else {
            if case .failure(let e) = result { matchResult = "❌ \(e.localizedDescription)" }; return
        }
        if firstCap == nil {
            firstCap = cap.jpeg
            matchResult = "capture 1 ✓ — capturing again…"
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { faceSheet = .match }
        } else {
            let a = firstCap!, b = cap.jpeg
            matchResult = "matching…"
            Task {
                let msg: String
                do {
                    let (s, passed) = try await FaceMatcher().match(dg2: a, live: b)
                    msg = String(format: "cosine %.3f · %@ (threshold 0.50)", s, passed ? "✅ match" : "❌ no match")
                } catch { msg = "❌ \((error as NSError).localizedDescription)" }
                await MainActor.run { matchResult = msg }
            }
        }
    }
    #endif
}
#endif
