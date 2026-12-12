# Architecture

Simple Budget is a [Tauri 2](https://tauri.app) desktop app: a Rust backend that owns the data and
every secret, and a React window that shows it. There is no server.

```
crates/core      simple-budget-core: database, keys, Plaid, import/export, categorization (no UI)
crates/presence  Touch ID / Windows Hello presence check (the only unsafe code, macOS only)
src-tauri        thin Tauri app: IPC commands, app state, updater, window
src              React UI: pages, the chart builder, and the TypeScript finance engine
e2e              end-to-end tests that drive the real app (tauri-driver, Xvfb)
packaging        Arch PKGBUILD
scripts          release helpers (version check, update feeds, update rehearsal)
```

## Data flow

```
                      ┌────────────── Rust backend (crates/core + src-tauri) ──────────────┐
 Plaid /transactions/ │                                                                    │
 sync, /accounts/get ─┼─▶ plaid::map ─┐                                                    │
                      │               ├─▶ ingest::apply ─▶ SQLite/SQLCipher (budget.db)    │
 CSV/Excel/OFX/JSON ──┼─▶ import ─────┘    (one transaction: raw rows, merchants,          │
                      │                     categories, transfer matching, recurring)      │
                      │                                       │                            │
 your edits ──────────┼─▶ edit (validated) ───────────────────┤                            │
                      │                                       ▼                            │
                      │                     views: accounts, transactions, the fact table  │
                      └───────────────────────────────────────┼────────────────────────────┘
                                                              │ JSON over Tauri IPC
                      ┌───────────── window (React) ──────────▼────────────────────────────┐
                      │ store (zustand) ─▶ lib/finance, budget, forecast, goals, debt,     │
                      │                    query (charts) ─▶ pages and dashboards          │
                      │ exports: rows ─▶ backend writer (CSV/XLSX/JSON);                   │
                      │          charts ─▶ PNG/PDF built in the window, saved by backend   │
                      └────────────────────────────────────────────────────────────────────┘
```

1. **Everything enters through `ingest::apply`.** Plaid sync and file imports produce the same batch
   (accounts, added, modified and removed transactions, balances, holdings, liabilities). It's applied
   in one database transaction. That's also where merchants are normalized, categories assigned
   (your edits > rules > your past choice for the merchant > Plaid's category > Uncategorized),
   transfers and card payments matched, and pending transactions carried over to posted ones with
   your edits intact. There is no provider trait: a new provider only has to produce a batch.
2. **Raw and user layers are separate.** `txn_raw` keeps what the bank or file said; `txn` holds
   your category, kind, merchant, notes, splits and tags. Syncs update the raw layer; your edits
   are never overwritten.
3. **Money is integer cents** (`i64` in Rust, plain numbers in TypeScript, exact below 2^53). Plaid
   amounts are parsed from their JSON text, not through floating point, and their sign is flipped
   in one function.
4. **Reading:** the backend returns small typed views, plus one "fact table" with a row per
   transaction or split line, already resolved to category, kind, merchant and account. The
   TypeScript engine in `src/lib` calculates every total from it: Overview, budgets, cash-flow
   forecasts, goals, debt plans, net worth and every chart. One engine means one set of rules
   ([docs/CALCULATIONS.md](docs/CALCULATIONS.md)) and one place to test them.
5. **Writing:** every change is a command that validates its input and runs in a transaction, then
   the window reloads (about half a second at 100,000 transactions, see
   [docs/PERFORMANCE.md](docs/PERFORMANCE.md)).

## Backend

* `db` opens SQLCipher databases (raw 256-bit key, WAL, `secure_delete`, temporary tables in
  memory), runs forward-only migrations with a backup copy first, and seeds categories.
* `keys` is the key hierarchy: keychain, Argon2id-sealed password/recovery/PIN copies, the biometric
  keychain copy. `session` opens and closes a profile; dropping the session zeroizes the key.
* `plaid` is the client (`reqwest` with rustls, retries with backoff on rate limits and server
  errors, typed error codes with plain-language hints), Hosted Link token creation and polling,
  `/transactions/sync` with a cursor (saved only after the last page, restarted if Plaid reports a
  change during pagination), and the Trial counter (`usage`).
* `categorize` (merchant cleanup, rules with AND/OR conditions), `transfers`, `recurring` (interval
  and amount detection, price changes).
* `import` (CSV, Excel, OFX/QFX 1.x and 2.x, our JSON), `export` (CSV/XLSX/JSON writer with the
  formula guard), `backup` (SQLCipher `sqlcipher_export` with a separate password, restore checks,
  schedules), `demo` (a seeded generator for two years of made-up data).
* `suite` (core) and `src-tauri/src/suite.rs` are the Simple Suite link
  ([docs/SIMPLE_SUITE_LINK.md](docs/SIMPLE_SUITE_LINK.md)): a socket (a named pipe on Windows) only this
  user can open, pairing approved in the window, tokens kept as SHA-256, a fixed set of requests
  passed to the window, whose `src/lib/suite.ts` answers with the chart sources' tables. The backend
  never computes figures for it, so they can't disagree with the app.
* `vizdash` (core) keeps dashboards from Simple Viz: each one's package (its design: charts,
  calculated fields, filters, pages, never data) with the latest 50 revisions, saved only if the
  revision it was based on is still the latest. Publishing arrives over the link (the `dashboards`
  scope); the window checks every package with the shared core before the backend keeps it.
* `src-tauri` holds the commands. `build.rs` lists them (`COMMANDS`) and generates the window's
  permission file from that list, so the window can call nothing else. Secrets never appear in a
  command's result.

## Window

* `src/app`: the shell (sidebar, title bar, command palette, shortcuts), the lock screen, the Plaid
  setup and connect dialogs, the import wizard, the chart builder and dashboard grid, updates.
* `src/pages`: one file per page.
* `src/lib`: the pure TypeScript engine with its tests (`*.test.ts`): `finance` (spending, income,
  net worth), `budget`, `forecast` (with what-if scenarios), `goals`, `debt` (amortization,
  snowball, avalanche), `invest`, `recurring`, `query` (grouping and comparisons for charts),
  `calc` (calculated fields: a small expression language with an allow-list of functions),
  `charts` (ECharts options for 19 chart types), `dashboard` (templates, import/export validation),
  `snapshot` (PNG and PDF export).
* `src/viz`: dashboards from Simple Viz, drawn by `simple-viz-to-budget-core` (the engine Simple Viz
  itself uses, a dependency of both apps: query compiler, calculated fields, charts, the dashboard
  runtime, package checks) over DuckDB-WASM in a worker. The engine starts locked down (no extension
  downloads, no files, no network, its configuration locked), loads the same tables the link serves
  (`src/lib/suite.ts`, so both agree), runs only queries that pass the shared SQL gate, and ends when
  the app locks. `convert.ts` turns one of your own dashboards into a package for "Open in Simple Viz".
* PDFs are made in the window: each chart is drawn to a canvas and the pages are embedded as JPEG
  images in a minimal PDF writer. Text in them isn't selectable. Saving goes through the backend,
  which writes only to the path picked in the save dialog.

## Updates and packaging

* `tauri-plugin-updater` is only included in release builds made by the release workflow, which adds
  the public key and `requireSignedVersion`. The window has no updater permission: the backend
  commands `update_check` and `update_install` choose the stable or beta feed, verify the signature,
  copy the database, and restart.
* `.github/workflows/ci.yml` runs formatting, Clippy, tests, audits, the end-to-end test and the update
  rehearsal. `release.yml` builds Linux (AppImage, deb, rpm; x86_64 and ARM64), Windows (NSIS and MSI
  on x64, NSIS on ARM64) and a universal macOS app. The deb, rpm and Arch packages (with a
  shared-mime-info definition), the Windows installers and the macOS app register `.simpleviz` files;
  the AppImage doesn't. A file opens in New dashboard. One app runs at a time
  (`tauri-plugin-single-instance`), so a second start hands its file to the first; then the Arch package, and publishes them with signed checksums, SBOMs and provenance. See [BUILDING.md](BUILDING.md).
