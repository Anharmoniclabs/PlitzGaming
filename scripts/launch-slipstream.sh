#!/usr/bin/env sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
PORT=${PORT:-41732}

printf 'Slipstream Arcade: http://localhost:%s/\n' "$PORT"
exec python3 -m http.server "$PORT" --bind 0.0.0.0 --directory "$ROOT/site"
