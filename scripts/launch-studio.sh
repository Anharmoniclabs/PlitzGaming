#!/usr/bin/env sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
PORT=${PORT:-41731}

printf 'Plitz Studio: http://localhost:%s/studio.html\n' "$PORT"
exec python3 -m http.server "$PORT" --bind 0.0.0.0 --directory "$ROOT/site"
