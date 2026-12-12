// What dashboards and reports can chart: each source is a table of fields built from the open
// profile's data. Money is in cents. Spending, income, net worth and budget figures come from
// finance.ts and budget.ts, so a chart always agrees with the rest of the app (docs/CALCULATIONS.md).

import * as B from './budget'
import { EXCLUDED, INCOME_KINDS, PENDING, SPENDING_KINDS, addMonths, isLiability, monthEnd, monthStart, netWorthSeries, signedBalance } from './finance'
import { KIND_LABEL, categoryIndex } from './names'
import type { Account, Balances, Category, DebtTerms, Facts, Frequency, Holding, Merchant, Recurring, Tag } from './types'
import type { Value } from './calc'
import { GOAL_KIND, type Goal, effective } from './goals'

export type FieldType = 'date' | 'money' | 'number' | 'percent' | 'text'
export type Agg = 'sum' | 'avg' | 'min' | 'max' | 'count' | 'countd' | 'median' | 'last'

export interface FieldDef {
  id: string
  label: string
  type: FieldType
  /** Measures have a default aggregation; dimensions don't. */
  agg?: Agg
  about?: string
}

export interface Ctx {
  accounts: Account[]
  categories: Category[]
  merchants: Merchant[]
  facts: Facts
  balances: Balances
  tags: Tag[]
  recurring: Recurring[]
  holdings: Holding[]
  debtTerms: DebtTerms[]
  budgets: { name: string; b: B.Budget }[]
  goals: { id: string; name: string; goal: Goal }[]
  today: string
}

export interface Source {
  id: string
  label: string
  about: string
  /** The field date ranges apply to. */
  date: string | null
  fields: FieldDef[]
  /** Id columns after the fields in every row, for joining tables in Simple Viz (docs/SIMPLE_SUITE_LINK.md).
   *  Not offered in the chart builder. */
  keys?: FieldDef[]
  rows: (c: Ctx) => Value[][]
}

const dim = (id: string, label: string, type: FieldType = 'text', about?: string): FieldDef => ({ id, label, type, about })
const measure = (id: string, label: string, agg: Agg = 'sum', type: FieldType = 'money', about?: string): FieldDef => ({ id, label, type, agg, about })

/** Month ends from the first date to this month, with today standing in for this month's end. */
function monthEnds(first: string, today: string): string[] {
  const out: string[] = []
  for (let m = monthStart(first); m <= today; m = addMonths(m, 1)) out.push(monthEnd(m) > today ? today : monthEnd(m))
  return out
}

export const MONTHS_PER: Record<Frequency, number> = { weekly: 52 / 12, biweekly: 26 / 12, semimonthly: 2, monthly: 1, quarterly: 1 / 3, semiannual: 1 / 6, annual: 1 / 12 }

