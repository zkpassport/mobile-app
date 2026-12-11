/**
 * ZKPassport App Clip target. Native deps (PassportReader, Swoir,
 * ZKPassportCore.xcframework, bridging header) are linked in Xcode — see
 * INTEGRATION.md. Proving is device-only.
 * @type {import('@bacons/apple-targets').Config}
 */
module.exports = {
  type: "clip",
  name: "ZKPassportClip",
  deploymentTarget: "16.4", // iOS 16+ gets the 15MB App Clip size tier (iOS 15 = 10MB)
  exportJs: false, // native clip; skip @bacons' RN bundle phase
  frameworks: [
    "CoreNFC",
    "AVFoundation",
    "AVKit",
    "Vision",
    "StoreKit",
    "Security",
    "CryptoKit",
    "DeviceCheck", // App Attest probe (dev diagnostics) - isSupported needs no entitlement
    "LocalAuthentication", // Face ID gate for reusing a saved ID
  ],
  infoPlist: {
    // Camera is used only for the on-device face match (face never leaves the phone).
    NSCameraUsageDescription:
      "Match your face to your passport photo, privately on your device.",
    // Face ID unlocks your saved ID so a new site can verify without re-scanning.
    NSFaceIDUsageDescription:
      "Use Face ID to unlock your saved ID and verify without re-scanning.",
  },
  entitlements: {
    "com.apple.developer.parent-application-identifiers": [
      "$(AppIdentifierPrefix)app.zkpassport.zkpassport",
    ],
    "com.apple.developer.nfc.readersession.formats": ["TAG"],
    "com.apple.security.application-groups": ["group.app.zkpassport.zkpassport"],
    "com.apple.developer.associated-domains": [
      "appclips:zkpassport.id",
      "appclips:verify.zkpassport.id",
    ],
    // keychain-access-groups (shared keychain) deferred — needs Keychain Sharing
    // enabled on both App IDs; the App Group already sandboxes the handoff.
  },
};
