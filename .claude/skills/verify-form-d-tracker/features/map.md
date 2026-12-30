# Map & trends

The Map & trends tab shows a US funding map (bubbles per job market, or shaded states), a top-10 list beside it, and a trends table for the last 12 months grouped by month, day, industry or location. Clicking a place or row opens the matching company list.

## Sub-features

- `map-draw` the map draws job-market bubbles and a "Top job markets" list.
- `map-view` Job markets / States toggle (`?mapview=state`).
- `map-size` Companies / Dollars toggle (`?mapby=raised`).
- `trends-group` Month / Day / Industry / Location buttons regroup the trends table.
- `map-drill` clicking a top place opens the Companies list filtered to it.

## How to get to it (user POV)

- Click the `Map & trends` tab.
- Click `See the map` in the teaser bar above the Companies list.
- Open `?view=map`, `?view=trends` or `?view=browse`.

## Driving it with Playwright (drive.py)

Preconditions: baseline; d3 CDN reachable (doctor checks).

- **Open.** Click `#tab-browse`. Wait for `#bwrap:not(.hidden)` and `#map-svg circle.bubble`. Expect URL `view=browse`, bubbles, `#map-top li` items, and `#btbody` rows with `#bth-group` "Month". Scroll `#mapcard` into view. Screenshot `metro`.
- **States, dollars, location.** Click `[data-mapview=state]`: expect `#map-top-title` "Top states", `aria-pressed=true`, URL `mapview=state`. Click `[data-mapby=raised]`: URL `mapby=raised`. Click `[data-by=state]`: `#bth-group` "Location". Screenshot `states-dollars-location`.
- **Drill down.** Click the first `#map-top li a[data-link]`. Wait for `#tbody tr[data-i]`. Expect URL with `state=<XX>` and no `view` (Companies), and every row's location ending in ", XX". Screenshot `drilldown`.

## Gotchas

- d3 comes from `cdn.jsdelivr.net`. Offline, the whole page fails to load data, not only the map.
- The map leaves out public companies, corporate deals, noise and registered-agent addresses (Sheridan WY, Delaware), so its totals differ from the Companies tab.
- Trends always cover 12 months whatever "Date filed" says; the map follows the Date filed filter.
- Map bubbles are SVG; hovering shows a tooltip only for a mouse pointer. Use the `#map-top` list for clicks, it is stable.
