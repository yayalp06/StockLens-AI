"""Build comparable trailing metrics from SEC facts and adjusted daily prices."""

from pathlib import Path
from datetime import date, datetime, timezone
import json, statistics, math, sys

cutoff = "2026-11-20"
root = Path(sys.argv[1] if len(sys.argv) > 1 else "work/market")
# Saved issuers and curated filing risk excerpts used in the demo.
companies = {
    "MSFT": (
        "Microsoft",
        "RevenueFromContractWithCustomerExcludingAssessedTax",
        ["LongTermDebtCurrent", "LongTermDebtNoncurrent"],
        "https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/msft-20260630.htm",
        "Item 1A",
        "Microsoft reports that security breaches and cyberattacks could disrupt its business and harm customer trust.",
        "cybersecurity",
    ),
    "ADBE": (
        "Adobe",
        "Revenues",
        ["DebtCurrent", "LongTermDebt"],
        "https://www.sec.gov/Archives/edgar/data/796343/000079634326000156/adbe-20260828.htm",
        "Part II, Item 1A",
        "Adobe reports growing competition from companies offering generative and agentic AI capabilities.",
        "competition",
    ),
    "CRM": (
        "Salesforce",
        "RevenueFromContractWithCustomerExcludingAssessedTax",
        ["LongTermDebtCurrent", "LongTermDebtNoncurrent"],
        "https://www.sec.gov/Archives/edgar/data/1108524/000110852426000060/crm-20260131.htm",
        "Item 1A",
        "Salesforce reports evolving regulations on privacy, cybersecurity, data sovereignty and cross-border data transfers.",
        "regulation",
    ),
    "ADSK": (
        "Autodesk",
        "RevenueFromContractWithCustomerExcludingAssessedTax",
        ["NotesPayableCurrent", "LongTermNotesPayable", "ShortTermBorrowings"],
        "https://www.sec.gov/Archives/edgar/data/769397/000076939726000061/adsk-20260731.htm",
        "Part II, Item 1A",
        "Autodesk says debt service obligations may affect its financial condition and operating cash flows.",
        "debt",
    ),
    "NOW": (
        "ServiceNow",
        "RevenueFromContractWithCustomerExcludingAssessedTax",
        ["LongTermDebt", "ShortTermBorrowings"],
        "https://www.sec.gov/Archives/edgar/data/1373715/000137371526000041/now2025ars.pdf",
        "Item 1A",
        "ServiceNow reports that security incidents at the company or its providers may lead to customer losses or significant liabilities.",
        "cybersecurity",
    ),
}


def days(first, last):
    return (date.fromisoformat(last) - date.fromisoformat(first)).days + 1


