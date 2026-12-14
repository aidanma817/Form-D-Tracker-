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
    with a different name is always rejected; a one-word name also needs a job in the company's state or mostly US jobs), or
  - one of its jobs is in the company's city (the state alone was too loose: "spektrum" found
    a different Spektrum in the same state), or
  - the guess used the company's whole name and that name is two or more words.
"Same name" means the same words once legal suffixes and words like Labs or Technologies are
dropped: Momentic is not Momentic Studios.

Roles are counted twice: every open role, and US roles only (a job's location names a US state,
a big US city or "United States"; a bare "Remote" counts as US when the company is, and so does a
bare US city name like "Reston" for a US company, unless it's also a well-known city abroad).
Entry-level means the title says intern, new grad, junior and so on, so it is a lower bound: plenty
of plain "Software Engineer" roles take new grads too. Entry-level is split in two: internships
(intern, co-op, apprentice) and full-time new-grad roles (everything else entry-level).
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
# Internships and co-ops: an entry-level title with one of these words is an internship, not a full-time job
INTERN = re.compile(r"\b(intern|internship|interns|co-?op|apprentice|apprenticeship)\b", re.I)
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
FIELDS = ["cik", "company", "status", "ats", "slug", "how", "roles", "entry_roles", "us_roles", "us_entry_roles",
          "us_intern_roles", "us_newgrad_roles", "titles", "checked"]
BLANK = {"roles": "", "entry_roles": "", "us_roles": "", "us_entry_roles": "", "us_intern_roles": "", "us_newgrad_roles": "", "titles": ""}
# Where a job is: US if its location names a US state (name or ", XX"), "United States"/"USA"/"US",
# or one of the big US job markets written without a state
US_CITIES = ("san francisco", "new york", "nyc", "boston", "seattle", "austin", "los angeles", "chicago", "denver",
             "washington dc", "washington, d.c", "atlanta", "miami", "san diego", "palo alto", "mountain view",
             "menlo park", "san jose", "sunnyvale", "redwood city", "cambridge, ma", "bay area", "brooklyn", "houston", "dallas")
# Every US city and town name (data/geo/us_cities.csv), so a job listed as just "Reston" or "Chattanooga" counts
# as US for a US company. Names that are better known as cities abroad stay out: "London" is not London, KY.
with open("data/geo/us_cities.csv", encoding="utf-8") as _f:
    US_CITY_NAMES = {r["city"].lower() for r in csv.DictReader(_f)}
FOREIGN_NAMES = {"london", "paris", "berlin", "dublin", "toronto", "vancouver", "cambridge", "birmingham", "manchester",
                 "hamilton", "victoria", "richmond", "kingston", "athens", "rome", "milan", "naples", "florence", "venice",
                 "moscow", "warsaw", "amsterdam", "rotterdam", "delhi", "lima", "santiago", "mexico", "panama", "sydney",
                 "melbourne", "perth", "brisbane", "auckland", "wellington", "glasgow", "edinburgh", "oxford", "bristol",
                 "belfast", "cork", "lisbon", "madrid", "barcelona", "valencia", "toledo", "cordoba", "frankfurt",
                 "hanover", "hannover", "munich", "vienna", "zurich", "geneva", "lausanne", "lucerne", "stockholm",
                 "oslo", "copenhagen", "helsinki", "prague", "budapest", "bucharest", "sofia", "riga", "vilnius",
                 "tallinn", "kiev", "kyiv", "cairo", "alexandria", "lagos", "nairobi", "bangalore", "hyderabad",
                 "chennai", "mumbai", "pune", "manila", "jakarta", "singapore", "hong kong", "shanghai", "beijing",
                 "tokyo", "osaka", "seoul", "taipei", "tel aviv", "jerusalem", "haifa", "dubai", "montreal", "quebec",
                 "ottawa", "calgary", "edmonton", "winnipeg", "regina", "waterloo", "london, on", "canberra",
                 "leeds", "sheffield", "liverpool", "newcastle", "nottingham", "reading", "york", "durham", "bath",
                 "porto", "bergen", "aberdeen", "dundee", "derby", "plymouth", "luxembourg", "brussels", "antwerp",
                 "ghent", "bruges", "lyon", "marseille", "nice", "bordeaux", "toulouse", "nantes", "lille", "cologne",
                 "hamburg", "stuttgart", "dresden", "leipzig", "bonn", "essen", "vienna, austria", "buenos aires",
                 "sao paulo", "rio de janeiro", "bogota", "medellin", "quito", "caracas", "havana", "guadalajara",
                 "monterrey", "tijuana", "puebla", "leon", "merida", "cancun", "san salvador", "san juan"}
REMOTE = re.compile(r"[\s|,()/-]*(remote|anywhere|hybrid|distributed|flexible|work from home)?[\s|,()/-]*", re.I)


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
    """True if a job is in the company's city."""
    city = (city or "").lower()
    if len(city) <= 2:
        return False
    return any(re.search(rf"\b{re.escape(city)}\b", loc.lower()) for _, loc in jobs)


# Words that don't change which company it is. Words like Bio, Health or Space do: Caladan Bio is not Caladan.
GENERIC = {"TECHNOLOGIES", "TECHNOLOGY", "TECH", "INDUSTRIES", "HOLDINGS", "GROUP", "SYSTEMS"}


def core(name):
    """A name without legal suffixes or trailing words like Labs, AI, Technologies: "Momentic Studios" stays, "Modal Labs Inc" -> MODAL."""
    words = normalize(name).split()
    while len(words) > 1 and words[-1] in SAFE_DROP | GENERIC:
        words.pop()
    return "".join(words)


def same_name(board_name, company):
    a, b = core(board_name), core(company)
    return bool(a) and a == b


def in_us(loc, home_us):
    """Is a job (location text, several places split by |) in the US? A bare "Remote" or no location takes the company's own country."""
    if REMOTE.fullmatch(loc or ""):
        return home_us
    l = loc.lower()
    if "united states" in l or re.search(r"\b(USA?|U\.S\.A?\.?)\b", loc) or any(c in l for c in US_CITIES):
        return True
    if any(n.lower() in l for n in US.values() if n != "Georgia") or ("georgia" in l and "tbilisi" not in l):
        return True
    if any(re.search(rf",\s*{code}\b", loc) for code in US):
        return True
    # A bare city name ("Reston", "Chattanooga", "Reston | Remote"): US when the company is US and the name is a US town
    if home_us:
        parts = [re.sub(r"(?i)\b(remote|hybrid|on-?site|in-?office)\b", " ", p).strip(" ,-()/").lower() for p in loc.split("|")]
        parts = [p for p in parts if p]
        if parts and all(p in US_CITY_NAMES and p not in FOREIGN_NAMES for p in parts):
            return True
    return False


def summarize(jobs, home_us=True):
    entry = [t for t, _ in jobs if ENTRY.search(t)]
    us = [(t, loc) for t, loc in jobs if in_us(loc, home_us)]
    us_entry = [t for t, _ in us if ENTRY.search(t)]
    # US entry-level titles first, then other entry-level, then the rest
    us_intern = [t for t in us_entry if INTERN.search(t)]
    titles = list(dict.fromkeys(us_entry + entry + [t for t, _ in us] + [t for t, _ in jobs]))[:5]
    return {"roles": len(jobs), "entry_roles": len(entry), "us_roles": len(us), "us_entry_roles": len(us_entry),
            "us_intern_roles": len(us_intern), "us_newgrad_roles": len(us_entry) - len(us_intern),
            "titles": " | ".join(t.replace("|", "/").strip() for t in titles)}


def look_up(c):
    """Try each guess on each job board site; return a cache row."""
    row = {"cik": c["cik"], "company": c["company"], "status": "none", "ats": "", "slug": "", "how": "", **BLANK, "checked": TODAY}
    words = normalize(c["company"]).split()
    for slug, full in guesses(c["company"]):
        for ats in ("greenhouse", "lever", "ashby"):
            board = read_board(ats, slug)
            if board is None:
                continue
            jobs, name = board
            named = ats == "greenhouse" and bool(name)
            # A board found under the company's whole multi-word name may use a shorter name ("Rightway" for Rightway Healthcare)
            long_name = full == "full" and len(words) >= 2
            if named and not same_name(name, c["company"]) and not (long_name and normalize(c["company"]).replace(" ", "").startswith(core(name))):
                continue  # Greenhouse says this board is another company's
            exact = named and core(name) == core(c["company"])
            # An everyday word as the board name ("verve", "nice", "relay") is shared by many companies,
            # so it also needs a job in the company's city or state
            common = zipf_frequency(slug.replace("-", ""), "en") >= COMMON
            near = local(jobs, c["city"], c["state"])
            # A one-word name can be another company's on Greenhouse too (Spektrum Labs in Indiana vs a Spektrum
            # hiring in Belgium), so it also needs a job in the company's state or mostly US jobs
            one_word = len(normalize(name).split()) == 1 if named else True
            mostly_us = sum(in_us(loc, True) for _, loc in jobs) * 2 > len(jobs)
            in_state = c["state"] in US and any(US[c["state"]].lower() in loc.lower() or re.search(rf",\s*{c['state']}\b", loc) for _, loc in jobs)
            how = ("Greenhouse board name matches" if exact and not common and (not one_word or near or in_state or not jobs or (c["state"] in US and mostly_us))
                   else "board name is the company's full name" if full == "full" and len(words) >= 2 and not common
                   else "a job is in the company's city" if near and (named or full != "risky")
                   else "")
            if how:
                row.update(status="found", ats=ats, slug=slug, how=how, **summarize(jobs, c["state"] in US))
                return row
    return row


def refresh(row, home_us=True):
    """Re-read a board we already matched. A board that disappeared goes back to "none"."""
    board = read_board(row["ats"], row["slug"])
    if board is None:
        return {**row, "status": "none", "ats": "", "slug": "", "how": "", **BLANK, "checked": TODAY}
    return {**row, **summarize(board[0], home_us), "checked": TODAY}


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
    # Boards matched under older, looser rules (a job anywhere in the state, name prefixes, no US
    # counts yet) are looked up again under the current rules instead of just refreshed
    stale = [r for r in found if r.get("us_roles") in (None, "") or r["how"] == "a job is in the company's city or state"]
    found = [r for r in found if r not in stale]
    todo = [companies[r["cik"]] for r in stale] + sorted(
        (c for c in companies.values() if not (c["cik"] in cache and (cache[c["cik"]] in found or cache[c["cik"]] in stale)) and due(c)),
        key=lambda c: c["filed"], reverse=True)[:MAX_LOOKUPS]
    print(f"Jobs: {len(companies):,} startups, {len(found):,} known boards to refresh, {len(todo):,} to look up ({len(stale):,} re-checked under new rules)")

    failed = 0
    with cf.ThreadPoolExecutor(THREADS) as ex:
        jobs_in = ((lambda r: refresh(r, companies[r["cik"]]["state"] in US), found), (look_up, todo))
        for fn, items in jobs_in:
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
        w.writerow(["cik", "ats", "url", "roles", "entry_roles", "us_roles", "us_entry_roles", "us_intern_roles", "us_newgrad_roles",
                    "titles", "how", "checked"])
        for r in hits:
            w.writerow([r["cik"], r["ats"], BOARD_URL[r["ats"]].format(r["slug"]), r["roles"], r["entry_roles"],
                        r["us_roles"], r["us_entry_roles"], r.get("us_intern_roles", ""), r.get("us_newgrad_roles", ""),
                        r["titles"], r["how"], r["checked"]])
    print(f"Wrote {OUT}: {len(hits):,} job boards found ({sum(1 for r in hits if int(r['roles'] or 0) > 0):,} with open roles), "
          f"{failed:,} lookups failed and will be retried")


TODAY = dt.date.today().isoformat()

if __name__ == "__main__":
    main()
