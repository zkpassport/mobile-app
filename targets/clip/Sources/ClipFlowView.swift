import CoreNFC
import PassportReader
import SwiftUI

// Full scan-and-handoff flow:
// request consent -> choose document -> MRZ scan -> NFC chip read -> passive auth (fail fast) ->
// write to App Group -> suggest full-app install (SKOverlay).
// An Aadhaar goes from its QR code scan to the face match, then to the proof.
struct ClipFlowView: View {
    let request: VerificationRequest
    /// Dev-only: auto-prove this bundled test ID on appear (set by the dev sheet
    /// when launched without a real invocation), skipping MRZ + NFC.
    var autoLoadDev: DevPassport? = nil
    /// Called after the success screen lingers - parent resets to idle.
    /// Declared last so callers can pass it as a trailing closure.
    var onFinished: () -> Void = {}

    enum Step: Equatable {
        case request
        case choosePassport
        case chooseDocument
        case mrz
        case prepareNFC
        case nfc
        case aadhaarScan
        case facematch          // capture + liveness, then cloud-prove the facematch circuit
        case proving(String)
        case eligible
        case ineligible([String])   // unmet requirements - a ZK proof can't assert them
        case failed(String, Recovery)
    }

    /// What the "Try again" button on a failure screen should do - routed by
    /// the *cause* of the failure, not a single hardcoded action.
    enum Recovery: Equatable {
        case rescanMRZ    // likely a bad MRZ read → back to the camera
        case retryNFC     // connection dropped → re-run the chip read, same MRZ
        case retryProving // scan succeeded (passport is saved) → re-run proof gen only
        case retryFacematch // face didn't match → redo the face capture (reference stays loaded)
        case end            // nothing in the clip can fix it → close; the website starts over
    }

    enum ZKConfig {
        static let circuitVersion = "0.23.0"
    }

    @State private var step: Step = .request
    @State private var mrz: MRZScanOutput?
    @State private var payload: HandoffPayload?
    @State private var proofSummary: String?
    @State private var saved: SecureStore.StoredPassport?
    // The Aadhaar scanned for this request. It is not saved: the next request scans it again
    @State private var aadhaar: AadhaarQR?
    @State private var documentKind = DocumentCoverage.Kind.passport
    // The last failure that came with an error, which the failure screen can report
    @State private var failure: ClipReport.Failure?
    @State private var pendingFacematchPdata: ZKInputGen.PassportData?
    @State private var pendingFacematchDG2Image: Data?   // the DG2 face image (for embedding)
    @State private var facematchReference: [Float]?      // the DG2 reference faceprint (for live matching)
    @State private var devRegistry = false   // dev passports (ZKR) prove against a test registry
    @State private var activityFailureReported = false
    // The website accepts one key per request, so every attempt continues this connection
    @State private var bridge: BridgeClient?
    // Dev mode: the website that really opened the request, while its warning is on screen
    @State private var untrustedOriginHost: String?
    @State private var untrustedWebsiteChoice: CheckedContinuation<Bool, Never>?
    // A website with no origin to check, while its warning is on screen
    @State private var unverifiedWebsiteChoice: CheckedContinuation<Bool, Never>?
    @State private var unverifiedWebsiteAccepted = false
    // One read per chain, so the early downloads and the proof use the same roots
    @State private var registryRootReads: [UInt64: Task<RegistryRoots, Error>] = [:]
    // Introducing this phone to the website, started once the clip commits to finishing the request
    @State private var hello: Task<Void, Never>?
    // From then on the website shows progress and failures, and the full app cannot take over
    @State private var websiteKnowsPhone = false
    @State private var acceptSent = false

    // Kept across view updates: a retry within a few minutes continues the chip read where it stopped
    @State private var reader = PassportReader(logLevel: .info)
    // iOS closed its sheet partway through a long read and the reader is opening a new one
    @State private var nfcContinuing = false
    // The document number the chip accepted on a read that then stopped. A retry starts with it,
    // as the reader continues a stopped read only for the same key
    @State private var acceptedDocNumber: String?
    // A read that failed may have been the chip refusing large reads, so later tries use the size
    // every chip takes
    @State private var largeReadsFailed = false
    @State private var readSize = 0xDF

    private func runnerConfig() async throws -> ZKProofRunner.Config {
        // Chain the proof binds to: dev passports (ZKR mocks) force a test registry; otherwise
        // the verifier's bound chain from the query (like the app's getChainFromQuery).
        let chainId = devRegistry ? request.devRegistryChainId : request.boundChainId
        let roots = try await registryRoots(chainId: chainId)
        return .init(chainId: chainId,
              circuitVersion: ZKConfig.circuitVersion,
              circuitsRoot: roots.circuits,
              certificatesRoot: roots.certificates,
              sanctionsRoot: roots.sanctions,
              query: request.query,
              mode: request.proofMode,
              serviceScope: request.domain,
              serviceSubscope: request.subscope ?? "",
              uniqueIdentifierType: request.uniqueIdentifierType)
    }

    private func registryRoots(chainId: UInt64) async throws -> RegistryRoots {
        if let earlierRead = registryRootReads[chainId], let roots = try? await earlierRead.value {
            return roots
        }
        let read = Task { try await RegistryRoots.latest(chainId: chainId) }
        registryRootReads[chainId] = read
        return try await read.value
    }

