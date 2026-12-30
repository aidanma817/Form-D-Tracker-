---
name: verify-form-d-tracker
description: Drive the Form D Tracker static site (docs/, served locally with python3 -m http.server) in a real headless Chrome and capture screenshot proof that search, filters, the row detail panel, the People tab, Map & trends, and saving a company work. Use after any change to docs/ (app.js, places.js, index.html, CSS) or to the data files in docs/data, or whenever someone asks to prove the site works.
---

# Verify Form D Tracker

The product is a static web page: `docs/index.html` + `docs/app.js` read CSV files from `docs/data/` and do everything in the browser. There is no backend. The pipeline in `pipeline/` only regenerates `docs/data/`; this skill never runs it.

Harness: Python Playwright driving the installed Google Chrome (`channel="chrome"`), from a venv outside the repo. All commands below run from the repo root. `S=.claude/skills/verify-form-d-tracker/scripts`.

## Rules

- Never run `pipeline/fetch_*.py` (slow, downloads gigabytes). Verify against the `docs/data/` already in the checkout.
- Never edit site or pipeline code to make a journey pass. A failing journey is a finding: report it.
- Drive only the server `serve.sh` started. If port 8000 is taken by something else, `serve.sh` refuses; pick another port with `FDT_PORT=8010` for every command.
- Each journey runs in a fresh browser profile, so it never sees or touches the user's own saved companies in their normal Chrome.

## Launch

```bash
S=.claude/skills/verify-form-d-tracker/scripts
$S/setup.sh          # once per machine: venv with playwright at ~/.cache/fdt-verify/venv (no browser download)
$S/serve.sh start    # python3 -m http.server -d docs 8000 --bind 127.0.0.1, in the background
```

`serve.sh start` prints `ready: http://127.0.0.1:8000/ (pid N, ...)` only after `/data/meta.json` and the page's tab bar are served. "Server ready" is not "app ready": the page then downloads and parses `data/filings.csv` (~18 MB) in the browser. `drive.py` treats the app as ready when table rows exist and `#load-progress` is hidden (typically 1-3 s locally, timeout 120 s).

Server log and PID file: `~/.cache/fdt-verify/run/server-<port>.{log,pid}`.

## Doctor

```bash
$S/doctor.sh         # read-only; exit 0 = worth driving
```

Checks: our PID is alive and owns the port, the served `meta.json` is byte-identical to this checkout's `docs/data/meta.json` (catches a server from another checkout), `index.html` has `id="tabs"`, every data file returns 200, the d3 CDN is reachable (the map and dates need it), the venv imports playwright, Chrome is installed. Run it first whenever anything looks off.

## Drive

```bash
~/.cache/fdt-verify/venv/bin/python $S/drive.py all                 # every journey
~/.cache/fdt-verify/venv/bin/python $S/drive.py search save         # some journeys
FDT_HEADED=1 ~/.cache/fdt-verify/venv/bin/python $S/drive.py detail # watch it in a visible window
```

Journeys: `search`, `filters`, `detail`, `people`, `map`, `save`. Each one is described, step by step with selectors and expected end state, in `features/` (start at `features/README.md`). Viewport is 1440x900 (desktop layout; on phones the filters move into a bottom sheet, see `features/filters.md`).

Stable handles the site gives (from `docs/index.html` / `docs/app.js`): search box `#f-q`; filters `#f-state`, `#f-sector`, `#f-days`, `#f-min`, `#f-again`, `#f-startup` ...; tabs `#tab-companies`, `#tab-people`, `#tab-saved`, `#tab-browse` (role=tab, `aria-selected`); rows `#tbody tr[data-i]`, people rows `#ptbody tr[data-i]`; row save button `[data-save]` (`aria-pressed`); detail panel `#drawer` (hidden via class `hidden`), `#drawer-title`, `#drawer-save`, `#drawer-close`; map `#map-svg circle.bubble`, `#map-top`, `[data-mapview]`, `[data-mapby]`, `[data-by]`, `#btbody`. Every filter is mirrored in the URL query (`?state=TX&again=1`), which is a cheap second check.

To check something not covered, add a journey function to `drive.py` and register it in `JOURNEYS`, or add a feature file first.

## Evidence

Each run writes to `~/.cache/fdt-verify/evidence/<UTC timestamp>/` (override with `FDT_EVIDENCE_DIR`); the path is printed on the first and last line.

- `NN-<journey>-<step>.png`: a screenshot after every user action, so the action and its result are both on record.
- `report.json`: every check with pass/fail, detail, and the page URL at that moment.
- `console.txt`: browser console errors, page errors, failed requests. A `404` for `/favicon.ico` is expected (the site has none); anything else is worth reading.

Exit code is 0 only if every check passed. Proof standards:
- Drive the real user path: click, type, press keys. Never call `app.js` functions or set `state` from the test.
- Check the resulting state, not only that a click happened: rows narrowed and match the filter, the URL changed, the panel shows the clicked company.
- Check side effects: saving is proven in `localStorage['fdt-saved']`, after a reload, and in the Saved tab.
- Nothing here is mocked. The only external calls are fonts and d3 from CDNs, which the real site also loads.

## Cleanup

```bash
$S/serve.sh stop     # kills only the PID serve.sh recorded; never kill by process name
```

Browsers close at the end of `drive.py`. Cleanup leaves `~/.cache/fdt-verify/evidence/` alone: proof outlives the server. Delete old evidence folders by hand when you no longer need them. Run `serve.sh stop` after a failed run too.

## Helpers

| Script | What it does |
|---|---|
| `scripts/setup.sh` | Makes `~/.cache/fdt-verify/venv` with playwright. `FDT_BROWSER=chromium` also downloads Playwright's Chromium (for machines without Chrome). |
| `scripts/serve.sh start\|stop\|status` | Owns the static server on `FDT_PORT` (default 8000). |
| `scripts/doctor.sh` | Read-only health check, described above. |
| `scripts/drive.py <journey...>\|all` | Runs journeys, writes evidence, exit 0 = all passed. Env: `FDT_PORT`, `FDT_EVIDENCE_DIR`, `FDT_HEADED=1`, `FDT_BROWSER=chromium`. |
