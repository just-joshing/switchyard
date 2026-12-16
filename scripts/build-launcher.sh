#!/bin/bash
# Builds the LaunchAgent's launcher app (see launcher/launcher.c) and prints its executable's path.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
app="${SWITCHYARD_LAUNCHER_APP:-$HOME/Applications/Switchyard Broker.app}"
exe="$app/Contents/MacOS/switchyard-broker"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/Contents/MacOS" "$tmp/Contents/Resources"
cp "$root/launcher/Info.plist" "$tmp/Contents/Info.plist"
cp "$root/launcher/Broker.icns" "$tmp/Contents/Resources/Broker.icns"
clang -O2 -Wall -o "$tmp/Contents/MacOS/switchyard-broker" "$root/launcher/launcher.c"
codesign --force --sign - "$tmp" >/dev/null 2>&1
# Leave the app of a running launcher alone when nothing changed. Any change re-signs it, and macOS then
# drops its Local Network and Full Disk Access grants.
if ! diff -rq "$tmp" "$app" >/dev/null 2>&1; then
  mkdir -p "$(dirname "$app")"
  rm -rf "$app"
  cp -R "$tmp" "$app"
fi
# macOS finds the app by its bundle ID through LaunchServices; unregistered, it can't be allowed.
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app"
echo "$exe"
