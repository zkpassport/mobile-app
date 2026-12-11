import CryptoKit
import UIKit

/// An Aadhaar Secure QR code: the data UIDAI signed and its signature. The proving core
/// checks the signature and reads the fields again, so what is read here is only shown
/// and checked against the request before a proof is started.
struct AadhaarQR {
    let signedData: Data
    let signature: Data
    let name: String
    /// YYMMDD, as on a chip ID
    let dateOfBirth: String
    let dateOfExpiry: String
    let gender: String
    let lastDigits: String
    /// A JPEG 2000 image, about 60 pixels wide
    let photo: Data

    /// The QR code's text is a decimal number: the gzip of the signed data followed by a 256-byte signature.
    init?(qrText: String) {
        // Base 10 to base 2^32, nine digits at a time
        var limbs: [UInt32] = []
        var digits = Substring(qrText.trimmingCharacters(in: .whitespacesAndNewlines))
        guard digits.count > 600, digits.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
        while !digits.isEmpty {
            let chunk = digits.prefix(9)
            digits = digits.dropFirst(9)
            var carry = UInt64(chunk) ?? 0
            let scale = (0..<chunk.count).reduce(UInt64(1)) { power, _ in power * 10 }
            for i in limbs.indices {
                let value = UInt64(limbs[i]) * scale + carry
                limbs[i] = UInt32(truncatingIfNeeded: value)
                carry = value >> 32
            }
            if carry > 0 { limbs.append(UInt32(carry)) }
        }
        // A plain loop: as one flatMap expression, older Xcode gives up type-checking it
        var limbBytes: [UInt8] = []
        limbBytes.reserveCapacity(limbs.count * 4)
        for limb in limbs.reversed() {
            limbBytes.append(UInt8(truncatingIfNeeded: limb >> 24))
            limbBytes.append(UInt8(truncatingIfNeeded: limb >> 16))
            limbBytes.append(UInt8(truncatingIfNeeded: limb >> 8))
            limbBytes.append(UInt8(truncatingIfNeeded: limb))
        }
        let compressed = limbBytes.drop { $0 == 0 }
        // NSData inflates a raw stream: gzip has a 10-byte header, zlib a 2-byte one
        let header = compressed.starts(with: [0x1f, 0x8b]) ? 10 : 2
        guard compressed.count > header,
              let inflated = try? NSData(data: Data(compressed.dropFirst(header))).decompressed(using: .zlib)
        else { return nil }
        let bytes = [UInt8](inflated as Data)
        guard bytes.count > 256 else { return nil }
        let signed = bytes.count - 256

        // Fields end with a 255 byte: 18 of them in version 2, 16 in version 1, then the photo
        let v2 = bytes.starts(with: [86, 50, 255])
        let fieldCount = v2 ? 18 : 16
        var ends: [Int] = []
        for i in 0..<signed where bytes[i] == 255 && ends.count < fieldCount { ends.append(i) }
        guard ends.count == fieldCount else { return nil }
        func field(_ position: Int) -> String {
            String(decoding: bytes[(position == 0 ? 0 : ends[position - 1] + 1)..<ends[position]], as: UTF8.self)
        }
        let first = v2 ? 1 : 0
        // The last four Aadhaar digits, then the signing time as YYYYMMDDHHMMSSsss
        let reference = field(first + 1)
        // DD-MM-YYYY
        let birth = field(first + 3).split(separator: "-")
        // Version 1 ends with the hashes of the email and mobile number its first field names
        let hashes = v2 ? 0 : bytes[0] == 51 ? 64 : bytes[0] == 48 ? 0 : 32
        let photoStart = ends[fieldCount - 1] + 1
        guard reference.count >= 12, let signedYear = Int(reference.dropFirst(6).prefix(2)),
              birth.count == 3, birth[2].count == 4, signed - hashes > photoStart else { return nil }

        signedData = Data(bytes[..<signed])
        signature = Data(bytes[signed...])
        name = field(first + 2)
        dateOfBirth = String(birth[2].suffix(2) + birth[1] + birth[0])
        // Aadhaar has no expiry: the proofs use ten years from the signing date
        dateOfExpiry = String(format: "%02d", (signedYear + 10) % 100) + reference.dropFirst(8).prefix(4)
        gender = field(first + 4)
        lastDigits = String(reference.prefix(4))
        photo = Data(bytes[photoStart..<signed - hashes])
    }

