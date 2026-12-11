"""Step 2: fill the gap between the last quarterly data set and today.

The quarterly data sets come out weeks after a quarter ends. To show filings
from the last few days, we read EDGAR's daily index (a list of every filing
made that day), pick the new Form Ds, and download each one's XML.

EDGAR sometimes stops publishing the daily index for days at a time (it ended at
Dec 4, 2026 for a while). For days after the last published index we ask EDGAR's
full-text search instead (efts.sec.gov), which lists new filings within hours.

Parsed filings are cached in data/daily/filings.csv so each run only
downloads what is new.
"""
import csv
import datetime as dt
import glob
import json
import os
import urllib.parse
import xml.etree.ElementTree as ET

from sec import get

CACHE = "data/daily/filings.csv"
SEARCH = "https://efts.sec.gov/LATEST/search-index"
FIELDS = ["accession", "filed", "cik", "company", "city", "state", "entity_type",
          "industry", "fund_type", "offering_amt", "amount_sold", "contact",
          "people", "investors", "first_sale"]


def quarterly_cutoff():
    """Latest filing date covered by the downloaded quarterly data sets."""
    latest = None
    for path in glob.glob("data/raw/*/FORMDSUBMISSION.tsv"):
        with open(path, encoding="utf-8", errors="replace") as f:
            for row in csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE):
                d = dt.datetime.strptime(row["FILING_DATE"], "%d-%b-%Y").date()
                if latest is None or d > latest:
                    latest = d
    return latest


def text(node, path):
    el = node.find(path)
    return el.text.strip() if el is not None and el.text else ""


def money(s):
    try:
        return str(int(float(s)))
    except ValueError:
        return ""  # e.g. "Indefinite"


def parse(xml_bytes, accession, filed):
    root = ET.fromstring(xml_bytes)
    iss = root.find("primaryIssuer")
    off = root.find("offeringData")
    contact = ""
    people = root.findall("relatedPersonsList/relatedPersonInfo")
    # Executive officers first, then everyone else in filing order
    people.sort(key=lambda p: text(p, "relatedPersonRelationshipList/relationship") != "Executive Officer")
    everyone = []
    for p in people:
        name = " ".join(x for x in [text(p, "relatedPersonName/firstName"), text(p, "relatedPersonName/lastName")]
                        if x and x.lower() not in ("n/a", "-", "none")).strip(" -")
        if not name:
            continue
        roles = ", ".join(r.text.strip() for r in p.findall("relatedPersonRelationshipList/relationship") if r.text)
        role = text(p, "relationshipClarification")[:60] or roles
        if not contact:
            contact = f"{name} ({role[:40]})"
        clean = lambda v: v.replace("|", "/").replace(";", ",")
        if len(everyone) < 12 and clean(name) not in [e.split("|")[0] for e in everyone]:
            everyone.append(f"{clean(name)}|{clean(role)}")
    sale = off.find("typeOfFiling/dateOfFirstSale")
    first_sale = text(sale, "value") if sale is not None and sale.find("value") is not None else ("yet to occur" if sale is not None else "")
    return {
        "accession": accession,
        "filed": filed,
        "cik": text(iss, "cik").lstrip("0"),
        "company": text(iss, "entityName"),
        "city": text(iss, "issuerAddress/city").upper(),
        "state": text(iss, "issuerAddress/stateOrCountry"),
        "entity_type": text(iss, "entityType"),
        "industry": text(off, "industryGroup/industryGroupType"),
        "fund_type": text(off, "industryGroup/investmentFundInfo/investmentFundType"),
        "offering_amt": money(text(off, "offeringSalesAmounts/totalOfferingAmount")),
        "amount_sold": money(text(off, "offeringSalesAmounts/totalAmountSold")),
        "contact": contact,
        "people": ";".join(everyone),
        "investors": text(off, "investors/totalNumberAlreadyInvested"),
        "first_sale": first_sale,
    }