    var body: some View {
        ZStack {
            ZK.bgNavy.ignoresSafeArea()
            switch step {
            case .request:
                RequestView(request: request,
                            onConfirm: {
                                ClipAnalytics.report("request_approved", distinctId: request.verifierPubkey, ClipAnalytics.requestProps(request))
                                saved = SecureStore.load()
                                step = saved != nil ? .choosePassport : .chooseDocument
                            },
                            onClose: {
                                ClipAnalytics.report("request_rejected", distinctId: request.verifierPubkey, ClipAnalytics.requestProps(request))
                                reportFinalActivity(status: .failed, errorCode: ClipActivity.ErrorCode.requestRejected)
                                // The website hears that the request was declined, so the full app must not resume it
                                PendingRequestStore.clear()
                                Task { await sendReject() }
                                onFinished()
                            })
            case .choosePassport:
                if let saved {
                    ChoosePassportView(
                        saved: saved,
                        // Reusing a stored ID for a new verifier requires Face ID / passcode.
                        onUseSaved: { Task {
                            if await Biometrics.authenticate(reason: "Unlock your saved ID to verify with \(request.verifierName)") {
                                introducePhone()
                                await reuseSaved(saved)
                            }
                        } },
                        onScanNew: { step = .chooseDocument })
                }
            case .chooseDocument:
                ChooseDocumentView(request: request,
                                   onScanChip: { kind in
                                       aadhaar = nil
                                       documentKind = kind
                                       introducePhone()
                                       step = .mrz
                                   },
                                   onScanAadhaar: {
                                       introducePhone()
                                       step = .aadhaarScan
                                   },
                                   onNoReadableID: {
                                       Task { await reportToWebsite(WebsiteError.idNotAccepted) }
                                       step = .failed("\(request.domain) needs an ID with a chip. Nothing was shared.", .end)
                                   })
            case .mrz:
                MRZCameraView { output in
                    mrz = output
                    step = .nfc
                    Task { await readChip() }
                }
                .ignoresSafeArea()
                .overlay { MRZScanOverlay(template: documentKind == .passport ? MRZScanOverlay.passportRows : MRZScanOverlay.idCardRows,
                                          hint: documentKind == .passport
                    ? "Line up the two rows at the bottom of your passport photo page"
                    : "Line up the rows of text on the back of your \(documentKind.title)") }
                .overlay(alignment: .top) { MRZScanHelp { step = .chooseDocument } }
            case .prepareNFC:
                PrepareNFCView(kind: documentKind) {
                    step = .nfc
                    Task { await readChip() }
                }
            case .nfc:
                PrepareNFCView(kind: documentKind, continuing: nfcContinuing)
            case .aadhaarScan:
                QRScanScreen(prompt: "Scan the QR code on your Aadhaar card, letter or in the mAadhaar app",
                             dense: true,
                             accepts: { AadhaarQR(qrText: $0) != nil },
                             onScan: { text in
                                 if let qr = AadhaarQR(qrText: text) { useAadhaar(qr) }
                             },
                             onCancel: { step = .chooseDocument })
            case .facematch:
                if let ref = facematchReference {
                    // Live matching against the passport reference; liveness (head-turn) for
                    // strict mode.
                    FaceCaptureView(
                        attest: false,
                        requireLiveness: faceMatchMode == 2,
                        referenceFaceprint: ref,
                        strictMode: faceMatchMode == 2
                    ) { result in
                        switch result {
                        case .success(let cap):
                            if let pdata = pendingFacematchPdata {
                                Task { await proveFacematch(pdata, reference: ref, cap: cap) }
                            }
                        case .failure(let e):
                            step = .failed("Face capture didn't work: \(e.localizedDescription)", .retryProving)
                        }
                    }
                    .ignoresSafeArea()
                } else {
                    ProgressStage(icon: "face.dashed",
                                  title: "Preparing face match",
                                  subtitle: "Reading your \(idName) photo…")
                        .task { await loadFacematchReference() }
                }
            case .proving(let status):
                ProgressStage(icon: "lock.shield.fill",
                              title: "Verifying your ID",
                              subtitle: status)
            case .eligible:
                if let payload {
                    EligibleView(request: request, payload: payload, proofSummary: proofSummary,
                                 onDone: onFinished)
                }
            case .ineligible(let reasons):
                IneligibleView(request: request, reasons: reasons, onDone: {
                    let introduction = hello
                    Task {
                        // Waits for an introduction still under way: a website that knows this
                        // phone has already heard why
                        await introduction?.value
                        if !websiteKnowsPhone { await sendReject() }
                    }
                    onFinished()
                })
            case .failed(let message, let recovery):
                FailedView(message: message,
                           retryTitle: recovery == .end ? "Done" : "Try again",
                           // The full app cannot change an outcome that ends here, and once the
                           // website knows this phone it ignores the full app
                           offersFullApp: recovery != .end && !websiteKnowsPhone,
                           onReport: failure.map { message.hasPrefix($0.message) } == true ? sendFailureReport : nil) {
                    switch recovery {
                    case .end:
                        onFinished()
                    case .rescanMRZ:
                        step = aadhaar != nil ? .aadhaarScan : .mrz
                    case .retryNFC:
                        step = .nfc
                        Task { await readChip() }
                    case .retryProving:
                        // The chip read already succeeded and the passport is in
                        // the secure store - re-run proof generation, no re-scan.
                        if let aadhaar {
                            useAadhaar(aadhaar)
                        } else if let stored = SecureStore.load() {
                            Task { await reuseSaved(stored) }
                        } else {
                            step = .mrz // no saved passport (shouldn't happen) → rescan
                        }
                    case .retryFacematch:
                        // Redo the face capture; the passport + DG2 reference are still loaded.
                        step = .facematch
                    }
                }
            }
        }
        .alert("Untrusted website", isPresented: .constant(untrustedOriginHost != nil), presenting: untrustedOriginHost) { _ in
            Button("Cancel", role: .cancel) { answerUntrustedWebsiteWarning(continues: false) }
            Button("Continue", role: .destructive) { answerUntrustedWebsiteWarning(continues: true) }
        } message: { originHost in
            Text("This request says it is from \(request.domain) but was opened from \(originHost). Only continue if you are testing your own integration.")
        }
        .alert("Could not verify this website", isPresented: .constant(unverifiedWebsiteChoice != nil)) {
            Button("Cancel", role: .cancel) { answerUnverifiedWebsiteWarning(continues: false) }
            Button("Continue") { answerUnverifiedWebsiteWarning(continues: true) }
        } message: {
            Text("ZKPassport could not confirm that this request comes from \(request.domain). Only continue if you trust where you opened it.")
        }
        .onAppear {
            // Off the main thread: on a cold-launch invocation this onAppear runs
            // inside the app-launch window, where the launch watchdog is strict. The
            // first warm-up calls reach into the Rust/barretenberg
            // FFI (certificate/manifest URL generation, CPU-feature probing) and the
            // save is a file write - both are fine to run on a background queue, and
            // doing them on the main thread here risked a launch-time watchdog kill.
            let invocationJSON = request.rawJSON
            DispatchQueue.global(qos: .userInitiated).async {
                ZKProofRunner.prewarm()
                // Stash the request up front so the full app can resume it after any
                // handoff - even if the scan later fails (no QR re-scan needed).
                PendingRequestStore.save(invocationURL: invocationJSON)
            }
            Task {
                guard let config = try? await runnerConfig() else { return }
                DispatchQueue.global(qos: .userInitiated).async { ZKProofRunner.prefetch(config: config) }
            }
            // Loaded while the user reads the request, so the country list shows at once
            Task { await DocumentCoverage.load() }
            // Analytics: one funnel-entry per real invocation, grouped by request
            // pubkey so clip events merge with the main app's in PostHog.
            if request.verifierPubkey != nil {
                ClipAnalytics.report("app_clip_opened", distinctId: request.verifierPubkey, ClipAnalytics.requestProps(request))
                ClipAnalytics.report("request_opened", distinctId: request.verifierPubkey, ClipAnalytics.requestProps(request))
                ClipActivity.report(request, status: .started)
            }
            #if DEBUG
            // Dev: auto-load a bundled test ID picked from the dev sheet.
            if let dev = autoLoadDev {
                Task { await loadDev(dev) }
            }
            #endif
        }
    }

