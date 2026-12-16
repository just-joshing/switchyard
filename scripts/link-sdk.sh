#!/bin/bash
# Point vendor/copilot-sdk at the SDK bundled with the newest installed Copilot CLI. npm's
# @github/copilot-sdk lags the CLI and lacks AHP, canvases and session management. A broker that
# will attach to a runtime host that's still running uses the SDK of the CLI that runtime came from.
set -euo pipefail
root="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"
arch=$(uname -m); [ "$arch" = x86_64 ] && arch=x64
pkg="$HOME/.copilot/pkg/$(uname -s | tr "[:upper:]" "[:lower:]")-$arch"
newest=$(ls "$pkg" 2>/dev/null | grep -E '^[0-9]' | sort -V | tail -1 || true)
[ -n "$newest" ] || { echo "switchyard: no Copilot CLI found in $pkg; install it and run copilot once" >&2; exit 1; }
pick="$newest"
host="${SWITCHYARD_STATE:-$HOME/.local/state/switchyard}/runtime.json"
if [ -f "$host" ]; then
  pid=$(sed -n 's/^ *"pid": *\([0-9]*\).*/\1/p' "$host" | head -1)
  cli=$(sed -n 's/^ *"cli": *"\([^"]*\)".*/\1/p' "$host" | head -1)
  if [ -n "$pid" ] && [ -n "$cli" ] && kill -0 "$pid" 2>/dev/null && [ -d "$pkg/$cli/copilot-sdk" ]; then pick="$cli"; fi
fi
mkdir -p "$root/vendor"
ln -sfn "$pkg/$pick/copilot-sdk" "$root/vendor/copilot-sdk"
