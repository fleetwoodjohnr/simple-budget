# Privacy

Simple Budget has no accounts, no server, no telemetry, no analytics, no crash reporting and no ads.
Your financial data stays in an encrypted database on your computer ([SECURITY.md](SECURITY.md)).

## What leaves your computer, and when

| Connection | When | What is sent |
|---|---|---|
| **Plaid** (`sandbox.plaid.com` or `production.plaid.com`) | Only after you enter Plaid keys: when you check the keys, search for a bank, connect, sync (on unlock and then on the interval you choose, 6 hours by default), reconnect or remove a bank | Your Plaid client ID and secret, the access token of the bank being synced, your bank search text, and the cursor of the last sync. Plaid sends back your accounts, balances and transactions (and loans or investments if you turned those on for a bank). |
| **Plaid Hosted Link**, in your web browser | When you connect or reconnect a bank | Between your browser, Plaid and your bank. Simple Budget only opens the page and asks Plaid afterwards whether the connection finished. |
| **GitHub** (`github.com`) | Release builds only: once a day by default, or when you press *Check now*. Turn it off in Settings → Updates (*Never*). | A request for the newest version's description file. Like any web request it reveals your IP address and an app user agent. No financial data, no identifiers. Installing an update downloads it from GitHub too. |
| **Links you click** (help pages, the Plaid dashboard, the releases page) | When you click them | Opened in your web browser, like any link. |

That's all. The fonts are bundled and nothing loads from the web inside the app window. The demo
profile never connects to anything.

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
* **Delete** a transaction, an account, a bank connection, or a whole profile (Settings → Profiles),
  which removes its database, its backups folder and its keychain entries. Backups you saved
  elsewhere and exported files are yours to delete.
* **Uninstall** doesn't remove your data folder (see SECURITY.md for its location); delete it by hand
  if you want it gone.
