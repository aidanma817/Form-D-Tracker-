#!/usr/bin/env python3
"""Drive the Form D Tracker site in a real Chrome window, the way a user would, and save proof.

Run with the venv that scripts/setup.sh makes:
    ~/.cache/fdt-verify/venv/bin/python .claude/skills/verify-form-d-tracker/scripts/drive.py all
    ~/.cache/fdt-verify/venv/bin/python .claude/skills/verify-form-d-tracker/scripts/drive.py search save

Journeys: search, filters, detail, people, map, save (or "all").
Each journey starts in a fresh browser profile (empty localStorage), clicks and types like a user,
checks what the page shows, and saves a numbered screenshot after each step.

Evidence goes to $FDT_EVIDENCE_DIR (default ~/.cache/fdt-verify/evidence/<UTC time>/):
    NN-<journey>-<step>.png   screenshots
    report.json               every check, pass or fail, with the page URL at that moment
    console.txt               browser console errors and failed requests
Exit code 0 only if every check in every journey passed.
"""
import json
import os
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import TimeoutError as PWTimeout
from playwright.sync_api import sync_playwright

PORT = os.environ.get("FDT_PORT", "8000")
BASE = f"http://127.0.0.1:{PORT}/"
STAMP = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
OUT = Path(os.environ.get("FDT_EVIDENCE_DIR", Path.home() / ".cache/fdt-verify/evidence" / STAMP))
LOAD_TIMEOUT = 120_000  # filings.csv is ~18 MB; the page parses it in the browser

ROWS = "#tbody tr[data-i]"


class Run:
    def __init__(self):
        OUT.mkdir(parents=True, exist_ok=True)
        self.n = 0
        self.checks = []
        self.console = []
        self.journey = ""
        self.page = None

    def shot(self, step):
        self.n += 1
        path = OUT / f"{self.n:02d}-{self.journey}-{step}.png"
        self.page.screenshot(path=str(path), full_page=False)
        return path.name

    def check(self, name, ok, detail=""):
        self.checks.append({"journey": self.journey, "check": name, "pass": bool(ok),
                            "detail": str(detail)[:300], "url": self.page.url if self.page else ""})
        print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f"  ({detail})" if detail else ""))
        return ok


def query(page):
    return {k: v[0] for k, v in parse_qs(urlparse(page.url).query).items()}


def wait_loaded(page):
    """Ready = the whole year of filings parsed, not just the first rows."""
    page.wait_for_selector(ROWS, timeout=LOAD_TIMEOUT)
    page.wait_for_selector("#load-progress", state="hidden", timeout=LOAD_TIMEOUT)


def rows(page):
    return page.locator(ROWS).count()


def summary(page):
    return page.locator("#results-summary").inner_text().strip()


def wait_summary_change(page, before, timeout=10_000):
    page.wait_for_function("b => document.querySelector('#results-summary').textContent.trim() !== b", arg=before, timeout=timeout)


def company(page, i):
    return page.locator(f'#tbody tr[data-i="{i}"] td:first-child .font-title').inner_text().strip()


# ---------------------------------------------------------------- journeys

def j_search(run, page):
    name = company(page, 0)
    before_rows, before_sum = rows(page), summary(page)
    run.shot("before")
    page.locator("#f-q").fill(name)                      # typing fires the 250 ms debounced search
    wait_summary_change(page, before_sum)
    run.check("URL records the query", query(page).get("q") == name, page.url)
    run.check("first result is the searched company", company(page, 0) == name, company(page, 0))
    run.check("results narrowed", rows(page) <= before_rows, f"{before_rows} -> {rows(page)} rows; {summary(page)}")
    run.shot("match")

    miss = "zzqx no such company"
    page.locator("#f-q").fill(miss)
    page.wait_for_selector("#empty-state:not(.hidden)", timeout=10_000)
    run.check("no-match query shows the empty state", page.locator("#empty-title").is_visible(), page.locator("#empty-title").inner_text())
    run.check("empty state offers Clear search", page.locator("#empty-clear-btn").is_visible())
    run.shot("empty")

    page.locator("#empty-clear-btn").click()
    page.wait_for_selector(ROWS, timeout=10_000)
    run.check("Clear search empties the box", page.locator("#f-q").input_value() == "")
    run.check("Clear search restores the list", rows(page) == before_rows and summary(page) == before_sum, summary(page))
    run.check("URL query removed", "q" not in query(page), page.url)
    run.shot("cleared")


