#!/usr/bin/env bash
# Start, stop or check the static server for docs/ that a verification run uses.
#   serve.sh start   -> python3 -m http.server -d docs $FDT_PORT, waits until the data files are served
#   serve.sh stop    -> kills only the server this script started (by its saved PID)
#   serve.sh status  -> prints whether our server is running
# FDT_PORT defaults to 8000. State (PID file, server log) lives in ~/.cache/fdt-verify/run/.
set -euo pipefail

PORT="${FDT_PORT:-8000}"
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"   # repo root: .claude/skills/verify-form-d-tracker/scripts -> ../../../..
RUN_DIR="${HOME}/.cache/fdt-verify/run"
PID_FILE="${RUN_DIR}/server-${PORT}.pid"
LOG_FILE="${RUN_DIR}/server-${PORT}.log"
mkdir -p "$RUN_DIR"

our_pid() { [[ -f "$PID_FILE" ]] && cat "$PID_FILE" || true; }
alive() { [[ -n "${1:-}" ]] && kill -0 "$1" 2>/dev/null; }
port_owner() { lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | head -1 || true; }

case "${1:-}" in
  start)
    pid="$(our_pid)"
    if alive "$pid"; then echo "already running: pid $pid on port $PORT"; exit 0; fi
    owner="$(port_owner)"
    if [[ -n "$owner" ]]; then
      echo "REFUSING: port $PORT is already used by pid $owner, which this script did not start." >&2
      echo "Pick another port: FDT_PORT=8010 $0 start" >&2
      exit 1
    fi
    [[ -f "$ROOT/docs/data/filings.csv" ]] || { echo "docs/data/filings.csv is missing; nothing to serve" >&2; exit 1; }
    nohup python3 -m http.server -d "$ROOT/docs" "$PORT" --bind 127.0.0.1 >"$LOG_FILE" 2>&1 &
    echo $! >"$PID_FILE"
    for _ in $(seq 1 50); do
      if curl -fsS "http://127.0.0.1:${PORT}/data/meta.json" >/dev/null 2>&1 && curl -fsS "http://127.0.0.1:${PORT}/" | grep -q 'id="tabs"'; then
        echo "ready: http://127.0.0.1:${PORT}/ (pid $(our_pid), log $LOG_FILE)"; exit 0
      fi
      sleep 0.2
    done
    echo "server did not become ready; see $LOG_FILE" >&2; exit 1 ;;
  stop)
    pid="$(our_pid)"
    if alive "$pid"; then kill "$pid"; echo "stopped pid $pid"; else echo "no server of ours on port $PORT"; fi
    rm -f "$PID_FILE" ;;
  status)
    pid="$(our_pid)"
    if alive "$pid"; then echo "running: pid $pid on port $PORT"; else echo "not running"; exit 1; fi ;;
  *) echo "usage: $0 start|stop|status" >&2; exit 2 ;;
esac
