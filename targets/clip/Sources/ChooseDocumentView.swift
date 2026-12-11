import StoreKit
import SwiftUI

// Country, then document, like the full app's picker. The clip reads chips and Aadhaar QR
// codes: such an ID goes on to its scan, any other ID needs the full app.
struct ChooseDocumentView: View {
    let request: VerificationRequest
    var onScanChip: (DocumentCoverage.Kind) -> Void
    var onScanAadhaar: () -> Void
    /// The request needs a chip and the user has no ID with one
    var onNoReadableID: () -> Void = {}

    private enum Screen { case country, document, chipQuestion, unreadable }

    @State private var coverage: DocumentCoverage?
    @State private var screen = Screen.country
    @State private var country: DocumentCoverage.Country?   // nil when the user's country is not listed
    @State private var document: DocumentCoverage.Document?
    @State private var search = ""
    @State private var showsFullAppOffer = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if screen != .country {
                Button { screen = screen == .document ? .country : .document } label: {
                    Label("Back", systemImage: "chevron.left")
                        .font(.system(size: 16, weight: .medium)).foregroundColor(ZK.textSecondary)
                }
                .padding(.top, 16)
            }
            content
        }
        .padding(.horizontal, ZK.hPadding).padding(.bottom, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .appStoreOverlay(isPresented: $showsFullAppOffer) {
            SKOverlay.AppClipConfiguration(position: .bottom)
        }
        .task {
            coverage = await DocumentCoverage.load()
            // Without the table the user goes straight to the scan
            if coverage == nil { scanChip() }
        }
    }

    // Each screen is type-erased: that makes the binary about 10 KB smaller,
    // and the clip is close to Apple's size limit.
    private var content: AnyView {
        let documentName = document?.name ?? "ID"
        switch screen {
        case .country:
            return AnyView(countryList)
        case .document:
            return AnyView(documentList)
        case .chipQuestion:
            return AnyView(chipQuestion)
        case .unreadable where document?.kind == .aadhaar || request.accepts(.cameraReadIOS):
            return message(
                "Download the ZKPassport app",
                "This \(documentName) can only be read in the full ZKPassport app. Download it to continue with this request.",
                button: "Continue in the ZKPassport app", action: { showsFullAppOffer = true },
                secondButton: "Choose another ID") { screen = .document }
        case .unreadable:
            return message(
                "A chip is needed for this request",
                "\(request.domain) only accepts IDs read from their chip, and this \(documentName) has no chip we can verify. Choose another ID to continue.",
                button: "Choose another ID", action: { screen = .document },
                secondButton: "I don't have another ID", secondAction: onNoReadableID)
        }
    }

    @ViewBuilder private var countryList: some View {
        if let countries = coverage?.countries {
            VStack(alignment: .leading, spacing: 0) {
                heading("Which country issued your ID?", "We'll tell you how it can be read before you start.")
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundColor(ZK.textMuted)
                    TextField("Search countries", text: $search)
                        .foregroundColor(.white)
                        .autocorrectionDisabled().textInputAutocapitalization(.never)
                }
                .padding(12)
                .background(ZK.cardBorder, in: RoundedRectangle(cornerRadius: ZK.pillRadius))
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        let suggested = search.isEmpty ? suggestedCountries(in: countries) : []
                        if !suggested.isEmpty {
                            sectionTitle("Suggested")
                            ForEach(suggested) { countryRow($0) }
                            sectionTitle("All countries")
                        }
                        ForEach(matching(search, in: countries)) { countryRow($0) }
                        countryRow(nil)
                    }
                }
                .scrollDismissesKeyboard(.immediately)
            }
        } else {
            ProgressView().tint(ZK.goldSolid)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    /// As in the full app: the country of the phone's time zone, then the one of its region setting.
    private func suggestedCountries(in countries: [DocumentCoverage.Country]) -> [DocumentCoverage.Country] {
        let regions = [TimeZoneCountries.country(of: TimeZone.current.identifier), Locale.current.region?.identifier]
        var suggested: [DocumentCoverage.Country] = []
        for region in regions {
            if let country = countries.first(where: { $0.regionCode == region }),
               !suggested.contains(where: { $0.code == country.code }) {
                suggested.append(country)
            }
        }
        return suggested
    }

    private func matching(_ search: String, in countries: [DocumentCoverage.Country]) -> [DocumentCoverage.Country] {
        let needle = search.trimmingCharacters(in: .whitespaces)
        if needle.isEmpty { return countries }
        return countries.filter {
            $0.name.localizedCaseInsensitiveContains(needle) || $0.code.caseInsensitiveCompare(needle) == .orderedSame
        }
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title.uppercased())
            .font(.system(size: 12, weight: .semibold)).foregroundColor(ZK.textMuted)
            .padding(.top, 16).padding(.bottom, 4)
    }

    private func countryRow(_ country: DocumentCoverage.Country?) -> some View {
        Button {
            self.country = country
            PendingRequestStore.saveIssuingCountry(country?.code)
            screen = .document
        } label: {
            HStack(spacing: 12) {
                Text(country?.flag ?? "").frame(width: 28)
                Text(country?.name ?? "My country isn't listed")
                    .font(.system(size: 16)).foregroundColor(.white)
                Spacer()
                Image(systemName: "chevron.right").foregroundStyle(ZK.gold)
            }
            .padding(.vertical, 14)
            .overlay(alignment: .bottom) { Rectangle().fill(ZK.divider).frame(height: 1) }
        }
    }

    private var documentList: some View {
        VStack(alignment: .leading, spacing: 16) {
            heading("Choose an ID type", country.map { "Issued by \($0.name)" })
            ForEach(documents) { document in
                Button { choose(document) } label: {
                    HStack(spacing: 16) {
                        Image(systemName: document.kind == .passport ? "book.closed.fill" : "person.text.rectangle.fill")
                            .font(.system(size: 18)).foregroundColor(ZK.bgNavy)
                            .frame(width: 40, height: 40)
                            .background(ZK.goldSolid, in: Circle())
                            .overlay(alignment: .bottomTrailing) {
                                Text(country?.flag ?? "").font(.system(size: 12)).offset(x: 6, y: 4)
                            }
                        VStack(alignment: .leading, spacing: 4) {
                            Text(document.name)
                                .font(.system(size: 20, weight: .semibold)).foregroundColor(.white)
                            Text(description(of: document.kind))
                                .font(.system(size: 12)).foregroundColor(ZK.textSecondary)
                                .multilineTextAlignment(.leading)
                        }
                        Spacer()
                        Image(systemName: "chevron.right").foregroundStyle(ZK.gold)
                    }
                    .padding(16)
                    .background(ZK.cardBorder, in: RoundedRectangle(cornerRadius: ZK.pillRadius))
                    .overlay(alignment: .topTrailing) {
                        if isRecommended(document) {
                            Text("Recommended")
                                .font(.system(size: 11, weight: .medium)).foregroundColor(ZK.textSecondary)
                                .padding(.horizontal, 6).padding(.vertical, 2)
                                .background(ZK.pillBG, in: RoundedRectangle(cornerRadius: 4))
                                .padding(8)
                        }
                    }
                }
            }
        }
    }

    private var documents: [DocumentCoverage.Document] {
        let listed = country?.documents ?? DocumentCoverage.unlistedCountryDocuments
        // As in the full app, Aadhaar is offered only when the request accepts it and asks
        // nothing about nationality that an Aadhaar cannot answer
        let offered = listed.filter { $0.kind != .aadhaar || (request.accepts(.aadhaar) && request.aadhaarCanAnswer) }
        return offered.filter(isRecommended) + offered.filter { !isRecommended($0) }
    }

    /// An ID the clip can verify at the highest tier, from its chip or its Aadhaar QR code.
    /// Nothing is known about the IDs of a country the table does not list.
    private func isRecommended(_ document: DocumentCoverage.Document) -> Bool {
        country != nil && (document.kind == .aadhaar || document.chipRead != .notPossible)
    }

    private func description(of kind: DocumentCoverage.Kind) -> String {
        switch kind {
        case .passport: return "Government-issued booklet for international identity proof"
        case .idCard: return "Card used for national ID checks or specific regions"
        case .residencePermit: return "Document/card that verifies a foreign national's residence"
        case .drivingLicense: return "US or Canadian driver's license"
        case .aadhaar: return "Scan the Secure QR code on your Aadhaar card, letter or the mAadhaar app"
        }
    }

    private func choose(_ document: DocumentCoverage.Document) {
        self.document = document
        // A salted identifier needs the full app, whatever the ID
        if document.kind == .aadhaar, !request.identifierNeedsFullApp { return onScanAadhaar() }
        switch document.chipRead {
        case .possible: scanChip()
        case .askUser: screen = .chipQuestion
        case .notPossible: screen = .unreadable
        }
    }

    /// With no ID chosen, the scan shows the passport tips, as in the full app
    private func scanChip() { onScanChip(document?.kind ?? .passport) }

    private func message(_ title: String, _ text: String,
                         button: String, action: @escaping () -> Void,
                         secondButton: String? = nil, secondAction: @escaping () -> Void = {}) -> AnyView {
        AnyView(VStack(spacing: 16) {
            heading(title, text).frame(maxWidth: .infinity, alignment: .leading)
            Spacer()
            PrimaryCTA(title: button, action: action)
            if let secondButton {
                Button(secondButton, action: secondAction)
                    .font(.system(size: 16, weight: .medium)).foregroundStyle(ZK.gold)
            }
        })
    }

    /// Yes and no weigh the same, so the screen asks rather than nudges
    private var chipQuestion: some View {
        let kind = document?.kind ?? .passport
        let name = kind == .passport ? "passport" : "ID"
        return VStack(spacing: 16) {
            heading("Does your \(name) have a chip?",
                    kind == .passport
                        ? "Look for this symbol, usually on the front cover."
                        : "Look for this symbol, usually on the front or back of the card.")
                .frame(maxWidth: .infinity, alignment: .leading)
            Spacer()
            ChipSymbol()
            Spacer()
            HStack(spacing: 12) {
                answer("No") { screen = .unreadable }
                answer("Yes", action: scanChip)
            }
        }
    }

    private func answer(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 18, weight: .semibold)).foregroundColor(ZK.goldSolid)
                .frame(maxWidth: .infinity).frame(height: 56)
                .overlay(Capsule().strokeBorder(ZK.goldSolid, lineWidth: 1.5))
                .contentShape(Capsule())
        }
    }

    private func heading(_ title: String, _ subtitle: String?) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title)
                .font(.system(size: 24, weight: .semibold)).foregroundColor(Color(hex: 0xFBFBFB))
            if let subtitle {
                Text(subtitle).font(.system(size: 15)).foregroundColor(ZK.textSecondary)
            }
        }
        // Without this a long title is cut off on a narrow phone
        .fixedSize(horizontal: false, vertical: true)
        .padding(.top, 30).padding(.bottom, 20)
    }
}

/// The symbol printed on IDs that carry a chip
private struct ChipSymbol: View {
    var body: some View {
        ZStack {
            Rectangle().stroke(lineWidth: 5)
            Rectangle().frame(height: 5)
            Circle().fill(ZK.bgNavy).frame(width: 30, height: 30)
            Circle().stroke(lineWidth: 5).frame(width: 19, height: 19)
        }
        .frame(width: 64, height: 40)
        .foregroundColor(ZK.goldSolid)
    }
}