def j_filters(run, page):
    base_sum = summary(page)
    run.shot("before")

    page.locator("#f-state").select_option("TX")
    wait_summary_change(page, base_sum)
    places = page.locator(f"{ROWS} td:nth-child(2) span:first-child").all_inner_texts()
    run.check("Location=Texas sets ?state=TX", query(page).get("state") == "TX", page.url)
    run.check("every shown row is in Texas", places and all(p.strip().endswith(", TX") for p in places),
              f"{len(places)} rows, e.g. {places[:3]}")
    run.shot("state-tx")

    s1 = summary(page)
    sector = page.locator("#f-sector option").nth(1).get_attribute("value")
    page.locator("#f-sector").select_option(sector)
    try:
        wait_summary_change(page, s1)
    except PWTimeout:
        pass  # same count is possible; the URL check below still proves the filter applied
    run.check(f"Sector={sector} recorded in URL", query(page).get("sector") == sector, page.url)
    run.shot("sector")

    s2 = summary(page)
    page.locator("#f-sector").select_option("")
    page.locator("#f-again").check()
    page.wait_for_function("() => new URLSearchParams(location.search).get('again') === '1'", timeout=10_000)
    run.check("Raised before sets ?again=1", query(page).get("again") == "1", page.url)
    run.check("Raised before narrows the Texas list", int(re.sub(r"\D", "", summary(page).split()[0]) or 0)
              <= int(re.sub(r"\D", "", s1.split()[0]) or 0), f"{s1} -> {summary(page)}")
    run.shot("raised-before")

    run.check("Reset filters button is shown", page.locator("#reset-btn").is_visible())
    page.locator("#reset-btn").click()
    page.wait_for_function("b => document.querySelector('#results-summary').textContent.trim() === b", arg=base_sum, timeout=10_000)
    run.check("Reset returns to defaults", summary(page) == base_sum and query(page) == {}, f"{summary(page)} | {page.url}")
    run.check("Reset clears the controls", page.locator("#f-state").input_value() == "" and not page.locator("#f-again").is_checked())
    run.shot("reset")


def j_detail(run, page):
    name = company(page, 0)
    page.locator(f'#tbody tr[data-i="0"] td:first-child .font-title').click()
    page.wait_for_selector("#drawer:not(.hidden)", timeout=10_000)
    run.check("clicking a row opens the detail panel", page.locator("#drawer").is_visible())
    run.check("panel title is the clicked company", page.locator("#drawer-title").inner_text().strip() == name,
              page.locator("#drawer-title").inner_text())
    sec = page.locator("#drawer-sec").get_attribute("href") or ""
    run.check("panel links to the SEC filing", "sec.gov" in sec, sec)
    people = page.locator("#drawer-people li").count()
    run.check("panel lists people on the Form D", people > 0, f"{people} people")
    run.check("panel shows facts", page.locator("#drawer-facts dt").count() > 0,
              ", ".join(page.locator("#drawer-facts dt").all_inner_texts()[:6]))
    run.shot("open")
    page.keyboard.press("Escape")
    page.wait_for_selector("#drawer", state="hidden", timeout=5_000)
    run.check("Escape closes the panel", not page.locator("#drawer").is_visible())

    page.locator(f'#tbody tr[data-i="1"]').focus()            # keyboard path: Enter on a focused row
    page.keyboard.press("Enter")
    page.wait_for_selector("#drawer:not(.hidden)", timeout=5_000)
    run.check("Enter on a focused row opens the panel", page.locator("#drawer-title").inner_text().strip() == company(page, 1))
    page.locator("#drawer-close").click()
    page.wait_for_selector("#drawer", state="hidden", timeout=5_000)
    run.check("Close button closes the panel", not page.locator("#drawer").is_visible())
    run.shot("closed")


