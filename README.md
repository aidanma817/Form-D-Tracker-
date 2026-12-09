# Form D Tracker

Search companies and funds that just raised private money, from SEC Form D filings. Built for job hunters: a fresh raise often means hiring.

## What it shows
- **Companies that raised**: corporations that sold $1M+ in a private round, one row per company, with likely noise hidden.
- **New VC & PE funds**: newly formed funds, sized by their target, one row per fund (parallel and offshore vehicles merged), ranked by fund number. For people looking for jobs at investment firms.
- **Every filing**: everything, with a note on why a filing is probably noise.

Companies that filed a Form D before get a "Raised before" tag (filter and sort on it) and an expandable list of their earlier raises back to 2019.

Click a row for everyone named on the Form D (with a LinkedIn people-search link for each; Form D has no contact details), total raised since 2019, number of investors and first-sale date. The **People** tab lists everyone named on the matching filings.

The **Browse** tab totals the last 12 months by month, day, industry or location, and links to the largest rounds of the year. Every view has its own URL (for example `?from=2026-11-01&to=2026-11-30` or `?view=browse&by=state`), so it can be bookmarked or shared.

Each row links to the SEC filing, names the executive listed on it, and links to the company website (top web result).

## How it works
1. `pipeline/fetch_quarterly.py` downloads the SEC's quarterly [Form D data sets](https://www.sec.gov/data-research/sec-markets-data/form-d-data-sets).
2. `pipeline/fetch_history.py` keeps a slim list of every new Form D since 2019 (`data/history/`), used for "Raised before". It only downloads quarters it doesn't have yet.
3. `pipeline/fetch_daily.py` fills the gap since the last quarterly release from EDGAR's daily index, downloading each new Form D's XML (cached in `data/daily/`).
4. `pipeline/build.sql` (run by `build.py` with DuckDB) joins everything, keeps the last 12 months, flags noise and writes `docs/data/filings.csv`.
5. `docs/` is a static site (GitHub Pages) that reads that file.
6. `.github/workflows/refresh.yml` runs steps 1 to 4 every morning.

## Run it yourself
```
pip install -r requirements.txt
export SEC_USER_AGENT="your-name your-email@example.com"   # the SEC requires contact info
python pipeline/fetch_quarterly.py
python pipeline/fetch_history.py    # first run downloads ~30 quarters, takes a while
python pipeline/fetch_daily.py
python pipeline/build.py
python -m http.server -d docs 8000
```

## Changing the site's look
The site is plain HTML and JavaScript in `docs/`, styled with Tailwind. `docs/site.css` is prebuilt and committed, so nothing needs to run in the browser or in the daily refresh. If you change classes in `docs/index.html` or `docs/app.js`, rebuild it:
```
npm install
npm run build:css
```

## Noise rules
SPV / feeder / parallel fund vehicles, "series" vehicles, companies with 10+ filings in a year (e.g. bank structured-note issuers), banking / insurance / investing vehicles, real estate LLCs and LPs, and companies reporting $0 sold. Rules use names and SEC codes, so expect some mistakes both ways. See `pipeline/build.sql`.

## Data
U.S. Securities and Exchange Commission, EDGAR. Form D amounts are self-reported; "amount sold" is money raised so far, not the round size.
