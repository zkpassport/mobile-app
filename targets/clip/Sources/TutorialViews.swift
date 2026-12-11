import SwiftUI

// How to hold the phone to the chip. Behind the system's NFC sheet while the chip is read, and
// with a button to start again after that sheet was dismissed.
struct PrepareNFCView: View {
    let kind: DocumentCoverage.Kind
    var onContinue: (() -> Void)? = nil
    var continuing = false
    var body: some View {
        let document = kind == .passport ? "passport" : kind.title
        VStack(spacing: 0) {
            bundleImage("nfc_tap_passport", ext: "webp")
                .resizable().scaledToFit()
                .frame(height: 300)
                .padding(.top, 20)
            Text(continuing ? "Almost done" : onContinue == nil ? "Reading your \(document)" : "Scan the chip")
                .font(.system(size: 28, weight: .semibold)).foregroundColor(Color(hex: 0xFBFBFB))
                .multilineTextAlignment(.center).padding(.horizontal, 24)
                .padding(.top, 12)
            Group {
                if continuing {
                    Text("Keep your phone on your \(document). The scan continues in a moment.")
                } else {
                    Text("Hold the **top of your phone** flat against your \(document) and keep still until it finishes.")
                }
            }
                .font(.system(size: 16)).foregroundColor(ZK.textSecondary)
                .multilineTextAlignment(.center).padding(.horizontal, 40).padding(.top, 8)
            Spacer()
            if let onContinue {
                PrimaryCTA(title: "Scan chip", action: onContinue).padding(.horizontal, 24).padding(.bottom, 24)
            }
        }
        .frame(maxWidth: .infinity)
        .background(ZK.bgNavy)
    }
}

// Small building blocks shared by the tutorial screens.
// Loose bundle resources aren't reliably found by Image(name:); load by path.
func bundleImage(_ name: String, ext: String) -> Image {
    if let path = Bundle.main.path(forResource: name, ofType: ext),
       let ui = UIImage(contentsOfFile: path) {
        return Image(uiImage: ui)
    }
    return Image(systemName: "doc.text.image")
}

struct PrimaryCTA: View {
    let title: String
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 18, weight: .semibold)).foregroundColor(.black)
                .frame(maxWidth: .infinity).frame(height: 56)
                .background(ZK.gold).clipShape(Capsule())
        }
    }
}
