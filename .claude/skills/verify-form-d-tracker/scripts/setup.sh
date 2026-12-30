#!/usr/bin/env bash
# One-time: make a Python venv with Playwright, outside the repo, so drive.py can steer a real browser.
# Uses the installed Google Chrome, so no browser download. Safe to re-run.
set -euo pipefail
VENV="${HOME}/.cache/fdt-verify/venv"
[[ -x "$VENV/bin/python" ]] || python3 -m venv "$VENV"
"$VENV/bin/python" -c 'import playwright' 2>/dev/null || "$VENV/bin/pip" install -q playwright
if [[ "${FDT_BROWSER:-chrome}" == chromium ]]; then "$VENV/bin/playwright" install chromium; fi
echo "ready: $VENV/bin/python"
