"""Local StockLens research service. Standard library only."""

from datetime import datetime, timezone
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import BoundedSemaphore, Lock
from time import monotonic, sleep, time
from urllib.request import Request, urlopen
from urllib.parse import parse_qs, quote, urlsplit
from subprocess import run, TimeoutExpired
from zoneinfo import ZoneInfo
import json
import os
import re

from market import build, companies
from scoring import score_request

ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT = json.loads((ROOT / "data" / "snapshot.json").read_text())
STATIC_FILES = {
    "/": ("index.html", "text/html"),
    "/index.html": ("index.html", "text/html"),
    "/StockLens-AI.html": ("index.html", "text/html"),
    "/styles.css": ("styles.css", "text/css"),
    "/snapshot.js": ("snapshot.js", "text/javascript"),
    "/forecast.js": ("forecast.js", "text/javascript"),
    "/app.js": ("app.js", "text/javascript"),
}
TICKER = re.compile(r"[A-Z0-9^][A-Z0-9.^=-]{0,19}", re.ASCII)
SEC_ID = os.getenv("STOCKLENS_SEC_CONTACT", "")
SEC_LOCK = Lock()
SEC_LAST = 0.0
SLOTS = BoundedSemaphore(5)
NY = ZoneInfo("America/New_York")


def fetch(url, sec=False):
    """Read provider JSON and pace SEC requests across worker threads."""
    global SEC_LAST
    if sec and not SEC_ID:
        raise ValueError(
            "Set STOCKLENS_SEC_CONTACT to your email to load SEC financials."
        )
    if sec:
        with SEC_LOCK:
            sleep(max(0, 0.22 - (monotonic() - SEC_LAST)))
            SEC_LAST = monotonic()
    ua = f"StockLens Research {SEC_ID}" if sec else "Mozilla/5.0 StockLens Research"
    try:
        reply = run(
            [
                "curl",
                "--silent",
                "--show-error",
                "--fail",
                "--proto",
                "=https",
                "--max-time",
                "8",
                "--max-filesize",
                "16000000",
                "--user-agent",
                ua,
                "--header",
                "Accept: application/json",
                url,
            ],
            capture_output=True,
            timeout=9,
        )
    except TimeoutExpired as exc:
        raise OSError("Provider request timed out.") from exc
    if reply.returncode:
        raise OSError("Provider request failed.")
    raw = reply.stdout
    if len(raw) > 16_000_000:
        raise ValueError("Provider response exceeded the size limit.")
    return json.loads(raw)


@lru_cache(maxsize=2)
def ticker_index(day):
    """Cache the SEC ticker-to-issuer map by market date."""
    raw = fetch("https://www.sec.gov/files/company_tickers.json", sec=True)
    return {item["ticker"]: item for item in raw.values()}


@lru_cache(maxsize=128)
def price_history(symbol, bucket):
    """Cache adjusted and unadjusted daily price history within a refresh window."""
    path = quote(symbol, safe="")
    data = fetch(
        f"https://query2.finance.yahoo.com/v8/finance/chart/{path}?range=2y&interval=1d"
    )
    return data["chart"]["result"][0]


def completed_market_sessions(bucket):
    """Use the reference ticker to identify completed US trading sessions."""
    ref = price_history("MSFT", bucket)
    now = datetime.now(NY)
    market_open_day = now.date().isoformat()
    sessions = [
        datetime.fromtimestamp(x, timezone.utc).date().isoformat()
        for x in ref["timestamp"]
    ]
    return [
        d
        for d in sessions
        if d < market_open_day or d == market_open_day and now.hour >= 16
    ]


def filings_for(cik):
    """Resolve recent annual and quarterly filings to their SEC URLs."""
    recent = fetch(f"https://data.sec.gov/submissions/CIK{cik:010d}.json", sec=True)[
        "filings"
    ]["recent"]
    rows = zip(
        recent["accessionNumber"],
        recent["primaryDocument"],
        recent["form"],
        recent["filingDate"],
        strict=True,
    )
    return [
        (
            acc,
            f"https://www.sec.gov/Archives/edgar/data/{cik}/{acc.replace('-', '')}/{quote(doc, safe='')}",
            form,
            filed,
        )
        for acc, doc, form, filed in rows
        if form in ("10-K", "10-Q", "20-F", "40-F") and doc
    ]


