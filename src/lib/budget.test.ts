import { describe, expect, it } from 'vitest'
import { type Budget, type Line, OTHER, actuals, parseBudget, periodAt, recommend, shiftPeriod, status } from './budget'
import { HOLD, PENDING, totals } from './finance'
import type { Facts, TxnKind } from './types'

// [date, account, amount, kind, category, merchant]
function facts(rows: [string, string, number, TxnKind, number | null, number | null][]): Facts {
  return {
    txn: rows.map((_, i) => i),
    date: rows.map((r) => r[0]),
    account: rows.map((r) => r[1]),
    merchant: rows.map((r) => r[5]),
    category: rows.map((r) => r[4]),
    amount: rows.map((r) => r[2]),
    kind: rows.map((r) => r[3]),
    flags: rows.map(() => 0),
    tags: rows.map(() => ''),
  }
}

// 1 Food › 2 Groceries, 3 Restaurants; 4 Shopping; 9 Income
const cats = [
  { id: 1, parentId: null },
  { id: 2, parentId: 1 },
  { id: 3, parentId: 1 },
  { id: 4, parentId: null },
  { id: 9, parentId: null },
]
const line = (id: string, target: Line['target'], amount: number, more: Partial<Line> = {}): Line => ({ id, target, amount, fixed: false, rollover: false, ...more })
const budget = (b: Partial<Budget>): Budget => parseBudget({ period: 'monthly', start: '2026-01-01', lines: [], ...b })!

describe('budget periods', () => {
  it('months anchored on the 31st clamp without drifting', () => {
    const b = budget({ start: '2026-01-31' })
    expect(periodAt(b, '2026-02-15')).toEqual({ start: '2026-01-31', end: '2026-02-27' })
    expect(periodAt(b, '2026-02-28')).toEqual({ start: '2026-02-28', end: '2026-03-30' })
    expect(periodAt(b, '2026-03-31')).toEqual({ start: '2026-03-31', end: '2026-04-29' })
  })
  it('calendar months, leap February, weeks and years', () => {
    expect(periodAt(budget({}), '2028-02-29')).toEqual({ start: '2028-02-01', end: '2028-02-29' })
    const w = budget({ period: 'weekly', start: '2026-03-02' })
    expect(periodAt(w, '2026-03-01')).toEqual({ start: '2026-02-23', end: '2026-03-01' })
    expect(periodAt(w, '2026-03-08')).toEqual({ start: '2026-03-02', end: '2026-03-08' })
    // Across the March daylight-saving change.
    expect(shiftPeriod(w, periodAt(w, '2026-03-08'), 1)).toEqual({ start: '2026-03-09', end: '2026-03-15' })
    expect(periodAt(budget({ period: 'annual' }), '2027-12-31')).toEqual({ start: '2027-01-01', end: '2027-12-31' })
  })
  it('paychecks, custom and rolling', () => {
    const pay = budget({ period: 'paycheck', pay: 'biweekly', start: '2026-01-09' })
    expect(periodAt(pay, '2026-01-22')).toEqual({ start: '2026-01-09', end: '2026-01-22' })
    expect(periodAt(pay, '2026-01-23')).toEqual({ start: '2026-01-23', end: '2026-02-05' })
    const semi = budget({ period: 'paycheck', pay: 'semimonthly', start: '2026-01-01' })
    expect(periodAt(semi, '2026-02-20')).toEqual({ start: '2026-02-15', end: '2026-02-28' })
    expect(shiftPeriod(semi, periodAt(semi, '2026-02-20'), 1)).toEqual({ start: '2026-03-01', end: '2026-03-14' })
    expect(periodAt(budget({ period: 'custom', start: '2026-06-01', end: '2026-08-31' }), '2026-07-01')).toEqual({ start: '2026-06-01', end: '2026-08-31' })
    expect(periodAt(budget({ period: 'rolling', days: 30 }), '2026-03-30')).toEqual({ start: '2026-03-01', end: '2026-03-30' })
    expect(parseBudget({ period: 'paycheck', pay: 'quarterly', start: '2026-01-01' })).toBeNull()
  })
})

