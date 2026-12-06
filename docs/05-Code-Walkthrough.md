x# StockLens AI code walkthrough

## 1. Follow the page from the browser to Python

Start the app with `python3 backend/server.py` and open [localhost](http://127.0.0.1:8792). Python serves the dashboard and its assets. The browser loads the saved companies, the forecast model, and the dashboard code in that order. Changing the risk profile or the selected company updates the comparison and sends updated scoring inputs to the backend.

| Read in order | Source | What to look for |
| --- | --- | --- |
| 1 | [`frontend/index.html`](../frontend/index.html) | Find the comparison controls, chart, forecast table, and score breakdown by their element IDs. |
| 2 | [`frontend/app.js`](../frontend/app.js) | Read `reset()`, `snapshot()`, and `scoreCompanies()` to follow the saved demo state, simulated scenarios, and scoring request. `render()` updates the comparison. |
| 3 | [`backend/server.py`](../backend/server.py) | Find `Handler.do_GET()` for assets, research, and quotes. Find `Handler.do_POST()` for the scoring API. |
| 4 | [`backend/scoring.py`](../backend/scoring.py) | Follow `score_request()` into `score_company()` to see validation, scoring, and labels. |
| 5 | [`backend/market.py`](../backend/market.py) | Read `build()` to see how SEC filing facts and adjusted closes become comparable metrics. |
| 6 | [`frontend/forecast.js`](../frontend/forecast.js) | Read `learn()`, then `features()` and `fitDirection()` to see how historical prices produce a direction estimate. |
| 7 | [`frontend/styles.css`](../frontend/styles.css), [`frontend/snapshot.js`](../frontend/snapshot.js), and [`data/snapshot.json`](../data/snapshot.json) | See the dashboard styles, browser-ready saved data, and reference market snapshot. |

## 2. Follow one scoring request

The browser builds a row for each selected company. A row contains five metrics, an ownership flag, and an optional data issue. The demo scenario applies to the company whose details are open. Python validates the payload, assigns each metric 0, 50, or 100 rubric points, and applies the profile weights.

| Input | Balanced | Conservative | Growth |
| --- | ---: | ---: | ---: |
| Revenue growth | 20% | 10% | 35% |
| Operating margin | 20% | 20% | 20% |
| Funded debt / assets | 20% | 30% | 10% |
| Trailing P/E | 20% | 15% | 20% |
| Annualized volatility | 20% | 25% | 15% |

A score of 75 or more yields **Buy candidate**. A score of 45 to below 75 yields **Hold** for an owned stock or **Watch** for an unowned stock. A score below 45 yields **Consider Selling** or **Avoid under these criteria**, respectively. A flagged issue, missing metric, or unavailable P/E yields **Insufficient information** and a null score. The offline JavaScript rubric uses the same bands and weights.

With the backend running, this request sends a complete sample row:

```sh
curl -sS http://127.0.0.1:8792/api/score \
  -H 'Content-Type: application/json' \
  --data '{"profile":"Balanced","companies":[{"metrics":[15,22,25,28,32],"owned":false,"issue":null}]}'
```

The expected points are `[100, 100, 100, 50, 50]`, for a score of `80` and a **Buy candidate** label. Set `issue` to `"Price is stale."` in the same request to see the score withheld.

## 3. Read the forecast separately

JavaScript builds momentum features from 5-, 20-, and 60-session price changes and adds 20-session volatility. A regularized logistic regression estimates whether the adjusted closing price will be higher 20 sessions later. Historical test windows use only training outcomes known by each test date.

The dashboard requires at least five test windows and accuracy above the majority-direction baseline before it displays a signal. Stale prices or a failed model check yield **Withheld**. The upside estimate is uncalibrated, and the historical check excludes trading costs. In `app.js`, `fundamentalsReason()` and `forecastReason()` explain the two outputs. `brokerAnswer()` matches questions to dashboard results and curated filing summaries.

## 4. Trace market and filing data

| Route | Purpose |
| --- | --- |
| `GET /healthz` | Reports server status, snapshot date, and whether SEC lookup is configured. |
| `POST /api/score` | Scores up to three company rows using one risk profile. |
| `GET /api/stock?ticker=AAPL` | Retrieves daily price history and returns comparable SEC inputs when available. |
| `GET /api/quotes?symbols=MSFT,CRM` | Retrieves live bid and ask quotes when Alpaca access is configured. |

The market module matches filing observations by accession and reporting period. For interim filings, it estimates the trailing twelve months by adding current year-to-date amounts to the last annual total and subtracting the comparable prior year-to-date amounts. It computes volatility from the daily returns in 253 adjusted closes.

Optional live lookup requires internet access and `curl`. Set `STOCKLENS_SEC_CONTACT` to a contact email for SEC requests. Live quotes use `APCA_API_KEY_ID` and `APCA_API_SECRET_KEY`. Set `STOCKLENS_ALPACA_FEED` to `iex` or `sip` depending on your account access. Set these values in the server environment and keep them out of Git.
