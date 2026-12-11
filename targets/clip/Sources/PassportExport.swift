import Foundation
import PassportReader

// Serializes a scanned passport into the same JSON the app's PassportReaderModule
// emits, into the App Group so the full app rebuilds a PassportViewModel (via
// NfcScanService's transform) and skips re-scanning. The App Group is sandboxed
// to this app + its clip; encrypt-at-rest (shared keychain) is a prod follow-up.
enum PassportExport {
  private static let fileName = "passport.json"

  private static var url: URL? {
    FileManager.default
      .containerURL(forSecurityApplicationGroupIdentifier: HandoffStore.appGroupID)?
      .appendingPathComponent(fileName)
  }

  static func write(_ p: NFCPassportModel) {
    guard let json = json(from: p), var url else { return }
    // Encrypted at rest by iOS (complete protection: unreadable while the device is
    // locked) AND excluded from device/iCloud backups - this holds the passport photo.
    try? json.data(using: .utf8)?.write(to: url, options: .completeFileProtection)
    var rv = URLResourceValues(); rv.isExcludedFromBackup = true
    try? url.setResourceValues(rv)
  }

  static func clear() {
    if let url { try? FileManager.default.removeItem(at: url) }
  }

  private static func json(from p: NFCPassportModel) -> String? {
    let photo = "data:image/jpeg;base64," + (p.passportImage?.pngData()?.base64EncodedString() ?? "")
    var ret: [String: Any] = [
      "documentType": p.documentType,
      "documentSubType": p.documentSubType,
      "documentNumber": p.documentNumber,
      "issuingAuthority": p.issuingAuthority,
      "documentExpiryDate": p.documentExpiryDate,
      "dateOfIssue": p.dateOfIssue ?? "",
      "dateOfBirth": p.dateOfBirth,
      "gender": p.gender,
      "nationality": p.nationality,
      "lastName": p.lastName,
      "firstName": p.firstName.components(separatedBy: " ").first ?? p.firstName,
      "fullname": p.getFullName(),
      "mrz": p.passportMRZ,
      "placeOfBirth": p.placeOfBirth ?? "",
      "residenceAddress": p.residenceAddress ?? "",
      "phoneNumber": p.phoneNumber ?? "",
      "personalNumber": p.personalNumber ?? "",
      "photo": photo,
      "originalPhoto": photo,
      "LDSVersion": p.LDSVersion,
      "dataGroupsPresent": p.dataGroupsPresent.joined(separator: ", "),
    ]

    let hashes = p.dataGroupHashes.reduce(into: [String: [UInt8]]()) { acc, kv in
      acc["\(kv.key)"] = hexToBytes(kv.value.sodHash)
    }
    let values = p.dataGroupsRead.reduce(into: [String: [UInt8]]()) { acc, kv in
      acc["\(kv.key)"] = [UInt8](kv.value.data)
    }
    if let h = try? JSONSerialization.data(withJSONObject: hashes),
       let v = try? JSONSerialization.data(withJSONObject: values) {
      ret["dataGroupHashes"] = String(data: h, encoding: .utf8) ?? ""
      ret["dataGroupValues"] = String(data: v, encoding: .utf8) ?? ""
    }
    if let sod = p.getDataGroup(.SOD) as? SOD {
      ret["sod"] = [UInt8](sod.body)
    }

    guard let data = try? JSONSerialization.data(withJSONObject: ret) else { return nil }
    return String(data: data, encoding: .utf8)
  }

  private static func hexToBytes(_ hex: String) -> [UInt8] {
    var bytes: [UInt8] = []
    var i = hex.startIndex
    while i < hex.endIndex, let next = hex.index(i, offsetBy: 2, limitedBy: hex.endIndex) {
      if let b = UInt8(hex[i..<next], radix: 16) { bytes.append(b) }
      i = next
    }
    return bytes
  }
}
