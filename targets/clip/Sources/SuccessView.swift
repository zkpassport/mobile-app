import StoreKit
import SwiftUI

// Final clip screen: locally evaluate the request against the scanned passport (plaintext,
// no ZK proof) and present the outcome as "You're eligible", then continue into the app
// which generates the actual proof. Data is already stashed for handoff.
struct EligibleView: View {
    let request: VerificationRequest
    let payload: HandoffPayload
    /// When set, proofs were generated on-device in the clip - the flow is
    /// complete here; no full-app handoff CTA.
    var proofSummary: String? = nil
    /// Leaves the finished screen for the clip's start screen.
    var onDone: () -> Void = {}
    @State private var presentOverlay = false

    private var results: [EligibilityResult] {
        Eligibility.evaluate(request, against: payload, proofMade: proofSummary != nil)
    }
    private var allPass: Bool { Eligibility.canContinue(results) }

    private var headline: String {
        guard allPass else { return "Requirements not met" }
        if proofSummary != nil { return "Verification complete" }
        return request.requiresAppHandoff ? "Finish in the ZKPassport app" : "You're eligible"
    }

    private var subcopy: String {
        guard allPass else { return "Some checks didn't pass. Nothing has been shared." }
        if proofSummary != nil {
            return "Your ID never left your phone."
        }
        if request.requiresAppHandoff {
            return "This request needs the full ZKPassport app. Your scan is saved, so there's nothing to redo."
        }
        return "Your passport meets everything \(request.verifierName) asked for. Continue to finish - your scan is saved, no need to redo it."
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                Image(systemName: allPass ? "checkmark.seal.fill" : "exclamationmark.triangle.fill")
                    .font(.system(size: 60))
                    .foregroundStyle(allPass ? AnyShapeStyle(ZK.gold) : AnyShapeStyle(ZK.errorPink))
                    .padding(.top, 44)

                Text(headline)
                    .font(.system(size: 26, weight: .semibold)).foregroundColor(.white)

                Text(subcopy)
                    .font(.system(size: 15)).foregroundColor(ZK.textMuted)
                    .multilineTextAlignment(.center).padding(.horizontal, 26)

                VStack(spacing: 10) {
                    ForEach(results) { r in resultRow(r) }
                }
                .padding(.top, 8).padding(.horizontal, 24)

                if allPass, proofSummary == nil {
                    Button { presentOverlay = true } label: {
                        HStack(spacing: 8) {
                            Text("Continue in the ZKPassport app")
                            Image(systemName: "arrow.right")
                        }
                        .font(.system(size: 18, weight: .semibold)).foregroundColor(.black)
                        .frame(maxWidth: .infinity).frame(height: 56)
                        .background(ZK.gold).clipShape(Capsule())
                    }
                    .padding(.horizontal, 24).padding(.top, 8)

                    Label("Your scan is saved - nothing to redo.", systemImage: "checkmark.circle")
                        .font(.system(size: 12)).foregroundColor(ZK.textMuted)
                        .padding(.top, 2).padding(.bottom, 32)
                }

            }
        }
        .safeAreaInset(edge: .bottom) {
            // The website already has the proof, so all that is left is to go back to it
            if allPass, proofSummary != nil {
                VStack(spacing: 14) {
                    HStack(spacing: 12) {
                        Image(systemName: "arrow.uturn.backward")
                            .font(.system(size: 17, weight: .semibold)).foregroundStyle(ZK.gold)
                        Text("You can now return to the website")
                            .font(.system(size: 17)).foregroundColor(.white)
                            .multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                    }
                    .padding(.vertical, 18).padding(.horizontal, 20)
                    .background(ZK.cardSurface, in: RoundedRectangle(cornerRadius: ZK.cardRadius))
                    .overlay(RoundedRectangle(cornerRadius: ZK.cardRadius).strokeBorder(ZK.gold.opacity(0.45), lineWidth: 1))
                    Button("Done", action: onDone)
                        .font(.system(size: 16, weight: .semibold)).foregroundColor(ZK.textSecondary)
                        .frame(maxWidth: .infinity).frame(height: 44)
                }
                .padding(.horizontal, 24).padding(.bottom, 24)
            }
        }
        .hidesTopScrollEdge()
        .background(ZK.bgNavy)
        .appStoreOverlay(isPresented: $presentOverlay) {
            // Production: the real App Store ID of the full ZKPassport app.
            SKOverlay.AppClipConfiguration(position: .bottom)
        }
        .task {
            // Long enough to read, then the clip is ready for the next request
            guard allPass, proofSummary != nil else { return }
            try? await Task.sleep(nanoseconds: 30_000_000_000)
            onDone()
        }
    }

    private func resultRow(_ r: EligibilityResult) -> some View {
        let icon = r.deferred ? "hourglass.circle.fill" : (r.passed ? "checkmark.circle.fill" : "xmark.circle.fill")
        let tint: AnyShapeStyle = r.deferred ? AnyShapeStyle(ZK.textMuted)
            : (r.passed ? AnyShapeStyle(ZK.gold) : AnyShapeStyle(ZK.errorPink))
        return HStack(alignment: .top, spacing: 12) {
            Image(systemName: icon).font(.system(size: 18)).foregroundStyle(tint)
            VStack(alignment: .leading, spacing: 3) {
                Text(r.question).font(.system(size: 15, weight: .medium)).foregroundColor(.white)
                if let v = r.disclosedValue {
                    Text(v).font(.system(size: 13, weight: .bold)).foregroundColor(ZK.textSecondary)
                }
                if r.deferred {
                    Text("Finished when you continue").font(.system(size: 12)).foregroundColor(ZK.textMuted)
                }
            }
            Spacer()
        }
        .padding(14)
        .background(ZK.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: ZK.cardRadius))
    }

}

