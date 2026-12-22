# Security

Simple Budget keeps your financial data encrypted on your own computer and avoids handling bank
passwords at all. This page describes what it does and where it stops. It hasn't had an independent
security audit and makes no compliance or certification claims. Threats and mitigations are in
[THREAT_MODEL.md](THREAT_MODEL.md), and what leaves your computer is in [PRIVACY.md](PRIVACY.md).

## Reporting a vulnerability

Please **don't** open a public issue. Report it privately through the repository's
*Security → Report a vulnerability* (GitHub private advisories), with the version (Settings → About),
your operating system, steps to reproduce, and what an attacker gains. You'll get a reply within a
week. Fixes ship before details are published, and reporters are credited unless they'd rather not be.

## What is stored, and where

Folders are per user: `~/.config/simple-budget` and `~/.local/share/simple-budget` on Linux,
`%APPDATA%\simple-budget` on Windows, `~/Library/Application Support/simple-budget` on macOS.

| Data | Where | Protection |
|---|---|---|
| Transactions, accounts, budgets, rules, notes, receipts, dashboards | `<data>/<profile>/budget.db` | SQLCipher 4.21 (AES-256, per-page HMAC) with a random 256-bit key. Receipts are stored inside it, never as loose files. |
| Plaid client secret and bank access tokens, your Finnhub key | `secret` table inside `budget.db` | Encrypted with the rest; never sent to the app window, never exported, left out of backups unless you opt in. |
| Where linked and published chart files are (Simple Viz) | `setting` table inside `budget.db` (`visual.in.*`, `visual.out.*`) | Encrypted with the rest; never sent to the app window, left out of backups (a restore keeps this computer's links). |
| Dashboards published from Simple Viz, their revisions and your filter choices | `viz_dashboard`, `viz_dashboard_rev` inside `budget.db` | Encrypted with the rest; designs only, no data. A `.simpleviz` file you save holds the design only. |
| Charts you publish for Simple Viz | Where you choose (`.svisual`) | **Not encrypted**: the tile's numbers and labels in plain JSON, 0600 on Linux and macOS. |
| The database key | System keychain, or `keys.json` sealed by your app password | See [Credential storage](#credential-storage). |
| Automatic copies before a schema migration or an update | `<data>/<profile>/backups/` | Encrypted with the same key as the database. |
| Your backups | Where you choose (`.sbbackup`) | SQLCipher with the backup password (PBKDF2-HMAC-SHA512), at least 8 characters. |
| Plaid Items created (the Trial counter) | `<data>/plaid-usage.json` | Counts only, no identifiers. Kept outside the database so restoring a backup can't roll it back. |
| Theme, last profile, lock and update settings | `<config>/app.json` | Nothing secret. |

On Linux and macOS the folders are 0700 and the files 0600. The demo, Plaid Sandbox and "my accounts"
profiles each have their own database and key, so test data and real data never mix.

There are no log files. The app prints to the terminal only if it can't start.

## Credential storage

Each profile's database key is kept in one of two ways:

* **System keychain (the default when one is available).** Windows Credential Manager, the macOS
  Keychain, or the Secret Service on Linux (GNOME Keyring, KWallet) holds the key under the service
  `dev.simplebudget.desktop`. The data is protected by your operating system login: anyone signed in
  as you can open it.
* **App password.** The key is sealed with Argon2id (64 MiB, 3 passes, 4 lanes) and
  XChaCha20-Poly1305, and removed from the keychain. Without the password, the database can't be
  decrypted, even with your login. Without a keychain (for example a Linux system without a Secret
  Service) a password is required; the app never falls back to storing the key in plain text.

On top of either way:

* **Recovery code.** 128 random bits, shown once at setup, sealing a second copy of the key. It's
  the way back in after a forgotten password or a lost keychain. Store it offline.
* **PIN (optional).** Seals a copy with Argon2id(PIN + a 256-bit pepper kept in the keychain). A
  stolen disk alone can't be used to guess the PIN; someone with both your disk and your keychain
  could try every PIN offline, so the app deletes the PIN copy after 5 wrong entries in the app.
* **Touch ID / Windows Hello (optional, macOS and Windows).** A copy of the key is kept in the
  keychain and the app only uses it after the system confirms your fingerprint or face. This is a
  presence check in front of the keychain, so it's **weaker than the app password**: anything that
  can read your keychain while you're signed in can read that copy. Turning it off deletes the copy.
  It hasn't been tried on real hardware yet.

Locking (the lock button, Ctrl/⌘+L, after the idle time you choose, or after the computer sleeps)
closes the database and wipes the key from the app's memory, and clears the data from the window.
Deleting a profile removes its database, its key copies and its keychain entries.

## Bank connections

Bank sign-in happens on Plaid's own page (Hosted Link) in your web browser. Simple Budget never sees
or stores bank usernames or passwords. Bank OAuth flows go between your browser, Plaid and the bank.

You use **your own** Plaid keys. They aren't built into the app, and none are shared between users.
The Plaid secret is checked with a free Plaid call before it's saved, and it stays in the encrypted
database. All Plaid traffic uses HTTPS with certificate validation (rustls). Hosted Link addresses
are only opened if they're on `plaid.com`.

Simple Budget only reads data. It never initiates payments or transfers, and it never cancels
subscriptions for you. It doesn't call the Plaid endpoints that are billed per call (live balance,
on-demand refresh); the code blocks them. Each new connection on Plaid's Trial plan uses one of
10 lifetime slots, so the app asks before creating one and counts them.

## The app itself

* **Webview locked down.** A strict Content Security Policy (no remote scripts, styles, frames or
  images), no access to Node or the file system, and a frozen prototype. The window can call only the
  commands on a fixed allow-list (`src-tauri/build.rs`); it has no permission to open URLs, run
  programs, read files or install updates itself.
* **Files** are read and written only at paths you pick in the system's file dialog. Imports have size
  and row limits, and spreadsheet cells are never evaluated as formulas. Automatic backups go only to
  the folder picked in the folder dialog. Files are written whole (a new temporary file, then a
  rename) and a link planted at the temporary name is refused.
* **Chart files shared with Simple Viz** ([docs/SIMPLE_VISUAL_FORMAT.md](docs/SIMPLE_VISUAL_FORMAT.md))
  are read only from files you linked and written only to the file you picked for that tile; the
  window names a link, never a path. Both directions check the file against the format (5 MB, 50
  columns, 10,000 rows, 1,000-character text, finite numbers, no unknown chart types drawn as code).
* **Fuzzing.** The importers (CSV, OFX/QFX, JSON, XLSX, with the date and amount readers) and the
  chart-file reader have cargo-fuzz targets in `crates/core/fuzz`. For 0.2.0 each ran 10 minutes:
  593,533 importer inputs and 13.6 million chart-file inputs, with no crash or hang after fixing the one
  bug found (a long number read back one bit off). The Simple Suite link's frame reader has one too:
  1.29 million inputs in its first 2 minutes, no crash.
* **Other apps** can read your data only through the Simple Suite link
  ([docs/SIMPLE_SUITE_LINK.md](docs/SIMPLE_SUITE_LINK.md)): local only, this user only, after you allow
  each app in Simple Budget's window, and only while unlocked. Settings → Connected apps shows every
  request and disconnects an app at once.
* **Dashboards from Simple Viz** are data, never code: a JSON package checked in full before it's kept
  (the shared core's parser and limits, every dataset's SQL through the gate Simple Viz uses), then run
  by DuckDB-WASM in the window with external access off, no extensions loaded from anywhere but the
  app, and its settings locked. Every chart query passes the gate again as it runs. The engine and the
  tables it holds end when Simple Budget locks. The CSP allows WebAssembly compilation
  (`'wasm-unsafe-eval'`) and same-origin workers for it; nothing else changed.
* **Live stock prices** come from Finnhub only if you add your own key. The backend reads the tickers
  from your holdings (the window can't choose what's sent), sends only symbols that match a strict
  pattern, over HTTPS to one fixed host, with no redirects, a 10-second timeout and a 16 KB reply
  limit. One price per symbol per trading day is kept in the encrypted database (and so in backups)
  for the price history.
* **Exports** prefix text that starts with `=`, `+`, `-`, `@`, tab or carriage return with `'`, so
  spreadsheets don't run it as a formula. They never include keys, secrets or tokens.
* **SQL** is parameterized; the few dynamic parts come from fixed lists in the code.
* **Rust** code forbids `unsafe`, except in the small module that calls the macOS Touch ID API and
  the Simple Suite link's few system calls (the Windows pipe's access list, and the path of the
  program that connected).