const transactions: Source = {
  id: 'transactions',
  label: 'Transactions',
  about: 'Every transaction (split lines counted separately), except ones left out of reports.',
  date: 'date',
  fields: [
    dim('date', 'Date', 'date'),
    dim('account', 'Account'),
    dim('institution', 'Institution'),
    dim('merchant', 'Merchant'),
    dim('category', 'Category'),
    dim('subcategory', 'Subcategory'),
    dim('type', 'Transaction type'),
    dim('tags', 'Tags'),
    dim('essential', 'Essential'),
    dim('status', 'Status', 'text', 'Pending until the bank posts it.'),
    measure('amount', 'Amount', 'sum', 'money', 'Signed: money in is positive.'),
    measure('income', 'Income'),
    measure('spending', 'Spending', 'sum', 'money', 'Expenses and interest, minus refunds.'),
    measure('transfers', 'Money moved', 'sum', 'money', 'Transfers, card payments, investment contributions and loan principal: the outgoing side. Never spending.'),
    measure('savings', 'Savings', 'sum', 'money', 'Income minus spending.'),
    measure('essential_spending', 'Essential spending'),
    measure('txn', 'Transactions', 'countd', 'number'),
  ],
  keys: [dim('account_id', 'Account id'), dim('category_id', 'Category id', 'number'), dim('merchant_id', 'Merchant id', 'number')],
  rows: (c) => {
    const ci = categoryIndex(c.categories)
    const acct = new Map(c.accounts.map((a) => [a.id, a]))
    const merchant = new Map(c.merchants.map((m) => [m.id, m.name]))
    const tag = new Map(c.tags.map((t) => [String(t.id), t.name]))
    const f = c.facts
    const out: Value[][] = []
    for (let i = 0; i < f.date.length; i++) {
      if (f.flags[i] & EXCLUDED) continue
      const k = f.kind[i]
      const a = f.amount[i]
      const cat = f.category[i] === null ? undefined : ci.byId.get(f.category[i]!)
      const root = ci.root(f.category[i])
      const spend = SPENDING_KINDS.has(k) ? -a : 0
      const inc = INCOME_KINDS.has(k) ? a : 0
      const account = acct.get(f.account[i])
      out.push([
        f.date[i],
        account?.name ?? 'Unknown account',
        account?.institution ?? 'Manual',
        f.merchant[i] === null ? '(none)' : (merchant.get(f.merchant[i]!) ?? '(none)'),
        root?.name ?? 'Uncategorized',
        cat && cat.parentId !== null ? cat.name : '(none)',
        KIND_LABEL[k],
        f.tags[i] ? f.tags[i].split(',').map((t) => tag.get(t) ?? t).join(', ') : '(none)',
        cat ? (cat.essential || root?.essential ? 'Essential' : 'Non-essential') : 'Non-essential',
        f.flags[i] & PENDING ? 'Pending' : 'Posted',
        a,
        inc,
        spend,
        !SPENDING_KINDS.has(k) && !INCOME_KINDS.has(k) && a < 0 ? -a : 0,
        inc - spend,
        cat && (cat.essential || root?.essential) ? spend : 0,
        f.txn[i],
        f.account[i],
        f.category[i],
        f.merchant[i],
      ])
    }
    return out
  },
}

const balances: Source = {
  id: 'balances',
  label: 'Account balances',
  about: 'Each account’s balance at the end of every month (and today), from daily snapshots. Debts count negative.',
  date: 'date',
  fields: [dim('date', 'Date', 'date'), dim('account', 'Account'), dim('account_type', 'Account type'), dim('institution', 'Institution'), measure('balance', 'Balance', 'last')],
  rows: (c) => {
    const out: Value[][] = []
    const b = c.balances
    const byId = new Map(c.accounts.filter((a) => !a.closed && !a.hidden).map((a) => [a.id, a]))
    let i = 0
    while (i < b.account.length) {
      const id = b.account[i]
      let j = i
      while (j < b.account.length && b.account[j] === id) j++
      const a = byId.get(id)
      if (a) {
        let k = i
        for (const d of monthEnds(b.date[i], c.today)) {
          while (k + 1 < j && b.date[k + 1] <= d) k++
          if (b.date[k] <= d) out.push([d, a.name, a.kind, a.institution ?? 'Manual', signedBalance(a, b.balance[k])])
        }
        byId.delete(id)
      }
      i = j
    }
    // Accounts without history: today's balance only.
    for (const a of byId.values()) if (a.balanceCurrent !== null) out.push([c.today, a.name, a.kind, a.institution ?? 'Manual', signedBalance(a, a.balanceCurrent)])
    return out
  },
}

const networth: Source = {
  id: 'networth',
  label: 'Net worth',
  about: 'Assets, debts and net worth at the end of every month, and today.',
  date: 'date',
  fields: [dim('date', 'Date', 'date'), measure('assets', 'Assets', 'last'), measure('liabilities', 'Debts', 'last'), measure('net', 'Net worth', 'last'), measure('liquid', 'Cash and liquid assets', 'last')],
  rows: (c) => {
    const first = c.balances.date.reduce<string | null>((m, d) => (m === null || d < m ? d : m), null) ?? c.today
    return netWorthSeries(c.balances, c.accounts, monthEnds(first, c.today)).map((n) => [n.date, n.assets, n.liabilities, n.net, n.liquid])
  },
}

