# Threat model

What Simple Budget protects, from whom, and what it doesn't try to do. The details of each measure
are in [SECURITY.md](SECURITY.md). This is a working document, not an audit.

## Assets

1. Financial data: transactions, balances, accounts, notes, receipts, budgets, plans.
2. Bank access: the user's Plaid client secret and the access token of each connected bank.
3. The database key of each profile, and what unlocks it (app password, recovery code, PIN,
   keychain entries).
4. The integrity of the app itself and of its updates.
5. The user's Plaid Trial allowance (10 lifetime connections).
6. The user's Finnhub key (live stock prices), if they add one.

## Trust boundaries

```
 you ──▶ app window (webview, untrusted renderer)
            │  fixed command allow-list, JSON over Tauri IPC
            ▼
         Rust backend ──▶ encrypted database files, system keychain
            │
            ├──▶ Plaid API (HTTPS)            ◀── your Plaid account
            ├──▶ Finnhub API (HTTPS, only with your key: ticker symbols)
            ├──▶ GitHub releases (HTTPS, minisign-signed updates)
            └──▶ your web browser (Plaid Hosted Link, help links)
 files you pick (imports, backups, receipts) ──▶ Rust backend
 chart files you link (.svisual, shared with Simple Viz) ◀──▶ Rust backend
 apps you paired (Simple Viz) ──local socket / named pipe, this user only──▶ Rust backend ──▶ window computes tables
 dashboards from Simple Viz (package JSON) ──checked by the window──▶ encrypted database ──▶ DuckDB-WASM in the window
```

The backend trusts nothing from the window beyond the arguments of allowed commands, and validates
those. Secrets never cross into the window.

## Threats and mitigations