## Updates and releases

* Release builds check for updates on GitHub (daily by default; Settings → Updates). An update is
  only installed after you confirm it, and only if its signature matches the project's minisign key
  built into the app and the signed version matches. Older versions are never installed.
* Before installing, the app closes the database and makes an encrypted copy of it.
* Copies installed with a package manager (deb, rpm, Arch) don't update themselves.
* Releases are built on GitHub Actions with every action pinned to a commit. Each release has a
  `SHA256SUMS` file signed with the same minisign key, CycloneDX SBOMs for the npm and Rust
  dependencies, and a GitHub build provenance attestation.
* There are no OS code-signing certificates: Windows installers are unsigned and macOS builds are
  ad-hoc signed and not notarized. Use the minisign signature to check downloads (see the README).

## Known limits

* Anything running as your user (malware, a remote-access tool) can read the window while the app is
  unlocked, and can read the keychain if you use keychain mode or biometrics.
* The app can't wipe everything from memory on lock. The key is zeroized, but decrypted database pages
  in SQLite's cache are freed rather than overwritten (SQLCipher's `cipher_memory_security` is off
  because it slows every query), and the window's JavaScript engine frees data on its own schedule.
* A screen lock without sleep is noticed only by the inactivity timer.
* `cargo audit` reports no vulnerabilities as of December 2026. It warns that some dependencies of
  Tauri's Linux stack are unmaintained (`proc-macro-error`, `zbus_names`, `zvariant`) or have an
  unsoundness advisory (`glib`, RUSTSEC-2024-0429), and that `chrono` is flagged unmaintained. None
  has a fixed version Simple Budget can move to yet.
