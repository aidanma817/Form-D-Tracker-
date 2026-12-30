# Detail panel

Clicking a company row (or pressing Enter on it) slides in a side panel with the latest filing amount, an SEC link, a website search, a Save button, key facts, stage estimate, open roles, H-1B history, everyone named on the Form D, and earlier filings.

## Sub-features

- `detail-open-click` clicking a row opens the panel for that company.
- `detail-open-key` Enter on a focused row opens it.
- `detail-content` title matches the row; SEC link points to sec.gov; facts and people are listed.
- `detail-close` Escape, the X button, or clicking the backdrop closes it.

## How to get to it (user POV)

- Click any row in Companies, New VC & PE funds, Every filing, Saved, or People (People opens the person's company).
- Tab to a row and press Enter.
- The Save, SEC Form D and Find website buttons inside a row do not open the panel.

## Driving it with Playwright (drive.py)

Preconditions: baseline; Companies view.

- **Open by click.** Click `#tbody tr[data-i="0"] td:first-child .font-title`. Wait for `#drawer:not(.hidden)`. Expect `#drawer-title` equal to the row's name, `#drawer-sec` href containing `sec.gov`, at least one `#drawer-people li`, and `#drawer-facts dt` labels (Total raised since 2019, Stage, Investors so far, First sale). Screenshot `open`.
- **Close by Escape.** Press Escape. Expect `#drawer` hidden.
- **Open by keyboard.** Focus `#tbody tr[data-i="1"]`, press Enter. Expect `#drawer-title` equal to row 1's name.
- **Close by button.** Click `#drawer-close`. Expect `#drawer` hidden. Screenshot `closed`.

## Gotchas

- The panel is hidden with the CSS class `hidden`, not the `hidden` attribute; wait on `#drawer:not(.hidden)`.
- Clicking a row's link buttons (`[data-stop]`) intentionally does nothing to the panel.
- Opening a saved company that filed again clears its "New filing" tag; the save journey relies on a fresh profile so this never fires.
- "Open roles" and "Visa sponsorship history" are empty for funds; pick a company row for content checks.
