"""Step 1: download the SEC's quarterly Form D data sets.

Each quarter is a zip of tab-separated files (FORMDSUBMISSION, ISSUERS,
OFFERING, RELATEDPERSONS...). We keep the newest few quarters, enough to
cover the last 12 months together with the daily filings.
"""
import io
import os
import re
import sys
import zipfile

from sec import get

LIST_PAGE = "https://www.sec.gov/data-research/sec-markets-data/form-d-data-sets"
RAW_DIR = "data/raw"
KEEP = int(os.environ.get("QUARTERS", "5"))


def main():
    page = get(LIST_PAGE).decode("utf-8", "replace")
    # Links look like /files/<folder>/data/form-d-data-sets/2026q3_d.zip (folder and suffix vary)
    links = sorted(set(re.findall(r'href="(/files/[^"]*/(\d{4}q\d)_d[^"/]*\.zip)"', page)), key=lambda x: x[1], reverse=True)
    seen = set()
    wanted = []
    for href, quarter in links:
        if quarter not in seen:
            seen.add(quarter)
            wanted.append((href, quarter))
    wanted = wanted[:KEEP]
    os.makedirs(RAW_DIR, exist_ok=True)
    for href, quarter in wanted:
        target = os.path.join(RAW_DIR, quarter)
        if os.path.isdir(target) and os.listdir(target):
            print(f"{quarter}: already downloaded")
            continue
        print(f"{quarter}: downloading {href}")
        data = get("https://www.sec.gov" + href)
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            for name in z.namelist():
                if name.lower().endswith(".tsv"):
                    os.makedirs(target, exist_ok=True)
                    with open(os.path.join(target, os.path.basename(name)), "wb") as f:
                        f.write(z.read(name))
    # Remove quarters we no longer need
    keep = {q for _, q in wanted}
    for old in os.listdir(RAW_DIR):
        if old not in keep:
            import shutil
            shutil.rmtree(os.path.join(RAW_DIR, old))
            print(f"{old}: removed (too old)")
    if not wanted:
        sys.exit("No quarterly files found on the SEC page")


if __name__ == "__main__":
    main()
