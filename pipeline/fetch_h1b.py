"""Step 1d: H-1B sponsorship history from the US Department of Labor.

Form D says nothing about visas. The Labor Department's Office of Foreign Labor
Certification (OFLC) publishes every Labor Condition Application (LCA), the form an
employer must get certified before filing an H-1B petition. We count, per employer,
the certified H-1B LCAs of the last three fiscal years.

Each quarterly file is a 50-150 MB spreadsheet, so we never keep it: we download it,
add its counts to data/h1b/employers.csv (a few MB, committed) and note the quarter in
data/h1b/quarters.txt. Later runs only download quarters that are not listed there,
so the daily refresh does nothing until the DOL posts a new quarter (four times a year).

Needs: pip install python-calamine (fast .xlsx reader)
"""
import csv
import datetime as dt
import os
import re
import sys
import tempfile
import time
import urllib.request
from collections import Counter, defaultdict

from h1b_names import normalize

PAGE = "https://www.dol.gov/agencies/eta/foreign-labor/performance"
OUT_DIR = "data/h1b"
OUT = os.path.join(OUT_DIR, "employers.csv")
DONE = os.path.join(OUT_DIR, "quarters.txt")
YEARS = int(os.environ.get("H1B_YEARS", "3"))
# The DOL site rejects bare browser-like user agents; say who we are instead
UA = os.environ.get("H1B_USER_AGENT", "form-d-tracker (open-source project; github.com/aidanma817/Form-D-Tracker-)")


def get(url, path=None):
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=300) as r:
                if path is None:
                    return r.read()
                with open(path, "wb") as f:
                    while chunk := r.read(1 << 20):
                        f.write(chunk)
                return path
        except Exception as e:  # network hiccups: wait and retry
            if attempt == 3:
                raise
            print(f"  retry {url}: {e}")
            time.sleep(5 * (attempt + 1))


def summarize(xlsx):
    """Certified H-1B LCAs in one quarterly file, per (normalized name, state)."""
    from python_calamine import CalamineWorkbook
    rows = CalamineWorkbook.from_path(xlsx).get_sheet_by_index(0).iter_rows()
    head = next(rows)
    col = {name: i for i, name in enumerate(head)}
    counts, names = Counter(), defaultdict(Counter)
    for r in rows:
        if r[col["VISA_CLASS"]] != "H-1B" or not str(r[col["CASE_STATUS"]]).startswith("Certified"):
            continue
        name = str(r[col["EMPLOYER_NAME"]] or "").strip()
        key = (normalize(name), str(r[col["EMPLOYER_STATE"]] or "").strip().upper())
        if not key[0]:
            continue
        counts[key] += 1
        names[key][name] += 1
    return counts, names


def main():
    page = get(PAGE).decode("utf-8", "replace")
    links = {}
    for href, fy, q in re.findall(r'href="([^"]*LCA_Disclosure_Data_FY(\d{4})_Q(\d)\.xlsx)"', page):
        links[f"FY{fy}_Q{q}"] = href if href.startswith("http") else "https://www.dol.gov" + href
    if not links:
        sys.exit("No LCA files found on the DOL page")
    newest_fy = max(int(k[2:6]) for k in links)
    first_fy = newest_fy - YEARS + 1
    wanted = sorted(k for k in links if int(k[2:6]) >= first_fy)

    done = set(open(DONE).read().split()) if os.path.exists(DONE) else set()
    # Rows: norm, state, fy, lcas, name. Drop fiscal years that left the window.
    table, names = Counter(), {}
    if os.path.exists(OUT):
        with open(OUT, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                if int(r["fy"]) >= first_fy:
                    table[(r["norm"], r["state"], r["fy"])] += int(r["lcas"])
                    names[(r["norm"], r["state"], r["fy"])] = r["name"]
    done = {q for q in done if int(q[2:6]) >= first_fy}
    todo = [q for q in wanted if q not in done]
    if not todo:
        print(f"H-1B data up to date ({', '.join(wanted)})")
        return
    for q in todo:
        print(f"{q}: downloading {links[q]}")
        with tempfile.TemporaryDirectory() as tmp:
            counts, raw = summarize(get(links[q], os.path.join(tmp, q + ".xlsx")))
        fy = q[2:6]
        for (norm, state), n in counts.items():
            table[(norm, state, fy)] += n
            names[(norm, state, fy)] = raw[(norm, state)].most_common(1)[0][0]
        done.add(q)
        print(f"  {sum(counts.values()):,} certified H-1B LCAs from {len(counts):,} employers")

    os.makedirs(OUT_DIR, exist_ok=True)
    with open(OUT, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["norm", "state", "fy", "lcas", "name"])
        for (norm, state, fy), n in sorted(table.items()):
            w.writerow([norm, state, fy, n, names[(norm, state, fy)]])
    with open(DONE, "w") as f:
        f.write("\n".join(sorted(done)) + "\n")
    print(f"Wrote {OUT}: {len(table):,} rows, quarters {sorted(done)[0]} to {sorted(done)[-1]}")


if __name__ == "__main__":
    main()
