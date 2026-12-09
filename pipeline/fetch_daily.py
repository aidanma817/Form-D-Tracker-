"""Step 2: fill the gap between the last quarterly data set and today.

The quarterly data sets come out weeks after a quarter ends. To show filings
from the last few days, we read EDGAR's daily index (a list of every filing
made that day), pick the new Form Ds, and download each one's XML.

Parsed filings are cached in data/daily/filings.csv so each run only
downloads what is new.
"""
import csv
import datetime as dt
import glob
import os
import xml.etree.ElementTree as ET

from sec import get

CACHE = "data/daily/filings.csv"
FIELDS = ["accession", "filed", "cik", "company", "city", "state", "entity_type",
          "industry", "fund_type", "offering_amt", "amount_sold", "contact"]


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
    # Prefer an executive officer; otherwise the first person listed
    people.sort(key=lambda p: text(p, "relatedPersonRelationshipList/relationship") != "Executive Officer")
    for p in people:
        name = " ".join(x for x in [text(p, "relatedPersonName/firstName"), text(p, "relatedPersonName/lastName")]
                        if x and x.lower() not in ("n/a", "-", "none")).strip(" -")
        if name:
            role = text(p, "relationshipClarification")[:40] or text(p, "relatedPersonRelationshipList/relationship")
            contact = f"{name} ({role})"
            break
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
    }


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

    day = cutoff + dt.timedelta(days=1)
    new = 0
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
                xml = get(f"https://www.sec.gov/Archives/edgar/data/{cik}/{accession.replace('-', '')}/primary_doc.xml")
                if not xml:
                    continue
                try:
                    rows[accession] = parse(xml, accession, day.isoformat())
                    new += 1
                except ET.ParseError:
                    print(f"  could not parse {accession}")
            print(f"{day}: {sum(1 for r in rows.values() if r['filed'] == day.isoformat())} new Form Ds")
            # Save after each day so an interrupted run keeps its progress
            os.makedirs(os.path.dirname(CACHE), exist_ok=True)
            with open(CACHE, "w", newline="", encoding="utf-8") as f:
                w = csv.DictWriter(f, fieldnames=FIELDS)
                w.writeheader()
                w.writerows(sorted(rows.values(), key=lambda r: (r["filed"], r["accession"])))
        day += dt.timedelta(days=1)
    print(f"Done: {new} filings downloaded, {len(rows)} in the daily cache")


if __name__ == "__main__":
    main()
