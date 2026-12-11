#!/bin/bash

set -e

cd "$(dirname "$0")/../android"

# Clean build directories manually to avoid CMake circular dependency with codegen
# The gradlew clean task fails because it tries to regenerate CMake config
# which needs codegen directories that were just cleaned
rm -rf app/build
rm -rf app/.cxx
rm -rf build
rm -rf .gradle/buildOutputCleanup

# Now run the release build (this will regenerate codegen as needed)
./gradlew app:bundleRelease
