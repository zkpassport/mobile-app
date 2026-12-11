#!/usr/bin/env bash
# Archives the iOS dSYM of an EAS build as an asset on a draft GitHub release
# ("ios-dsyms"), so crash logs can still be symbolicated after EAS deletes the
# build artifacts (30 days). Runs from the eas-build-on-success hook.
#
# Needs DSYM_ARCHIVE_GITHUB_TOKEN (a fine-grained token with "Contents: write"
# on the repo) as an EAS secret. Without it the script only reports what it
# found. It never fails the build.
set -uo pipefail

log() { echo "[archive-dsym] $*"; }

[ "${EAS_BUILD_PLATFORM:-ios}" = "ios" ] || exit 0

ROOT="${EAS_BUILD_WORKINGDIR:-$(cd "$(dirname "$0")/.." && pwd)}"
REPO="${DSYM_ARCHIVE_REPO:-zkpassport/zkpassport-mobile-app}"
TAG="${DSYM_ARCHIVE_TAG:-ios-dsyms}"
APP="${DSYM_ARCHIVE_APP:-ZKPassport}"
WORK="$(mktemp -d)"

# gym writes <App>.app.dSYM.zip next to the IPA; xcodebuild keeps the dSYM
# inside the .xcarchive. Look in both places, newest first.
found=$(find "$ROOT/ios/build" "$HOME/Library/Developer/Xcode/Archives" -maxdepth 7 \
  \( -name "$APP.app.dSYM.zip" -o -name "$APP.app.dSYM" \) 2>/dev/null | xargs -I{} stat -f '%m %N' {} 2>/dev/null | sort -rn | head -1 | cut -d' ' -f2-)
if [ -z "$found" ]; then
  log "no $APP.app.dSYM found under $ROOT/ios/build or ~/Library/Developer/Xcode/Archives; nothing archived"
  exit 0
fi
log "found $found"

if [ -d "$found" ]; then
  zip="$WORK/$APP.app.dSYM.zip"
  ditto -c -k --keepParent "$found" "$zip"
  dsym_dir="$found"
else
  zip="$found"
  ditto -x -k "$zip" "$WORK/unzipped"
  dsym_dir="$(find "$WORK/unzipped" -maxdepth 2 -name '*.dSYM' | head -1)"
fi

uuid="$(dwarfdump --uuid "$dsym_dir" 2>/dev/null | awk 'NR==1 {print $2}')"
uuid="${uuid:-unknown-uuid}"

plist="$(find "$ROOT/ios/build" "$HOME/Library/Developer/Xcode/Archives" -maxdepth 8 -path "*Products/Applications/$APP.app/Info.plist" 2>/dev/null | head -1)"
if [ -n "$plist" ]; then
  version="$(plutil -extract CFBundleShortVersionString raw -o - "$plist" 2>/dev/null || true)"
  build="$(plutil -extract CFBundleVersion raw -o - "$plist" 2>/dev/null || true)"
fi
version="${version:-${EAS_BUILD_PROFILE:-unknown}}"
build="${build:-${EAS_BUILD_ID:-unknown}}"
asset="$APP-$version-$build-$uuid.dSYM.zip"
log "asset name $asset ($(du -h "$zip" | cut -f1))"

if [ -z "${DSYM_ARCHIVE_GITHUB_TOKEN:-}" ]; then
  log "DSYM_ARCHIVE_GITHUB_TOKEN not set; skipping upload"
  exit 0
fi

api() {
  curl -sS -H "Authorization: Bearer $DSYM_ARCHIVE_GITHUB_TOKEN" -H "Accept: application/vnd.github+json" "$@"
}
release_id="$(api "https://api.github.com/repos/$REPO/releases?per_page=100" \
  | python3 -c 'import json,sys; rs=json.load(sys.stdin); print(next((r["id"] for r in rs if r.get("tag_name")==sys.argv[1]), ""))' "$TAG")"
if [ -z "$release_id" ]; then
  log "creating draft release $TAG"
  release_id="$(api -X POST "https://api.github.com/repos/$REPO/releases" \
    -d "{\"tag_name\":\"$TAG\",\"name\":\"iOS dSYMs\",\"draft\":true,\"body\":\"Debug symbols per build, uploaded by scripts/eas-archive-dsym.sh. Symbolicate with: atos -arch arm64 -o <dSYM>/Contents/Resources/DWARF/$APP -l <load address> <addresses>\"}" \
    | python3 -c 'import json,sys; print(json.load(sys.stdin).get("id",""))')"
fi
if [ -z "$release_id" ]; then
  log "could not find or create release $TAG; skipping upload"
  exit 0
fi

http="$(curl -sS -o "$WORK/upload.json" -w '%{http_code}' \
  -H "Authorization: Bearer $DSYM_ARCHIVE_GITHUB_TOKEN" -H "Accept: application/vnd.github+json" \
  -H "Content-Type: application/zip" --data-binary @"$zip" \
  "https://uploads.github.com/repos/$REPO/releases/$release_id/assets?name=$asset")"
case "$http" in
  201) log "uploaded $asset to release $TAG" ;;
  422) log "$asset already exists on release $TAG" ;;
  *) log "upload failed with HTTP $http: $(head -c 300 "$WORK/upload.json")" ;;
esac
exit 0
