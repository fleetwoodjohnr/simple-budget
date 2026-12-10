// Cash-flow forecast: day by day from today, starting with the cash in liquid accounts.
//
//   + recurring income (paychecks)          − recurring bills, subscriptions and loan payments
//   − everyday spending, spread evenly       − credit card balances already owed, on their due date
//   ± planned transactions you enter        ± a what-if scenario's changes
//
// Recurring transfers (e.g. card payments, moving money to savings) are left out: they move money
// between your own accounts, and the card balances they pay are counted once above. Future spending on
// a card is treated as cash leaving when it's spent; statement timing isn't modelled. Everything here is
// a projection, never a record: nothing is written to your transactions.

import { SPENDING_KINDS, addDays, isLiability, netWorth, rows } from './finance'
import { occurrences } from './recurring'
import type { Account, DebtTerms, Facts, Frequency, Recurring } from './types'

export interface Planned {
  id: string
  name: string
  date: string
  /** Signed cents: money in is positive. */
  amount: number
  repeat: 'once' | Frequency
}

export type Adjustment =
  | { kind: 'income_pct'; pct: number }
  | { kind: 'change'; recurringId: number; amount: number }
  | { kind: 'stop'; recurringId: number }
  | { kind: 'add'; name: string; date: string; amount: number; repeat: 'once' | Frequency }
  | { kind: 'payoff'; accountId: string; date: string; stopRecurringId?: number }

export interface Scenario {
  name: string
  adjustments: Adjustment[]
}

export type EventKind = 'income' | 'bill' | 'subscription' | 'loan' | 'other' | 'card' | 'planned' | 'what-if'
export interface Event {
  date: string
  name: string
  amount: number
  kind: EventKind
}

export interface ForecastInput {
  today: string
  days: number
  accounts: Account[]
  recurring: Recurring[]
  debtTerms: DebtTerms[]
  /** Everyday spending per month not covered by recurring bills (positive cents). */
  spendingPerMonth: number
  planned: Planned[]
}

export interface Day {
  date: string
  /** Cash at the end of the day. */
  balance: number
  in: number
  out: number
}

export interface Forecast {
  start: number
  days: Day[]
  events: Event[]
  low: { date: string; balance: number }
  /** The first day of each stretch below zero. */
  shortfalls: { date: string; balance: number }[]
}

const RKIND: Record<Recurring['kind'], EventKind> = { income: 'income', bill: 'bill', subscription: 'subscription', loan: 'loan', other: 'other', transfer: 'other' }

/**
 * Everyday spending per month: average spending over the whole months from `from` to `to`, leaving out the
 * payments of recurring series the forecast adds on their own schedule (matched by merchant, date and
 * amount), so nothing counts twice. Series payments that weren't spending aren't in the average to begin with.
 */
export function everydaySpending(f: Facts, from: string, to: string, recurring: Recurring[]): number {
  const own = new Set<string>()
  for (const r of recurring) if (r.status !== 'dismissed' && r.kind !== 'transfer' && r.amount < 0) for (const [d, a] of r.history) own.add(`${r.merchantId}|${d}|${Math.abs(a)}`)
  let spent = 0
  for (const i of rows(f, { from, to })) if (SPENDING_KINDS.has(f.kind[i]) && !own.has(`${f.merchant[i]}|${f.date[i]}|${Math.abs(f.amount[i])}`)) spent -= f.amount[i]
  const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1
  return Math.max(0, Math.round(spent / months))
}

