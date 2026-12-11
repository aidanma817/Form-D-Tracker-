"""Run build.sql with DuckDB and write a small summary for the site."""
import json
import datetime as dt
import duckdb

con = duckdb.connect()
with open("pipeline/build.sql") as f:
    con.execute(f.read())

latest, earliest, total = con.execute("SELECT max(filed), min(filed), count(*) FROM site").fetchone()
# The site shows the last 30 days first from this small file, then loads the full year in the background
cutoff = (dt.date.fromisoformat(str(latest)) - dt.timedelta(days=30)).isoformat()
con.execute(f"COPY (SELECT * FROM site WHERE CAST(filed AS VARCHAR) > '{cutoff}') TO 'docs/data/recent.csv' (HEADER)")
q_end = con.execute("SELECT max(filed) FROM quarterly").fetchone()[0]
meta = {
    "built_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "earliest_filed": earliest,
    "latest_filed": latest,
    "quarterly_through": q_end.isoformat(),
    "filings": total,
}
with open("docs/data/meta.json", "w") as f:
    json.dump(meta, f, indent=2)
print(meta)
for row in con.execute("SELECT kind, flag, count(*) FROM site GROUP BY ALL ORDER BY 1, 3 DESC").fetchall():
    print(row)