    private func readChip() async {
        guard let mrz, NFCReaderSession.readingAvailable else {
            // Scanning the photo page again cannot help
            step = .failed("This phone can't read ID chips. Try again on an iPhone with NFC.", .end)
            return
        }
        // BAC retry over checksum-invisible OCR confusions (L↔1, G↔6, …): the
        // primary reading first, then up to two alternates. Each candidate is
        // tried only while failures look like a wrong key; a dropped connection
        // breaks out immediately (retrying keys wouldn't help).
        var docNumbers = [mrz.documentNumber] + mrz.documentNumberCandidates.prefix(2)
        if let accepted = acceptedDocNumber, let index = docNumbers.firstIndex(of: accepted) {
            docNumbers.insert(docNumbers.remove(at: index), at: 0)
        }
        let connectionLostMessage = "Connection lost. Hold the top of your phone flat against the passport and keep still."
        let interferenceMessage = connectionLostMessage + "\n\nIf it keeps happening, turn Wi-Fi off - it can interfere with NFC scanning."
        for (attempt, docNumber) in docNumbers.enumerated() {
            if attempt > 0 { step = .nfc } // show the reading stage again for the retry
            let key = MRZKey.make(passportNumber: docNumber,
                                  dateOfBirth: mrz.dateOfBirth,
                                  dateOfExpiry: mrz.dateOfExpiry)
            // A wrong key is final for this candidate, but a session-teardown race
            // (iOS hasn't freed the previous read's session yet) fails almost
            // instantly with a "busy/terminated" error - retry the SAME key a few
            // times before moving on. A SLOW failure is a real mid-read drop, not
            // a race, so it's surfaced immediately.
            var sessionRetries = 0
            retry: while true {
                NSLog("ClipFlow: NFC read starting (attempt %d, sessionRetry %d)", attempt + 1, sessionRetries)
                let start = DispatchTime.now()
                do {
                    let p = try await readPassport(key: key)
                    NSLog("ClipFlow: NFC read finished OK")
                    await handleRead(p, key: key)
                    return
                } catch {
                    // Log the RAW error before classify collapses it - the only
                    // place we see the true domain/code and how long it took.
                    let ns = error as NSError
                    let elapsedMs = Double(DispatchTime.now().uptimeNanoseconds - start.uptimeNanoseconds) / 1_000_000
                    NSLog("ClipFlow: NFC read threw -> domain=%@ code=%ld type=%@ detail=%@ (%.0f ms)",
                          ns.domain, ns.code, "\(type(of: error))", "\(error)", elapsedMs)
                    switch NFCOutcome.classify(error) {
                    case .keyRejected:
                        // Wrong MRZ-derived key: let the session tear down, then
                        // try the next doc-number candidate.
                        try? await Task.sleep(nanoseconds: 1_500_000_000)
                        break retry
                    case .sessionBusy where elapsedMs < 3_000 && sessionRetries < 4:
                        // Fast failure = previous NFC session hadn't torn down.
                        // Wait longer and retry the SAME key.
                        sessionRetries += 1
                        try? await Task.sleep(nanoseconds: 2_500_000_000)
                        continue retry
                    case .sessionBusy, .connectionLost:
                        // Slow failure (dropped mid-read) or retries exhausted.
                        acceptedDocNumber = docNumber
                        largeReadsFailed = true
                        let isInterference = NFCOutcome.isInterference(error)
                        reportNFCFailure(isInterference ? "wifi_interference" : "connection_lost")
                        step = .failed(isInterference ? interferenceMessage : connectionLostMessage, .retryNFC)
                        return
                    case .canceled:
                        step = .prepareNFC // user tapped cancel - let them restart
                        return
                    case .terminal(let message):
                        largeReadsFailed = true
                        reportNFCFailure("chip_read_error")
                        step = .failed(message, .rescanMRZ)
                        return
                    }
                }
            }
        }
        // Every candidate key was rejected → the MRZ was almost certainly misread.
        reportNFCFailure("mrz_key_rejected")
        step = .failed("We couldn't unlock the passport chip. Let's scan the two lines at the bottom of the photo page again.", .rescanMRZ)
    }

    private func reportNFCFailure(_ errorCode: String) {
        ClipAnalytics.report("nfc_scan_failed", distinctId: request.verifierPubkey,
                             ["error_code": errorCode, "read_size": readSize])
    }

    /// Reads the passport including DG2 (the photo) so the handoff carries the
    /// full passport - the app can later facematch with no re-scan. DG2 is the
    /// large, slow read; a mid-read tag drop surfaces as .connectionLost and the
    /// user retries (hold steady), same as the main app. PassportReader's
    /// restart-polling caches the base groups so a retry resumes at DG2.
    /// isPacePolling stays false: the main app only enables PACE for French ID
    /// cards (requiresPacePolling -> "IDFRA" prefix); passports read over BAC.
    private func readPassport(key: String) async throws -> NFCPassportModel {
        // 223 bytes is the most one short read returns under secure messaging, against the reader's
        // 160: about a third fewer reads for the photo, so a long one is more likely to finish before
        // iOS ends the session. The reader drops to 160 for a chip that answers "wrong length"
        readSize = largeReadsFailed ? 0xA0 : 0xDF
        reader.overrideNFCDataAmountToRead(amount: readSize)
        reader.onContinuingScan = { continuing in
            DispatchQueue.main.async { nfcContinuing = continuing }
        }
        defer { DispatchQueue.main.async { nfcContinuing = false } }
        return try await reader.readPassport(mrzKey: key, tags: [.COM, .DG1, .DG2, .SOD], isPacePolling: false)
    }