@lru_cache(maxsize=96)
def lookup(symbol, bucket):
    """Combine available prices, company facts, and source links for a ticker."""
    market_symbol = (
        symbol.replace(".", "-") if re.fullmatch(r"[A-Z]+\.[AB]", symbol) else symbol
    )
    chart = price_history(market_symbol, bucket)
    meta = chart["meta"]
    sessions = completed_market_sessions(bucket)
    as_of = sessions[-1]
    currency = meta["currency"]
    history = [
        [datetime.fromtimestamp(ts, timezone.utc).date().isoformat(), adj]
        for ts, adj in zip(
            chart["timestamp"],
            chart["indicators"]["adjclose"][0]["adjclose"],
            strict=True,
        )
        if adj is not None and adj > 0
    ]
    history = [row for row in history if row[0] <= as_of][-253:]
    dates = [
        datetime.fromtimestamp(ts, timezone.utc).date().isoformat()
        for ts in chart["timestamp"]
    ]
    closes = [
        (d, v)
        for d, v in zip(dates, chart["indicators"]["quote"][0]["close"], strict=True)
        if d <= as_of and v is not None and v > 0
    ]
    price_date, close = closes[-1]
    result = dict(
        symbol=symbol,
        name=meta.get("longName") or meta.get("shortName") or symbol,
        currency=currency,
        close=round(close, 2),
        priceDate=price_date,
        history=history,
        metrics=[None] * 5,
        market=f'https://finance.yahoo.com/quote/{quote(market_symbol, safe="")}/history/',
        issue=None,
    )
    try:
        issuer = ticker_index(as_of).get(symbol) or ticker_index(as_of).get(
            symbol.replace(".", "-")
        )
        if not issuer or currency != "USD":
            result["issue"] = (
                "Price history is available. Comparable USD SEC financial statements are unavailable for this ticker."
            )
            return result
        cik = int(issuer["cik_str"])
        suffix = f"CIK{cik:010d}.json"
        facts_url = f"https://data.sec.gov/api/xbrl/companyfacts/{suffix}"
        result["companyFacts"] = facts_url
        company_facts = fetch(facts_url, sec=True)
        filings = filings_for(cik)
        file_urls = {acc: url for acc, url, _, _ in filings}
        annual_url = next(
            (
                url
                for _, url, form, filed in filings
                if form in ("10-K", "20-F", "40-F") and filed <= as_of
            ),
            None,
        )
        result["filing"] = annual_url
        gaap = company_facts["facts"].get("us-gaap", {})
        tag = next(
            (
                t
                for t in (
                    "RevenueFromContractWithCustomerExcludingAssessedTax",
                    "Revenues",
                    "SalesRevenueNet",
                )
                if t in gaap
            ),
            None,
        )
        cfg = companies.get(symbol) or (
            issuer["title"].title(),
            tag,
            [],
            annual_url,
            "Annual filing",
            None,
            None,
        )
        metrics = build(
            market_symbol,
            cfg,
            source=company_facts,
            prices=chart,
            as_of=as_of,
            strict=False,
            filings=file_urls,
        )
        result.update(metrics, symbol=symbol, currency=currency)
        if result["priceDate"] < sessions[-4]:
            result["issue"] = (
                "Most recent price is more than three U.S. trading sessions old."
            )
        if result["eps"] <= 0:
            result["issue"] = (
                "Approximate trailing diluted EPS is nonpositive. P/E is unavailable."
            )
    except (KeyError, IndexError, TypeError, ValueError, AssertionError) as exc:
        result["issue"] = (
            str(exc)
            if str(exc).startswith("Set STOCKLENS")
            else "Comparable financial inputs could not be verified. Price history remains available."
        )
    except OSError:
        result["issue"] = (
            "SEC data is temporarily unavailable. Price history remains available."
        )
    return result


