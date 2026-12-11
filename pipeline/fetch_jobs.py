"""Step 6: is the company hiring? Open roles from its public job board, in docs/data/jobs.csv.

Run after enrich.py. Most venture-backed startups list jobs on Greenhouse, Lever or Ashby,
and all three have free, public, read-only APIs for a company's job board:
  https://boards-api.greenhouse.io/v1/boards/{slug}/jobs
  https://api.lever.co/v0/postings/{slug}?mode=json
  https://api.ashbyhq.com/posting-api/job-board/{slug}

Form D doesn't give a website or a job-board name, so we guess the board's name (its
"slug") from the company name: "Stoke Space Technologies, Inc." -> stokespacetechnologies,
stoke-space-technologies, then stokespace / stoke-space (a trailing word like Labs,
Technologies or AI dropped). A guess can find the wrong company's board ("persona" is a
different company from Persona AI in Houston), so a board only counts when:
  - Greenhouse says the board belongs to a company with the same name (a Greenhouse board
    with a different name is always rejected), or
  - one of its jobs is in the company's city or state, or
  - the guess used the company's whole name and that name is two or more words.
A guess that dropped a word like Health or Robotics and left an everyday word ("Ultra
Robotics" -> ultra) only counts on Greenhouse's name check.
A missed board is better than a wrong one. Companies we can't match show no badge.

The lookup results are cached in data/jobs/boards.csv, so a daily run only re-reads the
boards we found and re-tries recent companies that had no board yet (startups often post
jobs a few weeks after a raise).
"""
import concurrent.futures as cf
import csv
import datetime as dt
import json
import os
import re
import sys
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(__file__))
from h1b_names import normalize  # noqa: E402
from wordfreq import zipf_frequency  # noqa: E402

FILINGS = "docs/data/filings.csv"
COMPANIES = "docs/data/companies.csv"
CACHE = "data/jobs/boards.csv"
OUT = "docs/data/jobs.csv"
UA = {"User-Agent": "form-d-tracker (open-source; reads public job boards once a day)"}
DAYS = 365            # look up companies that filed a Form D in the last year
RETRY_RECENT = 7      # no board yet: try again weekly while the raise is recent...
RETRY_OLD = 30        # ...and monthly after that
RECENT = 120
MAX_LOOKUPS = 3000    # cap new lookups per run so a first run can't take hours
THREADS = 12
# Trailing words a company often leaves off its job-board name. Dropping "Labs", "AI" or "HQ" rarely
# changes which company it is (Modal Labs -> modal). Dropping a word like "Health" or "Robotics"
# often does (Latitude Health -> latitude is Latitude AI). So after a risky drop, what's left must be
# a made-up word (Xcimer, Powerlattice), not an everyday one (Latitude, Ultra, Twenty), unless
# Greenhouse's name check confirms it. COMMON is a word-frequency score: 2.5+ means an everyday word.
SAFE_DROP = {"LABS", "LAB", "AI", "HQ"}
COMMON = 2.5
RISKY_DROP = {"TECHNOLOGIES", "TECHNOLOGY", "TECH", "HEALTH", "BIO", "THERAPEUTICS", "SYSTEMS", "SOFTWARE",
              "ROBOTICS", "ENERGY", "SPACE", "INDUSTRIES", "HOLDINGS", "GROUP", "SCIENCES"}
# Titles that a new grad or intern can apply for
ENTRY = re.compile(r"\b(intern|internship|interns|co-?op|new grad|new graduate|graduate|entry[- ]level|junior|jr\.?|"
                   r"early[- ]career|apprentice|apprenticeship|university|campus|associate (?:software|engineer|analyst|product|data))\b", re.I)
US = {"AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California", "CO": "Colorado",
      "CT": "Connecticut", "DE": "Delaware", "DC": "Washington, DC", "FL": "Florida", "GA": "Georgia", "HI": "Hawaii",
      "ID": "Idaho", "IL": "Illinois", "IN": "Indiana", "IA": "Iowa", "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana",
      "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi",
      "MO": "Missouri", "MT": "Montana", "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire", "NJ": "New Jersey",
      "NM": "New Mexico", "NY": "New York", "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma",
      "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota",
      "TN": "Tennessee", "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia", "WA": "Washington",
      "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming", "PR": "Puerto Rico"}
