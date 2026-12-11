# Form D Tracker

Search companies and funds that just raised private money, from SEC Form D filings. Built for job hunters: a fresh raise often means hiring.

## What it shows
- **Companies that raised**: corporations that sold $1M+ in a private round, one row per company, with likely noise hidden.
- **New VC & PE funds**: newly formed funds, sized by their target, one row per fund (parallel and offshore vehicles merged), ranked by fund number. For people looking for jobs at investment firms.
- **Every filing**: everything, with a note on why a filing is probably noise.

Companies that filed a Form D before get a "Raised before" tag (filter and sort on it) and an expandable list of their earlier raises back to 2019.

Click a row for everyone named on the Form D (with a LinkedIn people-search link for each; Form D has no contact details), total raised since 2019, number of investors and first-sale date. The **People** tab lists everyone named on the matching filings.

Each company also gets an **estimated stage** and its **H-1B history** (both explained below), with filters for each, plus a **Startups only** filter that hides public companies and likely corporate deals.

The **Map & trends** tab totals the last 12 months by month, day, industry or location, and links to the largest startup rounds of the year (public companies and corporate deals left out). Every view has its own URL (for example `?from=2026-11-01&to=2026-11-30` or `?view=map&by=state`), so it can be bookmarked or shared.

The top of **Map & trends** is a **funding map**: where startups raising $1M+ are, by job market (suburbs grouped with their hub, so Palo Alto counts as the SF Bay Area) or by state. The page's search, location and sector filters apply to it; pick a time window, size by number of companies or dollars, and click a place to open its list. Public companies, corporate deals, likely noise and registered-agent addresses (Sheridan, WY and Delaware) are left off.

Each row links to the SEC filing, names the executive listed on it, and links to the company website (top web result).

## What's real and what's estimated
| Shown on the site | Where it comes from | Real or derived |
|---|---|---|
| Amount sold, investors, people, first sale | The company's Form D | Real (self-reported to the SEC) |
| Prior raises, total raised since 2019 | Earlier Form Ds from the same SEC CIK | Real, but only back to 2019 and only what was filed on Form D |
| **Stage (est.)**: Seed / Early / Growth / Late | Total raised since 2019 (this raise included): under $5M, $5M–$40M, $40M–$250M, $250M+ | **Estimate.** Form D never says Series A, B or C. A company that raised before 2019 or raised debt looks later than it is. |
| **H-1B: N** | US Dept of Labor H-1B disclosure data (see below) | Real records, **matched by name**, so some are missed |
| **Hiring: N roles** | The company's public Greenhouse, Lever or Ashby job board (see below) | Real job posts, but the board is **guessed from the company name**, so some are missed |
| Public company | SEC list of companies with a stock ticker | Real |
| Likely corporate deal | $100M+, no earlier Form D since 2019, 250+ investors (carve-outs, recaps, employee equity plans) | Rule of thumb |

