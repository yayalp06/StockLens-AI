# StockLens AI

**Yahmeania Powell · ITAI 3378**

StockLens AI is a stock research dashboard that compares up to three companies, scores fundamentals under a selected risk profile, and explains its 20-session price forecasts.

## Start here

| Order | Open | What you’ll find |
| --- | --- | --- |
| 1 | [Project proposal](docs/01-Project-Proposal.docx) | The original objectives and scope |
| 2 | [Proposal slides](docs/02-Proposal-Slides.pptx) | The original pitch and planned approach |
| 3 | [Final presentation](docs/03-Final-Presentation.pptx) | The working dashboard, full-stack architecture, model, and Risks & Strategies slide |
| 4 | [Original demo guide](docs/04-Original-Demo-Guide.pdf) | Presentation notes and the original demo walkthrough. Use the launch command below for this repository. |
| 5 | [Code walkthrough](docs/05-Code-Walkthrough.md) | Source files in review order, API examples, scoring rules, and forecast checks |

## Run the current project

From the folder containing this README, run:

```sh
python3 backend/server.py
```

Open [StockLens AI](http://127.0.0.1:8792). The backend uses Python 3.10+ and the standard library. The bundled demo works with saved data and needs no API keys. To run the offline version, open `frontend/index.html` directly in a modern browser.

### Try the demo

1. Select Salesforce (CRM) in the comparison. The saved data shows **70/100** on **Balanced** and **80/100** on **Growth**.
2. Open **Score breakdown** to see the five metrics and their weights. In server mode, **Python backend scoring** confirms that the browser received the API result.
3. Change **Data scenario** to **Stale price**. The selected company’s fundamentals result becomes **Insufficient information** and its forecast is **Withheld**.
4. Restore **Normal data** and open **Filing evidence** to see the source behind the saved company summary.

## Repository layout

| Folder | Contents |
| --- | --- |
| [`frontend/`](frontend/) | HTML layout, CSS styles, JavaScript dashboard and forecast model, and offline starter data |
| [`backend/`](backend/) | Python HTTP server, fundamentals rubric, and market and filing data processing |
| [`data/`](data/) | Reference market snapshot dated November 20, 2026 |
| [`docs/`](docs/) | Proposal, presentations, demo guide, and code walkthrough |

For optional provider configuration and sample API requests, see [the code walkthrough](docs/05-Code-Walkthrough.md).
