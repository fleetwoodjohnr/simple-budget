# Changelog

All notable changes to Simple Budget. Versions follow [Semantic Versioning](https://semver.org).

## 0.5.0 (2026-12-22)

* **Where your cash went**: a Sankey chart on Cash Flow and below the Overview, from your income into
  spending categories and savings, for the period you pick.
* **Charts around live prices** on Investments: today's move per ticker, holdings sized by live value,
  your portfolio's value through the day, and a price history per ticker. The history is recorded on
  your computer on the days you view live prices; earlier days aren't filled in.
* **A chart for each investment account** showing what it holds (no Finnhub key needed).
* **Finnhub fix:** one symbol your Finnhub plan doesn't cover no longer reports your key as bad and
  stops all live prices. It's left out and the others are priced.
* A rejected key now says why, and to use the **API Key**, not the Secret.
* This version updates the database, so 0.4.x can't open it afterwards. A copy from before the update
  is kept in the profile's `backups` folder.

## 0.4.1 (2026-12-13)

* **Add a dashboard to the project open in Simple Viz.** Dashboards → More → **Open in Simple Viz…**
  now also offers **Add to the open project**: Simple Viz adds the dashboard as a new page of the
  project you're working on, instead of opening a new one. Nothing is copied here.
* **Simple Viz can add your dashboards and their charts.** Its **Add from Simple Budget…** lists
  the dashboards you made here and their charts. A chart can be added with its own accounts,
  categories and dates, and added again with others. Two new link requests serve it,
  `dashboards.native` and `dashboards.convert`, under the `dashboards` permission Simple Viz already
  has ([docs/SIMPLE_SUITE_LINK.md](docs/SIMPLE_SUITE_LINK.md)).

## 0.4.0 (2026-12-12)

* **Pending transactions, start to finish.** A posted transaction now takes its pending one's place,
  with your category, notes and tags, even when the bank posts it in a later sync than the one that
  dropped the pending record; before, those edits could be lost. When the bank doesn't say which
  pending record a posted one replaces, a careful match (same account and merchant, within a week,
  a tip's worth of difference, no other candidate) does it.
* **Canceled holds stay on record**: Transactions → **Canceled** lists pending transactions the bank
  dropped. They don't count anywhere.
* **Settings → Pending transactions**: count only posted transactions, hide the Pending label, list
  pending transactions first, or turn matching off. On a pending transaction, **Leave out of budgets
  until it posts**.
* **Accounts shows a projected balance** beside the bank's posted and available balances: the
  posted balance with pending transactions applied, labelled as an estimate.
* **Simple Viz can read your budget live.** In Simple Viz, Connect → Simple Budget asks here first;
  once you allow it, it reads your transactions (following the pending setting), accounts and cards,
  balances, budgets, recurring bills and subscriptions, goals, investments, debts and net worth, and
  hears when they change. Only on this computer, only while Simple Budget is open and unlocked, never
  your bank sign-ins. **Settings → Connected apps** lists what it read and disconnects it.
  [docs/SIMPLE_SUITE_LINK.md](docs/SIMPLE_SUITE_LINK.md) describes the connection.
* **Dashboards from Simple Viz, shown here by themselves.** Publish a dashboard from Simple Viz and
  it appears under Dashboards (and, if you choose, instead of the Overview dashboard), drawn by
  Simple Budget with your data as it changes: filters, cross-filtering, parameters and pages all
  work, with Simple Viz closed or uninstalled. Both apps draw them with the same engine,
  simple-viz-to-budget-core 1.0.0 (pinned to its v1.0.0 tag). Simple Budget checks every dashboard before keeping
  it: its queries can only read your budget's tables, never files, the network or settings. Each one
  keeps its history (the latest 50 revisions) with what changed, and **Restore** brings an earlier
  one back. **Edit in Simple Viz** opens it there; publishing from an older copy asks before
  replacing a newer one. **Save as a .simpleviz file** and **New dashboard → Import** share one
  without any of your data. Filters you choose are kept, also when it's published again.
* **Open in Simple Viz** (a dashboard's **More** menu) makes a Simple Viz copy of one of your own
  dashboards and opens it there to change. It lists first what has no equivalent in Simple Viz, such
  as comparisons with another period; your dashboard stays as it is.
* **`.svisual` files are retired.** Nothing offers a new one: "From Simple Viz" and "Publish for
  Simple Viz…" are gone. Charts already shared that way keep working, and each says what replaces it
  (**Replace with a live dashboard**). Reading and writing them will be removed in 0.5.0.
* **`.simpleviz` files open in Simple Budget** (double-click, or Open With): New dashboard shows the
  file, checked, and adds it only when you choose Create. Only one Simple Budget runs at a time; a
  second start hands its file to the first and brings it forward.
* Opening a profile upgrades its database (schema 4), keeping a copy of it first.

## 0.3.0 (2026-12-11)

* **The `.deb` and `.rpm` packages update themselves.** Settings → Updates → **Install** downloads the
  new package, checks its signature against the release key, and has the system's package manager
  install it (dnf, zypper or yum; apt-get on Debian and Ubuntu). Your computer asks for your
  password, then Simple Budget restarts. The update feed now lists the signed packages. Coming from
  0.2.0 or earlier, install 0.3.0 by hand once: older copies don't install packages.
* No Flatpak package any more: use the AppImage, `.deb`, `.rpm` or Arch package on Linux.

## 0.2.0 (2026-12-11)

* **Charts shared with Simple Viz, both ways.** Edit a dashboard and choose **From Simple Viz** to show
  a chart Simple Viz published; the tile follows the file as Simple Viz rewrites it. Publish any tile
  for Simple Viz from its menu, and Simple Budget keeps the file up to date as your data changes.
  Charts go through `.svisual` files ([docs/SIMPLE_VISUAL_FORMAT.md](docs/SIMPLE_VISUAL_FORMAT.md));
  a published file isn't encrypted. Needs Simple Viz 0.3.0.
* **Pending transactions** are easy to see: a **Pending** filter and label on Transactions, each
  account's pending total and available balance on Accounts, and a Status column in the Overview's
  Recent transactions (for an Overview you already have: **Reset to the standard layout**).
* **Refresh updates every account's balance.** Plaid's sync reports only accounts with new
  transactions, so investment accounts, trusts and quiet accounts kept their first balance. Every
  sync now asks Plaid for all balances (a free call), and balances say when they were synced.
* **Dashboard account filters apply to every tile**: net worth, cash, debt, bills, budgets, goals and
  investments, not only charts of transactions.
* **Live stock prices** on Investments with your own free Finnhub key (Settings → Connections): a
  ticker strip, live price and value beside the brokerage's figures, and the value at live prices.
  Off until you add a key; only ticker symbols are sent.
* After an export or a receipt is saved, its message offers **Save to Simple Vault**: Simple Vault
  adds the saved file to a vault (unlocking it first if it is locked). The saved file stays where it is.
* Security: automatic backups go only to a folder picked in the folder dialog (the window could name
  another); private file writes refuse a link planted at their temporary name; the importers and the
  chart-file reader are fuzzed. [THREAT_MODEL.md](THREAT_MODEL.md) adds shared chart files (T17) and
  the stock-price service (T18).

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
