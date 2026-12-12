# How Simple Budget calculates

Every total in the app comes from the rules on this page. The code that implements them:

- `crates/core/src/money.rs`: amounts.
- `crates/core/src/categorize/` and `crates/core/src/transfers.rs`: kinds and transfers.
- `src/lib/finance.ts`: spending, income and net worth.
- `src/lib/budget.ts`: budgets.

## Money

- **Amounts are whole cents.** They are stored as integers (`i64`) everywhere. Floating point never touches a stored amount.
- **Bank amounts are parsed from their decimal text**, not from a float. Anything that isn't a plain decimal is refused. Amounts with more decimal places than the currency uses are rounded half away from zero.
- **Positive means money in.** Plaid reports purchases as positive amounts, so the sign is flipped once, when the data arrives.
- **Card and loan balances are stored as the amount owed.** Net worth counts them as negative.

## Kinds: what counts as spending

Every transaction has one kind. The kind decides whether it counts:

| Kind | Counts as |
|---|---|
| expense | spending |
| interest | spending (interest and finance charges) |
| refund, reimbursement | less spending (they reduce the category they're in) |
| income | income |
| transfer, cc_payment | neither: money moving between your own accounts |
| inv_contribution, inv_withdrawal | neither: shown on Investments |
| debt_principal | neither: the loan balance goes down. Interest is separate. |
| asset_purchase, adjustment | neither |

**Spending** = expenses + interest − refunds − reimbursements.
**Income** = income.
**Net** = income − spending.

A transaction you mark "leave out of reports and budgets" is left out of all three.

### Why a card purchase isn't counted twice

A $100 purchase on a credit card is an **expense** on the card account. Paying the card from checking produces two transactions:

1. −$100 in checking.
2. +$100 on the card.

Both are **cc_payment**, which is never spending. Total spending is therefore $100, once. The test `card_purchase_plus_payment_is_spent_once` checks this, and so does `finance.test.ts`.

### How the kind is chosen

Unless you set the kind yourself, it is chosen in this order:

1. **Rules.** A rule's "set the type" action.
2. **Card payments.** The credit card payment category, or a Plaid `LOAN_PAYMENTS_CREDIT_CARD` category, gives cc_payment.
3. **Investments.** The investments category gives inv_contribution for money out and inv_withdrawal for money in.
4. **Interest.** Plaid's bank-fee interest category on money out gives interest.
5. **The category's own kind.** A category's kind (spending, income or transfer) decides the rest. For spending categories:
   - Money out is an expense.
   - Money in is a refund.
   - Money in with no category is treated as income until you review it, never as a refund.

## Transfers between your own accounts

Two transactions are matched as one transfer when all of these hold:

- They are in different accounts.
- Their amounts are exactly opposite.
- They are at most 3 days apart.
- At least one of them looks like a transfer, by its category, the bank's category or its description.

If **both** look like a transfer, the match is confirmed automatically. If only **one** does, the match is suggested and waits for you in the review queue.

You can:

- confirm a match;
- separate one (it is never matched again);
- match two transactions yourself.

Matched transfers are never spending or income.

## Categories

A category is chosen in this order. Your own choice always wins:

1. **Your choice** on the transaction. Syncs, rules and re-imports never change it.
2. **Rules**, in list order: the first matching rule that sets a category wins.
3. **Merchant memory.** The category you chose for that merchant's future transactions.
4. **The bank's category** (Plaid's personal finance category), mapped to ours.
5. **The built-in hint** for well-known merchants. For example, Netflix goes to Subscriptions.
6. **Uncategorized**, which puts the transaction in the review queue.

## Splits

A split replaces its transaction in every total. Each line counts in its own category, and the lines must add up to the transaction's amount exactly, to the cent. The app refuses to save a split that doesn't.

## Pending transactions

Pending transactions count as soon as they appear, in every total: spending, income, categories, budgets, cash flow, forecasts, reports and dashboards. A $100 pending purchase is $100 of spending at once.

- **Posting.** When the bank posts one, the posted record takes the pending one's place, keeping your category, notes, tags, splits and receipts. Its final amount replaces the pending amount: a $50 restaurant charge that posts as $60 with the tip is $60, never $110. This holds when the bank posts it in a later sync than the one that dropped the pending record.
- **Matching.** Plaid names the pending record a posted one replaces, and that is what is used. When it doesn't, a posted record takes a pending one's place only when all of these hold:
  - the bank dropped the pending one in the same sync;
  - they're in the same account;
  - they're at the same merchant, as the bank described both;
  - the posted date is 0 to 7 days after the pending one;
  - the amount is between 10% less and 30% more;
  - there's no other candidate on either side.

  A matching amount or name alone never merges two transactions.
