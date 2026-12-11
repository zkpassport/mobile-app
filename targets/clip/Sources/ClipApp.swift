import SwiftUI
import UIKit

@main
struct ClipApp: App {
    // The invocation URL arrives through SwiftUI's own `.onContinueUserActivity` /
    // `.onOpenURL` (below). We deliberately do NOT install a custom scene delegate:
    // overriding the window scene's delegate steals the window from `WindowGroup`,
    // so the view tree never installs and `@State` writes (the parsed request) are
    // silently dropped — which hung the clip on the loading screen forever.

    /// nil = idle (logo) state; set only by a real verification invocation.
    @State private var request: VerificationRequest?
    /// Dev-only: shows the dev tools sheet + carries a picked test ID into the flow.
    @State private var showDev = false
    @State private var pendingDev: DevPassport?
    /// While true the branded loading screen shows, giving the invocation URL a
    /// moment to arrive before we fall back to the idle "scan a QR" screen.
    @State private var isLaunching = true
    /// Manual QR fallback, for when the clip opens without an invocation URL.
    @State private var showScanner = false
    /// A zkpassport invocation arrived but couldn't be read into a request.
    @State private var parseError = false
    /// A parsed invocation that arrived during the launch window, held back until
    /// the launch settles (see `handle`/`.task`): mounting the heavy flow as the
    /// first frame of a cold launch freezes the clip.
    @State private var pending: VerificationRequest?

    /// How long to show the loading screen before deciding no invocation is coming.
    private static let launchGrace: UInt64 = 1_800_000_000 // 1.8s
    /// The least the launch is given to settle before a request that has arrived is shown.
    private static let launchSettle: UInt64 = 600_000_000 // 0.6s

    /// Whether a URL was plausibly meant for us (so a parse failure is worth surfacing),
    /// versus an unrelated URL (e.g. Xcode's example.com placeholder) we just ignore.
    private static func looksLikeRequest(_ url: URL) -> Bool {
        (url.host?.contains("zkpassport") ?? false) || url.path.hasPrefix("/c") || url.path.hasPrefix("/r")
    }

    /// Turns an invocation URL into a request. Logs the URL; surfaces an error
    /// only when a request meant for us fails to parse.
    private func handle(url: URL?) {
        // Idempotent: cold launch can deliver the same invocation twice
        // (.onContinueUserActivity + .onOpenURL). Ignore once we've latched one.
        guard let url, request == nil, pending == nil else { return }
        // NSLog, not Logger: Logger strings go to a section that costs the clip a whole 16 KB page.
        NSLog("App Clip invocation URL: %@", url.absoluteString)
        if let parsed = VerificationRequest.from(url: url) {
            pendingDev = nil
            parseError = false
            showScanner = false
            if isLaunching {
                // Cold-launch invocation: don't mount the verification flow as the
                // first frame — doing so during the launch window hangs the clip
                // (user-confirmed: waiting for the clip to settle then scanning
                // works; a direct Camera launch freezes). Hold it on the branded
                // LoadingView; `.task` mounts it once the launch has settled.
                pending = parsed
            } else {
                // Warm / post-launch (e.g. the in-clip scanner): mount immediately.
                request = parsed
            }
        } else if Self.looksLikeRequest(url) {
            NSLog("Could not parse App Clip invocation URL: %@", url.absoluteString)
            isLaunching = false
            parseError = true
        }
    }

    var body: some Scene {
        WindowGroup {
            // A stable ZStack (not a Group) so the modifiers below attach once to a
            // single view. A Group distributes them to each child, so swapping the
            // shown child tore down/restarted the grace .task — which could leave the
            // clip hung on the loading screen.
            ZStack {
                if let request {
                    ClipFlowView(request: request, autoLoadDev: pendingDev) {
                        // Flow finished - return to the clean idle state.
                        self.request = nil
                        self.pendingDev = nil
                    }
                    .id(request.rawJSON + (pendingDev?.id ?? "")) // fresh flow per invocation / dev pick
                } else if parseError {
                    // A request meant for us arrived but couldn't be read.
                    IdleView(onScan: { showScanner = true }, showError: true)
                } else if isLaunching {
                    LoadingView()
                } else {
                    // No invocation (or the clip was reopened): offer the manual scan.
                    IdleView(onScan: { showScanner = true })
                }
            }
            // Hold the lightweight LoadingView through the launch window so the
            // scene installs and the launch watchdog is satisfied before we mount
            // anything heavy. Then either promote a deferred cold-launch invocation
            // (now safely out of the launch window) or reveal the idle screen.
            .task {
                var waited: UInt64 = 0
                while waited < Self.launchGrace, waited < Self.launchSettle || pending == nil {
                    try? await Task.sleep(nanoseconds: 100_000_000)
                    waited += 100_000_000
                }
                if let p = pending {
                    pending = nil
                    request = p
                }
                isLaunching = false
            }
            .sheet(isPresented: $showScanner) {
                QRScanScreen(
                    onScan: { handle(url: URL(string: $0)) },
                    onCancel: { showScanner = false }
                )
                .preferredColorScheme(.dark)
            }
            .preferredColorScheme(.dark)
            // Dev tools: 5 quick taps anywhere (works in idle AND flow). App-level
            // so it's reachable from IdleView when run from Xcode without a URL.
            // Debug builds only: the store build has no mock IDs and stays under Apple's size limit.
            #if DEBUG
            .simultaneousGesture(TapGesture(count: 5).onEnded { showDev = true })
            .sheet(isPresented: $showDev) {
                DevPassportSheet(onPick: { dev in
                    showDev = false
                    pendingDev = dev
                    // Keep the real invocation if one is active (so the dev passport runs
                    // the ACTUAL flow — e.g. a real facematch request); else a demo flow.
                    if request == nil { request = .demo }
                })
            }
            #endif
            // The invocation URL is delivered here by SwiftUI itself. For an App Clip,
            // `.onContinueUserActivity(NSUserActivityTypeBrowsingWeb)` fires for the
            // launching activity on COLD launch as well as warm continuations; the view
            // is properly installed by then, so the parsed request actually sticks.
            // `.onOpenURL` is a harmless fallback for a URL-style delivery.
            .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                handle(url: activity.webpageURL)
            }
            .onOpenURL { url in handle(url: url) }
            // Closing the clip drops the verifier bridge, so a reopen should start fresh
            // from the idle page rather than resume a stale request on a dead session.
            // The app notification, not the scene phase: reading the SwiftUI environment
            // adds a system log string, and the first such string costs the clip a whole
            // 16 KB page.
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
                request = nil
                pending = nil
                pendingDev = nil
                parseError = false
                showScanner = false
                isLaunching = false
            }
        }
    }
}