BOARD_URL = {"greenhouse": "https://job-boards.greenhouse.io/{}", "lever": "https://jobs.lever.co/{}",
             "ashby": "https://jobs.ashbyhq.com/{}"}
FIELDS = ["cik", "company", "status", "ats", "slug", "how", "roles", "entry_roles", "titles", "checked"]


class Unreachable(Exception):
    """The job board site itself failed (not "no such board"), so try again next run."""


def get_json(url):
    """The parsed JSON, or None when there is no such board."""
    req = urllib.request.Request(url, headers=UA)
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code in (404, 400, 410):
                return None
            if attempt == 2:
                raise Unreachable(f"{e.code} {url}")
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
            if attempt == 2:
                raise Unreachable(f"{e} {url}")


def read_board(ats, slug):
    """(jobs, board name) for a board, or None. Each job is (title, location text)."""
    if ats == "greenhouse":
        data = get_json(f"https://boards-api.greenhouse.io/v1/boards/{slug}/jobs")
        if data is None:
            return None
        info = get_json(f"https://boards-api.greenhouse.io/v1/boards/{slug}") or {}
        return [(j.get("title", ""), (j.get("location") or {}).get("name", "")) for j in data.get("jobs", [])], info.get("name", "")
    if ats == "lever":
        data = get_json(f"https://api.lever.co/v0/postings/{slug}?mode=json")
        if not isinstance(data, list):
            return None
        return [(j.get("text", ""), " | ".join([(j.get("categories") or {}).get("location") or ""] + (j.get("categories") or {}).get("allLocations", [])))
                for j in data], ""
    data = get_json(f"https://api.ashbyhq.com/posting-api/job-board/{slug}")
    if not isinstance(data, dict):
        return None
    jobs = [j for j in data.get("jobs", []) if j.get("isListed", True)]
    return [(j.get("title", ""), " | ".join([j.get("location") or ""] + [s.get("location", "") for s in j.get("secondaryLocations") or []]))
            for j in jobs], ""


def guesses(company):
    """Board names to try, most specific first, each with how much of the name it used:
    "full", "safe" (dropped Labs/AI/HQ) or "risky" (dropped a word that can change the company)."""
    words = normalize(company).lower().split()
    if not words:
        return []
    out = [("".join(words), "full"), ("-".join(words), "full")]
    if len(words) > 1 and words[-1].upper() in SAFE_DROP | RISKY_DROP:
        kind = ("safe" if words[-1].upper() in SAFE_DROP
                else "risky" if zipf_frequency("".join(words[:-1]), "en") >= COMMON else "safe")
        out += [("".join(words[:-1]), kind), ("-".join(words[:-1]), kind)]
    seen, uniq = set(), []
    for slug, full in out:
        if slug not in seen and re.fullmatch(r"[a-z0-9-]{2,60}", slug):
            seen.add(slug)
            uniq.append((slug, full))
    return uniq


def local(jobs, city, state):
    """True if a job is in the company's city or state."""
    city = (city or "").lower()
    names = [city] if len(city) > 2 else []
    if state in US:
        names += [US[state].lower(), f", {state.lower()}"]
    return any(n in loc.lower() for _, loc in jobs for n in names if n)


def same_name(board_name, company):
    a, b = normalize(board_name).replace(" ", ""), normalize(company).replace(" ", "")
    return bool(a) and bool(b) and (a == b or (len(a) >= 4 and b.startswith(a)) or (len(b) >= 4 and a.startswith(b)))


def summarize(jobs):
    entry = [t for t, _ in jobs if ENTRY.search(t)]
    titles = list(dict.fromkeys(entry + [t for t, _ in jobs]))[:5]
    return {"roles": len(jobs), "entry_roles": len(entry), "titles": " | ".join(t.replace("|", "/").strip() for t in titles)}