- **Canceled.** A pending transaction the bank drops (an expired hold, a reversed authorization) stops counting everywhere, and budgets get the money back. It stays on record under Transactions → Canceled.
- **What the bank said is kept.** Each transaction remembers the bank's own status (pending, posted, canceled) apart from how Simple Budget counts it. Syncing the same transactions again never adds a copy.
- **Balances.** Bank balances are shown exactly as the bank reports them: the posted balance and the available balance. Pending transactions never change either, and net worth uses the bank's balance. Accounts also shows each account's pending total, and a **projected** balance (the posted balance with pending transactions applied), labelled as an estimate.
- **Your choices** (Settings → Pending transactions):
  - count only posted transactions instead;
  - turn off the Pending label;
  - list pending transactions first;
  - turn off matching, so posted records arrive as new transactions without your edits.

  On a single pending transaction, **Leave out of budgets until it posts** keeps a hold that will change (a gas station or hotel deposit) out of budgets. It still counts in spending and reports, and counts in budgets again once posted.
- **Transfers.** A pending transfer between your own accounts isn't matched until both sides post. Meanwhile the bank's transfer category keeps it out of spending.

## Budgets

### Periods

| Period | How it runs |
|---|---|
| Monthly | Calendar months. |
| Yearly | Calendar years. |
| Weekly | 7 days, starting on the weekday you chose. |
| Paycheck | From one payday to the day before the next, following a detected income series. Weekly, every two weeks and monthly pay run from the last payday. Twice-monthly pay runs the 1st to the 14th, then the 15th to the end of the month. |
| Custom | One period between two dates. |
| Rolling | The last N days, ending today. |

All periods count calendar days, so daylight-saving changes don't move them. A month that starts on the 31st clamps to shorter months, for example Jan 31, then Feb 28, then Mar 31. It never drifts to the 28th for good.

### Which line a transaction counts toward

Each spending transaction, or each split line, counts toward **at most one** budget line. It goes to the first of these that the budget has a line for:

1. its merchant;
2. its category;
3. that category's parent category;
4. its account.

Anything left over is **Everything else**. So:

- A line on a top-level category covers its subcategories, except ones that have their own line.
- The lines plus Everything else always add up to total spending for the period, as defined above.

A budget can't have two lines for the same thing.

### Per line

- **Budgeted** = the line's amount + rollover + envelope moves for this period.
- **Rollover**, when it's on, carries the previous periods' leftovers forward. It goes back to the budget's start date, and at most 60 periods. Overspending carries forward too, as a negative.
- **Remaining** = budgeted − spent.
- **Expected by today** = budgeted × days so far ÷ days in the period, counting today. It is shown only for the current period. Fixed bills have no expected pace.
- **Projected**:
  - For the current period, spent × days in the period ÷ days so far.
  - For a fixed bill, the larger of its amount and what's been spent.
  - For a finished period, what was spent.
- **Per day** = remaining ÷ days left, counting today, rounded down. It is never below zero.
- **Usually** = the average spent in up to 6 complete periods before this one. Periods that began before your data does are left out.

### Zero-based and envelopes

- **Left to assign** = planned income per period − the sum of the line amounts. "Every dollar has a job" when it reaches zero.
- **Envelope moves** take money from one line and give it to another, for one period only. Moves always add up to zero.

### Suggested amounts

1. Take up to the last 6 **full calendar months** before this one. Months that began before your data does are left out. Months with no spending count as $0.
2. Fewer than 3 such months gives no suggestion.
3. Average the spending for the line, counted with the same rules as above, then add 5%.
4. For a period other than a month, scale the result:
   - by days × 12 ÷ 365.25;
   - by 12 for a year;
   - by ½ for half a month.
5. Round **up** to the next **$25**, or the next $5 for periods shorter than a month. The arithmetic stays in whole cents: `ceil(sum × 105 × length ÷ (months × 100 × 25.00)) × 25.00`.

   For example, an average of $500.00 gives $525. An average of $500.01 gives $550.

If every month was within 5% of the average, the suggestion is added as a fixed bill. Suggestions you turn down don't come back for that budget.

### Alerts

When a line reaches one of the budget's alert percentages (80% and 100% unless you change them), you get one notification for that line, that percentage and that period. The check runs after each data load, whether or not the Budgets page is open.

## Charts and dashboards

Charts read the same numbers as the rest of the app: "Spending" and "Income" in the chart builder are
the definitions above (expenses minus refunds; transfers, card payments and investment moves are never
spending), computed per split line, with excluded transactions left out.

- **Sources.** Transactions; account balances (each account's balance carried forward to every month
  end and today, debts negative); net worth (assets − debts per month end); budgets (each line's
  budgeted, spent and remaining for the last 13 periods, from the budget rules above); recurring
  (monthly cost = amount × periods per year ÷ 12); money flow (income category → Total income →
  spending category or Saved); holdings; debts.
- **Dates.** "This month", "This year" and other periods in progress end today. A dashboard's dates
  replace each chart's own, except for charts set to "All time" (current balances) and upcoming
  bills.
- **Comparisons.** The same query runs again over an earlier range, then lines up by position in the
  period: "previous month" compares Dec 1–10 with Nov 1–10, not with all of November. "Average" is the
  mean of the 6 periods before, each the same length as the current one.