### H-1B sponsorship: method and limits
- **Data**: the Labor Department's [OFLC disclosure data](https://www.dol.gov/agencies/eta/foreign-labor/performance), every Labor Condition Application (LCA). An employer needs a certified LCA before it can file an H-1B petition. We count certified H-1B LCAs from the last three federal fiscal years (FY2024–FY2026 right now; a fiscal year starts Oct 1).
- **What the number means**: how many H-1B LCAs the company had certified. It shows the company sponsors, not how many visas were granted: one LCA can cover several workers, and some never turn into a petition.
- **Matching**: Form D and the DOL data share no ID, so we match on the company name after removing punctuation and legal suffixes (Inc, LLC, Corp...), and the DOL employer must be in the same state as the Form D address. One exception: when the Form D gives a Delaware address (often a registered agent), a name found in exactly one state in the DOL data counts. Names shorter than 4 letters are skipped. This is strict on purpose, to avoid showing another company's visas.
- **Tiers**: 10+ filings in three years is a regular sponsor, 3 to 9 is several people, and 1 or 2 gets a lighter outlined tag, because that is often one person, such as a founder.
- **Job titles and salaries**: the detail panel lists the company's most common H-1B job titles with the average offered salary (the wage on the LCA, per year). `pipeline/fetch_h1b.py` keeps the top 3 titles per employer in `data/h1b/titles.csv`.
- **"No H-1B record found" is not "doesn't sponsor"**: new companies often have no history yet, and a company that files under a different legal name (X.AI Holdings Corp vs X.AI Corp) won't match.
- **Size**: the DOL files are 50–150 MB each, so `pipeline/fetch_h1b.py` keeps only per-employer counts (`data/h1b/employers.csv`, ~10 MB) and the list of quarters it has (`data/h1b/quarters.txt`). The daily refresh downloads nothing until the DOL posts a new quarter. The site loads a small extra file, `docs/data/companies.csv` (~50 KB), so the main data file doesn't grow.
- Funds are not matched (fund vehicles don't employ people; their management companies have different names).

### Hiring now: method and limits
- **Data**: Greenhouse, Lever and Ashby all publish each company's job board through a free, public API. Most venture-backed startups use one of the three.
- **Matching**: Form D has no website, so `pipeline/fetch_jobs.py` guesses the board's name from the company name (`Stoke Space Technologies, Inc.` -> `stokespacetechnologies`, `stoke-space-technologies`, then `stokespace`). A board only counts if Greenhouse lists the same company name, or one of its jobs is in the company's city or state, or the guess used the company's full name and that name has two or more words. When the board name is an everyday word (`verve`, `relay`, `koch`), it also needs a job in the company's city or state, and a guess that dropped a word like Health or Robotics and left an everyday word (`Latitude Health` -> `latitude`, which is Latitude AI) doesn't count. This drops lookalikes such as the `persona` board, which belongs to a different company than Persona AI in Houston.
- **Coverage**: strict on purpose, so most companies show no badge. On the first run it matched about 1 in 4 startups that raised $20M+ in the last 90 days, 1 in 10 at $5M–$20M, and few smaller ones (many seed companies haven't set up a job board).
- **"Entry-level or intern"** counts titles with words like intern, new grad, junior, early career, apprentice or university.
- **"No job board found" is not "not hiring"**: the company may use another job site (Workday, Rippling, its own page), post only on LinkedIn, or not have posted yet.
- **Refresh**: results are cached in `data/jobs/boards.csv`. Each morning the refresh re-reads every board it found, and re-tries companies with no board weekly while their raise is under 4 months old (then monthly). The site loads `docs/data/jobs.csv`.

### Saved and "new since your last visit"
- **Save** on any row (or in its detail panel) adds it to the **Saved** tab, which shows each saved company or fund at its latest Form D, whatever the filters say. A saved company that files again gets a **New filing** tag until you open it.
- Rows filed since your last visit get a **New** tag, with a "Show only new" button. "Last visit" means the last time the page loaded different data, so reloading on the same day keeps the tags.
- Both are kept in your browser's localStorage. There's no account, nothing is sent anywhere, and they don't follow you to another browser or device.

### Sectors
- Sectors start from the industry box on Form D, then company names fill gaps (a name with "Space" or "Defense" goes to Aerospace & defense, for example).
- **Energy is split in two**: "Oil, gas & mining" (oil and gas or coal filings, and names with oil, gas, mining, minerals, metals, gold, copper, uranium, lithium or resources) and "Energy & climate" (everything else: solar, storage, nuclear, grid, climate tech).
- **Hand-checked fixes**: `data/sector_overrides.csv` moves well-known companies the rules get wrong, such as Saronic, Shield AI and Castelion (filed as "Other Technology") to Aerospace & defense. Add a row when you spot a misfile.

## How it works
1. `pipeline/fetch_quarterly.py` downloads the SEC's quarterly [Form D data sets](https://www.sec.gov/data-research/sec-markets-data/form-d-data-sets).
2. `pipeline/fetch_history.py` keeps a slim list of every new Form D since 2019 (`data/history/`), used for "Raised before". It only downloads quarters it doesn't have yet.
3. `pipeline/fetch_daily.py` fills the gap since the last quarterly release from EDGAR's daily index, downloading each new Form D's XML (cached in `data/daily/`).
4. `pipeline/build.sql` (run by `build.py` with DuckDB) joins everything, keeps the last 12 months, flags noise and writes `docs/data/filings.csv`.
5. `pipeline/fetch_h1b.py` adds any new Labor Department H-1B quarter to `data/h1b/` (a few times a year).
6. `pipeline/enrich.py` writes `docs/data/companies.csv`: stock tickers (from the SEC) and H-1B history per company.
7. `pipeline/geo.py` writes `docs/data/places.csv`: each US city's job market and map position, from a committed list of US cities (`data/geo/us_cities.csv`). No API calls.
8. `pipeline/fetch_jobs.py` writes `docs/data/jobs.csv`: open roles from each company's Greenhouse, Lever or Ashby job board, when it can match one.
9. `docs/` is a static site (GitHub Pages) that reads those files.
10. `.github/workflows/refresh.yml` runs all of this every morning.

## Run it yourself
```
pip install -r requirements.txt
export SEC_USER_AGENT="your-name your-email@example.com"   # the SEC requires contact info
python pipeline/fetch_quarterly.py
python pipeline/fetch_history.py    # first run downloads ~30 quarters, takes a while
python pipeline/fetch_daily.py
python pipeline/fetch_h1b.py       # first run downloads 12 quarters (~1 GB, a few minutes)
python pipeline/build.py
python pipeline/geo.py
python pipeline/enrich.py
python pipeline/fetch_jobs.py     # looks up at most 3,000 new companies per run (about 10 minutes)
python -m http.server -d docs 8000
```

## Changing the site's look
The site is plain HTML and JavaScript in `docs/`, styled with Tailwind. `docs/site.css` is prebuilt and committed, so nothing needs to run in the browser or in the daily refresh. If you change classes in `docs/index.html` or `docs/app.js`, rebuild it:
```
npm install
npm run build:css
```

## Noise rules
SPV / feeder / parallel fund vehicles, "series" vehicles, companies with 10+ filings in a year (e.g. bank structured-note issuers), banking / insurance / investing vehicles, real estate LLCs and LPs, companies reporting $0 sold, and (in the browser, `docs/app.js`) $100M+ filings that name only one person or list the same person as CEO and CFO. Rules use names and SEC codes, so expect some mistakes both ways. See `pipeline/build.sql`.

## Sectors
Form D's industry box is coarse and about 1 in 5 companies tick "Other". `pipeline/build.sql` uses company names to help: space and defense names ("Stoke Space", "Chariot Defense") get an **Aerospace & defense** sector, and "Other" companies with an obvious health, tech or energy/mining name move to that sector. That moves roughly 1 in 7 "Other" companies; the rest stay "Other" because the name says nothing. Buyout and holding vehicles ("Acme Acquisitions", "Labels Buyer LLC", "XYZ TopCo") are flagged as noise.

## Data
U.S. Securities and Exchange Commission, EDGAR. City coordinates: [GeoNames](https://www.geonames.org) (CC BY 4.0), via the cities.json package. State shapes: [us-atlas](https://github.com/topojson/us-atlas) (US Census Bureau). Form D amounts are self-reported; "amount sold" is money raised so far, not the round size.
