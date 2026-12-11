/**
 * Whether a version is at least a minimum. A pre-release tag is ignored, so 0.21.0-beta.0 meets
 * 0.21.0: a pre-release ships the features its release will have.
 */
export function isMeetingMinVersion(version: string, minVersion: string) {
  const parse = (v: string) => v.split("-")[0].split(".").map(Number)
  const [major, minor, patch] = parse(version)
  const [minMajor, minMinor, minPatch] = parse(minVersion)
  return (
    major > minMajor ||
    (major === minMajor && minor > minMinor) ||
    (major === minMajor && minor === minMinor && patch >= minPatch)
  )
}