    /// Success path: passive-auth check, handoff payload, secure store, prove.
    private func handleRead(_ p: NFCPassportModel, key: String) async {
        // If this line appears, the read COMPLETED and returned - any failure
        // from here is post-read. groupsRead confirms whether DG2 made it.
        NSLog("ClipFlow: handleRead entered - groupsRead=[%@] passiveAuth=%@",
              p.dataGroupsRead.keys.map { "\($0)" }.sorted().joined(separator: ","),
              p.passportDataNotTampered ? "true" : "false")
        // Fail fast: confirm the read is internally consistent (DG hashes match
        // SOD) before we ever suggest an install. Full CSCA trust happens in the
        // full app.
        guard p.passportDataNotTampered else {
            step = .failed("Couldn't verify the passport data. Please try scanning again.", .retryNFC)
            return
        }

        payload = HandoffPayload(
            requestJSON: request.rawJSON,
            mrzKey: key,
            firstName: p.firstName.capitalized,
            lastName: p.lastName.capitalized,
            nationality: p.nationality,
            documentNumber: p.documentNumber,
            dateOfBirth: p.dateOfBirth,
            dateOfExpiry: p.documentExpiryDate,
            documentType: p.documentType,
            passiveAuthPassed: p.passportDataNotTampered,
            dataGroupsRead: p.dataGroupsRead.keys.map { "\($0)" }.sorted(),
            capturedAt: .now,
            gender: p.gender,
            issuingCountry: p.issuingAuthority
        )
        try? HandoffStore.save(payload!)

        // Prepare + persist the encrypted passport on EVERY successful read (not
        // just when the clip proves), so the full app can re-prove - including
        // facematch - with no re-scan.
        let pdata: ZKInputGen.PassportData
        do {
            pdata = try ZKInputGen.PassportData(passport: p)
        } catch {
            NSLog("ClipFlow: passport prepare failed - %@", "\(error)")
            step = .failed("We couldn't read your passport fully. Please try scanning again.", .rescanMRZ)
            return
        }
        let faceImage = p.passportImage?.jpegData(compressionQuality: 0.95)
        // Encrypted at rest (Keychain key + AES-GCM); the app picks up from here.
        SecureStore.save(.init(payload: payload!, sod: pdata.sod, dg1: pdata.dg1, dg2: pdata.dg2, faceImage: faceImage))
        // Full passport into the App Group so the app can re-enroll without re-scanning.
        PassportExport.write(p)
        ClipAnalytics.report("nfc_scan_succeeded", distinctId: request.verifierPubkey, ["document_type": payload?.documentType ?? "P"])

        // The full app gates on the approval screen; the clip has no passport
        // until now, so we gate here. Locally-checkable conditions (age,
        // nationality, valid ID) that the holder doesn't meet make the proof
        // unsatisfiable - surface that plainly instead of a witness-solving error.
        NSLog("ClipFlow: passport prepared + exported; evaluating eligibility")
        if showsUnmetRequirements(of: payload!) { return }

        // Facematch-only requests: the clip now completes these itself (capture +
        // match on-device, then cloud-prove the facematch circuit). Needs the DG2
        // face image (for the reference faceprint) and the DG2 group (for its hash).
        if request.canClipFacematch, let faceImage {
            NSLog("ClipFlow: facematch in-clip -> capture")
            startFaceScan(pdata, faceImage: faceImage)
            return
        }

        // A facematch request we couldn't start in-clip (no readable DG2 photo)
        // must finish in the app; same for a salted nullifier (needs the OPRF nodes).
        if request.facematchMode != nil, websiteKnowsPhone {
            // The full app can no longer take this request over
            await reportToWebsite(WebsiteError.idNotSupported)
            step = .failed("We couldn't read the photo on your ID, which the face check needs.", .end)
            return
        }
        if (request.facematchMode != nil) || request.identifierNeedsFullApp {
            NSLog("ClipFlow: handing off to app (facematch-uncaptured/salted)")
            step = .eligible
            return
        }

        NSLog("ClipFlow: eligible -> proving on-device")
        await prove(pdata)
    }

    /// Ends the request on the "Requirements not met" screen when the ID cannot satisfy it,
    /// so no proof is started that could only fail.
    private func showsUnmetRequirements(of payload: HandoffPayload) -> Bool {
        let eligibility = Eligibility.evaluate(request, against: payload)
        if Eligibility.canContinue(eligibility) { return false }
        let unmet = eligibility.filter { !$0.deferred && !$0.passed }.map { $0.question }
        NSLog("ClipFlow: ineligible -> %@", unmet.joined(separator: "; "))
        // Don't let the app auto-resume a request it would also reject; the
        // passport itself stays saved so a future request needs no re-scan.
        PendingRequestStore.clear()
        var props = ClipAnalytics.requestProps(request)
        props["reason"] = "criteria_not_met"
        ClipAnalytics.report("request_blocked", distinctId: request.verifierPubkey, props)
        reportFinalActivity(status: .failed, errorCode: ClipActivity.ErrorCode.criteriaNotMet)
        Task { await reportToWebsite(WebsiteError.requirementsNotMet) }
        step = .ineligible(unmet)
        return true
    }

    /// Classifies an NFC read failure so the UI can recover appropriately: a
    /// wrong MRZ-derived key vs a dropped connection vs an unsupported chip.
    private enum NFCOutcome {
        case keyRejected      // BAC/PACE: MRZ-derived key wrong → next candidate / rescan
        case connectionLost   // recoverable: reconnect with the same MRZ
        case sessionBusy      // transient: prior session not torn down / terminated unexpectedly → retry same key
        case canceled         // user stopped the NFC sheet
        case terminal(String) // unrecoverable

