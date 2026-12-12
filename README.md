# Simple Budget

Private, local-first personal finance for Linux, Windows and macOS. Your transactions, budgets and
plans live in an encrypted database on your computer. Bank sync is optional and uses **your own**
Plaid keys (the free Trial or Sandbox plan), so there's no subscription and no Simple Budget server.

![Overview](docs/screenshots/overview.png)

* **Accounts and transactions.** Connect banks through Plaid Hosted Link, or import CSV, Excel
  (`.xlsx`), OFX/QFX and JSON files. A fast grid for 100,000+ transactions with search, filters,
  bulk edits, splits that must add up, tags, notes, receipts and a review queue for anything
  uncategorized or possibly duplicated.
* **Categories that learn.** Merchant names are cleaned up (`AMZN Mktp US*2K4AB1` → Amazon), your
  past choices are remembered, and rules (AND/OR conditions, preview, apply to history) do the rest.
  Your manual edits always win over syncs and rules.
* **No double counting.** Money is stored as whole cents. Transfers between your accounts and card
  payments are matched and kept out of spending, so a $100 purchase on a card plus the $100 payment
  is $100 of spending, not $200. How every total is calculated: [docs/CALCULATIONS.md](docs/CALCULATIONS.md).
* **Budgets.** Monthly, weekly, paycheck, annual, custom or rolling periods; rollover; zero-based and
  envelope methods; pace, projected end and a daily allowance; suggestions from your history, with
  the arithmetic shown.
* **Dashboards and reports.** An Overview dashboard with a global date range and comparisons, a chart
  builder (19 chart types, calculated fields, filters, comparison periods), 9 templates, and export
  to PNG, PDF, CSV, Excel and JSON.
* **Simple Viz, live.** Simple Viz can read your budget after you allow it, and dashboards you
  publish from it show here, drawn by Simple Budget with your data as it changes, also with Simple
  Viz closed or uninstalled. **Open in Simple Viz** takes one of your own dashboards there to change
  ([docs/SIMPLE_SUITE_LINK.md](docs/SIMPLE_SUITE_LINK.md)).
* **Planning.** Recurring bills and subscriptions (with price changes), a cash-flow forecast with
  what-if scenarios and shortfall warnings, savings goals, a debt payoff planner (snowball,
  avalanche, custom), net worth and investments, with live stock prices if you add your own free
  Finnhub key. Forecasts are labelled as projections.
* **Protection.** SQLCipher encryption, the key held by your system keychain or by an app password,
  a recovery code, optional PIN and Touch ID / Windows Hello, auto-lock, and encrypted backups.
  Details and limits: [SECURITY.md](SECURITY.md).
* **Try it first.** "Explore with demo data" opens two years of made-up finances in a separate
  profile.

| Transactions | Budgets | Cash flow |
|---|---|---|
| ![Transactions](docs/screenshots/transactions.png) | ![Budgets](docs/screenshots/budgets.png) | ![Cash flow](docs/screenshots/cash-flow.png) |

Simple Budget never moves money, never cancels anything for you, and never sends your financial data
to an AI service or anyone but Plaid (only when you connect or sync a bank). See [PRIVACY.md](PRIVACY.md).

## Install