describe('budget lines', () => {
  const f = facts([
    ['2026-03-02', 'card', -10_000, 'expense', 2, 50], // groceries at merchant 50
    ['2026-03-03', 'card', -4_000, 'expense', 3, null], // restaurants
    ['2026-03-04', 'card', -2_500, 'expense', 4, null], // shopping
    ['2026-03-05', 'card', 1_000, 'refund', 4, null], // shopping refund
    ['2026-03-06', 'chk', -3_000, 'expense', null, null], // uncategorized, checking
    ['2026-03-20', 'chk', -6_500, 'cc_payment', null, null], // paying the card: not spending
    ['2026-03-01', 'chk', 500_000, 'income', 9, null],
  ])
  const p = { start: '2026-03-01', end: '2026-03-31' }

  it('each row counts once, toward the most specific line; totals match overall spending', () => {
    const lines = [line('food', { category: 1 }, 30_000), line('m50', { merchant: 50 }, 20_000), line('chk', { account: 'chk' }, 10_000)]
    const [m] = actuals(f, lines, cats, [p])
    expect(m.get('m50')).toBe(10_000) // merchant beats its category
    expect(m.get('food')).toBe(4_000) // the top category covers restaurants
    expect(m.get('chk')).toBe(3_000)
    expect(m.get(OTHER)).toBe(1_500) // shopping net of the refund
    const sum = [...m.values()].reduce((a, b) => a + b, 0)
    expect(sum).toBe(totals(f, { from: p.start, to: p.end }).spending)
  })

  it('a pending hold left out of budgets leaves the budget only while it is pending', () => {
    const lines = [line('food', { category: 1 }, 30_000)]
    const held = { ...f, flags: f.flags.map((x, i) => (i === 1 ? PENDING | HOLD : x)) }
    expect(actuals(held, lines, cats, [p])[0].get('food')).toBe(10_000) // restaurants' $40 hold is out
    expect(totals(held, { from: p.start, to: p.end }).spending).toBe(totals(f, { from: p.start, to: p.end }).spending)
    // Posted: the backend reports no HOLD bit any more, so it counts again.
    expect(actuals(f, lines, cats, [p])[0].get('food')).toBe(14_000)
  })

  it('progress mid-period: expected pace, projection, daily allowance; fixed bills', () => {
    const b = budget({ lines: [line('food', { category: 1 }, 31_000), line('rent', { category: 4 }, 2_000, { fixed: true })] })
    const s = status(b, f, cats, p, '2026-03-10', '2026-01-01')
    const food = s.lines[0]
    expect([s.elapsed, s.total, s.current]).toEqual([10, 31, true])
    expect(food.actual).toBe(14_000)
    expect(food.expected).toBe(10_000)
    expect(food.projected).toBe(43_400)
    expect(food.daily).toBe(Math.floor(17_000 / 22))
    expect(s.lines[1].projected).toBe(2_000) // fixed: the bill, not a pace
    expect(s.lines[1].expected).toBeNull()
    const first = status(b, f, cats, p, '2026-03-01', '2026-01-01')
    expect(first.elapsed).toBe(1)
    const before = status(b, f, cats, p, '2026-02-20', '2026-01-01')
    expect([before.elapsed, before.lines[0].projected, before.lines[0].daily]).toEqual([0, 14_000, null])
  })

  it('rollover carries leftovers and overspending forward, from the budget start only', () => {
    const g = facts([
      ['2025-12-10', 'card', -99_000, 'expense', 4, null], // before the budget began: ignored
      ['2026-01-10', 'card', -6_000, 'expense', 4, null], // 4,000 left
      ['2026-02-10', 'card', -13_000, 'expense', 4, null], // 3,000 over
    ])
    const b = budget({ lines: [line('shop', { category: 4 }, 10_000, { rollover: true })] })
    const s = status(b, g, cats, { start: '2026-03-01', end: '2026-03-31' }, '2026-03-05', '2025-12-01')
    expect(s.lines[0].carried).toBe(1_000)
    expect(s.lines[0].budgeted).toBe(11_000)
    const feb = status(b, g, cats, { start: '2026-02-01', end: '2026-02-28' }, '2026-03-05', '2025-12-01')
    expect(feb.lines[0].budgeted).toBe(14_000)
    expect(feb.lines[0].remaining).toBe(1_000)
    b.moves = { '2026-03-01': { shop: 2_000 } }
    expect(status(b, g, cats, { start: '2026-03-01', end: '2026-03-31' }, '2026-03-05', '2025-12-01').lines[0].budgeted).toBe(13_000)
  })
})

describe('budget recommendations', () => {
  const months = (amounts: number[], first = '2026-01') =>
    amounts.map((a, i): [string, string, number, TxnKind, number | null, number | null] => {
      const m = Number(first.slice(5)) + i
      return [`2026-${String(m).padStart(2, '0')}-10`, 'card', -a, 'expense', 2, null]
    })

  it('average + 5%, rounded up to $25; the boundary', () => {
    const f = facts(months([50_000, 50_000, 50_000, 50_000, 50_000, 50_000]))
    const [r] = recommend(budget({}), f, cats, [{ category: 1 }], '2026-07-15', '2026-01-01')!
    expect([r.months, r.amount, r.steady]).toEqual([6, 52_500, true])
    expect(r.explain).toContain('$500.00')
    const g = facts(months([50_000, 50_000, 50_000, 50_000, 50_000, 50_006]))
    expect(recommend(budget({}), g, cats, [{ category: 1 }], '2026-07-15', '2026-01-01')![0].amount).toBe(55_000)
  })

  it('months with nothing count; months before the data do not; too little history gives none', () => {
    const f = facts([['2026-04-10', 'card', -30_000, 'expense', 2, null]])
    const [r] = recommend(budget({}), f, cats, [{ category: 2 }], '2026-07-15', '2026-04-01')!
    expect(r.months).toBe(3) // Apr, May, Jun; Jan–Mar are before the data
    expect([r.amount, r.steady]).toEqual([12_500, false]) // 30,000 / 3 × 1.05 = 10,500 → 12,500
    expect(recommend(budget({}), f, cats, [{ category: 2 }], '2026-07-15', '2026-04-02')).toBeNull()
  })

  it('scales to weekly and rounds to $5', () => {
    const f = facts(months([43_830, 43_830, 43_830]))
    // 438.30 × 1.05 × 7 × 12 / 365.25 = 105.84 → $110
    const [r] = recommend(budget({ period: 'weekly', start: '2026-01-05' }), f, cats, [{ category: 2 }], '2026-04-15', '2026-01-01')!
    expect(r.amount).toBe(11_000)
    expect(r.explain).toContain('per week')
  })
})

describe('budget documents', () => {
  it('drops what it cannot use', () => {
    expect(parseBudget({ period: 'monthly' })).toBeNull()
    expect(parseBudget({ period: 'custom', start: '2026-05-01', end: '2026-04-01' })).toBeNull()
    const b = parseBudget({ period: 'monthly', start: '2026-01-01', lines: [{ id: 'a', target: { category: 1 }, amount: 1.5 }, { id: 'b', target: { nope: 1 }, amount: 100 }, { id: 'c', target: { account: 'x' }, amount: 100 }, { id: 'd', target: { account: 'x' }, amount: 5 }] })!
    expect(b.lines.map((l) => l.id)).toEqual(['c'])
    expect(b.alerts).toEqual([80, 100])
  })
})