        static func classify(_ error: Error) -> NFCOutcome {
            if let e = error as? PassportReaderError {
                switch e {
                case .ResponseError(_, let sw1, let sw2):
                    // 0x63xx / 0x6982 during authentication = wrong BAC key.
                    // Any other status word is a genuine chip/read fault.
                    if sw1 == 0x63 || (sw1 == 0x69 && sw2 == 0x82) { return .keyRejected }
                    return .terminal("Couldn't read the passport chip. Please try again.")
                case .InvalidMRZKey, .InvalidResponseChecksum,
                     .UnableToProtectAPDU, .UnableToUnprotectAPDU, .PACEError:
                    return .keyRejected
                case .TagConnectionLost, .ConnectionError, .TagNotValid,
                     .NoConnectedTag, .MoreThanOneTagFound:
                    return .connectionLost
                case .WiFiInterference:
                    // iOS also reports this while the previous read is still closing
                    return .sessionBusy
                case .UnexpectedError:
                    // Usually a 202 "terminated unexpectedly" - often a session
                    // teardown race between sequential reads; treat as retryable.
                    return .sessionBusy
                case .UserCanceled:
                    return .canceled
                case .NFCNotSupported:
                    return .terminal("NFC isn't available on this device.")
                case .NFCSystemFailure:
                    return .terminal("The NFC system needs a restart - please restart your phone and try again.")
                case .UnsupportedCipherAlgorithm, .UnsupportedMappingType, .ChipAuthenticationFailed,
                     .UnsupportedDataGroup, .NotImplemented, .NotYetSupported:
                    return .terminal("This document isn't supported yet.")
                default:
                    return .terminal(e.errorDescription ?? "Passport read failed.")
                }
            }
            // System-level NFC session errors (e.g. sheet dismissed, tag lost).
            if let nfc = error as? NFCReaderError {
                switch nfc.code {
                case .readerSessionInvalidationErrorUserCanceled:
                    return .canceled
                case .readerSessionInvalidationErrorSessionTerminatedUnexpectedly,
                     .readerSessionInvalidationErrorSystemIsBusy:
                    return .sessionBusy
                default:
                    return .connectionLost
                }
            }
            return .terminal(error.localizedDescription)
        }

        /// True when the drop looks like RF interference / a busy radio (iOS 203
        /// "system busy", or the reader's WiFiInterference) rather than a plain
        /// misalignment - worth telling the user to turn Wi-Fi off, since it shares
        /// the 2.4GHz front-end with NFC on some phones.
        static func isInterference(_ error: Error) -> Bool {
            if let e = error as? PassportReaderError, case .WiFiInterference = e { return true }
            if let nfc = error as? NFCReaderError,
               nfc.code == .readerSessionInvalidationErrorSystemIsBusy { return true }
            return false
        }
    }

    /// The face match mode of the request. An Aadhaar gets a strict face match when the request
    /// asks for none: anyone with a copy of its QR code could otherwise prove with it.
    private var faceMatchMode: Int { request.facematchMode ?? 2 }

    /// What the screens after the scan call the ID.
    private var idName: String { aadhaar != nil ? "Aadhaar" : "passport" }

    /// Keeps what went wrong, for the report the failure screen offers to send, and returns
    /// the message to show.
    private func detailed(_ message: String, _ error: Error) -> String {
        var stage = "\(step)"
        if case .proving(let status) = step { stage = status }
        failure = .init(message: message, stage: stage, error: error)
        #if DEBUG
        // A development build shows the cause in short, for testing
        return message + "\n\n[" + stage + "] " + String("\(error)".prefix(240))
        #else
        return message
        #endif
    }

    /// Sends the report of the failure on screen, when the user asks to. It names the step,
    /// the error and the request's website, and nothing read from the ID.
    private func sendFailureReport() {
        guard let failure else { return }
        ClipReport.send(failure, [
            "domain": request.domain, "mode": request.modeRaw, "dev_mode": request.devMode,
            "document": idName, "face_match_mode": request.facematchMode ?? 0,
            "circuit_version": ZKConfig.circuitVersion,
        ])
    }

    /// After the QR code scan: the checks a chip ID gets after its read, then the face match.
    private func useAadhaar(_ qr: AadhaarQR) {
        aadhaar = qr
        let scanned = qr.payload(requestJSON: request.rawJSON)
        payload = scanned
        ClipAnalytics.report("aadhaar_scan_succeeded", distinctId: request.verifierPubkey, [:])
        if showsUnmetRequirements(of: scanned) { return }
        guard let faceImage = qr.faceImage else {
            #if DEBUG
            // For finding out why the system decoder refused the photo
            if let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first {
                try? qr.photo.write(to: folder.appendingPathComponent("aadhaar-photo.bin"))
            }
            #endif
            Task { await reportToWebsite(WebsiteError.idNotSupported) }
            step = .failed("We couldn't read the photo in this Aadhaar QR code, which the face check needs.", .end)
            return
        }
        startFaceScan(.init(aadhaar: qr), faceImage: faceImage)
    }

    private func startFaceScan(_ pdata: ZKInputGen.PassportData, faceImage: Data) {
        pendingFacematchPdata = pdata
        pendingFacematchDG2Image = faceImage
        facematchReference = nil // it was made from the photo of the ID used before
        step = .facematch
    }

    private func reuseSaved(_ stored: SecureStore.StoredPassport) async {
        payload = stored.payload
        if showsUnmetRequirements(of: stored.payload) { return }
        let pdata = ZKInputGen.PassportData(sod: stored.sod, dg1: stored.dg1, dg2: stored.dg2)
        // Such a request finishes in the full app, as after a fresh chip scan
        if request.identifierNeedsFullApp { step = .eligible; return }
        guard request.canClipFacematch else { return await prove(pdata) }
        if let faceScan = SecureStore.reusableFaceScan(strict: request.facematchMode == 2) {
            return await prove(pdata, facematch: faceScan)
        }
        // A face match request needs the face scan first. An ID saved without its photo is scanned again.
        if let faceImage = stored.faceImage {
            startFaceScan(pdata, faceImage: faceImage)
        } else {
            step = .mrz
        }
    }

    #if DEBUG
    /// Dev shortcut: prove the live invocation request against a bundled test ID,
    /// skipping MRZ + NFC (no facematch, dg2 = nil), so proving/handoff behave
    /// exactly as a real scan.
    private func loadDev(_ dev: DevPassport) async {
        NSLog("ClipFlow: DEV load %@ (%@)", dev.displayName, dev.sigType)
        devRegistry = true  // ZKR mocks only resolve on a test registry
        let stored = dev.stored(requestJSON: request.rawJSON)
        payload = stored.payload
        await prove(.init(sod: stored.sod, dg1: stored.dg1, dg2: stored.dg2))
    }
    #endif

    /// Embed the DG2 passport photo into the reference faceprint, used for live matching in
    /// the capture view. Downloads the Core ML model on first run.
    private func loadFacematchReference() async {
        guard facematchReference == nil, let dg2Image = pendingFacematchDG2Image else { return }
        do {
            facematchReference = try await FaceMatcher().embed(dg2Image)
        } catch {
            NSLog("ClipFlow: facematch reference embed failed - %@", "\(error)")
            step = .failed(detailed("We couldn't read your \(idName) photo for the face check. You can try again.", error), .retryProving)
        }
    }

