export function redirectSystemPath({ path }: { path: string }) {
  try {
    const url = new URL(path, "zkpassport://")
    // Verification request links arrive on two lanes with identical query params:
    //   /r  — the normal request lane
    //   /c  — the App Clip lane (used when the request targets the App Clip)
    // The App Clip only runs when the full app ISN'T installed; once it is, iOS
    // hands BOTH lanes to the app, so route them the same. The request itself is
    // parsed from the query string (path-agnostic) in useParseDeepLinkParams, so
    // landing on "/" is all that's needed here.
    // Accept https://zkpassport.id/r|/c, zkpassport:///r|/c and zkpassport://r|c.
    const pathname = url.pathname
    const hostname = url.hostname
    if (pathname === "/r" || pathname === "/c" || hostname === "r" || hostname === "c") {
      return "/"
    }
    return path
  } catch {
    return "/"
  }
}
