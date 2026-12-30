"""Last step before the daily refresh commits: refuse to publish a broken docs/data/filings.csv.

Fails (exit 1, with the reason) when the new file
  - is missing or has no data rows,
  - lacks a column the last committed version had, or has rows with the wrong number of fields,
  - has fewer than 90% of the last committed version's rows.

Why 90%: the file is a rolling 12-month window, so a normal refresh only loses the oldest days.
The biggest one-day drop in the git history so far is 0.2%, and even a whole week sliding out with
no new filings would be 2.6% (1,100 of 41,794 rows in December 2026). A failed daily-index fetch
would lose the months since the last quarterly release, roughly 25%.

When a pipeline change shrinks the file on purpose, commit the new file by hand once: the check
compares against the last commit, so the next refresh passes.

Usage: python pipeline/check_data.py [--base REV]   (REV defaults to HEAD, the last commit)
"""
import argparse
import csv
import io
import subprocess
import sys

FILINGS = "docs/data/filings.csv"
MIN_RATIO = 0.90


def read(text):
    rows = list(csv.reader(io.StringIO(text)))
    return (rows[0], rows[1:]) if rows else ([], [])


def problems(header, rows, old_header, old_rows):
    if not rows:
        return [f"{FILINGS} has no data rows"]
    found = []
    missing = [c for c in old_header if c not in header]
    if missing:
        found.append(f"missing columns: {', '.join(missing)}")
    ragged = sum(len(r) != len(header) for r in rows)
    if ragged:
        found.append(f"rows without {len(header)} fields: {ragged:,}")
    if old_rows and len(rows) < MIN_RATIO * len(old_rows):
        found.append(f"{len(rows):,} rows, down {1 - len(rows) / len(old_rows):.0%} from {len(old_rows):,}"
                     f" in the last commit (limit: {1 - MIN_RATIO:.0%})")
    return found


def main():
    ap = argparse.ArgumentParser(description="Check docs/data/filings.csv before it is committed.")
    ap.add_argument("--base", default="HEAD", help="git revision to compare against (default HEAD)")
    base = ap.parse_args().base
    try:
        with open(FILINGS, newline="", encoding="utf-8") as f:
            new_text = f.read()
    except FileNotFoundError:
        sys.exit(f"FAIL: {FILINGS} is missing")
    old = subprocess.run(["git", "show", f"{base}:{FILINGS}"], capture_output=True, text=True, encoding="utf-8")
    if old.returncode and "exist" not in old.stderr:   # "does not exist in" / "exists on disk, but not in": first commit
        sys.exit(f"FAIL: can't read {FILINGS} at {base}: {old.stderr.strip()}")
    old_text = old.stdout if old.returncode == 0 else ""
    (header, rows), (old_header, old_rows) = read(new_text), read(old_text)
    found = problems(header, rows, old_header, old_rows)
    if found:
        sys.exit("FAIL: not committing " + FILINGS + "\n  " + "\n  ".join(found))
    print(f"ok: {FILINGS} has {len(rows):,} rows" + (f" ({len(rows) - len(old_rows):+,} vs {base})" if old_rows else ""))


if __name__ == "__main__":
    main()
