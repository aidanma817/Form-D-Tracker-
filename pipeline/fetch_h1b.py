"""Step 1d: H-1B sponsorship history from the US Department of Labor.

Form D says nothing about visas. The Labor Department's Office of Foreign Labor
Certification (OFLC) publishes every Labor Condition Application (LCA), the form an
employer must get certified before filing an H-1B petition. We count, per employer,
the certified H-1B LCAs of the last three fiscal years.

Each quarterly file is a 50-150 MB spreadsheet, so we never keep it: we download it,
add its counts to data/h1b/employers.csv (a few MB, committed) and note the quarter in
data/h1b/quarters.txt. Later runs only download quarters that are not listed there,
so the daily refresh does nothing until the DOL posts a new quarter (four times a year).

It also keeps, per employer, its most common H-1B job titles and their average offered
wage (data/h1b/titles.csv), so the site can say "Software Engineer, ~$165k" rather than
just a count. Only the top 3 titles per employer are kept, to keep the file small, so a
title's count can run a little low after several quarters are merged. If titles.csv is
missing (first run after this was added), every quarter is read again for titles only.

It also counts LCAs at prevailing-wage Level I and Level II (PW_WAGE_LEVEL), the two
levels the Labor Department uses for entry-level and early-career jobs. A company with
Level I/II filings has sponsored junior hires, not just senior specialists. If
employers.csv has no level columns yet, every quarter is read again for levels only.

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
TITLES = os.path.join(OUT_DIR, "titles.csv")
TOP_TITLES = 3
# Offered wage -> per year, by the unit the LCA gives it in
PER_YEAR = {"Year": 1, "Hour": 2080, "Month": 12, "Week": 52, "Bi-Weekly": 26}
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
    levels = defaultdict(Counter)   # (norm, state) -> {"I": n, "II": n}
    titles, wages = Counter(), defaultdict(lambda: [0.0, 0])   # (norm, state, title) -> count / [wage sum, n]
    for r in rows:
        if r[col["VISA_CLASS"]] != "H-1B" or not str(r[col["CASE_STATUS"]]).startswith("Certified"):
            continue
        name = str(r[col["EMPLOYER_NAME"]] or "").strip()
        key = (normalize(name), str(r[col["EMPLOYER_STATE"]] or "").strip().upper())
        if not key[0]:
            continue
        counts[key] += 1
        names[key][name] += 1
        lvl = str(r[col["PW_WAGE_LEVEL"]] if "PW_WAGE_LEVEL" in col else "").strip().upper()
        if lvl in ("I", "II"):
            levels[key][lvl] += 1
        title = " ".join(str(r[col["JOB_TITLE"]] or "").split()).title()[:80]
        if title:
            tkey = key + (title,)
            titles[tkey] += 1
            try:
                wage = float(str(r[col["WAGE_RATE_OF_PAY_FROM"]]).replace(",", "").replace("$", "")) * PER_YEAR[str(r[col["WAGE_UNIT_OF_PAY"]]).strip()]
                if 20_000 <= wage <= 2_000_000:   # drop typos ($0, $1, hourly rates typed as yearly)
                    wages[tkey][0] += wage
                    wages[tkey][1] += 1
            except (KeyError, ValueError):
                pass
    return counts, names, titles, wages, levels


def load_titles(first_fy):
    t, w = Counter(), defaultdict(lambda: [0.0, 0])
    if os.path.exists(TITLES):
        with open(TITLES, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                k = (r["norm"], r["state"], r["title"])
                t[k] += int(r["lcas"])
                w[k][0] += float(r["wage_sum"] or 0)
                w[k][1] += int(r["wage_n"] or 0)
    return t, w


def save_titles(t, w):
    """Keep each employer's top titles only."""
    by_emp = defaultdict(list)
    for (norm, state, title), n in t.items():
        by_emp[(norm, state)].append((n, title))
    with open(TITLES, "w", newline="", encoding="utf-8") as f:
        out = csv.writer(f)
        out.writerow(["norm", "state", "title", "lcas", "wage_sum", "wage_n"])
        for (norm, state), items in sorted(by_emp.items()):
            for n, title in sorted(items, key=lambda x: (-x[0], x[1]))[:TOP_TITLES]:
                s, m = w[(norm, state, title)]
                out.writerow([norm, state, title, n, round(s), m])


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
    lvl1, lvl2 = Counter(), Counter()
    has_levels = False
    if os.path.exists(OUT):
        with open(OUT, encoding="utf-8") as f:
            reader = csv.DictReader(f)
            has_levels = "level1" in (reader.fieldnames or [])
            for r in reader:
                if int(r["fy"]) >= first_fy:
                    k = (r["norm"], r["state"], r["fy"])
                    table[k] += int(r["lcas"])
                    names[k] = r["name"]
                    if has_levels:
                        lvl1[k] += int(r["level1"] or 0)
                        lvl2[k] += int(r["level2"] or 0)
    done = {q for q in done if int(q[2:6]) >= first_fy}
    todo = [q for q in wanted if q not in done]
    titles_only = [] if os.path.exists(TITLES) else [q for q in wanted if q in done]
    t_table, t_wages = load_titles(first_fy)
    levels_only = [] if has_levels else [q for q in wanted if q in done]
    for q in levels_only:   # one-time backfill of wage levels for quarters we already counted
        print(f"{q}: downloading {links[q]} (wage levels only)")
        with tempfile.TemporaryDirectory() as tmp:
            *_, levels = summarize(get(links[q], os.path.join(tmp, q + ".xlsx")))
        for (norm, state), c in levels.items():
            lvl1[(norm, state, q[2:6])] += c["I"]
            lvl2[(norm, state, q[2:6])] += c["II"]
    for q in titles_only:   # one-time backfill of job titles for quarters we already counted
        print(f"{q}: downloading {links[q]} (job titles only)")
        with tempfile.TemporaryDirectory() as tmp:
            _, _, titles, wages, _ = summarize(get(links[q], os.path.join(tmp, q + ".xlsx")))
        for k, n in titles.items():
            t_table[k] += n
            t_wages[k][0] += wages[k][0]
            t_wages[k][1] += wages[k][1]
    if titles_only:
        os.makedirs(OUT_DIR, exist_ok=True)
        save_titles(t_table, t_wages)
    if not todo and not levels_only:
        print(f"H-1B data up to date ({', '.join(wanted)})")
        return
    for q in todo:
        print(f"{q}: downloading {links[q]}")
        with tempfile.TemporaryDirectory() as tmp:
            counts, raw, titles, wages, levels = summarize(get(links[q], os.path.join(tmp, q + ".xlsx")))
        for k, n in titles.items():
            t_table[k] += n
            t_wages[k][0] += wages[k][0]
            t_wages[k][1] += wages[k][1]
        fy = q[2:6]
        for (norm, state), n in counts.items():
            table[(norm, state, fy)] += n
            names[(norm, state, fy)] = raw[(norm, state)].most_common(1)[0][0]
            lvl1[(norm, state, fy)] += levels[(norm, state)]["I"]
            lvl2[(norm, state, fy)] += levels[(norm, state)]["II"]
        done.add(q)
        print(f"  {sum(counts.values()):,} certified H-1B LCAs from {len(counts):,} employers")

    os.makedirs(OUT_DIR, exist_ok=True)
    with open(OUT, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["norm", "state", "fy", "lcas", "name", "level1", "level2"])
        for (norm, state, fy), n in sorted(table.items()):
            k = (norm, state, fy)
            w.writerow([norm, state, fy, n, names[k], lvl1[k], lvl2[k]])
    save_titles(t_table, t_wages)
    with open(DONE, "w") as f:
        f.write("\n".join(sorted(done)) + "\n")
    print(f"Wrote {OUT}: {len(table):,} rows, quarters {sorted(done)[0]} to {sorted(done)[-1]}")


if __name__ == "__main__":
    main()
