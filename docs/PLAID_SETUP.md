# Connecting banks with Plaid

Simple Budget connects to banks through [Plaid](https://plaid.com) using **your own** Plaid account.
There's no Simple Budget server and no shared keys: your keys stay in the encrypted database on your
computer. Connecting banks is optional; you can also import files from your bank or enter accounts
by hand.

> Status: this flow is tested against recorded Plaid responses, but hasn't yet been run against
> live Plaid Sandbox or Production. Please report anything that doesn't match.

## 1. Create a Plaid account and get keys

1. Sign up at [dashboard.plaid.com](https://dashboard.plaid.com/signup).
2. Open **Developers → Keys**. You'll see a **client ID** and a **secret** per environment:
   * **Sandbox**: Plaid's test banks with fake data. Free, unlimited. Use it with the *Plaid Sandbox*
     profile to try things out.
   * **Production**: your real banks. On Plaid's free **Trial** plan you can connect up to
     **10 banks in total, ever**: removing a bank doesn't give its slot back. See
     [Plaid's billing page](https://plaid.com/docs/account/billing/) for your plan's current terms.
3. Some banks (Chase, Capital One, Wells Fargo and others) use OAuth and may need extra steps in the
   Plaid dashboard before they work in Production. See [Plaid's OAuth guide](https://plaid.com/docs/link/oauth/).

## 2. Enter the keys in Simple Budget

Open **Settings → Bank connections → Set up Plaid** in the *Plaid Sandbox* or *My accounts* profile
(the profile decides the environment). Paste the client ID and the secret. The app checks them with
a free Plaid call before saving. They're stored only inside the profile's encrypted database and
never shown again; use *Forget keys* to remove them.

## 3. Connect a bank

Choose **Connect a bank**, optionally search for your bank, and choose which extras to request:

* **Loans and credit cards** (Plaid Liabilities): interest rates and minimum payments for the Debt page.
* **Investment holdings and trades** (Plaid Investments): for the Investments page.

Transactions are always requested, with up to two years of history. On paid Plaid plans, extra
products may be billed separately; check your plan.

In Production, Simple Budget tells you how many of the 10 Trial connections have been used and asks
you to confirm before using another. It counts connections made from this computer only. If you use
the same keys elsewhere, the Plaid dashboard has the real number.

Plaid's page should then open in your web browser. If it doesn't, use **Open again**, or **Copy
link** and paste the link into your browser's address bar. Choose your bank and sign in there; Simple Budget never
sees your bank password. When you're done, return to the app: it notices the finished connection
within a few seconds and runs the first sync. The page expires after a while; just start again.

**Sandbox test sign-in:** username `user_good`, password `pass_good`. For OAuth test banks, follow the prompts on Plaid's page. More test users:
[Plaid's Sandbox credentials](https://plaid.com/docs/sandbox/test-credentials/).

## 4. Syncing

Simple Budget syncs connected banks when you unlock it and then every 6 hours while it's open (change
the interval in Settings → Bank connections), or when you press **Sync now**. Each sync asks Plaid
only for what changed since the last one (`/transactions/sync`). Balances are Plaid's cached
balances, labelled with their time; the app doesn't call Plaid's paid real-time balance or refresh
endpoints.

If a bank needs you to sign in again (for example after a password change), the bank shows
**Reconnect**. Reconnecting keeps the same connection and doesn't use another Trial slot.

## Troubleshooting

| Message | What to do |
|---|---|
| Check the client ID and the secret | The keys don't match the environment. Copy them again from Developers → Keys, for Sandbox or Production as the profile says. |
| This product isn't enabled | Your Plaid team doesn't have Liabilities or Investments, or the bank doesn't support it. Connect without that extra. |
| The bank needs you to sign in again | Use **Reconnect**. |
| The bank isn't responding | The bank or Plaid is having trouble. Try later. |
| Plaid is limiting requests | Wait a few minutes. |
| The plan's limit on connected banks has been reached | All 10 Trial connections are used. Reconnect an existing bank, import files, or change your Plaid plan. |
| An OAuth bank won't connect in Production | Complete the OAuth steps for that bank in the Plaid dashboard. |
| Plaid's page doesn't open in the browser | Use **Copy link** in the waiting window and paste it into your browser. On Linux with a Flatpak browser, links from other apps also fail when the Flatpak document portal has stopped working: `systemctl --user restart xdg-document-portal` fixes that. |

## For developers: live Sandbox tests

The automated tests never use real credentials. To run the live Sandbox test locally, put your own
Sandbox keys in a file outside the repository:

```sh
mkdir -p ~/.config/simple-budget-dev
install -m 600 /dev/null ~/.config/simple-budget-dev/sandbox.env
# edit it to contain two lines: PLAID_CLIENT_ID=...  and  PLAID_SECRET=...
set -a; . ~/.config/simple-budget-dev/sandbox.env; set +a
cargo test -p simple-budget-core -- --ignored plaid_sandbox --nocapture
```

It creates a test connection, syncs it, forces a re-login and prints a Hosted Link address you can
open to try the browser flow by hand. Never commit the file or paste keys into issues or logs.