- **Balances** are summed with "latest": the last value in each group, not a total of every day.
- **Calculated fields** work on each group of a chart (a month, a category) after it is summed. Money
  fields are in dollars inside a formula; a money result is rounded to the cent. Division by zero
  gives a blank, not zero. Built in:
  - Savings rate = (Income − Spending) ÷ Income × 100, blank when there's no income.
  - Disposable income = Income − Essential spending.
  - Average monthly spending = Spending ÷ the number of months the group covers.
  - Budget variance = Budgeted − Spent.
  - Debt to assets = Debts ÷ Assets × 100.
  The formula language has no access to files, the network or the page: it is parsed by the app and
  only allow-listed functions run, with limits on length and nesting.
- **Dashboards from Simple Viz** are computed by Simple Viz's engine (DuckDB, in the window) over
  the tables the Simple Suite link serves ([SIMPLE_SUITE_LINK.md](SIMPLE_SUITE_LINK.md)), so they
  match Simple Viz showing the same dashboard: `transactions` follows the pending setting above, money
  columns are exact to the cent, and their formulas are Simple Viz's. **Open in Simple Viz** carries a
  dashboard's charts and calculated fields over with the same meaning (a balance is its value on the
  period's last date; Average monthly spending divides by the months that have transactions, as here)
  and lists what it can't: comparisons, "next 30 days", balances by quarter or year.

## Recurring payments and subscriptions

- A series is detected from at least three payments to the same merchant at a steady interval (two for yearly and twice-yearly ones), weekly to annual, with similar amounts. Detection runs after every sync and file import. You confirm, edit or dismiss each one; dismissed series are left out everywhere.
- **Per month / per year**: the series' typical amount × how often it happens (weekly = 52/12 a month, every two weeks = 26/12, twice a month = 2, quarterly = 1/3, and so on).
- **Average**: the mean of the last 12 payments. A **price change** is a new amount more than 2% away from the previous price that the next payment confirms (or the latest payment), so a one-off variation in a bill isn't one.
- **Next date**: the last payment plus one interval; monthly series keep their day of the month (Jan 31 → Feb 28 → Mar 31).
- A notification is raised when a confirmed bill or subscription is due within three days. Simple Budget never pays, changes or cancels anything.

## Cash flow forecast

All figures are projections, labelled as such.

- **Start**: the balances of accounts marked as cash (checking and savings by default), as of their last update.
- **Recurring**: every series that isn't dismissed repeats on its schedule at its typical amount. Transfers between your own accounts are left out (they don't change your cash in total).
- **Card balances** already owed are paid in full on the card's next due date (or in 14 days when unknown).
- **Everyday spending** is spread evenly across the days: by default your average monthly spending over the last three full months, leaving out the payments of the recurring series counted above (matched payment by payment). You can use your budget's flexible lines, or your own figure, instead. The daily amount is `monthly × 12 ÷ 365.25`, rounded so the days add up to the exact total.
- **Planned** transactions and **what-ifs** (income up or down by a percentage, a changed or stopped series, an added amount, a debt paid off early) apply only to the projection and are compared against the baseline.
- A **shortfall** is any day the projected cash falls below zero. Interest, investment returns and taxes aren't projected.

## Savings goals

- A goal sets aside amounts from one or more accounts. No money moves.
- **No double counting**: if an account's balance is less than what all goals set aside from it, each goal's share from that account is scaled down in proportion (rounded down to the cent).
- **Progress** = what the goal has ÷ its target. **Needed** = what's left ÷ the number of planned contributions between tomorrow and the target date (rounded up to the cent).
- **Estimated completion**: the date of the contribution that reaches the target at your planned amount; without a plan, at your average over the last 90 days. A dated goal is **behind** when that date is after the target date.
- Changing a goal's set-aside amounts records the difference as a contribution on that day.

## Debt

- **Interest each month** = balance × APR ÷ 12, rounded to the cent, added before that month's payment. Real lenders often compound daily, so their figures can differ by a little.
- An unknown **minimum payment** is estimated as 1% of the balance plus a month's interest, at least $25; an unknown APR counts as 0% (the page says when terms are missing).
- **Plans**: minimums only; snowball (smallest balance first) and avalanche (highest rate first), where the extra plus each paid-off debt's minimum goes to the next debt; your own order; fixed payments per debt; or the extra on one chosen debt. Minimums stay at today's amount. A plan that doesn't finish within 50 years is shown as "never".
- **Card utilization** = card balances ÷ card credit limits. **Interest, last year** is interest charges recorded as transactions; interest inside a loan payment isn't broken out.
- Terms you enter by hand are kept; later bank syncs don't overwrite them.

## Net worth and investments

- **Net worth** = total assets − total debts, from each open account's current balance. Over time, each month uses the last balance recorded for each account on or before that month's end.
- **Liquid net worth** = balances of accounts marked as cash and liquid assets − all debts (including mortgages and loans).
- Assets you add by hand (a home, a car) count at the value you last entered.
- **Contributions and withdrawals** come from the brokerage's investment transactions (contribution or deposit; withdrawal or distribution). **Market change and income** over 12 months = the change in value − (contributions − withdrawals). It includes dividends, interest and fees, and is not a rate of return.
- **Unrealized gain** = value − cost basis, for holdings whose brokerage reports a cost basis. Simple Budget doesn't calculate rates of return or fetch market prices.
