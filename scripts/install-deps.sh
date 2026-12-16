#!/bin/bash
# Installs Switchyard's npm dependencies in the given clone (this one by default) unless they were
# last installed from the same package-lock.json. Judging by the lockfile rather than by what a pull
# changed means an install that failed (offline, say) is retried on the next run, and a clone
# fast-forwarded by hand catches up too. Prints "installed" when it ran npm.
set -euo pipefail
dir="${1:-$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)}"
cd "$dir"
[ -f package-lock.json ] || exit 0

stamp=node_modules/.switchyard-lockfile
want=$(shasum -a 1 package-lock.json | cut -d' ' -f1)
[ "$(cat "$stamp" 2>/dev/null || true)" = "$want" ] && exit 0

limit=()
command -v timeout >/dev/null && limit=(timeout -k 10 600)
${limit[@]+"${limit[@]}"} npm install --no-audit --no-fund --loglevel=error >&2
echo "$want" > "$stamp"
echo installed