def latest_quotes(symbols):
    """Fetch configured Alpaca bid and ask quotes with server-side credentials."""
    key = os.getenv("APCA_API_KEY_ID")
    secret = os.getenv("APCA_API_SECRET_KEY")
    if not key or not secret:
        raise ValueError("Live quotes require Alpaca market data credentials.")
    feed = os.getenv("STOCKLENS_ALPACA_FEED", "iex")
    if feed not in ("iex", "sip"):
        raise ValueError("Choose iex or sip for the Alpaca feed.")
    query = quote(",".join(symbols), safe=",")
    request = Request(
        f"https://data.alpaca.markets/v2/stocks/quotes/latest?symbols={query}&feed={feed}",
        headers={"APCA-API-KEY-ID": key, "APCA-API-SECRET-KEY": secret},
    )
    with urlopen(request, timeout=7) as response:
        quotes = json.load(response)["quotes"]
    return {"feed": feed.upper(), "quotes": quotes}


class Handler(BaseHTTPRequestHandler):
    """Serve dashboard assets and dispatch requests to the JSON endpoints."""

    def send(self, status, data, kind):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        self.wfile.write(data)

    def json(self, status, value):
        self.send(
            status,
            json.dumps(value, allow_nan=False).encode(),
            "application/json; charset=utf-8",
        )

    def do_POST(self):
        if urlsplit(self.path).path != "/api/score":
            self.json(404, {"error": "Not found."})
            return
        if self.headers.get_content_type() != "application/json":
            self.json(415, {"error": "Send application/json."})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if not 1 <= length <= 8192:
            self.json(400, {"error": "Send a JSON body of up to 8192 bytes."})
            return
        self.connection.settimeout(5)
        try:
            payload = json.loads(self.rfile.read(length))
        except (ValueError, TimeoutError):
            self.json(400, {"error": "Could not read the JSON body."})
            return
        try:
            result = score_request(payload)
        except ValueError as exc:
            self.json(400, {"error": str(exc)})
            return
        self.json(200, result)

    def do_GET(self):
        route = urlsplit(self.path)
        if route.path in STATIC_FILES:
            filename, media_type = STATIC_FILES[route.path]
            self.send(
                200,
                (ROOT / "frontend" / filename).read_bytes(),
                f"{media_type}; charset=utf-8",
            )
        elif route.path == "/healthz":
            self.json(
                200,
                {
                    "status": "ok",
                    "snapshot": SNAPSHOT["asOf"],
                    "lookupEnabled": bool(SEC_ID),
                },
            )
        elif route.path == "/api/quotes":
            raw = parse_qs(route.query).get("symbols", [""])[0].split(",")
            if not 1 <= len(raw) <= 3 or any(
                not re.fullmatch(r"[A-Z][A-Z0-9.]{0,9}", ticker) for ticker in raw
            ):
                self.json(400, {"error": "Select up to three supported U.S. symbols."})
                return
            if not SLOTS.acquire(blocking=False):
                self.json(503, {"error": "Quote service is busy."})
                return
            try:
                self.json(200, latest_quotes(raw))
            except ValueError as exc:
                self.json(503, {"error": str(exc)})
            except (OSError, KeyError, TypeError):
                self.json(
                    502,
                    {
                        "error": "Alpaca quotes are unavailable. Check your credentials and feed access."
                    },
                )
            finally:
                SLOTS.release()
        elif route.path == "/api/stock":
            raw = parse_qs(route.query).get("ticker", [""])
            symbol = raw[0].strip().upper()
            if len(raw) != 1 or not TICKER.fullmatch(symbol):
                self.json(
                    400, {"error": "Enter a valid ticker, for example AAPL or BRK.B."}
                )
                return
            if not SLOTS.acquire(blocking=False):
                self.json(503, {"error": "Data service is busy. Try again shortly."})
                return
            try:
                data = lookup(symbol, int(time() // 900))
                self.json(200, data)
            except (OSError, KeyError, ValueError, IndexError, TypeError):
                self.json(
                    502,
                    {
                        "error": "Could not load this ticker. Verify its exchange suffix or retry when the price provider is available."
                    },
                )
            finally:
                SLOTS.release()
        else:
            self.json(404, {"error": "Not found."})


if __name__ == "__main__":
    port = int(os.getenv("PORT", "8792"))
    bind = os.getenv("BIND_ADDRESS", "127.0.0.1")
    print(f"StockLens running at http://{bind}:{port}", flush=True)
    ThreadingHTTPServer((bind, port), Handler).serve_forever()
