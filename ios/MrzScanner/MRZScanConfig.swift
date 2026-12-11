//
//  MRZScanConfig.swift
//  Configuration for MRZ scanning
//

import Foundation
import CoreGraphics

struct MRZScanConfig {
    // MARK: - Debug Options
    static var enableDebugLogging: Bool = {
        #if DEBUG
        return true
        #else
        return false
        #endif
    }()

    // MARK: - MRZ Text Overlay
    static var enableMRZOverlay = true
    static var overlayTextSize: CGFloat = 10.0
    static var overlayTextColor: UInt32 = 0x00FF00  // Green color (RGB hex)
    static var showPlaceholderMRZ = true
}