Download from the [releases page](https://github.com/fleetwoodjohnr/simple-budget/releases):

| System | File | Updates itself |
|---|---|---|
| Windows 10/11 x64 | `…_x64-setup.exe` (or `…_x64_en-US.msi`) | Yes, after you confirm |
| Windows 11 ARM64 | `…_arm64-setup.exe` | Yes, after you confirm |
| macOS (Apple silicon and Intel) | `…_universal.dmg` | Yes, after you confirm |
| Linux x86_64 / ARM64 | `.AppImage` | Yes, after you confirm |
| Debian, Ubuntu | `.deb` | Yes, after you confirm and enter your password (from 0.3.0) |
| Fedora, openSUSE | `.rpm` | Yes, after you confirm and enter your password (from 0.3.0) |
| Arch Linux | `.pkg.tar.zst` (and its `PKGBUILD`) | No: pacman |

The installers aren't signed with an OS code-signing certificate:

* **Windows** SmartScreen may say the publisher is unknown: choose *More info → Run anyway*.
* **macOS** builds are ad-hoc signed and not notarized, so macOS refuses the first launch. On macOS 15
  and later, open System Settings → Privacy & Security and choose *Open Anyway* for Simple Budget
  (on earlier versions, right-click the app and choose *Open*). Or run
  `xattr -dr com.apple.quarantine "/Applications/Simple Budget.app"`.

Instead, every release is signed with the project's minisign key. Check a download before running it:

```sh
minisign -Vm SHA256SUMS -x SHA256SUMS.minisig -P RWSsP63sUIWAHEiFmvh+kLGP76m7QpseJ77pyDiwj/R6AxauucoG0bsv
sha256sum --ignore-missing -c SHA256SUMS
```

That's the project's public key (ID `1C808550ECAD3FAC`, also in `src-tauri/updater.pub`). The updater
checks the same signature before installing anything. Linux needs WebKitGTK 4.1 (`libwebkit2gtk-4.1-0`), present on
current desktop distributions.

## First run

1. Choose **Explore with demo data**, **Try Plaid Sandbox**, or **Track my real accounts**. Each is a
   separate encrypted profile.
2. If your system has a keychain (Windows Credential Manager, macOS Keychain, GNOME Keyring or
   KWallet), you can let it hold the database key, or set an app password. Without a keychain an app
   password is required.
3. Save the recovery code: it's the only way back in if you forget the password or lose the keychain.
4. Connect a bank (Settings → Bank connections) with your Plaid keys, see
   [docs/PLAID_SETUP.md](docs/PLAID_SETUP.md), or import a file from your bank.

## Status

Version 0.2.0. What has and hasn't been checked:

* **Checked on Linux (Fedora, x86_64):** unit and integration tests (Rust and TypeScript), an
  end-to-end test that drives the real app through every page, the update rehearsal (a signed update
  installs; tampered, replayed and older updates are refused), a release build of the AppImage, deb
  and rpm, the Arch package, and timings at 100,000 transactions ([docs/PERFORMANCE.md](docs/PERFORMANCE.md)).
* **Checked in CI (GitHub Actions):** the tests on Linux and Windows (x64 and ARM64) and macOS; the
  end-to-end test on Ubuntu 22.04; release builds for every platform in the table above; the released program
  finds the live update feed and reports it's current.
* **Not yet checked:**
  * a live Plaid connection: no Sandbox keys were available during development, so Hosted Link,
    OAuth banks, sync and reconnect have only been tested against recorded fixtures;
  * live Finnhub prices (tested against recorded replies);
  * Plaid Production on the Trial plan, and specific banks;
  * Touch ID and Windows Hello on real hardware (built and type-checked only);
  * installing and running the Windows, macOS and ARM builds on real machines (they're built
    and their tests pass in CI, but nobody has run them yet);
  * updating an installed copy on Windows or macOS (the rehearsal covers the Linux AppImage path);
  * locking when the screen locks without the computer sleeping (sleep is detected; a plain screen
    lock is caught by the inactivity timer).
* **Known limits:** PDF exports are images of the charts (text in them isn't selectable); every edit
  reloads all data (about half a second at 100,000 transactions).

## More

[SECURITY.md](SECURITY.md) · [PRIVACY.md](PRIVACY.md) · [THREAT_MODEL.md](THREAT_MODEL.md) ·
[ARCHITECTURE.md](ARCHITECTURE.md) · [BUILDING.md](BUILDING.md) · [DEVELOPMENT.md](DEVELOPMENT.md) ·
[CONTRIBUTING.md](CONTRIBUTING.md) · [CHANGELOG.md](CHANGELOG.md)

## License

MIT or Apache-2.0, at your option ([LICENSE-MIT](LICENSE-MIT), [LICENSE-APACHE](LICENSE-APACHE)).
