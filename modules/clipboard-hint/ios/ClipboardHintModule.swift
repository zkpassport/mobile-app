import ExpoModulesCore
import UIKit

public class ClipboardHintModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClipboardHintModule")

    // Pattern detection does not read the content, so it never shows the paste permission alert
    AsyncFunction("getLinkHint") { () async -> [String: Any] in
      let pasteboard = UIPasteboard.general
      let changeCount = pasteboard.changeCount
      let hasLink: Bool = await withCheckedContinuation { continuation in
        pasteboard.detectPatterns(for: [.probableWebURL]) { result in
          switch result {
          case .success(let patterns):
            continuation.resume(returning: patterns.contains(.probableWebURL))
          case .failure:
            continuation.resume(returning: false)
          }
        }
      }
      return ["changeCount": changeCount, "hasLink": hasLink]
    }
  }
}
