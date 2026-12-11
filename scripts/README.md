# Build Scripts

This directory contains build and utility scripts for the ZKPassport mobile app.

## Version Management

### `version.ts`

Manages version bumping and syncing across `app.json` and iOS / Android project files.

**Usage:**
```bash
# Bump patch version (e.g., 0.9.11 -> 0.9.12)
bun run scripts/version.ts patch
# or: npm run version:patch

# Bump minor version (e.g., 0.9.11 -> 0.10.0)
bun run scripts/version.ts minor
# or: npm run version:minor

# Sync current version to native files
bun run scripts/version.ts sync
# or: npm run version:sync
```

**What it does:**
- `patch`: Increments patch version, calculates versionCode, updates `app.json` and syncs to native files
- `minor`: Increments minor version, resets patch to 0, calculates versionCode, updates `app.json` and syncs
- `sync`: Syncs current version in `app.json` to native files without bumping

**Updates:**
- `expo.android.versionCode` in `app.json` (calculated from version)
- iOS `MARKETING_VERSION` in `ios/zkpassportmobileapp.xcodeproj/project.pbxproj`
- iOS `CFBundleShortVersionString` in `ios/zkpassportmobileapp/Info.plist`
- Android `versionName` and `versionCode` in `android/app/build.gradle`

**Version code calculation:**
- Format: `major * 10000 + minor * 100 + patch`
- Example: `0.9.11` → `911`, `1.4.7` → `10407`

## Other Scripts

### `build-android-release.sh`
Builds the Android release bundle.

### `build-facematch-android.sh` / `build-facematch-ios.sh`
Builds facematch modules for Android and iOS respectively.

### `capture-android-log.sh`
Records everything the app prints on an attached phone, both JS and native, into a file. The Metro
terminal shows only the JS half and drops the start of long runs. Pass a file name, or take the
default. Long number arrays are shortened so the file stays readable.

### `measure-android-size.sh`
Builds the release bundle and prints the download size Google Play would deliver to an arm64 phone.
Needs `bundletool` (`brew install bundletool`). Pass `--no-build` to reuse the last bundle.
