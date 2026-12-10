// Investment value changes split into money you put in or took out and everything else (market moves,
// dividends, fees). Only an account's own recorded history counts: an account isn't assumed to have been
// worth $0 before its first recorded balance, so a newly connected account never shows up as a gain.

import { netWorthSeries } from './finance'
import type { Account, Balances, InvTxn } from './types'

/** Money moving into or out of the account, as opposed to trades and income inside it. */
export function invFlow(t: InvTxn): 'in' | 'out' | null {
  const sub = t.subtype ?? ''
  return sub === 'contribution' || sub === 'deposit' ? 'in' : sub === 'withdrawal' || sub === 'distribution' ? 'out' : null
}

/** Each account's first recorded balance date (snapshots arrive sorted by account, then date). */
export function firstSnapshots(b: Balances): Map<string, string> {
  const out = new Map<string, string>()
  for (let i = 0; i < b.account.length; i++) if (!out.has(b.account[i])) out.set(b.account[i], b.date[i])
  return out
}

/** Change in value since `from`, over the accounts with a balance recorded by then. */
export function investmentChange(b: Balances, accounts: Account[], txns: InvTxn[], from: string) {
  const first = firstSnapshots(b)
  const counted = accounts.filter((a) => (first.get(a.id) ?? '9999') <= from)
  const ids = new Set(counted.map((a) => a.id))
  const then = counted.length ? netWorthSeries(b, counted, [from])[0].assets : 0
  const now = counted.reduce((s, a) => s + (a.balanceCurrent ?? 0), 0)
  let put = 0
  let taken = 0
  for (const t of txns) {
    if (!ids.has(t.accountId) || t.date <= from) continue
    const f = invFlow(t)
    if (f === 'in') put += Math.abs(t.amount)
    else if (f === 'out') taken += Math.abs(t.amount)
  }
  return { counted: counted.length, of: accounts.length, change: now - then, put, taken, other: now - then - (put - taken) }
}

/**
 * Value on each date, and what was put in: each account's value when it first appears on the chart,
 * plus its contributions minus withdrawals after that. The gap between the two is market change.
 */
export function investmentHistory(b: Balances, accounts: Account[], txns: InvTxn[], dates: string[]) {
  const first = firstSnapshots(b)
  const out = dates.map((date) => ({ date, value: 0, putIn: 0 }))
  for (const a of accounts) {
    const f = first.get(a.id)
    const k0 = f === undefined ? -1 : dates.findIndex((d) => d >= f)
    if (k0 < 0) continue
    const values = netWorthSeries(b, [a], dates)
    const flows = txns.filter((t) => t.accountId === a.id && t.date > dates[k0] && invFlow(t)).sort((x, y) => x.date.localeCompare(y.date))
    let put = values[k0].assets
    let j = 0
    for (let k = k0; k < dates.length; k++) {
      for (; j < flows.length && flows[j].date <= dates[k]; j++) put += invFlow(flows[j]) === 'in' ? Math.abs(flows[j].amount) : -Math.abs(flows[j].amount)
      out[k].value += values[k].assets
      out[k].putIn += put
    }
  }
  return out
}
