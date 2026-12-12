// The one place reports, budgets, dashboards and the overview add money up. See docs/CALCULATIONS.md.
//
// Transaction amounts are signed from the account owner's view (positive = money in). Spending counts
// expenses, interest and fees, minus refunds and reimbursements; transfers, card payments, investment
// contributions and loan principal moves are never spending or income, so a $100 card purchase paid off
// with a $100 payment is $100 of spending, once.

import type { Account, AccountType, Balances, Facts, TxnKind } from './types'

export const SPENDING_KINDS: ReadonlySet<TxnKind> = new Set(['expense', 'interest', 'refund', 'reimbursement'])
export const INCOME_KINDS: ReadonlySet<TxnKind> = new Set(['income'])
/** Facts.flags bits. */
export const PENDING = 1
export const EXCLUDED = 2
/** Pending, and the user left it out of budgets until it posts. Only budgets read this bit. */
export const HOLD = 4

/** How pending transactions count (Settings → Pending transactions, the `pref.pending` setting). */
export interface PendingPrefs {
  /** Count pending transactions in every total; off: only posted ones. */
  include: boolean
  /** Mark pending transactions in lists. */
  badges: boolean
  /** List pending transactions in a group of their own, above the rest. */
  separate: boolean
  /** Carry a pending transaction's edits over to its posted record (read by the backend on sync). */
  reconcile: boolean
}
export const PENDING_DEFAULTS: PendingPrefs = { include: true, badges: true, separate: false, reconcile: true }

export function pendingPrefs(raw: string | undefined): PendingPrefs {
  try {
    const v: unknown = raw ? JSON.parse(raw) : {}
    const o = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
    const b = (k: keyof PendingPrefs) => (typeof o[k] === 'boolean' ? (o[k] as boolean) : PENDING_DEFAULTS[k])
    return { include: b('include'), badges: b('badges'), separate: b('separate'), reconcile: b('reconcile') }
  } catch {
    return PENDING_DEFAULTS
  }
}

/** The facts every total reads. With "only posted" chosen, pending rows are left out the way excluded
 *  ones are; they keep their PENDING bit, so pending sums and status filters still see them. */
export function effectiveFacts(f: Facts, p: Pick<PendingPrefs, 'include'>): Facts {
  return p.include ? f : { ...f, flags: f.flags.map((x) => (x & PENDING ? x | EXCLUDED : x)) }
}

/** Each account's pending transactions: how many, and their total (split lines added up). */
export function pendingByAccount(f: Facts) {
  const out = new Map<string, { n: number; sum: number }>()
  const seen = new Set<number>()
  for (let i = 0; i < f.date.length; i++) {
    if (!(f.flags[i] & PENDING)) continue
    const e = out.get(f.account[i]) ?? { n: 0, sum: 0 }
    // Split lines share a transaction: count it once, add every line.
    if (!seen.has(f.txn[i])) (seen.add(f.txn[i]), e.n++)
    e.sum += f.amount[i]
    out.set(f.account[i], e)
  }
  return out
}

export const isLiability = (t: AccountType) => t === 'credit' || t === 'loan'

/** An estimate: the bank's posted balance with its pending transactions applied (banks usually leave
 *  them out of it). For a card or loan, the amount owed: a pending purchase (negative) raises it. The
 *  bank's own figures are never changed; this is shown beside them, labelled as projected. */
export const projectedBalance = (a: Pick<Account, 'kind'>, posted: number, pendingSum: number) => (isLiability(a.kind) ? posted - pendingSum : posted + pendingSum)
/** A balance in net-worth terms: liabilities (stored as amount owed) count negative. */
export const signedBalance = (a: Pick<Account, 'kind'>, balance: number) => (isLiability(a.kind) ? -balance : balance)

export interface Totals {
  income: number
  spending: number
  net: number
}

export interface FactFilter {
  from?: string
  to?: string
  accounts?: ReadonlySet<string>
  categories?: ReadonlySet<number | null>
}

/** Indexes of fact rows inside [from, to] (inclusive dates), excluding rows the user excluded. */
export function rows(f: Facts, q: FactFilter = {}): number[] {
  const out: number[] = []
  for (let i = 0; i < f.date.length; i++) {
    const d = f.date[i]
    if ((q.from && d < q.from) || (q.to && d > q.to) || f.flags[i] & EXCLUDED) continue
    if (q.accounts && !q.accounts.has(f.account[i])) continue
    if (q.categories && !q.categories.has(f.category[i])) continue
    out.push(i)
  }
  return out
}

