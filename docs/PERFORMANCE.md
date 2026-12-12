# Performance at 100,000 transactions

Measured on 2026-12-10 on one Linux x86-64 desktop (Fedora, Node 24). These are single runs, not
averages; expect different numbers on other hardware. The app run used software rendering under Xvfb,
which is slower than a real display.

## How to reproduce

| What | Command |
|---|---|
| Database work (release build) | `cargo test --release -p simple-budget-core perf_100k -- --ignored --nocapture` |
| Window-side calculations | `PERF=1 npx vitest run src/lib/perf.test.ts --silent=false` |
| The real app, optimized build, ~100k demo | `E2E_PERF=1 e2e/run.sh` |

The demo generator makes about 100k transactions at `SIMPLE_BUDGET_DEMO_SCALE=120` (24 months).

## Database (Rust, release build, SQLCipher 4.21 / SQLite 3.54.1)

| Operation | Time |
|---|---|
| Generate and import 24 months (~100k transactions, transfers matched, recurring found, daily balances) | 11 s |
| Recurring detection | 0.13 s |
| All split lines for charts (`facts`) | 0.16 s; 8 MB as JSON |
| Merchant list with counts | 0.05 s |
| Transactions grid: newest 100 with total | 0.11 s |
| Search "coffee" (4,862 matches) | 0.14 s |
| Sort by amount | 0.29 s |
| Review queue | 0.01 s |
| Change one transaction's category | 0.02 s |
| Re-categorize a merchant's whole history (4,946 rows) | 0.27 s |
| Export every transaction: CSV / Excel | 0.5 s (12 MB) / 2.2 s (4 MB) |
| Encrypted backup | 1.5 s (47 MB) |

## Window (TypeScript, Node; the webview's engine differs)

| Work | Time |
|---|---|
| Parse the facts payload | 55 ms |
| Budget status, 12 lines with rollover | 45 ms |
| Overview dashboard, 23 charts (includes building the 100k-row table once) | ~260 ms |
| Annual review dashboard, 8 charts | ~310 ms |
| Income and expenses dashboard, 8 charts | ~190 ms |
| Cash-flow forecast, 365 days | 4 ms |

## The app (optimized build, ~99.6k transactions)

| Action | Time |
|---|---|
| Create the demo profile | 18.6 s (one time) |
| Unlock to a drawn Overview | 1.6 s |
| Search the transactions | 0.3 s |
| Change one category, until every table has reloaded and the page redrawn | 0.54 s |
| Open Reports / Cash Flow / back to Overview | 0.2 s / <0.1 s / 0.2 s |

## Dashboards from Simple Viz (optimized build, ~99.9k transactions, measured 2026-12-12)

DuckDB-WASM in the window draws them (src/viz). The test dashboard has a total, spending by category
and spending by month, over the transactions table.

| Action | Time |
|---|---|
| Open one with nothing started yet (start the engine, load 100k transactions, 3 charts) | 8.2–8.9 s |
| Open one after unlocking, the engine having started in the background | 1.2 s |
| Open it again (the table already loaded) | 0.1 s |

Starting the engine, step by step: instantiate its WebAssembly in the worker 3.75 s (fetching the
33.7 MB file from the app takes about 0.5 s of that), load the json and icu extensions 0.5 s, define
Simple Viz's functions 0.5 s, insert the 100k rows 0.46 s. The rest of the first open is one-time
work in the window (loading the dashboard code, building the rows).

The engine starts in the background after unlocking when there are dashboards from Simple Viz, and
as soon as one is published, so the cold open above is the worst case, not the usual one.

## What changed because of these measurements

- Budget actuals are cached per period and scan only the date range they need (the Budget left tile
  went from 368 ms to 6 ms).
- Charts shift and truncate each distinct date once instead of once per row (Annual review 543 → ~310 ms).
- Merchant counts use one sequential pass (958 ms → 53 ms in the app) and the database keeps 32 MB of
  decrypted pages (facts 249 → 179 ms). Together they took a category edit from 1.63 s to 0.54 s.

## Known limits

- Every edit reloads all tables. At 100k that is about half a second; incremental updates would
  need a change feed from the database.
- Facts cross the bridge as JSON (8 MB at 100k). A binary columnar payload would cut parse time.
- A dashboard from Simple Viz shown instead of the Overview waits, right after unlocking, for the
  engine to start (several seconds above, less on a real display). Its WebAssembly is compiled again
  each time the app starts; the webview keeps no compiled copy.
- The engine's queries can't be stopped once started; each runs to its end or its 30-second limit.
