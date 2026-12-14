"""Step 5: extra facts per company that Form D doesn't have, in docs/data/companies.csv.

Run after build.py. Adds, per company (CIK):
  - ticker: the company is listed on a stock exchange (SEC's company_tickers_exchange.json),
    so it is a public company, not a startup
  - h1b_*: certified H-1B labor applications (LCAs) the company filed with the Labor
    Department in the last three fiscal years (from data/h1b/employers.csv, see fetch_h1b.py)
  - h1b_level1 / h1b_level2: how many of those LCAs were at prevailing-wage Level I (the Labor
    Department's entry level; the site's "Sponsored junior hires") and Level II (some experience)
  - h1b_titles: its most common H-1B job titles, with how many LCAs and the average offered
    wage per year, "Title~count~wage;..." (from data/h1b/titles.csv)

The H-1B match is deliberately conservative: the company name must be identical after
removing punctuation and legal suffixes (Inc, LLC, Corp...), and the DOL employer must be
in the same state as the Form D address. The one exception is a Form D that gives a
Delaware address (often a registered agent, not the real office): then a name that appears
in exactly one state in the DOL data counts as a match. A company with no match may still
sponsor visas: it may be too new, or file under another legal name.
"""
import csv
import json
import os
import re
import sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(__file__))
from h1b_names import normalize  # noqa: E402
from sec import get  # noqa: E402

FILINGS = "docs/data/filings.csv"
OUT = "docs/data/companies.csv"
META = "docs/data/meta.json"
H1B = "data/h1b/employers.csv"
H1B_DONE = "data/h1b/quarters.txt"
H1B_TITLES = "data/h1b/titles.csv"
TICKERS = "https://www.sec.gov/files/company_tickers_exchange.json"
MIN_NAME = 4  # very short normalized names ("AB", "XYZ") match too many unrelated employers


def load_tickers(previous):
    try:
        data = json.loads(get(TICKERS, retries=2))
        out = {}
        for cik, name, ticker, exchange in data["data"]:
            out.setdefault(str(cik), f"{exchange or 'OTC'}: {ticker}")
        print(f"Tickers: {len(out):,} listed companies")
        return out
    except Exception as e:  # keep yesterday's list rather than fail the refresh
        print(f"Tickers: download failed ({e}); keeping the previous list")
        return previous


def main():
    previous = {}
    if os.path.exists(OUT):
        with open(OUT, encoding="utf-8") as f:
            previous = {r["cik"]: r["ticker"] for r in csv.DictReader(f) if r["ticker"]}
    tickers = load_tickers(previous)

    # H-1B counts per (name, state), by fiscal year, plus the states each name appears in
    h1b, h1b_name, states = defaultdict(dict), {}, defaultdict(set)
    junior = defaultdict(lambda: [0, 0])   # (name, state) -> [Level I, Level II] wage-level LCAs
    if os.path.exists(H1B):
        with open(H1B, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                key = (r["norm"], r["state"])
                h1b[key][r["fy"]] = h1b[key].get(r["fy"], 0) + int(r["lcas"])
                h1b_name[key] = r["name"]
                junior[key][0] += int(r.get("level1") or 0)
                junior[key][1] += int(r.get("level2") or 0)
                states[r["norm"]].add(r["state"])

    # Top job titles per (name, state)
    titles = defaultdict(list)
    if os.path.exists(H1B_TITLES):
        with open(H1B_TITLES, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                n, wn = int(r["lcas"]), int(r["wage_n"] or 0)
                wage = round(float(r["wage_sum"]) / wn, -3) if wn else ""
                # "Senior Investment Analyst (00067623)": drop requisition numbers
                title = re.sub(r"\s*\([^)]*\d{4,}[^)]*\)|\s+#?\d{4,}\b", "", r["title"]).replace("~", " ").replace(";", ",").strip()
                titles[(r["norm"], r["state"])].append((n, title, int(wage) if wage != "" else ""))

    # Every name a company has filed under (a CIK can change names), with its state
    names = defaultdict(set)
    with open(FILINGS, encoding="utf-8") as f:
        for r in csv.DictReader(f):
            if r["kind"] == "Company":
                names[r["cik"]].add((r["company"], r["state"]))

    rows, matched = [], 0
    for cik, variants in names.items():
        best = None
        for company, state in sorted(variants):
            norm = normalize(company)
            if len(norm) < MIN_NAME:
                continue
            if (norm, state) in h1b:
                best = ((norm, state), "name and state")
                break
            if state == "DE" and len(states.get(norm, ())) == 1:
                best = ((norm, next(iter(states[norm]))), "name only (Form D gives a Delaware address)")
        row = {"cik": cik, "ticker": tickers.get(cik, ""), "h1b_lcas": "", "h1b_by_year": "", "h1b_employer": "", "h1b_match": "", "h1b_titles": "",
               "h1b_level1": "", "h1b_level2": ""}
        if best:
            key, how = best
            years = h1b[key]
            row.update(h1b_lcas=sum(years.values()),
                       h1b_by_year=";".join(f"{fy}:{n}" for fy, n in sorted(years.items())),
                       h1b_employer=f"{h1b_name[key]} ({key[1]})", h1b_match=how,
                       h1b_level1=junior[key][0], h1b_level2=junior[key][1],
                       h1b_titles=";".join(f"{t}~{n}~{w}" for n, t, w in sorted(titles.get(key, []), key=lambda x: (-x[0], x[1]))))
            matched += 1
        if row["ticker"] or row["h1b_lcas"]:
            rows.append(row)

    with open(OUT, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()) if rows else ["cik"])
        w.writeheader()
        w.writerows(rows)

    # Tell the site which DOL quarters the H-1B counts cover
    with open(META, encoding="utf-8") as f:
        meta = json.load(f)
    quarters = sorted(open(H1B_DONE).read().split()) if os.path.exists(H1B_DONE) else []
    if quarters:
        meta["h1b_from"], meta["h1b_through"] = quarters[0].replace("_", " "), quarters[-1].replace("_", " ")
    with open(META, "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)
    print(f"Wrote {OUT}: {len(rows):,} companies, {matched:,} with H-1B records, "
          f"{sum(1 for r in rows if r['ticker']):,} public")


if __name__ == "__main__":
    main()