def build(
    symbol, config, source=None, prices=None, as_of=cutoff, strict=True, filings=None
):
    """Align fiscal observations and produce a dashboard-ready company record."""
    name, revenue, debt_tags, evidence, section, summary, topic = config
    source = source or json.loads((root / f"{symbol}.json").read_text())
    facts = source["facts"]["us-gaap"]

    def observations(tag, unit="USD"):
        return [
            r
            for r in facts[tag]["units"][unit]
            if r["form"] in ("10-K", "10-Q")
            and r["filed"] <= as_of
            and r["end"] <= as_of
        ]

    assets = observations("Assets")

    def latest(items):
        return max(items, key=lambda r: (r["end"], r["filed"], r["accn"]))

    balance = latest(assets)
    annual = latest([r for r in assets if r["form"] == "10-K"])
    current = balance["end"]

    # Match duration facts to the filing accession and the expected fiscal period.
    def facts_at(tag, unit, anchor, period, prior=()):
        items = [
            r
            for r in observations(tag, unit)
            if r["accn"] == anchor["accn"] and "start" in r
        ]
        fresh = [
            r
            for r in items
            if r["end"] == anchor["end"]
            and period[0] <= days(r["start"], r["end"]) <= period[1]
        ]
        now = max(fresh, key=lambda r: days(r["start"], r["end"]))
        out = [now]
        for year in prior:
            earlier = [
                r
                for r in items
                if 350 * year <= days(r["end"], now["end"]) <= 380 * year
                and abs(days(r["start"], r["end"]) - days(now["start"], now["end"]))
                <= 9
            ]
            assert len({(r["start"], r["end"], r["val"]) for r in earlier}) == 1, (
                symbol,
                tag,
                earlier,
            )
            out.append(earlier[0])
        return [
            dict(
                start=r["start"],
                end=r["end"],
                value=r["val"],
                accession=r["accn"],
                tag=tag,
            )
            for r in out
        ]

    q = 0 if balance["form"] == "10-K" else int(balance["fp"][-1])
    ytd_bounds = (q * 90 - 12, q * 92 + 12)
    prior_q = (
        latest(
            [
                r
                for r in assets
                if r["form"] == "10-Q"
                and r["fp"] == balance["fp"]
                and 350 <= days(r["end"], current) <= 380
                and r["filed"] < annual["filed"]
            ]
        )
        if q
        else None
    )
    triplets = {}
    for label, tag, unit in [
        ("Revenue", revenue, "USD"),
        ("Operating income", "OperatingIncomeLoss", "USD"),
        ("Diluted EPS", "EarningsPerShareDiluted", "USD/shares"),
    ]:
        fiscal = facts_at(
            tag, unit, annual, (350, 380), (1,) if label == "Revenue" else ()
        )
        ytd = facts_at(tag, unit, balance, ytd_bounds, (1,)) if q else []
        triplets[label] = [*fiscal, *ytd]
        if label == "Revenue" and q:
            older = facts_at(tag, unit, prior_q, ytd_bounds, (1,))[1]
            triplets[label].append(older)

    # Use balance-sheet facts from the same filing and reporting date.
    def instant(tag):
        matches = [
            r
            for r in observations(tag)
            if r["end"] == current and r["accn"] == balance["accn"] and "start" not in r
        ]
        assert len({r["val"] for r in matches}) == 1, (symbol, tag, matches)
        return dict(
            tag=tag, value=matches[0]["val"], accession=balance["accn"], end=current
        )

    def available(tag):
        return tag in facts and any(
            r["end"] == current and r["accn"] == balance["accn"] and "start" not in r
            for r in observations(tag)
        )

    if not debt_tags:
        if available("LongTermDebtCurrent") and available("LongTermDebtNoncurrent"):
            debt_tags = ["LongTermDebtCurrent", "LongTermDebtNoncurrent"]
        else:
            # Generic issuers need an unambiguous current and noncurrent debt mapping.
            debt_tags = []
        if debt_tags and available("ShortTermBorrowings"):
            debt_tags.append("ShortTermBorrowings")
    debt = [instant(tag) for tag in debt_tags]
    short = (
        [
            r
            for r in observations("ShortTermBorrowings")
            if r["end"] == current and r["accn"] == balance["accn"]
        ]
        if "ShortTermBorrowings" in facts
        else []
    )
    assert (
        not debt_tags
        or not any(r["val"] for r in short)
        or "ShortTermBorrowings" in debt_tags
    )
    prices = (
        prices
        or json.loads((root / f"{symbol}-prices.json").read_text())["chart"]["result"][
            0
        ]
    )
    assert prices["meta"]["symbol"] == symbol and prices["meta"]["currency"] == "USD"
    rows = [
        (datetime.fromtimestamp(ts, timezone.utc).date().isoformat(), close, adj)
        for ts, close, adj in zip(
            prices["timestamp"],
            prices["indicators"]["quote"][0]["close"],
            prices["indicators"]["adjclose"][0]["adjclose"],
            strict=True,
        )
    ]
    rows = [r for r in rows if r[0] <= as_of][-253:]
    assert (
        len(rows) == 253
        and (not strict or rows[-1][0] == as_of)
        and len(set(r[0] for r in rows)) == 253
        and all(
            math.isfinite(r[1]) and math.isfinite(r[2]) and r[1] > 0 and r[2] > 0
            for r in rows
        )
    )
    # Annualize volatility from the 252 daily returns in 253 adjusted closes.
    vol = (
        statistics.stdev(rows[i][2] / rows[i - 1][2] - 1 for i in range(1, len(rows)))
        * math.sqrt(252)
        * 100
    )

    def vals(label):
        return [r["value"] for r in triplets[label]]

    # Bridge the last annual totals with matching year-to-date observations.
    fy, old_fy, *bridge = vals("Revenue")
    rev = fy + bridge[0] - bridge[1] if q else fy
    prev = old_fy + bridge[1] - bridge[2] if q else old_fy

    def ttm(label):
        a, *bridge = vals(label)
        return a + bridge[0] - bridge[1] if q else a

    eps = ttm("Diluted EPS")
    close = round(rows[-1][1], 2)
    metrics = [
        100 * (rev / prev - 1),
        100 * ttm("Operating income") / rev,
        100 * sum(x["value"] for x in debt) / balance["val"] if debt else None,
        close / eps if eps > 0 else None,
        vol,
    ]
    print(
        symbol,
        "period",
        current,
        "close",
        close,
        "metrics",
        metrics,
        "EPS",
        eps,
        "debt",
        [x["value"] for x in debt],
        file=sys.stderr,
    )
    return dict(
        symbol=symbol,
        name=name,
        metrics=metrics,
        period=current,
        filed=balance["filed"],
        accession=balance["accn"],
        priceDate=rows[-1][0],
        close=close,
        history=[[r[0], round(r[2], 4)] for r in rows],
        issue=(
            None
            if debt
            else "Current and noncurrent funded debt could not be mapped reliably."
        ),
        eps=round(eps, 8),
        assets=instant("Assets"),
        debt=debt,
        facts=triplets,
        seriesStart=rows[0][0],
        returnCount=len(rows) - 1,
        revenue=rev,
        priorRevenue=prev,
        operatingIncome=ttm("Operating income"),
        filing=(filings or {}).get(balance["accn"])
        or f"https://www.sec.gov/Archives/edgar/data/{source['cik']}/{balance['accn'].replace('-','')}/{symbol.lower()}-{current.replace('-','')}.htm",
        companyFacts=f"https://data.sec.gov/api/xbrl/companyfacts/CIK{source['cik']:010d}.json",
        risk=dict(url=evidence, section=section, summary=summary, topic=topic),
        market=f"https://finance.yahoo.com/quote/{symbol}/history/",
    )


if __name__ == "__main__":
    snapshot = dict(
        asOf=cutoff,
        scoreVersion="1.0",
        companies=[build(k, v) for k, v in companies.items()],
    )
    print(json.dumps(snapshot, indent=2, allow_nan=False))
