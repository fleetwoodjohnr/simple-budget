# Changelog

All notable changes to Simple Budget. Versions follow [Semantic Versioning](https://semver.org).

## Unreleased

* After an export or a receipt is saved, its message offers **Save to Simple Vault**: Simple Vault
  adds the saved file to a vault (unlocking it first if it is locked). The saved file stays where it is.

## 0.1.1 (2026-12-10)

* Connecting a bank: if Plaid's page doesn't open in the browser, the waiting window now has
  **Open again** and **Copy link**, and no longer says the page opened when the app can't know that.

## 0.1.0 (2026-12-10)

First release.

* Encrypted, local-first budgeting with separate demo, Plaid Sandbox and personal profiles.
* Bank sync with your own Plaid keys (Hosted Link, `/transactions/sync`), Trial plan safeguards, and
  imports from CSV, Excel, OFX/QFX and JSON.
* Transactions grid for 100,000+ rows with splits, tags, notes, receipts, rules, merchant cleanup,
  transfer matching and a review queue.
* Budgets (six period types, rollover, zero-based and envelope methods) with suggestions.
* Overview dashboard, chart builder with 19 chart types and calculated fields, 9 dashboard templates,
  reports, and PNG/PDF/CSV/Excel/JSON export.
* Recurring bills and subscriptions, cash-flow forecast with what-if scenarios, savings goals, debt
  payoff planner, net worth and investments.
* App password, recovery code, PIN, Touch ID / Windows Hello, auto-lock, encrypted backups.
* Signed updates (stable and beta channels), checked automatically and installed when you confirm,
  for the AppImage, Windows and macOS builds.
