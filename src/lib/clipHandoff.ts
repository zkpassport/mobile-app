const REQUEST_MAX_AGE_MS = 30 * 60 * 1000

/**
 * Pull the request URL and the country the user picked out of what the App Clip stored;
 * null when the request is so old that the website has almost certainly stopped waiting for it.
 */
export function extractFreshRequest(
  pendingRequestJson: string,
): { requestUrl: string; issuingCountry?: string } | null {
  const { invocationURL, capturedAt, issuingCountry } = JSON.parse(pendingRequestJson)
  const requestAgeMs = Date.now() - Date.parse(capturedAt)
  return requestAgeMs < REQUEST_MAX_AGE_MS ? { requestUrl: invocationURL, issuingCountry } : null
}

// The request may reach the request-handling flow only once, even though several
// home screen mounts can hold it in state at the same time.
let requestHandled = false

export function markClipHandoffRequestHandled() {
  requestHandled = true
}

export function wasClipHandoffRequestHandled() {
  return requestHandled
}
