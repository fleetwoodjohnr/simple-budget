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

Pending transactions count as soon as they appear. When the bank posts one, the posted record takes its place, keeping your category, notes, tags, splits and receipts. A pending transaction the bank drops disappears.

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
