# People tab

The People tab lists everyone named on the matching Form Ds (executives, directors, general partners), one row per name, with their company, location, filing date and a LinkedIn people-search link. Clicking a person opens their company's detail panel.

## Sub-features

- `people-list` the tab shows people and a count on the tab.
- `people-url` the view is `?view=people` and the tab has `aria-selected="true"`.
- `people-linkedin` each row has a LinkedIn search link.
- `people-search` the search box finds a person by name.
- `people-open` clicking a person opens their company's panel, which lists them.

## How to get to it (user POV)

- Click the `People` tab.
- Open `?view=people`.

## Driving it with Playwright (drive.py)

Preconditions: baseline.

- **Open the tab.** Click `#tab-people`. Wait for `#ptbody tr[data-i]`. Expect rows, URL `view=people`, `#tab-people[aria-selected=true]`, and row 0 has `a[href*='linkedin.com']`. Screenshot `list`.
- **Search a person.** Read row 0's name (`td:first-child .font-title`) and company (`td:nth-child(2) span:first-child`). Fill `#f-q` with the name. Wait for URL `q=<name>`. Expect the name among the rows. Screenshot `search`.
- **Open their company.** Click the row with that name. Wait for `#drawer:not(.hidden)`. Expect `#drawer-title` equal to the company and `#drawer-people` containing the person. Screenshot `drawer`.

## Gotchas

- Sector, hiring, H-1B, stage and "raised before" filters drop all fund people (those filters only exist for companies).
- Two people with the same name are shown as one row, with "also on" other filings.
- The LinkedIn link is a search, not a profile; never follow it in a run (external site, may need login).
- Searching a person's name can also match their company rows in other tabs; the search persists across tabs.
