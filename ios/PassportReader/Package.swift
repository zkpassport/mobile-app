// swift-tools-version:5.9

import PackageDescription

let package = Package(
    name: "PassportReader",
    defaultLocalization: "en",
    platforms: [
        .iOS("15.0"),
        .macOS(.v10_15)
    ],
    products: [
        .library(
            name: "PassportReader",
            targets: ["PassportReader"]),
    ],
    dependencies: [
        // .package(url: "https://github.com/apple/swift-crypto.git", "1.0.0" ..< "3.0.0"),
        // .package(url: "https://github.com/jernejstrasner/CCommonCrypto.git", branch: "master"),
        // .package(url: "https://github.com/apple/swift-numerics.git", from: "1.0.2"),
   ],
    targets: [
        // Static-libcrypto OpenSSL, built by scripts/build-openssl-ios.sh (gitignored).
        // The app force-loads it on device builds: the document reader SDK ships its own OpenSSL
        // under the same names, and the linker would otherwise bind the chip reader to that copy.
        .binaryTarget(name: "OpenSSL", path: "OpenSSL.xcframework"),
        .target(
            name: "PassportReader",
            dependencies: ["OpenSSL"],
            resources: [
                .process("Resources")
            ],
            swiftSettings: [
                .unsafeFlags(["-Osize"], .when(configuration: .release))
            ]
        ),
        .testTarget(
            name: "PassportReaderTests",
            dependencies: ["PassportReader", "OpenSSL"]
        ),
    ]
)
