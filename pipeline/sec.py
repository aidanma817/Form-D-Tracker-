"""Small helper for polite requests to SEC EDGAR.

The SEC asks every automated client to (1) send a User-Agent that says who you
are and (2) stay under 10 requests per second. Both are handled here.
"""
import os
import time
import urllib.request
import urllib.error

USER_AGENT = os.environ.get("SEC_USER_AGENT", "form-d-tracker (open-source project; set SEC_USER_AGENT)")
MIN_GAP = 0.2  # seconds between requests -> at most 5 per second (SEC limit is 10)
_last = 0.0


def get(url, retries=4, missing=(404,)):
    """Download a URL and return its bytes, or None if it does not exist.

    `missing` lists the HTTP codes that mean "no such file". EDGAR answers 403,
    not 404, for a daily index that doesn't exist (weekends, holidays).
    """
    global _last
    for attempt in range(retries):
        wait = MIN_GAP - (time.time() - _last)
        if wait > 0:
            time.sleep(wait)
        _last = time.time()
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept-Encoding": "identity"})
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return resp.read()
        except urllib.error.HTTPError as e:
            if e.code in missing:
                return None
            if e.code in (403, 429, 500, 502, 503, 504) and attempt < retries - 1:
                # 403 here usually means "slow down": SEC rate limiting
                time.sleep(30 * (attempt + 1))  # back off and try again
                continue
            raise
        except (urllib.error.URLError, TimeoutError):
            if attempt < retries - 1:
                time.sleep(2 ** attempt * 5)
                continue
            raise
