#!/usr/bin/env bash
# Records everything an attached Android phone prints into a file, JS and native.
# The terminal shows only the app's own lines; the file keeps everything.
# Long number arrays (face embeddings) are shortened so the file stays readable.
set -eu

OUT=${1:-android-run.log}
APP_LINES="ReactNativeJS|Noir|SRS|CIRCUIT|PROOF_|FaceMatch|zkpassport"

adb logcat -c
echo "Recording to $OUT. Start the app now, and press Ctrl+C when the run is done."
adb logcat -v time \
  | sed -E 's/\[[-0-9.,e ]{200,}\]?/[...]/g' \
  | tee "$OUT" \
  | grep --line-buffered -E "$APP_LINES" || true
