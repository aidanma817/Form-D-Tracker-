"""Step 1b: build a small history of who has filed a Form D before.

Downloads older quarterly data sets (default: back to 2019) but keeps only
the quarter, CIK, date, accession number and amount sold of each new filing in data/history/filings.csv.
That file is small enough to commit, so this only needs to run once; later
runs add any quarters that are missing.
"""
import csv
import datetime as dt
import io
import os
import re
import zipfile

from sec import get

LIST_PAGE = "https://www.sec.gov/data-research/sec-markets-data/form-d-data-sets"
OUT = "data/history/filings.csv"
FROM_YEAR = int(os.environ.get("HISTORY_FROM", "2019"))


def main():
    done, rows = set(), []
    if os.path.exists(OUT):
        with open(OUT, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                rows.append(r)
                done.add(r["quarter"])
    page = get(LIST_PAGE).decode("utf-8", "replace")
    links = {}
    for href, q in re.findall(r'href="(/files/[^"]*/(\d{4}q\d)_d[^"/]*\.zip)"', page):
        links.setdefault(q, href)
    for q in sorted(links):
        if int(q[:4]) < FROM_YEAR or q in done:
            continue
        print(f"{q}: downloading")
        with zipfile.ZipFile(io.BytesIO(get("https://www.sec.gov" + links[q]))) as z:
            sub = next(n for n in z.namelist() if n.upper().endswith("FORMDSUBMISSION.TSV"))
            iss = next(n for n in z.namelist() if n.upper().endswith("ISSUERS.TSV"))
            off = next(n for n in z.namelist() if n.upper().endswith("OFFERING.TSV"))
            new = {}
            for r in csv.DictReader(io.TextIOWrapper(z.open(sub), encoding="utf-8", errors="replace"), delimiter="\t", quoting=csv.QUOTE_NONE):
                if r["SUBMISSIONTYPE"] == "D" and r.get("TESTORLIVE", "LIVE") == "LIVE":
                    d = r["FILING_DATE"]  # older files use 2019-01-31, newer 31-JAN-2021
                    try:
                        d = dt.date.fromisoformat(d[:10])
                    except ValueError:
                        d = dt.datetime.strptime(d, "%d-%b-%Y").date()
                    new[r["ACCESSIONNUMBER"]] = d.isoformat()
            sold = {}
            for r in csv.DictReader(io.TextIOWrapper(z.open(off), encoding="utf-8", errors="replace"), delimiter="\t", quoting=csv.QUOTE_NONE):
                if r["ACCESSIONNUMBER"] in new:
                    try:
                        sold[r["ACCESSIONNUMBER"]] = str(int(float(r["TOTALAMOUNTSOLD"])))
                    except (ValueError, TypeError):
                        sold[r["ACCESSIONNUMBER"]] = ""
            for r in csv.DictReader(io.TextIOWrapper(z.open(iss), encoding="utf-8", errors="replace"), delimiter="\t", quoting=csv.QUOTE_NONE):
                if r["ACCESSIONNUMBER"] in new and r["IS_PRIMARYISSUER_FLAG"] == "YES":
                    rows.append({"quarter": q, "cik": r["CIK"].strip().lstrip("0"),
                                 "filed": new[r["ACCESSIONNUMBER"]], "accession": r["ACCESSIONNUMBER"],
                                 "amount_sold": sold.get(r["ACCESSIONNUMBER"], "")})
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["quarter", "cik", "filed", "accession", "amount_sold"])
        w.writeheader()
        w.writerows(rows)
    print(f"{len(rows)} past filings in {OUT}")


if __name__ == "__main__":
    main()