/// Tiny build identifier pinned to the bottom of the launch/idle screens. App
/// Clips are cached aggressively and are otherwise impossible to tell apart, so
/// this shows exactly which build is running — even on a stuck launch screen.
struct BuildBadge: View {
    var body: some View {
        let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
        let b = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "?"
        return Text("v\(v) (\(b))")
            .font(.system(size: 10, weight: .medium))
            .foregroundColor(ZK.textMuted.opacity(0.7))
            .padding(.bottom, 10)
    }
}

/// Branded loading screen shown right after launch, while the invocation URL is
/// arriving. Pure SwiftUI shape animation — no assets, so no bundle-size cost.
struct LoadingView: View {
    @State private var spin = false
    @State private var pulse = false

    var body: some View {
        ZStack {
            ZK.bgNavy.ignoresSafeArea()
            VStack(spacing: 18) {
                ZStack {
                    Circle()
                        .trim(from: 0, to: 0.7)
                        .stroke(ZK.gold, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                        .frame(width: 80, height: 80)
                        .rotationEffect(.degrees(spin ? 360 : 0))
                        .animation(.linear(duration: 1.0).repeatForever(autoreverses: false), value: spin)
                    Image(systemName: "checkmark.shield.fill")
                        .font(.system(size: 34))
                        .foregroundStyle(ZK.gold)
                        .scaleEffect(pulse ? 1.06 : 0.94)
                        .animation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true), value: pulse)
                }
                GoldText("ZKPassport", size: 22, weight: .semibold)
                Text("Preparing your request…")
                    .font(.system(size: 13)).foregroundColor(ZK.textMuted)
            }
        }
        .overlay(alignment: .bottom) { BuildBadge() }
        .onAppear { spin = true; pulse = true }
    }
}

/// Clean launch state: the brand, plus a manual QR scan fallback for when the
/// clip opened without an invocation URL.
struct IdleView: View {
    var onScan: () -> Void = {}
    /// A request meant for us arrived but couldn't be read.
    var showError: Bool = false

    var body: some View {
        ZStack {
            ZK.bgNavy.ignoresSafeArea()
            VStack(spacing: 14) {
                Image(systemName: "checkmark.shield.fill")
                    .font(.system(size: 64)).foregroundStyle(ZK.gold)
                GoldText("ZKPassport", size: 28, weight: .semibold)
                Text("Verify your identity privately")
                    .font(.system(size: 18, weight: .semibold)).foregroundColor(.white)
                    .padding(.top, 6)
                Text("Start on the website that asked you to verify, or scan the QR code it shows.")
                    .font(.system(size: 15)).foregroundColor(ZK.textMuted)
                    .multilineTextAlignment(.center).padding(.horizontal, 36)

                Button(action: onScan) {
                    HStack(spacing: 8) {
                        Image(systemName: "qrcode.viewfinder").font(.system(size: 17, weight: .semibold))
                        Text("Scan QR code").font(.system(size: 16, weight: .semibold))
                    }
                    .foregroundColor(ZK.bgNavy)
                    .padding(.vertical, 13).padding(.horizontal, 26)
                    .background(ZK.goldSolid)
                    .clipShape(Capsule())
                }
                .padding(.top, 18)

                if showError {
                    Text("We couldn't read that request. Scan the QR code again.")
                        .font(.system(size: 12))
                        .foregroundColor(ZK.errorPink)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 36).padding(.top, 10)
                }
            }
        }
        .overlay(alignment: .bottom) { BuildBadge() }
    }
}