const budgets: Source = {
  id: 'budgets',
  label: 'Budgets',
  about: 'Each budget line in the current period and the 12 before it.',
  date: 'period',
  fields: [
    dim('budget', 'Budget'),
    dim('line', 'Budget line'),
    dim('period', 'Period start', 'date'),
    dim('current', 'Current period'),
    measure('budgeted', 'Budgeted'),
    measure('spent', 'Spent'),
    measure('remaining', 'Remaining'),
    measure('utilization', 'Utilization', 'avg', 'percent', 'Spent as a share of budgeted.'),
  ],
  rows: (c) => {
    const ci = categoryIndex(c.categories)
    const merchant = new Map(c.merchants.map((m) => [m.id, m.name]))
    const account = new Map(c.accounts.map((a) => [a.id, a.name]))
    const label = (t: B.Target) => ('category' in t ? ci.path(t.category) : 'merchant' in t ? (merchant.get(t.merchant) ?? 'Merchant') : (account.get(t.account) ?? 'Account'))
    const first = c.facts.date.reduce<string | null>((m, d) => (m === null || d < m ? d : m), null)
    const out: Value[][] = []
    for (const { name, b } of c.budgets) {
      const now = B.periodAt(b, c.today)
      const periods = B.canShift(b) ? Array.from({ length: 13 }, (_, k) => B.shiftPeriod(b, now, k - 12)) : [now]
      for (const p of periods) {
        const s = B.status(b, c.facts, c.categories, p, c.today, first)
        for (const l of s.lines) out.push([name, label(l.line.target), p.start, s.current ? 'Yes' : 'No', l.budgeted, l.actual, l.remaining, l.budgeted > 0 ? l.actual / l.budgeted : null])
      }
    }
    return out
  },
}

const recurring: Source = {
  id: 'recurring',
  label: 'Recurring and subscriptions',
  about: 'Bills, subscriptions, paychecks and other series found in your transactions (dismissed ones left out).',
  date: 'next',
  fields: [
    dim('name', 'Name'),
    dim('kind', 'Kind'),
    dim('frequency', 'Frequency'),
    dim('direction', 'Direction'),
    dim('next', 'Next date', 'date'),
    dim('category', 'Category'),
    measure('amount', 'Amount', 'sum', 'money', 'Each payment, as a positive amount.'),
    measure('monthly', 'Monthly cost', 'sum', 'money', 'The amount converted to a monthly figure.'),
    measure('annual', 'Annual cost'),
  ],
  rows: (c) => {
    const ci = categoryIndex(c.categories)
    return c.recurring
      .filter((r) => r.status !== 'dismissed')
      .map((r) => {
        const m = Math.round(Math.abs(r.amount) * MONTHS_PER[r.frequency])
        return [r.name, r.kind, r.frequency, r.amount < 0 ? 'Money out' : 'Money in', r.nextDate, ci.name(r.categoryId), Math.abs(r.amount), m, m * 12]
      })
  },
}

const holdings: Source = {
  id: 'holdings',
  label: 'Investment holdings',
  about: 'Current holdings in investment accounts. Gains need a cost basis from your broker.',
  date: null,
  fields: [dim('security', 'Security'), dim('ticker', 'Ticker'), dim('account', 'Account'), dim('security_type', 'Security type'), measure('value', 'Value'), measure('cost', 'Cost basis'), measure('gain', 'Unrealized gain'), measure('quantity', 'Quantity', 'sum', 'number')],
  rows: (c) => {
    const account = new Map(c.accounts.map((a) => [a.id, a.name]))
    return c.holdings.map((h) => [h.name ?? h.ticker ?? 'Unknown', h.ticker ?? '(none)', account.get(h.accountId) ?? 'Account', h.kind ?? 'Other', h.value, h.costBasis, h.value !== null && h.costBasis !== null ? h.value - h.costBasis : null, Number(h.quantity)])
  },
}

const debts: Source = {
  id: 'debts',
  label: 'Debts',
  about: 'Credit cards and loans with what you owe and their terms.',
  date: null,
  fields: [dim('account', 'Account'), dim('account_type', 'Debt type'), dim('next_due', 'Next due', 'date'), measure('owed', 'Owed'), measure('apr', 'APR', 'avg', 'percent'), measure('minimum', 'Minimum payment'), measure('limit', 'Credit limit')],
  rows: (c) => {
    const terms = new Map(c.debtTerms.map((t) => [t.accountId, t]))
    return c.accounts
      .filter((a) => !a.closed && isLiability(a.kind))
      .map((a) => {
        const t = terms.get(a.id)
        return [a.name, a.kind === 'credit' ? 'Credit card' : 'Loan', t?.nextDue ?? null, a.balanceCurrent ?? 0, t?.aprBp == null ? null : t.aprBp / 10_000, t?.minPayment ?? null, a.creditLimit]
      })
  },
}

