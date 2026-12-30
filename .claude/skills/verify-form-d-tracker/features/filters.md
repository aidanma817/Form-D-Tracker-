# Filters

The filter card narrows the list by location, sector, date, amount and a row of checkboxes (Raised before, Hiring now, H-1B, Startups only, Stage, Include likely noise). Every active filter shows up in the URL and turns on a Reset filters button.

## Sub-features

- `filter-location` Location dropdown keeps only rows in that state or country.
- `filter-sector` Sector dropdown keeps one sector.
- `filter-again` "Raised before" checkbox keeps companies with an earlier Form D.
- `filter-url` each filter is mirrored in the URL (`state=TX`, `sector=...`, `again=1`).
- `filter-reset` Reset filters returns to defaults (last 30 days, $1M+, Startups only) and clears the controls.

## How to get to it (user POV)

- Desktop: the card under the summary numbers. Dropdowns `Location`, `Sector`, `Date filed`, `Amount raised`; checkboxes below.
- Phone (under 768 px wide): tap the `Filters` button next to search; a bottom sheet opens with the same controls plus `Reset` and `Show N results`.
- Open a link such as `?state=TX&again=1`.

## Driving it with Playwright (drive.py)

Preconditions: baseline; note `#results-summary` as the default summary.

- **Location.** `select_option("#f-state", "TX")`. Wait for the summary to change. Expect URL `state=TX` and every `#tbody tr[data-i] td:nth-child(2) span:first-child` ending in ", TX". Screenshot `state-tx`.
- **Sector.** Select the first real option of `#f-sector` (currently "Technology"). Expect URL `sector=<value>`. Screenshot `sector`. Then select "" (All sectors) again.
- **Raised before.** `check("#f-again")`. Expect URL `again=1` and the summary count not above the Texas-only count. Screenshot `raised-before`.
- **Reset.** Expect `#reset-btn` visible; click it. Expect the default summary back, an empty URL query, `#f-state` empty and `#f-again` unchecked. Screenshot `reset`.

## Gotchas

- At 1440 px the `Filters` button and sheet are hidden by CSS; the phone path needs a viewport under 768 px and is not yet driven.
- Sector, hiring, H-1B, stage and "raised before" do not apply to the New VC & PE funds tab; its count gets a `*`.
- A sector can match the same rows as no sector, so the summary may not change; assert the URL instead of waiting for a change.
- The Location list is ordered by filing count and built after the data loads; select by value (`TX`), not by position.