def save(rows):
    os.makedirs(os.path.dirname(CACHE), exist_ok=True)
    with open(CACHE, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(sorted(rows.values(), key=lambda r: (r["filed"], r["accession"])))


def main():
    cutoff = quarterly_cutoff()
    if cutoff is None:
        raise SystemExit("Run fetch_quarterly.py first")
    today = dt.date.today()
    print(f"Quarterly data ends {cutoff}; filling {cutoff + dt.timedelta(days=1)} to {today}")

    # Load the cache and drop anything the quarterly data now covers
    rows = {}
    if os.path.exists(CACHE):
        with open(CACHE, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                if r["filed"] > cutoff.isoformat():
                    rows[r["accession"]] = r

    # Rows cached before "people" was added: download them again to fill the new columns
    # (a row with a contact but no people list was cached before that, or by a run that stopped early)
    old = [r for r in rows.values() if r.get("people") is None or (not r["people"] and r.get("contact"))]
    if old:
        print(f"Refreshing {len(old)} cached filings to add people, investors and first-sale date")
    for i, r in enumerate(old):
        try:
            xml = get(f"https://www.sec.gov/Archives/edgar/data/{r['cik']}/{r['accession'].replace('-', '')}/primary_doc.xml")
        except Exception as e:  # one bad download shouldn't stop the run; it is retried next time
            print(f"  skipped {r['accession']}: {e}")
            continue
        if xml:
            try:
                rows[r["accession"]] = parse(xml, r["accession"], r["filed"])
            except ET.ParseError:
                pass
        if i % 500 == 499:
            print(f"  {i + 1} of {len(old)}", flush=True)
            save(rows)  # keep progress if the run is interrupted
    for r in rows.values():
        for k in ("people", "investors", "first_sale"):
            r.setdefault(k, "")
    if old:
        save(rows)

    def add(cik, accession, filed):
        """Download and parse one new Form D. True if it was added."""
        try:
            xml = get(f"https://www.sec.gov/Archives/edgar/data/{cik}/{accession.replace('-', '')}/primary_doc.xml")
        except Exception as e:  # e.g. a 502 that outlasts the retries: skip it, the next run picks it up
            print(f"  could not download {accession}: {e}")
            return False
        if not xml:
            return False
        try:
            rows[accession] = parse(xml, accession, filed)
            return True
        except ET.ParseError:
            print(f"  could not parse {accession}")
            return False

    day = cutoff + dt.timedelta(days=1)
    new = 0
    last_index = cutoff   # the last day EDGAR published a daily index for
    while day <= today:
        qtr = (day.month - 1) // 3 + 1
        url = f"https://www.sec.gov/Archives/edgar/daily-index/{day.year}/QTR{qtr}/form.{day:%Y%m%d}.idx"
        # No index on weekends; on holidays EDGAR answers 403/404
        idx = get(url, missing=(403, 404)) if day.weekday() < 5 else None
        if idx:
            for line in idx.decode("latin-1").splitlines():
                if not line.startswith("D "):  # "D" = new Form D ("D/A" amendments are skipped)
                    continue
                path = line.split()[-1]  # edgar/data/<cik>/<accession>.txt
                cik = path.split("/")[2]
                accession = path.split("/")[-1].replace(".txt", "")
                if accession in rows:
                    continue
                new += add(cik, accession, day.isoformat())
            last_index = day
            print(f"{day}: {sum(1 for r in rows.values() if r['filed'] == day.isoformat())} new Form Ds")
            save(rows)  # after each day, so an interrupted run keeps its progress
        day += dt.timedelta(days=1)

    # Days after the last daily index: list new Form Ds from full-text search
    if last_index < today:
        start, found = last_index + dt.timedelta(days=1), 0
        print(f"No daily index after {last_index}; searching EDGAR for Form Ds filed {start} to {today}")
        offset, total = 0, None
        while total is None or offset < total:
            q = urllib.parse.urlencode({"forms": "D", "dateRange": "custom", "startdt": start.isoformat(),
                                        "enddt": today.isoformat(), "from": offset})
            hits = json.loads(get(f"{SEARCH}?{q}"))["hits"]
            total = min(hits["total"]["value"], 10000)   # the search API stops at 10,000 results
            if not hits["hits"]:
                break
            for h in hits["hits"]:
                src = h["_source"]
                accession = src.get("adsh") or h["_id"].split(":")[0]
                if src.get("form") != "D" or accession in rows:   # skip D/A amendments
                    continue
                found += add(src["ciks"][0].lstrip("0"), accession, src["file_date"])
            offset += len(hits["hits"])
            if offset % 500 < len(hits["hits"]):
                save(rows)
        new += found
        print(f"  {found} new Form Ds from search")
        save(rows)
    print(f"Done: {new} filings downloaded, {len(rows)} in the daily cache")


if __name__ == "__main__":
    main()