    /// After a validated capture (matched on-device): build & App-Attest-sign client_data,
    /// then prove with the facematch leaf (cloud-proved, aggregated with the base circuits).
    private func proveFacematch(_ pdata: ZKInputGen.PassportData, reference: [Float], cap: AttestedCapture) async {
        NSLog("ClipFlow: facematch cosine=%.3f", cap.cosine)
        ClipAnalytics.report("face_match_completed", distinctId: request.verifierPubkey, [
            "matched": cap.cosine >= FaceMatcher.threshold,
        ])
        // Enforce the match threshold ON-DEVICE (the circuit doesn't assert cosine≥threshold —
        // it only proves a genuine app attested this result; the honest app must gate it).
        // The capture already requires a live match, so this is a backstop against a stale frame.
        guard cap.cosine >= FaceMatcher.threshold else {
            step = .failed("Your face didn't match the \(idName) photo closely enough. Let's try the face check again.", .retryFacematch)
            return
        }
        step = .proving("Matching your face to your ID photo…")
        do {
            let appVersion = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.5.0"
            // client_data commits to the DG2 reference faceprint + the match score. DG2 hash
            // comes from the SOD (works for real + dev passports).
            let cd = try FacematchProver.buildClientData(
                appVersion: appVersion, mode: faceMatchMode,
                sod: pdata.aadhaar == nil ? pdata.sod : nil, dg2Hash: pdata.aadhaar?.photoHash,
                dg2Faceprint: reference, cosine: cap.cosine, threshold: 0.5)
            let attestation = try await FacematchProver.attest(clientDataHashB64: cd.attestHashB64)
            let faceScan = ZKProofRunner.FacematchLeaf(attestation: attestation, clientData: cd.der)
            await prove(pdata, facematch: faceScan)
            // Kept only once its proof was made, so a face scan that cannot be proven is never reused
            if step == .eligible, pdata.aadhaar == nil {
                SecureStore.saveFaceScan(faceScan, strict: request.facematchMode == 2)
            }
        } catch {
            NSLog("ClipFlow: facematch failed - %@", "\(error)")
            step = .failed(detailed("We couldn't complete the face match. Your \(idName) is still scanned, so you can try again.", error), .retryProving)
        }
    }

    /// Failures report once per request, but a success always passes: a retry can succeed
    /// after a failure.
    private func reportFinalActivity(status: ClipActivity.Status, errorCode: String? = nil,
                                     durationMs: Int? = nil, circuitVersion: String? = nil) {
        if status == .failed {
            if activityFailureReported { return }
            activityFailureReported = true
        }
        ClipActivity.report(request, status: status, errorCode: errorCode,
                            durationMs: durationMs, circuitVersion: circuitVersion)
    }

    /// What to do with a dev-mode request whose website is not the one it names.
    private enum UntrustedDevWebsite { case ask, allow, refuse }

    /// Connects to the website and stops when it is not the one the request names,
    /// so nothing is sent to it. A dev-mode request asks the developer first.
    private func connectToVerifiedWebsite(untrustedDevWebsite: UntrustedDevWebsite = .ask) async throws -> BridgeClient? {
        guard let pubkey = request.verifierPubkey else { return nil }
        let connection: BridgeClient
        if let open = bridge, open.isOpen {
            connection = open
        } else {
            connection = BridgeClient(verifierPubkey: pubkey, continuing: bridge)
            try connection.connect()
            bridge = connection
        }
        // The relay reports the origin when the socket opens; on a slow network it can still be on its way
        if connection.websiteOrigin == nil { await connection.waitForSecureChannel() }
        switch await RequestOrigin.trust(origin: connection.websiteOrigin, domain: request.domain) {
        case .verified:
            return connection
        case .unverified:
            // Nothing contradicts the domain, so the request continues once the user has been warned
            if untrustedDevWebsite == .ask, !(await userAcceptsUnverifiedWebsite()) {
                throw UntrustedWebsiteError()
            }
            return connection
        case .blocked:
            break
        }
        // As in the full app: a dev-mode request continues after a warning, any other request stops
        guard request.devMode, untrustedDevWebsite != .refuse else { throw UntrustedWebsiteError() }
        if untrustedDevWebsite == .ask, !(await developerAcceptsUntrustedWebsite(connection.websiteOrigin)) {
            throw UntrustedWebsiteError()
        }
        return connection
    }

    /// Tells the website that the user ended the request, as the full app does.
    private func sendReject() async {
        // No warning for a developer here: the request screen is already gone
        guard let website = try? await connectToVerifiedWebsite(untrustedDevWebsite: .allow) else { return }
        try? await website.sendHandshake()
        try? await website.send(method: "reject", params: [:])
        website.close()
    }

    /// Introduces this phone to the website once the clip commits to finishing the request, so
    /// the website can start over when the clip stops. The request is accepted later, when the
    /// proof starts: the website shows the phone as working from then on, not during the scan
    /// and the face check. A request only the full app can finish stays silent, since the
    /// website accepts one phone per request.
    /// `always` introduces it anyway, for an outcome the full app could not change.
    @discardableResult
    private func introducePhone(always: Bool = false) -> Task<Void, Never>? {
        if let hello { return hello }
        guard always || !request.identifierNeedsFullApp else { return nil }
        let introduction = Task {
            // A developer is warned about an untrusted website when the proof is sent, not here
            guard let website = try? await connectToVerifiedWebsite(untrustedDevWebsite: .refuse),
                  (try? await website.sendHandshake()) != nil else { return }
            websiteKnowsPhone = true
            // The full app would be a second phone, which the website ignores
            PendingRequestStore.clear()
        }
        hello = introduction
        return introduction
    }

    /// Tells the website why this request cannot succeed, so it shows the reason and can start over.
    private func reportToWebsite(_ error: String) async {
        await introducePhone(always: true)?.value
        guard websiteKnowsPhone,
              let website = try? await connectToVerifiedWebsite(untrustedDevWebsite: .allow) else { return }
        try? await website.send(method: "error", params: ["error": error])
    }

    /// Shows the dev-mode warning and waits for the answer. With no known website
    /// there is nothing to warn about, so the request continues, as in the full app.
    private func developerAcceptsUntrustedWebsite(_ origin: String?) async -> Bool {
        let originHost = RequestOrigin.hostname(origin)
        if originHost.isEmpty { return true }
        return await withCheckedContinuation { choice in
            untrustedWebsiteChoice = choice
            untrustedOriginHost = originHost
        }
    }

