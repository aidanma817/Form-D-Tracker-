"""Step 4b: put each US filing's city on the map, in docs/data/places.csv.

Run after build.py. For every (city, state) in docs/data/filings.csv this writes:
  - place: the job market the city belongs to. Cities near a big hub are grouped with it
    ("Palo Alto, CA" -> "SF Bay Area"), so the map shows job markets, not suburbs. A city that is
    not near any hub stays its own place ("Boise, ID").
  - lat, lon: where to draw that place.
  - agent: 1 when the address is almost certainly a registered agent's office (Sheridan, WY or
    a Delaware town), not where the company works. The map leaves those out.

City coordinates come from data/geo/us_cities.csv: US cities with 1,000+ people from GeoNames
(https://www.geonames.org, CC BY 4.0), via the cities.json npm package. No API calls.
"""
import csv
import math
import re

FILINGS = "docs/data/filings.csv"
CITIES = "data/geo/us_cities.csv"
OUT = "docs/data/places.csv"

# Job-market hubs: name, lat, lon, radius in km. A city joins the nearest hub within its radius.
HUBS = [
    ("New York City area", 40.73, -73.99, 50), ("SF Bay Area", 37.60, -122.20, 75),
    ("Los Angeles & Orange County", 33.95, -118.15, 65), ("San Diego", 32.85, -117.15, 45),
    ("Boston area", 42.36, -71.10, 50), ("Seattle area", 47.60, -122.25, 50),
    ("Austin", 30.30, -97.74, 40), ("Dallas–Fort Worth", 32.82, -97.05, 60),
    ("Houston", 29.76, -95.40, 55), ("San Antonio", 29.45, -98.50, 40),
    ("Denver & Boulder", 39.85, -105.05, 60), ("Salt Lake City & Provo", 40.55, -111.90, 60),
    ("Phoenix", 33.45, -111.95, 55), ("Las Vegas", 36.12, -115.15, 35),
    ("Chicago", 41.88, -87.75, 55), ("Washington, DC area", 38.90, -77.15, 50),
    ("Atlanta", 33.80, -84.40, 50), ("Miami & South Florida", 26.15, -80.20, 75),
    ("Tampa", 27.95, -82.55, 45), ("Orlando", 28.54, -81.38, 40), ("Jacksonville", 30.30, -81.60, 35),
    ("Nashville", 36.10, -86.80, 40), ("Charlotte", 35.22, -80.84, 40), ("Raleigh–Durham", 35.85, -78.80, 40),
    ("Philadelphia", 39.98, -75.25, 45), ("Baltimore", 39.30, -76.62, 30), ("Pittsburgh", 40.44, -80.00, 35),
    ("Minneapolis–St. Paul", 44.97, -93.25, 45), ("Detroit", 42.45, -83.20, 40), ("Ann Arbor", 42.28, -83.74, 15),
    ("Columbus", 39.98, -83.00, 35), ("Cleveland", 41.45, -81.69, 35), ("Cincinnati", 39.15, -84.51, 35),
    ("Indianapolis", 39.80, -86.16, 35), ("St. Louis", 38.63, -90.35, 40), ("Kansas City", 39.05, -94.60, 40),
    ("Milwaukee", 43.04, -87.95, 30), ("Portland, OR", 45.50, -122.70, 40), ("Sacramento", 38.60, -121.40, 35),
    ("Boise", 43.60, -116.30, 30), ("Providence", 41.82, -71.41, 20), ("Hartford", 41.76, -72.70, 25),
    ("Stamford & Greenwich", 41.07, -73.55, 15), ("Princeton", 40.35, -74.66, 15),
    ("Richmond, VA", 37.55, -77.45, 30), ("New Orleans", 29.95, -90.10, 35), ("Oklahoma City", 35.47, -97.52, 35),
    ("Louisville", 38.25, -85.70, 30), ("Birmingham, AL", 33.50, -86.80, 30), ("Charleston, SC", 32.80, -79.95, 30),
    ("Albuquerque", 35.10, -106.62, 30), ("Tucson", 32.22, -110.95, 30), ("Omaha", 41.25, -96.00, 30),
    ("Madison, WI", 43.07, -89.40, 25), ("Buffalo", 42.90, -78.85, 30), ("Honolulu", 21.35, -157.90, 30),
]

# Addresses that are registered agents, not offices
AGENT_TOWNS = {("SHERIDAN", "WY"), ("CHEYENNE", "WY"), ("CASPER", "WY")}
AGENT_STATES = {"DE"}

# New York City's boroughs and neighborhoods are filed many ways
NYC = {"NEW YORK", "NEW YORK CITY", "NY", "NYC", "MANHATTAN", "BROOKLYN", "BRONX", "THE BRONX", "QUEENS",
       "STATEN ISLAND", "FLUSHING", "LONG ISLAND CITY", "ASTORIA", "JAMAICA"}


def clean(city):
    """'Woodinville, Washington, Unite' -> 'WOODINVILLE'; 'Mt. Pleasant' -> 'MT PLEASANT'."""
    c = (city or "").upper().split(",")[0]
    c = re.sub(r"[.']", "", c)
    return re.sub(r"\s+", " ", c).strip()


def variants(c):
    """Spellings to try in the city list: Mt/Mount, Ft/Fort, St/Saint, with and without them expanded."""
    out = [c]
    for short, long in (("MT", "MOUNT"), ("FT", "FORT"), ("ST", "SAINT"), ("PT", "PORT")):
        if c.startswith(short + " "):
            out.append(long + c[len(short):])
        if c.startswith(long + " "):
            out.append(short + c[len(long):])
    return out


def km(a, b):
    """Great-circle distance between two (lat, lon) points."""
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(h))


def main():
    cities = {}
    with open(CITIES, encoding="utf-8") as f:
        for r in csv.DictReader(f):
            cities[(clean(r["city"]), r["state"])] = (r["city"], float(r["lat"]), float(r["lon"]))

    with open(FILINGS, encoding="utf-8") as f:
        pairs = {}
        for r in csv.DictReader(f):
            k = (r["city"], r["state"])
            pairs[k] = pairs.get(k, 0) + 1

    out, found, total = [], 0, 0
    for (city, state), n in sorted(pairs.items()):
        if not re.fullmatch(r"[A-Z]{2}", state or ""):
            continue  # outside the US (EDGAR country codes)
        total += n
        c = clean(city)
        if c in NYC and state == "NY":
            c = "NEW YORK CITY"
        hit = next((cities[(v, state)] for v in variants(c) if (v, state) in cities), None)
        if not hit:
            continue
        found += n
        name, lat, lon = hit
        agent = int((c, state) in AGENT_TOWNS or state in AGENT_STATES)
        near = min(((km((lat, lon), (h[1], h[2])), h) for h in HUBS), key=lambda x: x[0])
        if near[0] <= near[1][3]:
            place, plat, plon = near[1][0], near[1][1], near[1][2]
        else:
            place, plat, plon = f"{name}, {state}", lat, lon
        out.append({"city": city, "state": state, "place": place, "lat": round(plat, 3), "lon": round(plon, 3), "agent": agent})

    with open(OUT, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["city", "state", "place", "lat", "lon", "agent"])
        w.writeheader()
        w.writerows(out)
    print(f"Places: {found:,} of {total:,} US filings ({found / max(total, 1):.1%}) placed on the map; {len(out):,} city names")


if __name__ == "__main__":
    main()
