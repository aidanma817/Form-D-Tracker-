# Save a company

Save on a row or in the detail panel adds a company or fund to the Saved tab, kept in this browser's localStorage (`fdt-saved`), with no account. Saved items survive reloads and show at their latest filing whatever the filters say.

## Sub-features

- `save-row` the row's Save button toggles to Saved and the Saved tab count goes up.
- `save-store` the company is written to `localStorage['fdt-saved']` keyed by SEC CIK.
- `save-persist` the save survives a page reload.
- `save-tab` the Saved tab lists it (`?view=saved`).
- `save-panel` the panel's Save button reflects and toggles the same state.

## How to get to it (user POV)

- Click `Save` in a row's Links column (Companies, Funds, Every filing, Saved).
- Click `Save` in the detail panel next to View SEC Form D.
- See saved items in the `Saved` tab (bookmark icon).

## Driving it with Playwright (drive.py)

Preconditions: baseline; fresh profile, so `#count-saved` reads 0.

- **Save from a row.** Expect row 0's `[data-save]` `aria-pressed=false` and `#count-saved` "0". Click it. Wait for `#count-saved` "1". Expect `aria-pressed=true` and `localStorage['fdt-saved']` holding an entry whose `name` is the row's company. Screenshot `saved-row`.
- **Reload.** `page.reload()` and wait for load. Expect `#count-saved` "1".
- **Saved tab.** Click `#tab-saved`. Expect exactly one row, the same company, URL `view=saved`. Screenshot `saved-tab`.
- **Unsave from the panel.** Click the row to open the panel. Expect `#drawer-save` `aria-pressed=true` with text "Saved". Click it. Wait for `#count-saved` "0"; expect `aria-pressed=false`. Screenshot `unsaved-in-panel`.
- **Empty again.** Press Escape. Expect `#empty-state` visible ("Nothing saved yet"), zero rows, and `localStorage['fdt-saved']` equal to `{}`. Screenshot `saved-empty`.

## Gotchas

- Never run this journey in the user's normal Chrome profile: it would add to and remove from their real saved list. `drive.py` uses a fresh context every time.
- The row Save button stops propagation (`data-stop`); clicking it must not open the panel.
- Filters do not apply to the Saved tab; the search does.
- The "New filing" tag appears only when a saved company files again after the save date, which needs two data refreshes; not covered here.
