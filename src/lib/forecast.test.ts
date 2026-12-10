import { describe, expect, it } from 'vitest'
import { everydaySpending, forecast, parseScenario, rollup, type ForecastInput } from './forecast'
import type { Account, Facts, Recurring } from './types'

const acct = (id: string, kind: Account['kind'], balance: number, liquid = kind === 'depository'): Account =>
  ({ id, itemId: null, source: 'manual', name: id, officialName: null, mask: null, institution: null, kind, subtype: null, currency: 'USD', balanceCurrent: balance, balanceAvailable: null, creditLimit: null, balanceAsOf: null, balanceSource: 'manual', liquid, closed: false }) as Account
const rec = (id: number, name: string, kind: Recurring['kind'], amount: number, frequency: Recurring['frequency'], nextDate: string, status: Recurring['status'] = 'confirmed'): Recurring =>
  ({ id, merchantId: null, name, accountId: null, categoryId: null, frequency, amount, lastDate: null, nextDate, kind, status, source: 'auto', history: [] })

const base: ForecastInput = {
  today: '2026-01-31',
  days: 59, // Feb 1 .. Mar 31
  accounts: [acct('chk', 'depository', 100_000), acct('sav', 'depository', 500_000, false), acct('card', 'credit', 30_000)],
  recurring: [
    rec(1, 'Paycheck', 'income', 200_000, 'semimonthly', '2026-02-01'),
    rec(2, 'Rent', 'bill', -150_000, 'monthly', '2026-02-03'),
    rec(3, 'Streaming', 'subscription', -1_500, 'monthly', '2026-02-10'),
    rec(4, 'Card payment', 'transfer', -30_000, 'monthly', '2026-02-20'),
    rec(5, 'Gym', 'subscription', -4_000, 'monthly', '2026-02-12', 'dismissed'),
  ],
  debtTerms: [{ accountId: 'card', aprBp: null, minPayment: null, dueDay: null, nextDue: '2026-02-25', lastPayment: null, lastPaymentDate: null, originalPrincipal: null, maturityDate: null, source: 'manual' }],
  spendingPerMonth: 60_000,
  planned: [{ id: 'p', name: 'Vacation', date: '2026-03-15', amount: -80_000, repeat: 'once' }],
}

describe('forecast', () => {
  it('adds up: starting cash + every event − everyday spending', () => {
    const f = forecast(base)
    expect(f.start).toBe(100_000) // only liquid accounts
    const events = f.events.reduce((s, e) => s + e.amount, 0)
    const spend = f.days.reduce((s, d) => s + d.out, 0) + f.events.filter((e) => e.amount < 0).reduce((s, e) => s + e.amount, 0)
    expect(f.days.at(-1)!.balance).toBe(f.start + events - spend)
    expect(spend).toBe(Math.round((60_000 * 12 * 59) / 365.25))
    // Paychecks: Feb 1, Feb 16, Mar 3, Mar 18; transfers and dismissed series left out; the card balance once.
    expect(f.events.filter((e) => e.kind === 'income').map((e) => e.date)).toEqual(['2026-02-01', '2026-02-16', '2026-03-03', '2026-03-18'])
    expect(f.events.some((e) => e.name === 'Card payment' || e.name === 'Gym')).toBe(false)
    expect(f.events.filter((e) => e.kind === 'card')).toEqual([{ date: '2026-02-25', name: 'card balance', amount: -30_000, kind: 'card' }])
    expect(f.events.find((e) => e.kind === 'planned')?.date).toBe('2026-03-15')
  })

  it('scenarios change only what they say', () => {
    const before = forecast(base)
    const after = forecast(base, { name: 'x', adjustments: [{ kind: 'income_pct', pct: 5 }, { kind: 'stop', recurringId: 3 }, { kind: 'change', recurringId: 2, amount: -180_000 }, { kind: 'add', name: 'Car', date: '2026-02-05', amount: -500_000, repeat: 'once' }] })
    const diff = after.days.at(-1)!.balance - before.days.at(-1)!.balance
    expect(diff).toBe(4 * 10_000 + 2 * 1_500 - 2 * 30_000 - 500_000)
    expect(after.shortfalls[0]).toEqual({ date: '2026-02-05', balance: expect.any(Number) })
    expect(after.low.balance).toBeLessThan(0)
    expect(before.shortfalls).toEqual([])
  })

  it('a payoff moves the card balance to the chosen date', () => {
    const f = forecast(base, { name: 'x', adjustments: [{ kind: 'payoff', accountId: 'card', date: '2026-02-02' }] })
    expect(f.events.filter((e) => e.amount === -30_000).map((e) => [e.date, e.kind])).toEqual([['2026-02-02', 'what-if']])
  })

  it('everyday spending excludes bills already counted; weeks and months add up', () => {
    // Three months: rent (a series payment) twice, a streaming charge once, groceries; the series ones are left out.
    const history = [{ ...base.recurring[1], merchantId: 7, history: [['2026-01-03', -150_000], ['2026-02-03', -150_000]] as [string, number][] }, { ...base.recurring[2], merchantId: 8, history: [['2026-01-10', -1_500]] as [string, number][] }]
    const facts = { txn: [1, 2, 3, 4, 5], date: ['2026-01-03', '2026-02-03', '2026-01-10', '2026-02-11', '2026-03-20'], account: ['chk', 'chk', 'card', 'card', 'card'], merchant: [7, 7, 8, 9, 9], category: [null, null, null, null, null], amount: [-150_000, -150_000, -1_500, -30_000, -60_000], kind: ['expense', 'expense', 'expense', 'expense', 'expense'], flags: [0, 0, 0, 0, 0], tags: ['', '', '', '', ''] } as Facts
    expect(everydaySpending(facts, '2026-01-01', '2026-03-31', history)).toBe(30_000)
    const f = forecast(base)
    const months = rollup(f.days, 'month')
    expect(months.map((m) => m.start)).toEqual(['2026-02-01', '2026-03-01'])
    expect(months.reduce((s, m) => s + m.in - m.out, 0)).toBe(f.days.at(-1)!.balance - f.start)
    expect(rollup(f.days, 'week')[0].start).toBe('2026-01-26') // the Monday of Feb 1's week
  })

  it('stored scenarios keep only valid changes', () => {
    expect(parseScenario('s', { adjustments: [{ kind: 'income_pct', pct: 5 }, { kind: 'add', name: 'x', date: 'nope', amount: 1, repeat: 'once' }, { kind: 'eval', code: '1' }] })).toEqual({ name: 's', adjustments: [{ kind: 'income_pct', pct: 5 }] })
  })
})