| # | Threat | Mitigation | What remains |
|---|---|---|---|
| T1 | A stolen or copied disk, laptop or backup | SQLCipher with random 256-bit keys; key in the keychain or sealed by Argon2id(password); backups need their own password; Plaid secrets left out of backups by default | Keychain mode relies on the OS login protecting the keychain. A weak backup password can be guessed offline. |
| T2 | Someone at the unlocked computer | Auto-lock after inactivity and after sleep, lock shortcut, optional password | Screen lock without sleep is caught only by the idle timer. Anything visible while unlocked is visible. |
| T3 | Malware running as the user | Out of scope: it can read the screen, the keychain and the app's memory | Use an app password (not keychain mode or biometrics) to keep the key out of the keychain. |
| T4 | Guessing a PIN | Pepper in the keychain (disk alone isn't enough); copy deleted after 5 wrong tries | With disk *and* keychain, the PIN can be brute-forced offline. |
| T5 | Biometric unlock bypass | OS presence check before releasing the keychain copy; off by default; documented as weaker | Equal to keychain mode against anything that reads the keychain. Not tested on hardware. |
| T6 | Leaking Plaid credentials | Kept in the encrypted database only; never sent to the window, logged, exported or put in config files; no shared or built-in keys; free-call check before saving | A compromised user account (T3). |
| T7 | Phishing bank credentials | Bank sign-in happens only on Plaid's page in the system browser; the app opens only HTTPS `plaid.com` Link addresses | Users can still be phished outside the app. |
| T8 | Malicious import files (CSV, Excel, OFX, JSON, receipts) | Size and row limits, strict parsers, no formula evaluation, receipts checked by content, parameterized SQL; the importers are fuzzed (cargo-fuzz, `crates/core/fuzz`) | Parser bugs that 10 minutes of fuzzing per release doesn't reach. |
| T9 | Exported spreadsheets running formulas | Every text cell that starts with `= + - @` tab or CR is prefixed with `'` | Other programs that interpret CSV differently. |
| T10 | Script injection in the window (merchant names, notes, imported text, chart files from Simple Viz) | React escaping, a strict CSP with no remote content, no `dangerouslySetInnerHTML` of data, chart tooltips escaped, frozen prototype; even a script couldn't reach secrets or the network, or choose a file to read or write | Commands on the allow-list could still be called to read or change budget data, and to rewrite (with valid chart data) the chart files you chose to publish. |
| T11 | A malicious or tampered update | minisign signature over the file and its version, key built in, no downgrades, user confirms, HTTPS; database copied before installing | The private release key and the GitHub account are single points of trust. |
| T12 | Supply chain (dependencies, CI) | Lockfiles with `--locked`/`npm ci`, `cargo audit` and `npm audit` in CI, every GitHub Action pinned to a commit, no secrets on pull requests, SBOMs and provenance per release | Unknown-bad versions of dependencies. |
| T13 | Unexpected Plaid charges or using up Trial slots | Billed-per-call endpoints blocked in code; confirmation before each new Production connection; a counter that never decreases, kept outside backups | The counter is local: the same keys used elsewhere aren't counted. |
| T14 | Wrong numbers leading to bad decisions | Integer cents, transfer and card-payment matching, documented formulas ([docs/CALCULATIONS.md](docs/CALCULATIONS.md)), tests on each rule; projections labelled as estimates | Miscategorized transactions until reviewed. |
| T15 | The app moving money or acting on accounts | Read-only Plaid products only; no payment, transfer or cancellation features exist | None known. |
| T16 | A start-up race in the database library | Found during development: SQLCipher could open a connection before registering `sqlcipher_export`. Worked around with a one-time warm-up and `SQLITE_EXTRA_INIT_MUTEXED`, with a regression test | Reported upstream: [sqlcipher/sqlcipher#642](https://github.com/sqlcipher/sqlcipher/issues/642). |
| T17 | Chart files shared with Simple Viz (`.svisual`): a hostile or corrupted file shown on a dashboard; a published file read by someone else | Files are picked in the system's dialogs and their paths kept in the encrypted database (never sent to the window, left out of backups). Reading: 5 MB at most, a strict format with limits on columns, rows and text, fuzzed; text is shown as text. Writing: only to the file picked for that tile, checked against the format, whole (temporary file, then rename), 0600, never following a link planted at the temporary name. A warning before publishing says the file isn't encrypted | A published file holds that tile's numbers in plain text, readable by anyone who can read its folder. Whoever can change a linked file decides what its tile shows (numbers and labels, never code). |
| T18 | The stock-price service learning what you own | Off until you add your own Finnhub key. Only ticker symbols are sent (checked against a strict pattern, stocks and funds only, at most 50), never amounts, accounts or names; HTTPS only, no redirects, replies capped at 16 KB. The key is kept with the other secrets, never sent to the window, left out of backups unless you opt in | Finnhub sees your IP address and the tickers you hold. Prices are for information: the brokerage's own figures are never replaced. |
| T19 | Another program reading your data over the Simple Suite link ([docs/SIMPLE_SUITE_LINK.md](docs/SIMPLE_SUITE_LINK.md)) | Local only: a socket in a 0700 folder with mode 0600 and the peer's user checked, or a named pipe whose access list allows only you and refuses remote clients. Nothing is served until you allow the app in Simple Budget's own window, which shows the program that asked; only one request at a time, none for 10 minutes after three refusals. Only a SHA-256 of each app's token is stored. Served only while unlocked; locking, switching profile or disconnecting the app closes its connections. Requests are a fixed list, checked for size and shape (frames fuzz-checked), answered from the same tables the app shows, never SQL; nothing sent can reach Plaid or the keys. Every request is logged in Settings → Connected apps | Malware running as you (T3) could also ask, and the program shown when pairing is information, not proof: allow only an app you just asked to connect. A paired app holds what it read in its own memory, under its own protection. |
| T20 | A hostile dashboard package (published over the link with the `dashboards` scope, or imported from a `.simpleviz` file, also one opened by a double-click) | A file the system opens Simple Budget with is never added by itself: it's read only from the path the system gave (the window can't name one), at most 20 MB, and shown in New dashboard after unlocking, checked, until you choose Create. No code in a package: it's JSON, parsed with limits (20 MB, depth, size, no prototype keys) by the shared core and normalized; unknown parts dropped, images only PNG/JPEG/WebP data, links only web and email addresses and opened only after you confirm. Its SQL (and every chart query, again as it runs) must pass the same gate as Simple Viz's: one `SELECT` over the dashboard's own tables and datasets. It runs in DuckDB-WASM inside the window's sandbox, with external access off, extensions neither installed nor loaded, and its configuration locked; the engine is same-origin only (CSP) and stops when Simple Budget locks. Publishing needs the `dashboards` scope you allowed at pairing; a stale revision is a conflict, never a silent overwrite, and 50 revisions are kept | A package can show your own data in misleading ways (its labels are its author's). Queries can't be stopped midway: a heavy one ends at the 30-second limit. |

## Out of scope

* An attacker with administrator/root access or physical access to the unlocked computer.
* The security of Plaid, the banks, GitHub, the operating system and its keychain.
* Side channels, and memory forensics on a running, unlocked app.
* Accessibility of data to someone you share your OS account with, in keychain mode.
