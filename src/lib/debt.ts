// Debt repayment calculator. Month by month, in whole cents: each debt first accrues a month of
// interest (balance × APR ÷ 12, rounded to the cent), then payments are made. Minimum payments stay at
// today's figure (lenders usually lower them as balances fall, which only lengthens "minimum only").
//
// Strategies:
//   minimum    pay each debt's minimum; nothing extra
//   snowball   minimums, plus the extra to the smallest balance; a paid-off debt's minimum joins the extra
//   avalanche  the same, but the extra goes to the highest rate first
//   custom     the same, in an order you choose
//   fixed      a payment you set for each debt, nothing moves between them
//   extra      minimums, plus the extra to one debt you choose (it doesn't move on once that's paid)

export interface Debt {
  id: string
  name: string
  /** Owed, positive cents. */
  balance: number
  /** APR in basis points (1999 = 19.99%); null when unknown, counted as 0. */
  aprBp: number | null
  minPayment: number | null
}

export type Strategy = 'minimum' | 'snowball' | 'avalanche' | 'custom' | 'fixed' | 'extra'
export const STRATEGY_LABEL: Record<Strategy, string> = { minimum: 'Minimums only', snowball: 'Snowball (smallest first)', avalanche: 'Avalanche (highest rate first)', custom: 'Your order', fixed: 'Fixed payments', extra: 'Extra on one debt' }

export interface Plan {
  strategy: Strategy
  /** Extra per month on top of the minimums (cents). */
  extra: number
  order?: string[]
  fixed?: Record<string, number>
  target?: string
}

export interface Payoff {
  /** Months until everything is paid; null if it never is within 50 years. */
  months: number | null
  /** Month each debt is paid off in (1 = next month); null if never. */
  each: Record<string, number | null>
  interest: number
  paid: number
  /** Total owed after each month. */
  schedule: number[]
}

const MAX_MONTHS = 600

/** A debt's minimum payment, or an estimate when it isn't known: 1% of the balance plus a month's interest, at least $25. */
export function minimum(d: Debt): number {
  if (d.minPayment !== null && d.minPayment > 0) return d.minPayment
  return Math.min(d.balance, Math.max(2_500, Math.round(d.balance / 100) + monthlyInterest(d.balance, d.aprBp)))
}

export const monthlyInterest = (balance: number, aprBp: number | null) => Math.round((balance * (aprBp ?? 0)) / 10_000 / 12)

export function simulate(debts: Debt[], plan: Plan): Payoff {
  const live = debts.filter((d) => d.balance > 0)
  const bal = new Map(live.map((d) => [d.id, d.balance]))
  const mins = new Map(live.map((d) => [d.id, minimum(d)]))
  const each: Record<string, number | null> = Object.fromEntries(live.map((d) => [d.id, null]))
  const rollover = plan.strategy === 'snowball' || plan.strategy === 'avalanche' || plan.strategy === 'custom'
  const budget = [...mins.values()].reduce((s, m) => s + m, 0) + Math.max(0, plan.extra)
  let interest = 0
  let paid = 0
  const schedule: number[] = []
  let month = 0
  for (; month < MAX_MONTHS && [...bal.values()].some((b) => b > 0); ) {
    month++
    for (const d of live) {
      const b = bal.get(d.id)!
      if (b <= 0) continue
      const i = monthlyInterest(b, d.aprBp)
      bal.set(d.id, b + i)
      interest += i
    }
    const pay = new Map<string, number>()
    const open = live.filter((d) => bal.get(d.id)! > 0)
    if (plan.strategy === 'fixed') {
      for (const d of open) pay.set(d.id, Math.min(bal.get(d.id)!, plan.fixed?.[d.id] ?? mins.get(d.id)!))
    } else {
      for (const d of open) pay.set(d.id, Math.min(bal.get(d.id)!, mins.get(d.id)!))
      let left = rollover ? budget - [...pay.values()].reduce((s, p) => s + p, 0) : plan.strategy === 'extra' ? Math.max(0, plan.extra) : 0
      const order =
        plan.strategy === 'snowball'
          ? [...open].sort((a, b) => bal.get(a.id)! - bal.get(b.id)! || (b.aprBp ?? 0) - (a.aprBp ?? 0))
          : plan.strategy === 'avalanche'
            ? [...open].sort((a, b) => (b.aprBp ?? 0) - (a.aprBp ?? 0) || bal.get(a.id)! - bal.get(b.id)!)
            : plan.strategy === 'custom'
              ? [...open].sort((a, b) => idx(plan.order, a.id) - idx(plan.order, b.id))
              : open.filter((d) => d.id === plan.target)
      for (const d of order) {
        if (left <= 0) break
        const x = Math.min(left, bal.get(d.id)! - pay.get(d.id)!)
        pay.set(d.id, pay.get(d.id)! + x)
        left -= x
      }
    }
    for (const [id, p] of pay) {
      bal.set(id, bal.get(id)! - p)
      paid += p
      if (bal.get(id)! <= 0 && each[id] === null) each[id] = month
    }
    schedule.push([...bal.values()].reduce((s, b) => s + Math.max(0, b), 0))
  }
  const done = [...bal.values()].every((b) => b <= 0)
  return { months: done ? month : null, each, interest, paid, schedule }
}

const idx = (order: string[] | undefined, id: string) => {
  const i = order?.indexOf(id) ?? -1
  return i < 0 ? 1e9 : i
}