def j_people(run, page):
    page.locator("#tab-people").click()
    page.wait_for_selector("#ptbody tr[data-i]", timeout=10_000)
    n = page.locator("#ptbody tr[data-i]").count()
    run.check("People tab lists people", n > 0, f"{n} rows, tab count {page.locator('#count-people').inner_text()}")
    run.check("URL has ?view=people", query(page).get("view") == "people", page.url)
    run.check("People tab is selected", page.locator("#tab-people").get_attribute("aria-selected") == "true")
    li = page.locator("#ptbody tr[data-i='0'] a[href*='linkedin.com']").get_attribute("href") or ""
    run.check("each person has a LinkedIn search link", "linkedin.com" in li, li[:120])
    run.shot("list")

    person = page.locator("#ptbody tr[data-i='0'] td:first-child .font-title").inner_text().strip()
    org = page.locator("#ptbody tr[data-i='0'] td:nth-child(2) span:first-child").inner_text().strip()
    page.locator("#f-q").fill(person)
    page.wait_for_function("p => new URLSearchParams(location.search).get('q') === p", arg=person, timeout=10_000)
    page.wait_for_selector("#ptbody tr[data-i]", timeout=10_000)
    names = page.locator("#ptbody tr[data-i] td:first-child .font-title").all_inner_texts()
    run.check("search finds the person in People", person in [x.strip() for x in names], f"{person}: {len(names)} rows")
    run.shot("search")

    page.locator("#ptbody tr[data-i] td:first-child .font-title", has_text=person).first.click()
    page.wait_for_selector("#drawer:not(.hidden)", timeout=10_000)
    run.check("clicking a person opens their company", page.locator("#drawer-title").inner_text().strip() == org,
              page.locator("#drawer-title").inner_text())
    run.check("panel lists that person", person in page.locator("#drawer-people").inner_text())
    run.shot("drawer")
    page.keyboard.press("Escape")


def j_map(run, page):
    page.locator("#tab-browse").click()
    page.wait_for_selector("#bwrap:not(.hidden)", timeout=10_000)
    page.wait_for_selector("#map-svg circle.bubble", timeout=20_000)
    run.check("URL has ?view=browse", query(page).get("view") == "browse", page.url)
    bubbles = page.locator("#map-svg circle.bubble").count()
    run.check("map draws job-market bubbles", bubbles > 0, f"{bubbles} bubbles; {page.locator('#map-summary').inner_text()[:120]}")
    run.check("Top job markets list filled", page.locator("#map-top li").count() > 0, page.locator("#map-top li").first.inner_text()[:80])
    run.check("trends table by month filled", page.locator("#btbody tr").count() > 0 and page.locator("#bth-group").inner_text() == "Month",
              f"{page.locator('#btbody tr').count()} rows")
    page.locator("#mapcard").scroll_into_view_if_needed()
    run.shot("metro")

    page.locator("[data-mapview=state]").click()
    page.wait_for_function("() => document.querySelector('#map-top-title').textContent === 'Top states'", timeout=10_000)
    run.check("States view pressed", page.locator("[data-mapview=state]").get_attribute("aria-pressed") == "true")
    run.check("States view recorded in URL", query(page).get("mapview") == "state", page.url)
    page.locator("[data-mapby=raised]").click()
    run.check("Size by Dollars recorded in URL", query(page).get("mapby") == "raised", page.url)
    page.locator("[data-by=state]").click()
    page.wait_for_function("() => document.querySelector('#bth-group').textContent === 'Location'", timeout=10_000)
    page.locator("#mapcard").scroll_into_view_if_needed()
    run.check("trends regroup by Location", page.locator("#bth-group").inner_text() == "Location", f"{page.locator('#btbody tr').count()} rows")
    run.shot("states-dollars-location")

    first = page.locator("#map-top li a[data-link]").first
    href = first.get_attribute("href") or ""
    first.click()
    page.wait_for_selector(ROWS, timeout=10_000)
    q = query(page)
    run.check("clicking a top state opens its company list", q.get("view", "companies") == "companies" and q.get("state"), page.url)
    st = q.get("state", "")
    places = page.locator(f"{ROWS} td:nth-child(2) span:first-child").all_inner_texts()
    run.check(f"listed companies are in {st}", places and all(p.strip().endswith(", " + st) for p in places), f"{len(places)} rows; link {href}")
    run.shot("drilldown")


