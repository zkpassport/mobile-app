// Xcode 26 saves the project with pbxproj `objectVersion = 70`, which the
// CocoaPods xcodeproj gem (1.27) can't read (it has no compatibility entry for
// 70, but does for 77). Normalize to 77 before `pod install` so it never fails.
// Runs on EAS via the `eas-build-post-install` hook (before pod install) and
// locally via the `pod` / `expo-rebuild` scripts. Idempotent; safe to run anytime.
import { readFileSync, writeFileSync, readdirSync, existsSync } from "fs"
import { join } from "path"

if (existsSync("ios")) {
  const proj = readdirSync("ios").find(
    (d) => d.endsWith(".xcodeproj") && existsSync(join("ios", d, "project.pbxproj")),
  )
  if (proj) {
    const path = join("ios", proj, "project.pbxproj")
    const src = readFileSync(path, "utf8")
    const out = src.replace(/objectVersion = 70;/g, "objectVersion = 77;")
    if (out !== src) {
      writeFileSync(path, out)
      console.log(`normalized objectVersion 70 -> 77 in ${path}`)
    } else {
      console.log(`objectVersion already normalized in ${path}`)
    }
  }
}
