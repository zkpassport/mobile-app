#!/bin/bash
# Prints the Android download size of a release build, as Google Play would deliver it
# to an arm64 phone. Needs bundletool (brew install bundletool).
#
# Usage:
#   ./scripts/measure-android-size.sh            # builds the release bundle first
#   ./scripts/measure-android-size.sh --no-build # reuses the last built bundle

set -e

AAB="android/app/build/outputs/bundle/release/app-release.aab"
OUT_DIR="android/app/build/outputs/size"

if [ "$1" != "--no-build" ]; then
  # Without an upload key the release signing step crashes. Only the size matters
  # here, so sign with the debug key unless the caller configured a real one.
  export ORG_GRADLE_PROJECT_MYAPP_UPLOAD_STORE_FILE="${ORG_GRADLE_PROJECT_MYAPP_UPLOAD_STORE_FILE:-debug.keystore}"
  export ORG_GRADLE_PROJECT_MYAPP_UPLOAD_STORE_PASSWORD="${ORG_GRADLE_PROJECT_MYAPP_UPLOAD_STORE_PASSWORD:-android}"
  export ORG_GRADLE_PROJECT_MYAPP_UPLOAD_KEY_ALIAS="${ORG_GRADLE_PROJECT_MYAPP_UPLOAD_KEY_ALIAS:-androiddebugkey}"
  export ORG_GRADLE_PROJECT_MYAPP_UPLOAD_KEY_PASSWORD="${ORG_GRADLE_PROJECT_MYAPP_UPLOAD_KEY_PASSWORD:-android}"
  ./scripts/build-android-release.sh
fi

if [ ! -f "$AAB" ]; then
  echo "Bundle not found at $AAB. Run without --no-build." >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
bundletool build-apks --bundle="$AAB" --output="$OUT_DIR/app.apks" --overwrite > /dev/null

echo "Bundle: $(du -h "$AAB" | cut -f1) ($AAB)"
echo "Download size in bytes (MIN,MAX) per ABI, install-time modules included:"
bundletool get-size total --apks="$OUT_DIR/app.apks" --dimensions=ABI