    /// Shows the warning for a website with no origin to check, once per request.
    private func userAcceptsUnverifiedWebsite() async -> Bool {
        if unverifiedWebsiteAccepted { return true }
        let accepted = await withCheckedContinuation { choice in
            unverifiedWebsiteChoice = choice
        }
        unverifiedWebsiteAccepted = accepted
        return accepted
    }

    private func answerUnverifiedWebsiteWarning(continues: Bool) {
        unverifiedWebsiteChoice?.resume(returning: continues)
        unverifiedWebsiteChoice = nil
    }

    private func answerUntrustedWebsiteWarning(continues: Bool) {
        untrustedWebsiteChoice?.resume(returning: continues)
        untrustedWebsiteChoice = nil
        untrustedOriginHost = nil
    }

    private func prove(_ pdata: ZKInputGen.PassportData, facematch: ZKProofRunner.FacematchLeaf? = nil) async {
        step = .proving("Getting ready…")
        let provingStartedAt = Date()
        // A locked or backgrounded phone loses its connections, and with them a proof the
        // cloud prover is still making: the screen stays on, and a short trip to the
        // background gets time to finish
        UIApplication.shared.isIdleTimerDisabled = true
        let backgroundTime = UIApplication.shared.beginBackgroundTask()
        defer {
            UIApplication.shared.isIdleTimerDisabled = false
            UIApplication.shared.endBackgroundTask(backgroundTime)
        }
        do {
            // Read first, so a failed read happens before the website is told anything
            let config = try await runnerConfig()
            await hello?.value
            let bridge = try await connectToVerifiedWebsite()
            // From here the website shows the phone as working. A send that fails is made
            // again with the proofs
            if let bridge, !acceptSent, (try? await bridge.sendHandshake()) != nil,
               (try? await bridge.send(method: "accept", params: [:])) != nil {
                acceptSent = true
            }

            // Detached: proving is CPU-bound and must stay off the main actor.
            let result = try await Task.detached(priority: .userInitiated) {
                try await ZKProofRunner.run(
                    passportData: pdata,
                    config: config,
                    facematch: facematch,
                    progress: { status in
                        Task { @MainActor in step = .proving(status) }
                    }
                )
            }.value

            // Send the proofs to the verifier SDK exactly like the full app does
            // (fast: individual subproofs; compressed/evm: the single outer proof).
            if let bridge {
                step = .proving("Sending to \(request.verifierName)…")
                // Introduces the phone to a website that has not heard from it yet: a dev website
                // the developer has just allowed, or one that missed the introduction
                try await bridge.sendHandshake()
                if !acceptSent {
                    try await bridge.send(method: "accept", params: [:])
                    acceptSent = true
                }
                let total = result.proofs.count
                for (i, entry) in result.proofs.enumerated() {
                    var message: [String: Any] = [
                        "proof": entry.proof.map { String(format: "%02x", $0) }.joined(),
                        "name": entry.name,
                        "version": result.circuitVersion,
                        "index": i, "total": total,
                    ]
                    // vkeyHash: the SDK needs it to build the on-chain
                    // proofVerificationData (compressed-evm) and to match the
                    // ProofResult shape the normal app sends.
                    if let vh = entry.vkeyHash, !vh.isEmpty {
                        message["vkeyHash"] = vh
                    }
                    // committedInputs (already keyed by circuit name) let the
                    // verifier's public-input checker recompute the commitment.
                    if let committed = entry.committedInputs {
                        message["committedInputs"] = committed
                    }
                    try await bridge.send(method: "proof", params: message)
                }
                // The QueryResult is built by the core (single source of truth;
                // disclosed values parsed exactly as the verifier parses them).
                try await bridge.send(method: "done", params: result.queryResult)
                // Deliberately NOT closing: the socket must stay open until
                // every frame flushes; it dies with the clip's own lifecycle.
            }
            let elapsed = result.proofs.reduce(0.0) { $0 + $1.seconds }
            proofSummary = String(format: "Done in %.0fs, entirely on your phone", elapsed)
            ClipAnalytics.report("proof_generation_succeeded", distinctId: request.verifierPubkey, [
                "circuit_count": result.proofs.count,
                "circuit_version": result.circuitVersion,
                "used_cloud_prover_for_outer": request.proofMode != .fast,
                "duration_ms": Int(elapsed * 1000),
            ])
            reportFinalActivity(status: .success,
                                durationMs: Int(Date().timeIntervalSince(provingStartedAt) * 1000),
                                circuitVersion: result.circuitVersion)
            // Completed on-device: request done, so wipe everything left for the app.
            PendingRequestStore.clear()
            PassportExport.clear()
            HandoffStore.clear()
            step = .eligible
        } catch is UntrustedWebsiteError {
            reportFinalActivity(status: .failed, errorCode: ClipActivity.ErrorCode.domainVerificationFailed)
            step = .failed("We couldn't confirm which website is asking. This may be a connection issue, or the website may not be trustworthy.", .retryProving)
        } catch {
            NSLog("ClipFlow: proving failed - %@", "\(error)")
            ClipAnalytics.report("proof_generation_failed", distinctId: request.verifierPubkey, [
                "error_code": ClipAnalytics.errorCode(error),
                "circuit_version": ZKConfig.circuitVersion,
            ])
            reportFinalActivity(status: .failed, errorCode: ClipActivity.errorCode(error),
                                durationMs: Int(Date().timeIntervalSince(provingStartedAt) * 1000),
                                circuitVersion: ZKConfig.circuitVersion)
            // The proving core's text when the registry has no certificate for the ID's issuing
            // authority. It comes from the zkpassport-packages repo: a cross-repo contract.
            if "\(error)".contains("could not match a CSCA") || "\(error)".contains("UIDAI key is not in") {
                if websiteKnowsPhone {
                    // The website has heard why, so another ID starts over from there
                    await reportToWebsite(WebsiteError.idNotSupported)
                    step = .failed("This ID can't be used yet because its issuing authority isn't supported.", .end)
                } else {
                    step = .failed("This ID can't be used yet because its issuing authority isn't supported. You can try another ID.", .rescanMRZ)
                }
                return
            }
            // The passport is already scanned and saved - let the user retry proof
            // generation directly instead of re-scanning the chip.
            let message = ClipAnalytics.errorCode(error) == "download_error"
                ? "The connection dropped before we could finish. Check your internet connection and try again."
                : "We couldn't finish the verification, but your \(idName) is still scanned. You can try again without rescanning."
            step = .failed(detailed(message, error), .retryProving)
        }
    }
}