// The holder doesn't meet a requirement the proof would have to assert (e.g.
// under the required age). Installing the full app can't change that, so - unlike
// FailedView - there's no "get the app" CTA; just an honest explanation.
struct IneligibleView: View {
    let request: VerificationRequest
    let reasons: [String]
    var onDone: () -> Void

    var body: some View {
        VStack(spacing: 18) {
            Spacer()
            Image(systemName: "person.crop.circle.badge.exclamationmark")
                .font(.system(size: 52)).foregroundColor(ZK.errorPink)
            Text("Requirements not met")
                .font(.system(size: 22, weight: .semibold)).foregroundColor(.white)
            Text("This ID doesn't meet everything \(request.verifierName) asks for:")
                .font(.system(size: 15)).foregroundColor(ZK.textMuted)
                .multilineTextAlignment(.center).padding(.horizontal, 36)
            VStack(alignment: .leading, spacing: 12) {
                ForEach(reasons, id: \.self) { reason in
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundColor(ZK.errorPink).font(.system(size: 16))
                        Text(reason).font(.system(size: 14)).foregroundColor(.white)
                    }
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 14))
            .padding(.horizontal, 28).padding(.top, 4)
            Text("Nothing was shared with \(request.verifierName).")
                .font(.system(size: 13)).foregroundColor(ZK.textMuted)
            Spacer()
            PrimaryCTA(title: "Done", action: onDone).padding(.horizontal, 24).padding(.bottom, 24)
        }
    }
}

struct FailedView: View {
    let message: String
    var retryTitle = "Try again"
    var offersFullApp = true
    /// Sends a report of the failure. Offered only for a failure that has one.
    var onReport: (() -> Void)? = nil
    var onRetry: () -> Void
    @State private var showsFullAppOffer = false
    @State private var reportSent = false

    var body: some View {
        VStack(spacing: 18) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 52)).foregroundColor(ZK.errorPink)
            Text("Something went wrong")
                .font(.system(size: 22, weight: .semibold)).foregroundColor(.white)
            Text(message)
                .font(.system(size: 15)).foregroundColor(ZK.textMuted)
                .multilineTextAlignment(.center).padding(.horizontal, 36)
            if onReport != nil, retryTitle != "Done" {
                // A failure the clip could not get past: the full app is the way on
                PrimaryCTA(title: "Try again in the ZKPassport app") { showsFullAppOffer = true }
                    .padding(.horizontal, 24).padding(.top, 8)
                #if DEBUG
                Button("Try again here", action: onRetry)
                    .font(.system(size: 13)).foregroundColor(ZK.textMuted)
                #endif
            } else {
                PrimaryCTA(title: retryTitle, action: onRetry).padding(.horizontal, 24).padding(.top, 8)
                if offersFullApp {
                    Button("Continue in the ZKPassport app") { showsFullAppOffer = true }
                        .font(.system(size: 15, weight: .medium)).foregroundColor(ZK.textSecondary)
                }
            }
            if let onReport {
                Button(reportSent ? "Report sent. Thank you." : "Send a report") {
                    reportSent = true
                    onReport()
                }
                .font(.system(size: 15, weight: .medium)).foregroundColor(ZK.textSecondary)
                .disabled(reportSent)
                Text("A report says which step failed and why. It has nothing from your ID.")
                    .font(.system(size: 12)).foregroundColor(ZK.textMuted)
                    .multilineTextAlignment(.center).padding(.horizontal, 36)
            }
        }
        .appStoreOverlay(isPresented: $showsFullAppOffer) {
            SKOverlay.AppClipConfiguration(position: .bottom)
        }
    }
}