def j_save(run, page):
    name = company(page, 0)
    btn = page.locator('#tbody tr[data-i="0"] [data-save]')
    run.check("row starts unsaved", btn.get_attribute("aria-pressed") == "false")
    run.check("Saved tab count starts at 0", page.locator("#count-saved").inner_text().strip() == "0")
    run.shot("before")
    btn.click()
    page.wait_for_function("() => document.querySelector('#count-saved').textContent.trim() === '1'", timeout=5_000)
    run.check("Save marks the row saved", page.locator('#tbody tr[data-i="0"] [data-save]').get_attribute("aria-pressed") == "true")
    stored = page.evaluate("() => JSON.parse(localStorage.getItem('fdt-saved') || '{}')")
    run.check("company stored in localStorage 'fdt-saved'", any(v.get("name") == name for v in stored.values()), json.dumps(stored)[:200])
    run.shot("saved-row")

    page.reload()
    wait_loaded(page)
    run.check("save survives a reload", page.locator("#count-saved").inner_text().strip() == "1")
    page.locator("#tab-saved").click()
    page.wait_for_selector(ROWS, timeout=10_000)
    run.check("Saved tab lists the company", company(page, 0) == name and rows(page) == 1, f"{rows(page)} row: {company(page, 0)}")
    run.check("URL has ?view=saved", query(page).get("view") == "saved", page.url)
    run.shot("saved-tab")

    page.locator(f'#tbody tr[data-i="0"] td:first-child .font-title').click()   # second entry point: the panel's Save button
    page.wait_for_selector("#drawer:not(.hidden)", timeout=5_000)
    run.check("panel Save button shows Saved", page.locator("#drawer-save").get_attribute("aria-pressed") == "true"
              and "Saved" in page.locator("#drawer-save").inner_text())
    page.locator("#drawer-save").click()
    page.wait_for_function("() => document.querySelector('#count-saved').textContent.trim() === '0'", timeout=5_000)
    run.check("panel Save button unsaves", page.locator("#drawer-save").get_attribute("aria-pressed") == "false")
    run.shot("unsaved-in-panel")
    page.keyboard.press("Escape")
    page.wait_for_selector("#empty-state:not(.hidden)", timeout=5_000)
    stored = page.evaluate("() => JSON.parse(localStorage.getItem('fdt-saved') || '{}')")
    run.check("Saved tab is empty again", rows(page) == 0 and stored == {}, page.locator("#empty-title").inner_text())
    run.shot("saved-empty")


JOURNEYS = {"search": j_search, "filters": j_filters, "detail": j_detail,
            "people": j_people, "map": j_map, "save": j_save}


def main(argv):
    names = list(JOURNEYS) if not argv or argv == ["all"] else argv
    bad = [n for n in names if n not in JOURNEYS]
    if bad:
        sys.exit(f"unknown journey {bad}; choose from {list(JOURNEYS)} or 'all'")
    run = Run()
    print(f"evidence -> {OUT}")
    with sync_playwright() as p:
        kind = os.environ.get("FDT_BROWSER", "chrome")
        browser = p.chromium.launch(channel=None if kind == "chromium" else "chrome",
                                    headless=os.environ.get("FDT_HEADED") != "1")
        for name in names:
            run.journey = name
            print(f"[{name}]")
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})   # fresh profile: no saved companies
            page = ctx.new_page()
            run.page = page
            page.on("console", lambda m, j=name: m.type == "error" and run.console.append(f"[{j}] console: {m.text}"))
            page.on("pageerror", lambda e, j=name: run.console.append(f"[{j}] pageerror: {e}"))
            page.on("requestfailed", lambda r, j=name: run.console.append(f"[{j}] requestfailed: {r.url} {r.failure}"))
            t = time.time()
            try:
                page.goto(BASE)
                wait_loaded(page)
                run.check("page loaded with data", rows(page) > 0, f"{summary(page)}; {page.locator('#updated').inner_text()}")
                JOURNEYS[name](run, page)
            except Exception as e:  # a timeout or missing element is a failed check, with a screenshot of where it stopped
                run.check("journey finished without error", False, f"{type(e).__name__}: {e}".splitlines()[0])
                try:
                    run.shot("error")
                except Exception:
                    pass
            print(f"  ({time.time() - t:.1f}s)")
            ctx.close()
        browser.close()

    (OUT / "report.json").write_text(json.dumps({"base": BASE, "journeys": names, "checks": run.checks}, indent=2))
    (OUT / "console.txt").write_text("\n".join(run.console) + "\n")
    failed = [c for c in run.checks if not c["pass"]]
    print(f"\n{len(run.checks) - len(failed)}/{len(run.checks)} checks passed. Evidence: {OUT}")
    if run.console:
        print(f"{len(run.console)} console errors or failed requests: see console.txt")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