/// Errors as the full app words them. The website and the SDK match on these strings,
/// a contract with the zkpassport-packages repo.
enum WebsiteError {
    static let requirementsNotMet = "Cannot generate proof: the conditions for this request are not met."
    static let idNotSupported = "This ID is not supported yet"
    static let idNotAccepted = "This service does not accept the way this ID was verified"
}

/// A way back from the camera, and tips once the photo page has not been read for a while.
struct MRZScanHelp: View {
    let onBack: () -> Void
    @State private var showsTips = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button(action: onBack) {
                Label("Back", systemImage: "chevron.left")
                    .font(.system(size: 16, weight: .medium)).foregroundColor(.white)
                    .padding(.vertical, 8).padding(.horizontal, 12)
                    .background(.black.opacity(0.45), in: Capsule())
            }
            if showsTips {
                Text("Having trouble? Lay the ID flat in good light, fill the frame with the two lines of text, and turn on the torch if it's dark.")
                    .font(.system(size: 14)).foregroundColor(.white)
                    .padding(14)
                    .background(.black.opacity(0.55), in: RoundedRectangle(cornerRadius: 12))
            }
        }
        .padding(.horizontal, 20).padding(.top, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .task {
            try? await Task.sleep(nanoseconds: 20_000_000_000)
            showsTips = true
        }
    }
}

// Pick between the securely stored passport and scanning a new one.
struct ChoosePassportView: View {
    let saved: SecureStore.StoredPassport
    let onUseSaved: () -> Void
    let onScanNew: () -> Void

    private var capturedText: String {
        let f = RelativeDateTimeFormatter()
        return f.localizedString(for: saved.payload.capturedAt, relativeTo: .now)
    }

    private var maskedDocNumber: String {
        let n = saved.payload.documentNumber
        guard n.count > 3 else { return "•••" }
        return String(repeating: "•", count: max(0, n.count - 3)) + n.suffix(3)
    }

    private var docLabel: String {
        switch saved.payload.documentType.uppercased() {
        case "P": return "Passport"
        case "I", "ID", "C": return "ID card"
        default: return "ID"
        }
    }

    // YYMMDD -> "12 Nov 1995" for display only (pivot at 50 for the century).
    private func fmtDate(_ yymmdd: String) -> String {
        guard yymmdd.count == 6, let yy = Int(yymmdd.prefix(2)),
              let mm = Int(yymmdd.dropFirst(2).prefix(2)), let dd = Int(yymmdd.suffix(2)) else { return yymmdd }
        var c = DateComponents(); c.year = yy <= 50 ? 2000 + yy : 1900 + yy; c.month = mm; c.day = dd
        guard let date = Calendar(identifier: .gregorian).date(from: c) else { return yymmdd }
        let f = DateFormatter(); f.dateFormat = "d MMM yyyy"
        return f.string(from: date)
    }

    var body: some View {
        VStack(spacing: 18) {
            VStack(alignment: .leading, spacing: 12) {
                Text("Your saved ID")
                    .font(.system(size: 24, weight: .semibold)).foregroundColor(Color(hex: 0xFBFBFB))
                Text("Stored encrypted on this phone, so there's no need to scan it again.")
                    .font(.system(size: 15)).foregroundColor(ZK.textSecondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 24).padding(.top, 30).padding(.bottom, 2)

            Spacer()

            // ID card
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Label(docLabel.uppercased(), systemImage: "checkmark.seal.fill")
                        .font(.system(size: 12, weight: .bold)).foregroundStyle(ZK.gold)
                    Spacer()
                    Text(saved.payload.issuingCountry ?? saved.payload.nationality)
                        .font(.system(size: 12, weight: .semibold)).foregroundColor(ZK.textMuted)
                }
                Text("\(saved.payload.firstName) \(saved.payload.lastName)")
                    .font(.system(size: 22, weight: .bold)).foregroundColor(.white)
                HStack(spacing: 0) {
                    cardField("Nationality", saved.payload.nationality)
                    cardField("Document", maskedDocNumber)
                }
                HStack(spacing: 0) {
                    cardField("Date of birth", fmtDate(saved.payload.dateOfBirth))
                    cardField("Expires", fmtDate(saved.payload.dateOfExpiry))
                }
            }
            .padding(18)
            .background(
                RoundedRectangle(cornerRadius: 18)
                    .fill(ZK.cardSurface)
                    .overlay(RoundedRectangle(cornerRadius: 18).stroke(ZK.gold.opacity(0.35), lineWidth: 1))
            )
            .padding(.horizontal, 24)

            Text("Scanned \(capturedText)")
                .font(.system(size: 13)).foregroundColor(ZK.textMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 28)

            Spacer()

            // Placed and sized like the request screen's slider, so the main action stays put
            VStack(spacing: 14) {
                Button(action: onScanNew) {
                    Text("Scan a different ID")
                        .font(.system(size: 15, weight: .medium)).foregroundStyle(ZK.gold)
                }
                Button(action: onUseSaved) {
                    Text("Use this ID")
                        .font(.system(size: 18, weight: .semibold)).foregroundColor(.black)
                        .frame(maxWidth: .infinity).frame(height: 60)
                        .background(ZK.gold).clipShape(Capsule())
                }
            }
            .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 8)
        }
    }

    private func cardField(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label.uppercased())
                .font(.system(size: 10, weight: .semibold)).foregroundColor(ZK.textMuted)
            Text(value)
                .font(.system(size: 15, weight: .medium)).foregroundColor(.white)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// Reusable centered progress/status stage.
struct ProgressStage: View {
    let icon: String
    let title: String
    let subtitle: String
    var body: some View {
        VStack(spacing: 18) {
            Image(systemName: icon).font(.system(size: 56)).foregroundStyle(ZK.gold)
            Text(title).font(.system(size: 22, weight: .semibold)).foregroundColor(.white)
            Text(subtitle)
                .font(.system(size: 15)).foregroundColor(ZK.textMuted)
                .multilineTextAlignment(.center).padding(.horizontal, 40)
            ProgressView().tint(ZK.goldSolid).padding(.top, 4)
        }
    }
}
