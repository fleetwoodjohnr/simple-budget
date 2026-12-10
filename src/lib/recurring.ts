// Recurring series: labels, how often they come, and what they cost. Next dates follow the same rules
// as detection in Rust (crates/core/src/recurring.rs), but monthly steps count from the first date so
// a series on the 31st comes back to the 31st after a short month.

import { addDays, addMonths } from './finance'
import { MONTHS_PER } from './sources'
import type { Frequency, Recurring } from './types'

export const FREQ_LABEL: Record<Frequency, string> = { weekly: 'Weekly', biweekly: 'Every 2 weeks', semimonthly: 'Twice a month', monthly: 'Monthly', quarterly: 'Quarterly', semiannual: 'Twice a year', annual: 'Yearly' }
export const RKIND_LABEL: Record<Recurring['kind'], string> = { subscription: 'Subscription', bill: 'Bill', income: 'Income', loan: 'Loan payment', transfer: 'Transfer', other: 'Other' }
const STEP_MONTHS: Partial<Record<Frequency, number>> = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 }
const STEP_DAYS: Partial<Record<Frequency, number>> = { weekly: 7, biweekly: 14, semimonthly: 15 }

/** The dates a series is expected in [from, to], starting at its next date. */
export function occurrences(r: Pick<Recurring, 'nextDate' | 'frequency'>, from: string, to: string, max = 400): string[] {
  if (!r.nextDate) return []
  const out: string[] = []
  for (let k = 0; out.length < max; k++) {
    const m = STEP_MONTHS[r.frequency]
    const d = m ? addMonths(r.nextDate, k * m) : addDays(r.nextDate, k * (STEP_DAYS[r.frequency] ?? 30))
    if (d > to) break
    if (d >= from) out.push(d)
  }
  return out
}

/** Cost per month and per year, as positive cents. */
export const perMonth = (r: Pick<Recurring, 'amount' | 'frequency'>) => Math.round(Math.abs(r.amount) * MONTHS_PER[r.frequency])
export const perYear = (r: Pick<Recurring, 'amount' | 'frequency'>) => Math.round(Math.abs(r.amount) * MONTHS_PER[r.frequency] * 12)

/** The average of the last 12 payments (positive cents), or the expected amount if there's no history. */
export function average(r: Pick<Recurring, 'amount' | 'history'>): number {
  const h = r.history.slice(-12)
  return h.length ? Math.round(h.reduce((s, [, a]) => s + Math.abs(a), 0) / h.length) : Math.abs(r.amount)
}

/** Where the charge changed by more than 2% from the payment before. */
export function priceChanges(r: Pick<Recurring, 'history'>): { date: string; from: number; to: number }[] {
  const out = []
  const amt = r.history.map(([, a]) => Math.abs(a))
  const near = (a: number, b: number) => Math.abs(a - b) * 100 <= b * 2
  let price = amt[0]
  for (let i = 1; i < amt.length; i++) {
    // A new price counts once the next payment confirms it (or it's the latest), so one-off variations don't.
    if (price && !near(amt[i], price) && (i === amt.length - 1 || near(amt[i + 1], amt[i]))) {
      out.push({ date: r.history[i][0], from: price, to: amt[i] })
      price = amt[i]
    }
  }
  return out
}
