#!/usr/bin/env bash
# Read-only health check: is the server on $FDT_PORT ours, and is it serving this repo's docs/ with data?
# Exits 0 only when every check passes. Changes nothing.
set -uo pipefail

PORT="${FDT_PORT:-8000}"
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
PID_FILE="${HOME}/.cache/fdt-verify/run/server-${PORT}.pid"
VENV="${HOME}/.cache/fdt-verify/venv"
fail=0
ok()  { echo "ok    $*"; }
bad() { echo "FAIL  $*"; fail=1; }

pid="$( [[ -f "$PID_FILE" ]] && cat "$PID_FILE" || true )"
if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then ok "server pid $pid is alive"; else bad "no server started by serve.sh on port $PORT"; fi

owner="$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | head -1)"
if [[ -n "$owner" && "$owner" == "$pid" ]]; then ok "port $PORT is owned by our pid"; else bad "port $PORT owner is '${owner:-nobody}', expected '${pid:-our server}'"; fi

served="$(curl -fsS "http://127.0.0.1:${PORT}/data/meta.json" 2>/dev/null)"
if [[ -n "$served" ]] && [[ "$served" == "$(cat "$ROOT/docs/data/meta.json")" ]]; then
  ok "serves this repo's docs/data/meta.json: $(echo "$served" | tr -d '\n ' | cut -c1-120)"
else bad "http://127.0.0.1:${PORT}/data/meta.json missing or differs from $ROOT/docs/data/meta.json"; fi

if curl -fsS "http://127.0.0.1:${PORT}/" 2>/dev/null | grep -q 'id="tabs"'; then ok "index.html has the tab bar"; else bad "index.html not served or changed shape"; fi

for f in filings.csv recent.csv companies.csv places.csv jobs.csv us-states.json; do
  code="$(curl -s -o /dev/null -w '%{http_code}' -I "http://127.0.0.1:${PORT}/data/$f")"
  [[ "$code" == 200 ]] && ok "data/$f served" || bad "data/$f returned $code"
done

if curl -fsS -o /dev/null -m 5 https://cdn.jsdelivr.net/npm/d3@7 2>/dev/null; then ok "d3 CDN reachable (Map & trends needs it)"; else bad "cdn.jsdelivr.net unreachable: the map will not draw"; fi

if [[ -x "$VENV/bin/python" ]] && "$VENV/bin/python" -c 'import playwright' 2>/dev/null; then ok "playwright venv at $VENV"; else bad "playwright venv missing: run scripts/setup.sh"; fi
if [[ -d "/Applications/Google Chrome.app" ]]; then ok "Google Chrome installed (drive.py uses channel=chrome)"; else bad "Google Chrome not found; set FDT_BROWSER=chromium and run '$VENV/bin/playwright install chromium'"; fi

exit $fail
