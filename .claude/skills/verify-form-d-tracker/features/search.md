# Search

The search box filters the current tab to filings whose company, city, industry, contact or investor text contains every typed word, updates the counts on every tab, and records the query in the URL.

## Sub-features

- `search-match` typing a company name narrows the list to that company.
- `search-url` the query appears as `?q=` and disappears when cleared.
- `search-empty` a query with no match shows the empty state with a Clear search button.
- `search-clear` Clear search empties the box and restores the default list.

## How to get to it (user POV)

- Type in the box labeled "Search company, city, industry or contact" at the top of the filters card (results update as you type).
- Press Enter in the box (same result, no debounce).
- Open a link with `?q=<words>`.

## Driving it with Playwright (drive.py)

Preconditions: baseline; default Companies view.

- **Pick a target.** Read the first row's name: `#tbody tr[data-i="0"] td:first-child .font-title`. Note the row count and `#results-summary` ("280 in the last 30 days").
- **Search it.** `page.fill("#f-q", name)`. Wait until `#results-summary` changes. Expect URL `?q=<name>`, first row name equals the target, row count not larger than before. Screenshot `match`.
- **No match.** `page.fill("#f-q", "zzqx no such company")`. Wait for `#empty-state:not(.hidden)`. Expect `#empty-title` "Nothing matches “zzqx no such company”" and a visible `#empty-clear-btn`. Screenshot `empty`.
- **Clear.** Click `#empty-clear-btn`. Expect `#f-q` empty, the original row count and summary, and no `q` in the URL. Screenshot `cleared`.

## Gotchas

- The input is debounced 250 ms; never read results right after `fill`.
- Words of 2 letters or fewer must match a whole word ("ai" does not find "Aikido"); use the full company name as the query.
- Search applies to every tab including Saved and People, and it persists when switching tabs. Clear it before testing another tab.
- Only 100 rows are drawn at first, so the "rows" count caps at 100; compare `#results-summary` for totals.
