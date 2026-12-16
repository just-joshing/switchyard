#!/bin/bash
# Rebuilds launcher/Broker.icns from Switchyard's icon (src/ui/icon.svg) and launcher/badge.svg.
# The .icns is committed rather than built by build-launcher.sh: a byte-different icon re-signs the
# app, and macOS then drops its Local Network and Full Disk Access grants.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# Square and full-bleed, so macOS masks it to its own icon shape rather than framing it in grey.
{
  echo '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">'
  sed -e 's|<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">|<svg width="1024" height="1024" viewBox="0 0 64 64">|' -e 's| rx="14"||g' "$root/src/ui/icon.svg"
  cat "$root/launcher/badge.svg"
  echo '</svg>'
} > "$tmp/icon.svg"
mkdir "$tmp/Broker.iconset"
for size in 16 32 128 256 512; do
  rsvg-convert -w "$size" -h "$size" "$tmp/icon.svg" -o "$tmp/Broker.iconset/icon_${size}x${size}.png"
  rsvg-convert -w $((size * 2)) -h $((size * 2)) "$tmp/icon.svg" -o "$tmp/Broker.iconset/icon_${size}x${size}@2x.png"
done
iconutil -c icns "$tmp/Broker.iconset" -o "$root/launcher/Broker.icns"