def look_up(c):
    """Try each guess on each job board site; return a cache row."""
    row = {"cik": c["cik"], "company": c["company"], "status": "none", "ats": "", "slug": "", "how": "",
           "roles": "", "entry_roles": "", "titles": "", "checked": TODAY}
    words = normalize(c["company"]).split()
    for slug, full in guesses(c["company"]):
        for ats in ("greenhouse", "lever", "ashby"):
            board = read_board(ats, slug)
            if board is None:
                continue
            jobs, name = board
            named = ats == "greenhouse" and bool(name)
            if named and not same_name(name, c["company"]):
                continue  # Greenhouse says this board is another company's
            exact = named and normalize(name) in (normalize(c["company"]), " ".join(words[:-1]) if words[-1:] and words[-1] in SAFE_DROP else None)
            # An everyday word as the board name ("verve", "nice", "relay") is shared by many companies,
            # so it also needs a job in the company's city or state
            common = zipf_frequency(slug.replace("-", ""), "en") >= COMMON
            near = local(jobs, c["city"], c["state"])
            how = ("Greenhouse board name matches" if exact and not common
                   else "board name is the company's full name" if full == "full" and len(words) >= 2 and not common
                   else "a job is in the company's city or state" if near and (named or full != "risky")
                   else "")
            if how:
                row.update(status="found", ats=ats, slug=slug, how=how, **summarize(jobs))
                return row
    return row


def refresh(row):
    """Re-read a board we already matched. A board that disappeared goes back to "none"."""
    board = read_board(row["ats"], row["slug"])
    if board is None:
        return {**row, "status": "none", "ats": "", "slug": "", "how": "", "roles": "", "entry_roles": "", "titles": "", "checked": TODAY}
    return {**row, **summarize(board[0]), "checked": TODAY}


def main():
    today = dt.date.today()
    since = (today - dt.timedelta(days=DAYS)).isoformat()
    public = set()
    if os.path.exists(COMPANIES):
        with open(COMPANIES, encoding="utf-8") as f:
            public = {r["cik"] for r in csv.DictReader(f) if r.get("ticker")}
    # Startups that filed in the last year: newest filing per company
    companies = {}
    with open(FILINGS, encoding="utf-8") as f:
        for r in csv.DictReader(f):
            if (r["kind"] == "Company" and r["entity"] == "Corp" and not r["flag"] and r["filed"] >= since
                    and r["cik"] not in public and (r["cik"] not in companies or r["filed"] > companies[r["cik"]]["filed"])):
                companies[r["cik"]] = r

    cache = {}
    if os.path.exists(CACHE):
        with open(CACHE, encoding="utf-8") as f:
            cache = {r["cik"]: r for r in csv.DictReader(f)}

    def due(c):
        old = cache.get(c["cik"])
        if old is None or old["company"] != c["company"]:
            return True
        age = (today - dt.date.fromisoformat(old["checked"])).days
        recent = (today - dt.date.fromisoformat(c["filed"])).days <= RECENT
        return age >= (RETRY_RECENT if recent else RETRY_OLD)

    found = [cache[k] for k in companies if k in cache and cache[k]["status"] == "found" and cache[k]["company"] == companies[k]["company"]]
    todo = sorted((c for c in companies.values() if not (c["cik"] in cache and cache[c["cik"]] in found) and due(c)),
                  key=lambda c: c["filed"], reverse=True)[:MAX_LOOKUPS]
    print(f"Jobs: {len(companies):,} startups, {len(found):,} known boards to refresh, {len(todo):,} to look up")

    failed = 0
    with cf.ThreadPoolExecutor(THREADS) as ex:
        for fn, items in ((refresh, found), (look_up, todo)):
            futures = {ex.submit(fn, x): x for x in items}
            for fut in cf.as_completed(futures):
                try:
                    r = fut.result()
                    cache[r["cik"]] = r
                except Unreachable as e:  # keep the old result; try again tomorrow
                    failed += 1
                    if failed <= 5:
                        print("  job board unreachable:", e)

    os.makedirs(os.path.dirname(CACHE), exist_ok=True)
    rows = sorted((r for k, r in cache.items() if k in companies), key=lambda r: int(r["cik"]))
    with open(CACHE, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)
    hits = [r for r in rows if r["status"] == "found"]
    with open(OUT, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["cik", "ats", "url", "roles", "entry_roles", "titles", "how", "checked"])
        for r in hits:
            w.writerow([r["cik"], r["ats"], BOARD_URL[r["ats"]].format(r["slug"]), r["roles"], r["entry_roles"], r["titles"], r["how"], r["checked"]])
    print(f"Wrote {OUT}: {len(hits):,} job boards found ({sum(1 for r in hits if int(r['roles'] or 0) > 0):,} with open roles), "
          f"{failed:,} lookups failed and will be retried")


TODAY = dt.date.today().isoformat()

if __name__ == "__main__":
    main()