export function forecast(input: ForecastInput, scenario?: Scenario | null): Forecast {
  const { today } = input
  const first = addDays(today, 1)
  const last = addDays(today, input.days)
  const adj = scenario?.adjustments ?? []
  const stopped = new Set(adj.flatMap((a) => (a.kind === 'stop' ? [a.recurringId] : a.kind === 'payoff' && a.stopRecurringId !== undefined ? [a.stopRecurringId] : [])))
  const changed = new Map(adj.flatMap((a) => (a.kind === 'change' ? [[a.recurringId, a.amount] as const] : [])))
  const incomePct = adj.reduce((s, a) => (a.kind === 'income_pct' ? s + a.pct : s), 0)
  const payoffs = new Map(adj.flatMap((a) => (a.kind === 'payoff' ? [[a.accountId, a.date] as const] : [])))

  const events: Event[] = []
  for (const r of input.recurring) {
    if (r.status === 'dismissed' || r.kind === 'transfer' || stopped.has(r.id)) continue
    let amount = changed.get(r.id) ?? r.amount
    if (amount > 0 && incomePct) amount = Math.round((amount * (100 + incomePct)) / 100)
    for (const date of occurrences(r, first, last)) events.push({ date, name: r.name, amount, kind: RKIND[r.kind] })
  }
  // Balances already owed on cards are paid on their next due date (or in two weeks); a payoff in the
  // scenario pays a card or loan on the date chosen.
  const due = new Map(input.debtTerms.map((t) => [t.accountId, t.nextDue]))
  for (const a of input.accounts) {
    if (a.closed || !isLiability(a.kind) || !a.balanceCurrent || a.balanceCurrent <= 0) continue
    const payoff = payoffs.get(a.id)
    if (payoff) events.push({ date: payoff < first ? first : payoff, name: `Pay off ${a.name}`, amount: -a.balanceCurrent, kind: 'what-if' })
    else if (a.kind === 'credit') {
      const d = due.get(a.id)
      events.push({ date: d && d >= first ? d : addDays(today, 14), name: `${a.name} balance`, amount: -a.balanceCurrent, kind: 'card' })
    }
  }
  const repeating = (p: { date: string; repeat: 'once' | Frequency }) => (p.repeat === 'once' ? (p.date >= first && p.date <= last ? [p.date] : []) : occurrences({ nextDate: p.date, frequency: p.repeat }, first, last))
  for (const p of input.planned) for (const date of repeating(p)) events.push({ date, name: p.name, amount: p.amount, kind: 'planned' })
  for (const a of adj) if (a.kind === 'add') for (const date of repeating(a)) events.push({ date, name: a.name, amount: a.amount, kind: 'what-if' })
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : b.amount - a.amount))

  // Everyday spending, spread so the days add up exactly: day i spends round(rate·(i+1)) − round(rate·i).
  const rate = (input.spendingPerMonth * 12) / 365.25
  const start = netWorth(input.accounts).liquid
  const days: Day[] = []
  let balance = start
  let k = 0
  for (let i = 0; i < input.days; i++) {
    const date = addDays(today, i + 1)
    let inn = 0
    let out = Math.round(rate * (i + 1)) - Math.round(rate * i)
    for (; k < events.length && events[k].date === date; k++) {
      if (events[k].amount >= 0) inn += events[k].amount
      else out -= events[k].amount
    }
    balance += inn - out
    days.push({ date, balance, in: inn, out })
  }
  let low = { date: today, balance: start }
  const shortfalls: Forecast['shortfalls'] = []
  days.forEach((d, i) => {
    if (d.balance < low.balance) low = { date: d.date, balance: d.balance }
    if (d.balance < 0 && (i === 0 ? start >= 0 : days[i - 1].balance >= 0)) shortfalls.push({ date: d.date, balance: d.balance })
  })
  return { start, days, events, low, shortfalls }
}

/** Days grouped into weeks (from Monday) or months: money in, money out, and cash at the end. */
export function rollup(days: Day[], by: 'week' | 'month'): { start: string; in: number; out: number; end: number }[] {
  const out: { start: string; in: number; out: number; end: number }[] = []
  for (const d of days) {
    const date = new Date(`${d.date}T12:00:00Z`)
    const key = by === 'month' ? `${d.date.slice(0, 7)}-01` : addDays(d.date, -((date.getUTCDay() + 6) % 7))
    const cur = out.at(-1)
    if (cur && cur.start === key) (cur.in += d.in), (cur.out += d.out), (cur.end = d.balance)
    else out.push({ start: key, in: d.in, out: d.out, end: d.balance })
  }
  return out
}

// ---------- stored documents ----------

const FREQS: Frequency[] = ['weekly', 'biweekly', 'semimonthly', 'monthly', 'quarterly', 'semiannual', 'annual']
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
const isCents = (v: unknown): v is number => Number.isInteger(v) && Math.abs(v as number) < 1e13
const repeatOk = (v: unknown): v is Planned['repeat'] => v === 'once' || FREQS.includes(v as Frequency)

export function parsePlanned(id: string, name: string, v: unknown): Planned | null {
  const o = v as Record<string, unknown>
  return o && isDate(o.date) && isCents(o.amount) && o.amount !== 0 && repeatOk(o.repeat) ? { id, name, date: o.date, amount: o.amount, repeat: o.repeat } : null
}

export function parseScenario(name: string, v: unknown): Scenario | null {
  const o = v as Record<string, unknown>
  if (!o || !Array.isArray(o.adjustments)) return null
  const adjustments: Adjustment[] = []
  for (const x of o.adjustments.slice(0, 50) as Record<string, unknown>[]) {
    if (!x || typeof x !== 'object') continue
    if (x.kind === 'income_pct' && typeof x.pct === 'number' && Number.isFinite(x.pct) && x.pct >= -100 && x.pct <= 1000) adjustments.push({ kind: 'income_pct', pct: x.pct })
    else if (x.kind === 'change' && Number.isInteger(x.recurringId) && isCents(x.amount)) adjustments.push({ kind: 'change', recurringId: x.recurringId as number, amount: x.amount })
    else if (x.kind === 'stop' && Number.isInteger(x.recurringId)) adjustments.push({ kind: 'stop', recurringId: x.recurringId as number })
    else if (x.kind === 'add' && typeof x.name === 'string' && x.name.length <= 100 && isDate(x.date) && isCents(x.amount) && repeatOk(x.repeat)) adjustments.push({ kind: 'add', name: x.name, date: x.date, amount: x.amount, repeat: x.repeat })
    else if (x.kind === 'payoff' && typeof x.accountId === 'string' && isDate(x.date)) adjustments.push({ kind: 'payoff', accountId: x.accountId, date: x.date, ...(Number.isInteger(x.stopRecurringId) ? { stopRecurringId: x.stopRecurringId as number } : {}) })
  }
  return { name, adjustments }
}
