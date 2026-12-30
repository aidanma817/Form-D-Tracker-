# Form D Tracker verification map

This directory is the maintained source for verifying what a user can do on the Form D Tracker site. Read this index, then use the matching feature file as the recipe. `scripts/drive.py` implements each file as one journey of the same name.

## Baseline preconditions

- `scripts/serve.sh start` has printed `ready: http://127.0.0.1:8000/` and `scripts/doctor.sh` exits 0.
- The data is the committed `docs/data/` (no pipeline run). Recipes pick their targets from whatever the data shows (the first row, the first person), never hard-coded company names, so they survive the daily data refresh. The one fixed value is the state `TX`, which always has filings.
- Desktop viewport 1440x900, fresh browser profile (empty localStorage) per journey.
- Default view on load: Companies tab, last 30 days, $1M+, Startups only, sorted newest first, 100 rows drawn (more load on scroll).

## Driving conventions

- Wait for the app, not a timer: `#tbody tr[data-i]` exists and `#load-progress` is hidden.
- The search box is debounced 250 ms. Wait for `#results-summary` text or the URL to change.
- Prefer ids and ARIA state (`aria-selected`, `aria-pressed`) over text or position.
- Every filter and tab is mirrored in the URL query; assert it as a second view of state.

## Proof and skip reporting

- One screenshot after each user action, named `NN-<journey>-<step>.png`.
- Each check is recorded in `report.json` with the URL at that moment.
- A journey that cannot reach its precondition fails with the reason; it is never reported as passed through a different path.

## Feature entry contract

Each feature file has an H1, a one-paragraph description, then four H2s in order: `Sub-features`, `How to get to it (user POV)`, `Driving it with Playwright (drive.py)`, `Gotchas`.

## Features

- [Search](./search.md): type a company, person, city or industry; empty state; clear.
- [Filters](./filters.md): location, sector, "Raised before", reset, URL mirroring.
- [Detail panel](./detail.md): open a row by click or Enter; facts, people, SEC link; close by Escape or button.
- [People tab](./people.md): everyone named on the filings, LinkedIn links, opening a person's company.
- [Map & trends](./map.md): funding map, job markets vs states, size by companies vs dollars, trends table, drill down.
- [Save a company](./save.md): save from a row, persistence in localStorage, Saved tab, unsave from the panel.

Not yet mapped: New VC & PE funds tab, Every filing tab, Download CSV, sort buttons, "New since last visit" tags, Load more, phone layout.