/** Where money comes from and goes: income categories → Total income → spending categories and Saved. */
const flows: Source = {
  id: 'flows',
  label: 'Money flow',
  about: 'Income by category into a total, and out to spending categories and savings. Made for Sankey diagrams.',
  date: 'date',
  fields: [dim('date', 'Date', 'date'), dim('from', 'From'), dim('to', 'To'), measure('amount', 'Amount')],
  rows: (c) => {
    const ci = categoryIndex(c.categories)
    const f = c.facts
    const out: Value[][] = []
    for (let i = 0; i < f.date.length; i++) {
      if (f.flags[i] & EXCLUDED) continue
      const name = ci.root(f.category[i])?.name ?? 'Uncategorized'
      if (INCOME_KINDS.has(f.kind[i])) out.push([f.date[i], name, 'Total income', f.amount[i]], [f.date[i], 'Total income', 'Saved', f.amount[i]])
      else if (SPENDING_KINDS.has(f.kind[i])) out.push([f.date[i], 'Total income', name, -f.amount[i]], [f.date[i], 'Total income', 'Saved', f.amount[i]])
    }
    return out
  },
}

const goals: Source = {
  id: 'goals',
  label: 'Savings goals',
  about: 'Each goal with what it has set aside (never counting the same dollars twice) and its target.',
  date: null,
  fields: [dim('goal', 'Goal'), dim('goal_type', 'Goal type'), dim('target_date', 'Target date', 'date'), measure('saved', 'Saved'), measure('target', 'Target'), measure('remaining', 'Still to save'), measure('progress', 'Progress', 'avg', 'percent')],
  rows: (c) => {
    const have = effective(c.goals, c.accounts)
    return c.goals.map(({ id, name, goal }) => {
      const saved = have.get(id) ?? 0
      return [name, GOAL_KIND[goal.kind], goal.targetDate, saved, goal.target, Math.max(0, goal.target - saved), Math.min(1, saved / goal.target)]
    })
  },
}

export const SOURCES: Source[] = [transactions, balances, networth, budgets, recurring, flows, holdings, debts, goals]

const scoped = new WeakMap<Ctx, Map<string, Ctx>>()

/** The data of only the named accounts (every account with each name), so every source, net worth and
 *  budgets included, follows a dashboard's account filter. Memoized per data and filter. */
export function scopeToAccounts(c: Ctx, names: string[]): Ctx {
  const key = [...names].sort().join('\u0001')
  let m = scoped.get(c)
  if (!m) scoped.set(c, (m = new Map()))
  const hit = m.get(key)
  if (hit) return hit
  const want = new Set(names)
  const ids = new Set(c.accounts.filter((a) => want.has(a.name)).map((a) => a.id))
  const keep = <T>(cols: T, account: string[]): T => {
    const idx: number[] = []
    for (let i = 0; i < account.length; i++) if (ids.has(account[i])) idx.push(i)
    return Object.fromEntries(Object.entries(cols as Record<string, unknown[]>).map(([k, v]) => [k, idx.map((i) => v[i])])) as T
  }
  const out: Ctx = {
    ...c,
    accounts: c.accounts.filter((a) => ids.has(a.id)),
    facts: keep(c.facts, c.facts.account),
    balances: keep(c.balances, c.balances.account),
    holdings: c.holdings.filter((h) => ids.has(h.accountId)),
    debtTerms: c.debtTerms.filter((t) => ids.has(t.accountId)),
    recurring: c.recurring.filter((r) => r.accountId !== null && ids.has(r.accountId)),
    goals: c.goals.filter((g) => g.goal.allocations.some((a) => ids.has(a.accountId))),
  }
  m.set(key, out)
  return out
}
export const source = (id: string) => SOURCES.find((s) => s.id === id) ?? SOURCES[0]
// ponytail: no forecast source; the Cash Flow page charts and exports it. Add one if dashboards need it.
