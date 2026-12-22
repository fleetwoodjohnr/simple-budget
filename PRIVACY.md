# Privacy

Simple Budget has no accounts, no server, no telemetry, no analytics, no crash reporting and no ads.
Your financial data stays in an encrypted database on your computer ([SECURITY.md](SECURITY.md)).

## What leaves your computer, and when

| Connection | When | What is sent |
|---|---|---|
| **Plaid** (`sandbox.plaid.com` or `production.plaid.com`) | Only after you enter Plaid keys: when you check the keys, search for a bank, connect, sync (on unlock and then on the interval you choose, 6 hours by default), reconnect or remove a bank | Your Plaid client ID and secret, the access token of the bank being synced, your bank search text, and the cursor of the last sync. Plaid sends back your accounts, balances and transactions (and loans or investments if you turned those on for a bank). |
| **Plaid Hosted Link**, in your web browser | When you connect or reconnect a bank | Between your browser, Plaid and your bank. Simple Budget only opens the page and asks Plaid afterwards whether the connection finished. |
| **Finnhub** (`finnhub.io`), for live stock prices | Only after you add your own Finnhub key (Settings → Connections): when you save it (one test quote), then while the Investments page is open, about once a minute or two when the market is open | Your Finnhub key and the ticker symbols of the stocks and funds you hold (at most 50). Never amounts, account names or anything else. Remove the key to stop. |
| **GitHub** (`github.com`) | Release builds only: once a day by default, or when you press *Check now*. Turn it off in Settings → Updates (*Never*). | A request for the newest version's description file. Like any web request it reveals your IP address and an app user agent. No financial data, no identifiers. Installing an update downloads it from GitHub too. |
| **Links you click** (help pages, the Plaid dashboard, the releases page) | When you click them | Opened in your web browser, like any link. |

Apps you pair on this computer, like Simple Viz, can read your budget's tables through the Simple Suite
link while Simple Budget is open and unlocked (Settings → Connected apps; [docs/SIMPLE_SUITE_LINK.md](docs/SIMPLE_SUITE_LINK.md)).
That connection never leaves your computer, and those apps never get your bank sign-ins, Plaid keys or
password. Simple Viz keeps what it reads in memory, never in its project, cache or other files; like
any DuckDB database it writes to its temporary folder only past its memory limit (by default 40% of the
computer's memory, far more than a budget needs).

Dashboards published from Simple Viz are kept in your encrypted database and drawn inside Simple
Budget, by an engine that can't reach files or the network and that ends when Simple Budget locks. A
`.simpleviz` file (Save as a .simpleviz file) holds a dashboard's design only: no transactions, balances
or other rows, and no keys or tokens.

With a Finnhub key, one price per symbol per trading day is kept in your encrypted database for the
price history on Investments. Removing the key stops new prices; those already recorded stay.

That's all. The fonts are bundled and nothing loads from the web inside the app window. The demo
profile never connects to Plaid.

Your data is never sent to an AI service, and Simple Budget never shares or sells anything: there's
nothing on our side to share. The categorization, recurring detection, budget suggestions and
forecasts all run on your computer.

## Plaid

Bank connections go through [Plaid](https://plaid.com/legal/#consumers), using a Plaid account that
you create and keys that you own. Plaid's privacy policy covers what Plaid and your bank do with your
data. Removing a bank in Simple Budget also asks Plaid to remove the connection (`/item/remove`).
Data already downloaded stays in your database until you delete it or the profile.

## Your control

* **Export** any list or report to CSV, Excel, JSON, PNG or PDF, or make a full encrypted backup.
* A dashboard tile **published** for Simple Viz before 0.4.0 keeps its numbers up to date in a
  `.svisual` file where you chose. That file isn't encrypted; Stop publishing to stop updating it, and
  delete it like any file. No new one can be published (the live link replaces it).
* **Delete** a transaction, an account, a bank connection, or a whole profile (Settings → Profiles),
  which removes its database, its backups folder and its keychain entries. Backups you saved
  elsewhere and exported files are yours to delete.
* **Uninstall** doesn't remove your data folder (see SECURITY.md for its location); delete it by hand
  if you want it gone.
