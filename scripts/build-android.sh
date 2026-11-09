#!/usr/bin/env bash
# Build the debug APK with the Homebrew-installed JDK 21 and Android SDK.
set -euo pipefail
cd "$(dirname "$0")/.."

JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home}"
ANDROID_HOME="${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}"
export JAVA_HOME ANDROID_HOME
export PATH="$JAVA_HOME/bin:$PATH"

pnpm build
pnpm exec cap sync android
printf 'sdk.dir=%s\n' "$ANDROID_HOME" > android/local.properties

cd android
./gradlew assembleDebug --console=plain
echo "APK: android/app/build/outputs/apk/debug/app-debug.apk"
