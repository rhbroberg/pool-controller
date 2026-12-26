#!/bin/bash
# Unit tests run on the JVM with Robolectric. UI tests need a running emulator.
set -euo pipefail
cd "$(dirname "$0")/.."
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@22}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
./gradlew testDebugUnitTest "$@"
