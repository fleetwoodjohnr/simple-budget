// Savings goals with virtual allocations. A goal sets aside part of one or more account balances; no
// money moves. The same dollars can't count twice: if an account's balance falls below what its goals
// set aside, each goal's share shrinks in proportion. Changes to a goal's allocations are recorded as
// its contributions.

import { addDays } from './finance'
import { occurrences } from './recurring'
import type { Account, Frequency } from './types'

export type GoalKind = 'emergency' | 'home' | 'vehicle' | 'vacation' | 'retirement' | 'purchase' | 'education' | 'debt' | 'other'
export const GOAL_KIND: Record<GoalKind, string> = { emergency: 'Emergency fund', home: 'Home down payment', vehicle: 'Vehicle', vacation: 'Vacation', retirement: 'Retirement', purchase: 'Major purchase', education: 'Education', debt: 'Debt repayment', other: 'Other' }

export interface Goal {
  kind: GoalKind
  /** Positive cents. */
  target: number
  targetDate: string | null
  /** Cents set aside from each account. */
  allocations: { accountId: string; amount: number }[]
  /** Planned contribution per period (cents), and how often. */
  plan: { amount: number; frequency: Frequency } | null
  /** Each change to the allocations: [date, cents added (negative: taken out)]. */
  history: [string, number][]
}

/** What each goal actually has from each account, after scaling down allocations an account can't cover. */
export function effective(goals: { id: string; goal: Goal }[], accounts: Account[]): Map<string, number> {
  const balance = new Map(accounts.map((a) => [a.id, a.closed ? 0 : Math.max(0, a.balanceCurrent ?? 0)]))
  const asked = new Map<string, number>()
  for (const { goal } of goals) for (const a of goal.allocations) asked.set(a.accountId, (asked.get(a.accountId) ?? 0) + a.amount)
  const out = new Map<string, number>()
  for (const { id, goal } of goals) {
    let have = 0
    for (const a of goal.allocations) {
      const total = asked.get(a.accountId) ?? 0
      const bal = balance.get(a.accountId) ?? 0
      have += total <= bal ? a.amount : Math.floor((a.amount * bal) / total)
    }
    out.set(id, have)
  }
  return out
}

/** Per account: its balance and how much of it goals set aside (requested, before any scaling). */
export function allocated(goals: Goal[], accountId: string, except?: Goal): number {
  return goals.filter((g) => g !== except).reduce((s, g) => s + g.allocations.filter((a) => a.accountId === accountId).reduce((t, a) => t + a.amount, 0), 0)
}

export interface GoalStatus {
  current: number
  remaining: number
  /** 0..1 */
  progress: number
  /** Contribution per planned period needed to reach the target by its date. */
  needed: number | null
  /** When the planned contributions reach the target. */
  eta: string | null
  /** When the last 90 days' pace reaches it. */
  paceEta: string | null
  behind: boolean
}

export function status(goal: Goal, current: number, today: string): GoalStatus {
  const remaining = Math.max(0, goal.target - current)
  const freq = goal.plan?.frequency ?? 'monthly'
  const dates = goal.targetDate ? occurrences({ nextDate: addDays(today, 1), frequency: freq }, addDays(today, 1), goal.targetDate) : []
  // Contributions from tomorrow, one per period, up to and including the target date.
  const needed = goal.targetDate ? (remaining === 0 ? 0 : dates.length > 0 ? Math.ceil(remaining / dates.length) : remaining) : null
  const nth = (amount: number, frequency: Frequency) => {
    if (remaining === 0) return today
    if (amount <= 0) return null
    const k = Math.ceil(remaining / amount)
    return k > 1200 ? null : (occurrences({ nextDate: addDays(today, 1), frequency }, addDays(today, 1), '9999-12-31', k).at(-1) ?? null)
  }
  const eta = goal.plan ? nth(goal.plan.amount, goal.plan.frequency) : remaining === 0 ? today : null
  const recent = goal.history.filter(([d]) => d > addDays(today, -90)).reduce((s, [, a]) => s + a, 0)
  const paceEta = recent > 0 ? nth(Math.round(recent / 3), 'monthly') : null
  const projected = eta ?? paceEta
  return { current, remaining, progress: goal.target > 0 ? Math.min(1, current / goal.target) : 0, needed, eta, paceEta, behind: !!goal.targetDate && remaining > 0 && (!projected || projected > goal.targetDate) }
}

export function parseGoal(v: unknown): Goal | null {
  const o = v as Record<string, unknown>
  if (!o || typeof o !== 'object') return null
  const kind = (Object.keys(GOAL_KIND) as GoalKind[]).includes(o.kind as GoalKind) ? (o.kind as GoalKind) : 'other'
  const cents = (x: unknown) => Number.isInteger(x) && (x as number) >= 0 && (x as number) < 1e13
  if (!cents(o.target) || (o.target as number) <= 0) return null
  const date = (x: unknown) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x)
  const allocations = (Array.isArray(o.allocations) ? o.allocations : []).flatMap((a: Record<string, unknown>) => (a && typeof a.accountId === 'string' && cents(a.amount) ? [{ accountId: a.accountId, amount: a.amount as number }] : [])).slice(0, 50)
  const p = o.plan as Record<string, unknown> | null
  const freqs: Frequency[] = ['weekly', 'biweekly', 'semimonthly', 'monthly', 'quarterly', 'semiannual', 'annual']
  const plan = p && cents(p.amount) && (p.amount as number) > 0 && freqs.includes(p.frequency as Frequency) ? { amount: p.amount as number, frequency: p.frequency as Frequency } : null
  const history = (Array.isArray(o.history) ? o.history : []).flatMap((h: unknown) => (Array.isArray(h) && date(h[0]) && Number.isInteger(h[1]) ? [[h[0], h[1]] as [string, number]] : [])).slice(-2000)
  return { kind, target: o.target as number, targetDate: date(o.targetDate) ? (o.targetDate as string) : null, allocations, plan, history }
}

/** A goal with new allocations; the change in total is recorded as today's contribution. */
export function reallocate(goal: Goal, allocations: Goal['allocations'], today: string): Goal {
  const before = goal.allocations.reduce((s, a) => s + a.amount, 0)
  const after = allocations.reduce((s, a) => s + a.amount, 0)
  return { ...goal, allocations: allocations.filter((a) => a.amount > 0), history: after === before ? goal.history : [...goal.history, [today, after - before]] }
}