    /// The hash that stands in for a chip's photo hash in the proofs.
    var photoHash: Data { Data(SHA256.hash(data: photo)) }

    /// The photo is a bare JPEG 2000 codestream. Where the system decoder refuses that, it
    /// takes the same codestream cut at its end marker or wrapped in a JP2 file.
    private var decodedPhoto: UIImage? {
        if let image = UIImage(data: photo) { return image }
        var codestream = photo
        if let end = photo.range(of: Data([0xff, 0xd9]), options: .backwards) {
            codestream = photo.prefix(upTo: end.upperBound)
            if let image = UIImage(data: codestream) { return image }
        }
        // The image header of the JP2 file repeats the size marker: SOC, SIZ, then the grid
        // and its offset (4 bytes each from byte 8), and the component count at byte 40
        let bytes = [UInt8](codestream)
        guard bytes.count > 42, bytes.starts(with: [0xff, 0x4f, 0xff, 0x51]) else { return nil }
        func word(_ at: Int) -> UInt32 { bytes[at..<at + 4].reduce(0) { $0 << 8 | UInt32($1) } }
        func box(_ type: String, _ body: [UInt8]) -> [UInt8] {
            let length = UInt32(body.count + 8)
            return [UInt8(length >> 24), UInt8(length >> 16 & 0xff), UInt8(length >> 8 & 0xff), UInt8(length & 0xff)]
                + Array(type.utf8) + body
        }
        func be(_ value: UInt32) -> [UInt8] {
            [UInt8(value >> 24), UInt8(value >> 16 & 0xff), UInt8(value >> 8 & 0xff), UInt8(value & 0xff)]
        }
        let components = bytes[41]
        let header = box("ihdr", be(word(12) - word(20)) + be(word(8) - word(16)) + [0, components, bytes[42], 7, 0, 0])
            + box("colr", [1, 0, 0] + be(components == 1 ? 17 : 16))
        let file = box("jP  ", [0x0d, 0x0a, 0x87, 0x0a]) + box("ftyp", Array("jp2 ".utf8) + be(0) + Array("jp2 ".utf8))
            + box("jp2h", header) + box("jp2c", bytes)
        return UIImage(data: Data(file))
    }

    /// The face fills the small photo, which the face detector cannot read, so the photo is
    /// enlarged on a white margin as in the full app.
    var faceImage: Data? {
        guard let image = decodedPhoto else { return nil }
        let side: CGFloat = 480
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format)
            .jpegData(withCompressionQuality: 0.95) { context in
                UIColor.white.setFill()
                context.fill(CGRect(x: 0, y: 0, width: side, height: side))
                let scale = side / 2 / max(image.size.width, image.size.height)
                let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
                image.draw(in: CGRect(x: (side - size.width) / 2, y: (side - size.height) / 2,
                                      width: size.width, height: size.height))
            }
    }

    /// What the request screens and the local checks read from an ID.
    func payload(requestJSON: String) -> HandoffPayload {
        HandoffPayload(
            requestJSON: requestJSON, mrzKey: "",
            firstName: name, lastName: "",
            // Aadhaar records no nationality
            nationality: "XXX",
            documentNumber: "XXXXX" + lastDigits,
            dateOfBirth: dateOfBirth, dateOfExpiry: dateOfExpiry,
            documentType: "ID", passiveAuthPassed: true, dataGroupsRead: [],
            capturedAt: .now, gender: gender, issuingCountry: "IND")
    }
}
