# Broadband Analyst

An AI analyst for seven years of US internet speed tests. Ask a question in plain English and it writes SQL and Python, runs them, reads the results and explains what it found. Every step, the code behind it, and the tokens and time it took are shown on the page.

Live at https://edwar281.github.io/public/ai-analyst/

**Author:** Will Edwards, PhD. Assisted by Claude.

## Architecture

```
browser (GitHub Pages) ──> Cloudflare Worker ──> Gemini API (free tier)
   │                        holds the API key
   └── Web Worker: Pyodide (Python + DuckDB in WebAssembly) with the Ookla tables
```

| Piece | Job |
|---|---|
| `index.html`, `app.js` | The page and the agent loop. It sends the conversation to the Worker, runs each step the model asks for, sends the results back, and streams every step to the screen. |
| `sandbox.js`, `runtime.py` | The code runner. A Web Worker loads Pyodide with DuckDB, pandas and matplotlib, puts the four tables in memory, and runs each SQL query or Python snippet. Python variables carry over between the steps of one question and are cleared for the next. The page stops the runner and starts a new one if a step runs past 30 seconds. scipy, statsmodels and plotly load the first time the code needs them, and Plotly charts are drawn on the page with Plotly.js, so visitors can hover and zoom. |
| `worker/worker.js` | A Cloudflare Worker that keeps the Gemini key off the page. It adds the system prompt and the two tool definitions, checks the request, applies a per-visitor limit, and only answers pages on the allowed origins. |
| `saved-runs.json` | Saved live runs of the six example questions, so a click replays instantly and costs nothing. |

The model has two tools: `run_sql` (one DuckDB query) and `run_python` (with `sql()`, `show()`, Plotly for interactive charts, and matplotlib). It sees up to 30 rows of each result plus any printed output, and gets errors back so it can fix its own code. Each question is capped at 8 steps.

Because the AI-written code runs in the visitor's own browser tab, no server ever executes it.

## Data

Built from the [Closing the Broadband Gap](../ookla-broadband/) pipeline: Speedtest by Ookla open data (594M tests, Q1 2019 to Q2 2026) assigned to counties and summarized by quarter.

| Table | Rows | Contents |
|---|---|---|
| `counties` | 3,233 | Population, land area, density, USDA rurality code, median household income |
| `county_quarterly` | 187,713 | Tests, median download and upload, latency, share meeting FCC 100/20, by county, quarter and network |
| `area_quarterly` | 300 | The same measures nationally and by rurality group |
| `disruptions` | 17 | County-quarters where test volume surged while speeds fell |

To rebuild: run `make panel` in `ookla-broadband/`, then `python data/build_data.py ../ookla-broadband data/parquet`.

## Setting it up

1. **Worker.** In the Cloudflare dashboard, create a Worker, replace its code with `worker/worker.js` and deploy. Under Settings > Variables and Secrets, add `GEMINI_API_KEY` as a secret (a key from [Google AI Studio](https://aistudio.google.com/apikey) in a project without billing stays on the free tier). Optional: `GEMINI_MODELS` (models to try in order, default `gemini-flash-latest,gemini-flash-lite-latest`), and `ALLOWED_ORIGINS` if the page moves to another domain.
   To deploy updates automatically instead, add `CLOUDFLARE_API_TOKEN` (the "Edit Cloudflare Workers" token template) and `CLOUDFLARE_ACCOUNT_ID` as GitHub repository secrets. The workflow then runs `wrangler deploy` with `worker/wrangler.jsonc` after the tests pass.
2. **Page.** Put the Worker's URL in `config.js`. GitHub Pages serves the folder as it is.
3. **Example answers.** In GitHub, Actions > ai-analyst > Run workflow with `record` runs the six example questions live and commits `saved-runs.json`. Choose `evals` instead to score the analyst (see Evals below).

To try it locally: `node tests/serve.mjs`, then open http://localhost:8000/.

## Evals

[`evals/`](evals/) measures how often the analyst is right, and the [results page](https://edwar281.github.io/public/ai-analyst/evals/) shows the scores by model.

| Piece | Job |
|---|---|
| `questions.json` | 31 questions across lookups, trends, rankings, aggregation, statistics, outage flags and out-of-scope asks, each with the SQL that answers it |
| `build_truth.py`, `truth.json` | Runs that SQL with DuckDB on the same Parquet tables the agent queries, so the answer key is computed, not typed |
| `grade.mjs` | Deterministic checks: a number within tolerance, the right counties or states, the right quarter, or a decline for questions the data can't answer |
| `run.mjs` | Drives the real page in a headless browser, asks each question with a chosen model, grades the answer and saves `results.json` with steps, tokens, time and the code the agent ran |
| `score.mjs`, `index.html`, `scorecard.js` | The scorecard: accuracy overall and by kind of question, median steps and seconds, tokens, and cost per 100 questions at Gemini's list prices (`prices.json`) |

A run counts for a model only when that model answered it; when the free tier is busy and the Worker falls back to another model, the run is saved but left out of the score. Re-running skips questions that already have a counted answer, so a run cut short by the daily quota can be finished the next day.

To run the evals: in GitHub, Actions > ai-analyst > Run workflow, choose `evals`. Locally: `node evals/run.mjs` (needs Playwright). After the data is rebuilt, refresh the answer key with `python evals/build_truth.py data/parquet evals/questions.json evals/truth.json`.

## Tests

```bash
node --test tests/worker.test.mjs     # the Worker: CORS, validation, limits, error handling
node --test tests/grade.test.mjs      # the eval grader and scorecard
node tests/e2e.mjs                    # a real browser: Pyodide, DuckDB, timeouts and the agent loop
node tests/evals.e2e.mjs              # the eval runner and results page, against a scripted Worker
```

The browser tests use a scripted stand-in for Gemini, so they need no API key. GitHub Actions runs all four on every change.

## Costs and limits

GitHub Pages, Cloudflare Workers and Gemini's free tier cost nothing. The Worker limits each visitor to 12 model calls a minute, and Gemini's free-tier quota caps the daily total. When Flash is busy or rate-limited, the Worker falls back to Flash-Lite, which has its own quota; when both are out, visitors are told to try the saved examples. On the free tier Google may use prompts to improve its products, which is acceptable here because everything sent is public data.

## Data license

Data: Speedtest® by Ookla® Global Fixed and Mobile Network Performance Maps, CC BY-NC-SA 4.0. USDA ERS Rural-Urban Continuum Codes and US Census data are public domain.
