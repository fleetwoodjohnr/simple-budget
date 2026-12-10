import { describe, expect, it } from 'vitest'
import { type Goal, allocated, effective, parseGoal, reallocate, status } from './goals'
import type { Account } from './types'

const acct = (id: string, balance: number) => ({ id, kind: 'depository', balanceCurrent: balance, closed: false }) as Account
const goal = (allocations: Goal['allocations'], extra: Partial<Goal> = {}): Goal => ({ kind: 'other', target: 1_000_000, targetDate: null, allocations, plan: null, history: [], ...extra })

describe('goals', () => {
  it('the same dollars never count twice', () => {
    const goals = [
      { id: 'a', goal: goal([{ accountId: 'sav', amount: 600_000 }, { accountId: 'chk', amount: 50_000 }]) },
      { id: 'b', goal: goal([{ accountId: 'sav', amount: 600_000 }]) },
    ]
    const have = effective(goals, [acct('sav', 900_000), acct('chk', 100_000)])
    // Savings holds $9,000 but goals asked for $12,000: each gets 3/4 of its ask.
    expect(have.get('a')).toBe(450_000 + 50_000)
    expect(have.get('b')).toBe(450_000)
    expect(have.get('a')! + have.get('b')! - 50_000).toBeLessThanOrEqual(900_000)
    expect(allocated(goals.map((g) => g.goal), 'sav', goals[0].goal)).toBe(600_000)
  })
  it('needed per month, estimated completion, behind schedule', () => {
    const g = goal([], { target: 1_200_000, targetDate: '2026-12-31', plan: { amount: 50_000, frequency: 'monthly' } })
    const s = status(g, 0, '2026-01-01')
    expect(s.needed).toBe(100_000) // 12 monthly contributions: Jan 2 … Dec 2
    expect(s.eta).toBe('2027-12-02') // the 24th payment of $500: Jan 2 2026 … Dec 2 2027
    expect(s.behind).toBe(true)
    expect(status({ ...g, plan: { amount: 100_000, frequency: 'monthly' } }, 0, '2026-01-01').behind).toBe(false)
    expect(status(g, 1_200_000, '2026-01-01')).toMatchObject({ remaining: 0, progress: 1, needed: 0, behind: false })
  })
  it('allocation changes become contributions; stored goals are checked', () => {
    const g = reallocate(goal([{ accountId: 'sav', amount: 100 }]), [{ accountId: 'sav', amount: 350 }, { accountId: 'chk', amount: 0 }], '2026-03-01')
    expect(g.allocations).toEqual([{ accountId: 'sav', amount: 350 }])
    expect(g.history).toEqual([['2026-03-01', 250]])
    expect(parseGoal({ target: -5 })).toBeNull()
    expect(parseGoal({ target: 500, kind: 'boat', allocations: [{ accountId: 'x', amount: 1.5 }], history: [['bad', 1]] })).toEqual({ kind: 'other', target: 500, targetDate: null, allocations: [], plan: null, history: [] })
  })
})
