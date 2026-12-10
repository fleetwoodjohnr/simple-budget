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

## Trust boundaries

```
 you ──▶ app window (webview, untrusted renderer)
            │  fixed command allow-list, JSON over Tauri IPC
            ▼
         Rust backend ──▶ encrypted database files, system keychain
            │
            ├──▶ Plaid API (HTTPS)            ◀── your Plaid account
            ├──▶ GitHub releases (HTTPS, minisign-signed updates)
            └──▶ your web browser (Plaid Hosted Link, help links)
 files you pick (imports, backups, receipts) ──▶ Rust backend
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
| T8 | Malicious import files (CSV, Excel, OFX, JSON, receipts) | Size and row limits, strict parsers, no formula evaluation, receipts checked by content, parameterized SQL | Parser bugs (fuzzing not done). |
| T9 | Exported spreadsheets running formulas | Every text cell that starts with `= + - @` tab or CR is prefixed with `'` | Other programs that interpret CSV differently. |
| T10 | Script injection in the window (merchant names, notes, imported text) | React escaping, a strict CSP with no remote content, no `dangerouslySetInnerHTML` of data, frozen prototype; even a script couldn't reach secrets, files or the network | Commands on the allow-list could still be called to read or change budget data. |
| T11 | A malicious or tampered update | minisign signature over the file and its version, key built in, no downgrades, user confirms, HTTPS; database copied before installing | The private release key and the GitHub account are single points of trust. |
| T12 | Supply chain (dependencies, CI) | Lockfiles with `--locked`/`npm ci`, `cargo audit` and `npm audit` in CI, every GitHub Action pinned to a commit, no secrets on pull requests, SBOMs and provenance per release | Unknown-bad versions of dependencies. |
| T13 | Unexpected Plaid charges or using up Trial slots | Billed-per-call endpoints blocked in code; confirmation before each new Production connection; a counter that never decreases, kept outside backups | The counter is local: the same keys used elsewhere aren't counted. |
| T14 | Wrong numbers leading to bad decisions | Integer cents, transfer and card-payment matching, documented formulas ([docs/CALCULATIONS.md](docs/CALCULATIONS.md)), tests on each rule; projections labelled as estimates | Miscategorized transactions until reviewed. |
| T15 | The app moving money or acting on accounts | Read-only Plaid products only; no payment, transfer or cancellation features exist | None known. |
| T16 | A start-up race in the database library | Found during development: SQLCipher could open a connection before registering `sqlcipher_export`. Worked around with a one-time warm-up and `SQLITE_EXTRA_INIT_MUTEXED`, with a regression test | Reported upstream: [sqlcipher/sqlcipher#642](https://github.com/sqlcipher/sqlcipher/issues/642). |

## Out of scope

* An attacker with administrator/root access or physical access to the unlocked computer.
* The security of Plaid, the banks, GitHub, the operating system and its keychain.
* Side channels, and memory forensics on a running, unlocked app.
* Accessibility of data to someone you share your OS account with, in keychain mode.
