#!/usr/bin/env bash
# Публикация APK на сайт: файл + version.json рядом с ним.
# Версия берётся из собранного APK (aapt2), а не из константы в скрипте.
set -euo pipefail

APK="android/app/build/outputs/apk/release/app-release.apk"
SITE="${1:-$HOME/Sites/dsh-mobile-site}"
AAPT="${AAPT2:-${ANDROID_HOME:-$HOME/Android/Sdk}/build-tools/35.0.0/aapt2}"
# Сборка возможна и на Mac, и на Linux-сервере: берём ту команду, что есть.
if [ ! -x "$AAPT" ] && [ -x /opt/homebrew/share/android-commandlinetools/build-tools/36.0.0/aapt2 ]; then
  AAPT=/opt/homebrew/share/android-commandlinetools/build-tools/36.0.0/aapt2
fi

[ -f "$APK" ] || { echo "нет APK: $APK" >&2; exit 1; }
[ -x "$AAPT" ] || { echo "нет aapt2: $AAPT" >&2; exit 1; }

badging_full="$("$AAPT" dump badging "$APK" 2>/dev/null)"
badging="${badging_full%%$'\n'*}"
version_name="$(printf '%s' "$badging" | sed -n "s/.*versionName='\([^']*\)'.*/\1/p")"
version_code="$(printf '%s' "$badging" | sed -n "s/.*versionCode='\([^']*\)'.*/\1/p")"
bytes="$(stat -f%z "$APK" 2>/dev/null || stat -c%s "$APK")"
sha="$( { shasum -a 256 "$APK" 2>/dev/null || sha256sum "$APK"; } | cut -c1-64)"
built="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
min_sdk="$(printf '%s' "$badging_full" | sed -n "s/^minSdkVersion:'\([^']*\)'.*/\1/p" | head -1)"

mkdir -p "$SITE/download"
cp "$APK" "$SITE/download/dsh-mobile-release.apk"
cat > "$SITE/download/version.json" <<JSON
{
  "version": "$version_name",
  "versionCode": $version_code,
  "bytes": $bytes,
  "sha256": "$sha",
  "builtAt": "$built",
  "minSdk": ${min_sdk:-21},
  "file": "dsh-mobile-release.apk"
}
JSON
mb="$(awk -v b="$bytes" 'BEGIN { printf "%.1f", b/1048576 }')"
echo "опубликовано: версия $version_name ($version_code), $mb МБ"