export function totals(f: Facts, q: FactFilter = {}): Totals {
  let income = 0
  let spending = 0
  for (const i of rows(f, q)) {
    if (SPENDING_KINDS.has(f.kind[i])) spending -= f.amount[i]
    else if (INCOME_KINDS.has(f.kind[i])) income += f.amount[i]
  }
  return { income, spending, net: income - spending }
}

/** Spending per category (refunds reduce their own category). */
export function spendingByCategory(f: Facts, q: FactFilter = {}): Map<number | null, number> {
  const m = new Map<number | null, number>()
  for (const i of rows(f, q)) {
    if (!SPENDING_KINDS.has(f.kind[i])) continue
    m.set(f.category[i], (m.get(f.category[i]) ?? 0) - f.amount[i])
  }
  return m
}

export interface MonthRow extends Totals {
  month: string
}

/** Income and spending per calendar month (YYYY-MM), oldest first, with empty months filled. */
export function byMonth(f: Facts, from: string, to: string, q: Omit<FactFilter, 'from' | 'to'> = {}): MonthRow[] {
  const m = new Map<string, MonthRow>()
  for (let k = from.slice(0, 7); k <= to.slice(0, 7); k = addMonths(`${k}-01`, 1).slice(0, 7)) m.set(k, { month: k, income: 0, spending: 0, net: 0 })
  for (const i of rows(f, { ...q, from, to })) {
    const r = m.get(f.date[i].slice(0, 7))
    if (!r) continue
    if (SPENDING_KINDS.has(f.kind[i])) r.spending -= f.amount[i]
    else if (INCOME_KINDS.has(f.kind[i])) r.income += f.amount[i]
  }
  for (const r of m.values()) r.net = r.income - r.spending
  return [...m.values()]
}

export interface NetWorth {
  assets: number
  liabilities: number
  net: number
  liquid: number
}

/** From current balances. Closed accounts are left out. */
export function netWorth(accounts: Account[]): NetWorth {
  let assets = 0
  let liabilities = 0
  let liquid = 0
  for (const a of accounts) {
    if (a.closed || a.balanceCurrent === null) continue
    if (isLiability(a.kind)) liabilities += a.balanceCurrent
    else {
      assets += a.balanceCurrent
      if (a.liquid) liquid += a.balanceCurrent
    }
  }
  return { assets, liabilities, net: assets - liabilities, liquid }
}

/**
 * Net worth on each of `dates` (ascending), from daily balance snapshots. An account's balance on a date
 * is its latest snapshot on or before that date; before its first snapshot it counts as zero.
 */
export function netWorthSeries(b: Balances, accounts: Account[], dates: string[]): (NetWorth & { date: string })[] {
  const kind = new Map(accounts.filter((a) => !a.closed).map((a) => [a.id, a]))
  const out = dates.map((date) => ({ date, assets: 0, liabilities: 0, net: 0, liquid: 0 }))
  // Snapshots arrive sorted by account, then date.
  let i = 0
  while (i < b.account.length) {
    const id = b.account[i]
    const a = kind.get(id)
    let j = i
    while (j < b.account.length && b.account[j] === id) j++
    if (a) {
      let k = i
      for (const o of out) {
        while (k + 1 < j && b.date[k + 1] <= o.date) k++
        if (b.date[k] > o.date) continue
        const v = b.balance[k]
        if (isLiability(a.kind)) o.liabilities += v
        else {
          o.assets += v
          if (a.liquid) o.liquid += v
        }
      }
    }
    i = j
  }
  for (const o of out) o.net = o.assets - o.liabilities
  return out
}

// ---------- dates (YYYY-MM-DD strings, local calendar) ----------

export const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const today = () => iso(new Date())
export const parseDate = (s: string) => new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)))
export const addDays = (s: string, n: number) => {
  const d = parseDate(s)
  d.setDate(d.getDate() + n)
  return iso(d)
}
/** Adds months, clamping the day to the end of a shorter month (Jan 31 + 1 → Feb 28/29). */
export function addMonths(s: string, n: number): string {
  const d = parseDate(s)
  const day = d.getDate()
  d.setDate(1)
  d.setMonth(d.getMonth() + n)
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(day, last))
  return iso(d)
}
export const monthStart = (s: string) => `${s.slice(0, 7)}-01`
export const monthEnd = (s: string) => addDays(addMonths(monthStart(s), 1), -1)
export const monthLabel = (ym: string, long = false) => parseDate(`${ym.slice(0, 7)}-01`).toLocaleDateString(undefined, { month: long ? 'long' : 'short', year: long ? 'numeric' : '2-digit' })
export const dateLabel = (s: string, withYear = false) => parseDate(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}) })
