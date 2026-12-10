import { describe, expect, it } from 'vitest'
import { byMonth, totals } from './finance'
import { type CalcDef, run } from './query'
import type { Ctx } from './sources'
import type { Account, Category, Facts, TxnKind } from './types'

// [date, account, amount, kind, category, txn]
function facts(rows: [string, string, number, TxnKind, number | null, number][]): Facts {
  return {
    txn: rows.map((r) => r[5]),
    date: rows.map((r) => r[0]),
    account: rows.map((r) => r[1]),
    merchant: rows.map(() => null),
    category: rows.map((r) => r[4]),
    amount: rows.map((r) => r[2]),
    kind: rows.map((r) => r[3]),
    flags: rows.map(() => 0),
    tags: rows.map(() => ''),
  }
}
const cat = (id: number, name: string, parentId: number | null = null, kind: Category['kind'] = 'expense'): Category => ({ id, parentId, name, kind, essential: id === 1, color: null, hidden: false, system: null, sort: 0 })
const acct = (id: string, kind: Account['kind']): Account => ({
  id, itemId: null, source: 'manual', name: id, officialName: null, mask: null, institution: null, kind, subtype: null, currency: 'USD',
  balanceCurrent: 0, balanceAvailable: null, creditLimit: null, balanceAsOf: null, balanceSource: 'manual', liquid: true, hidden: false, closed: false, sort: 0,
})

const f = facts([
  ['2026-10-03', 'card', -10_000, 'expense', 1, 1],
  ['2026-10-20', 'chk', -10_000, 'cc_payment', null, 2],
  ['2026-10-20', 'card', 10_000, 'cc_payment', null, 3],
  ['2026-10-01', 'chk', 300_000, 'income', 9, 4],
  ['2026-11-04', 'card', -6_000, 'expense', 2, 5], // split: two lines of one transaction
  ['2026-11-04', 'card', -4_000, 'expense', 1, 5],
  ['2026-11-09', 'card', 1_500, 'refund', 2, 6],
  ['2026-11-01', 'chk', 300_000, 'income', 9, 7],
  ['2026-12-02', 'card', -2_000, 'expense', 2, 8],
  ['2026-12-05', 'chk', 310_000, 'income', 9, 9],
])
const ctx: Ctx = {
  accounts: [acct('card', 'credit'), acct('chk', 'depository')],
  categories: [cat(1, 'Food'), cat(2, 'Restaurants', 1), cat(9, 'Paycheck', null, 'income')],
  merchants: [], facts: f, balances: { account: ['chk', 'chk', 'card'], date: ['2026-10-15', '2026-11-20', '2026-11-01'], balance: [50_000, 70_000, 2_000] },
  tags: [], recurring: [], holdings: [], debtTerms: [], budgets: [], goals: [], today: '2026-12-10',
}
const all = { preset: 'all' } as const

describe('queries', () => {
  it('spending by month matches finance.ts; transactions count once per transaction', () => {
    const r = run({ source: 'transactions', dims: [{ field: 'date', grain: 'month' }], measures: [{ field: 'spending' }, { field: 'income' }, { field: 'txn' }], filters: [], range: all }, ctx)
    const months = byMonth(f, '2026-10-01', '2026-12-31')
    expect(r.rows.map((x) => x[1])).toEqual(months.map((m) => m.spending))
    expect(r.rows.map((x) => x[2])).toEqual(months.map((m) => m.income))
    expect(r.rows.map((x) => x[3])).toEqual([4, 3, 2])
    expect(r.rows[0][1]).toBe(10_000) // the card purchase once; its payment isn't spending
  })

  it('categories roll up to their top level; subcategories stay available', () => {
    const r = run({ source: 'transactions', dims: [{ field: 'category' }, { field: 'subcategory' }], measures: [{ field: 'spending' }], filters: [{ field: 'type', op: 'in', values: ['Expense', 'Refund'] }], range: all }, ctx)
    expect(r.rows).toEqual([
      ['Food', '(none)', 14_000],
      ['Food', 'Restaurants', 6_500],
    ])
  })

  it('this month compares with the same days of last month', () => {
    const r = run({ source: 'transactions', dims: [], measures: [{ field: 'spending' }], filters: [], range: { preset: 'this_month' }, compare: 'prev_month' }, ctx)
    expect(r.range).toEqual({ from: '2026-12-01', to: '2026-12-10' })
    expect(r.compareRange).toEqual({ from: '2026-11-01', to: '2026-11-10' })
    expect(r.rows[0]).toEqual([2_000, 8_500])
    expect(r.cols[1].label).toBe('Spending (previous month)')
    const avg = run({ source: 'transactions', dims: [], measures: [{ field: 'income' }], filters: [], range: { preset: 'this_month' }, compare: 'average' }, ctx)
    expect(avg.rows[0][1]).toBe(100_000) // 600,000 over 6 earlier months, empty ones counting as 0
  })

  it('monthly series line up with the comparison period', () => {
    const r = run({ source: 'transactions', dims: [{ field: 'date', grain: 'month' }], measures: [{ field: 'income' }], filters: [], range: { preset: 'custom', from: '2026-11-01', to: '2026-12-31' }, compare: 'prev_month' }, ctx)
    expect(r.rows).toEqual([
      ['2026-11-01', 300_000, 300_000],
      ['2026-12-01', 310_000, 300_000],
    ])
  })

  it('calculated fields: savings rate and money in dollars', () => {
    const calcs: CalcDef[] = [
      { id: 'rate', name: 'Savings rate', source: 'transactions', expr: '([Income] - [Spending]) / [Income] * 100', format: 'percent' },
      { id: 'big', name: 'Big spend', source: 'transactions', expr: 'IF([Spending] > 50, [Spending], 0)', format: 'money' },
      { id: 'avg', name: 'Monthly spending', source: 'transactions', expr: '[Spending] / MONTHS()', format: 'money' },
    ]
    const r = run({ source: 'transactions', dims: [], measures: [{ field: 'calc:rate' }, { field: 'calc:big' }, { field: 'calc:avg' }], filters: [], range: all }, ctx, calcs)
    const t = totals(f)
    expect(r.rows[0][0]).toBeCloseTo((t.income - t.spending) / t.income)
    expect(r.rows[0][1]).toBe(t.spending)
    expect(r.rows[0][2]).toBe(Math.round(t.spending / 3))
    expect(r.errors).toEqual([])
  })

  it('balances carry forward to month ends; latest value, not a sum of days', () => {
    const r = run({ source: 'balances', dims: [{ field: 'date', grain: 'month' }], measures: [{ field: 'balance' }], filters: [], range: all }, ctx)
    expect(r.rows).toEqual([
      ['2026-10-01', 50_000],
      ['2026-11-01', 70_000 - 2_000],
      ['2026-12-01', 70_000 - 2_000],
    ])
    const q = run({ source: 'balances', dims: [{ field: 'date', grain: 'quarter' }], measures: [{ field: 'balance' }], filters: [], range: all }, ctx)
    expect(q.rows[0]).toEqual(['2026-10-01', 68_000])
  })

  it('money flow: income in, spending and savings out, adding up', () => {
    const r = run({ source: 'flows', dims: [{ field: 'from' }, { field: 'to' }], measures: [{ field: 'amount' }], filters: [], range: all }, ctx)
    const get = (a: string, b: string) => r.rows.find((x) => x[0] === a && x[1] === b)?.[2]
    const t = totals(f)
    expect(get('Paycheck', 'Total income')).toBe(t.income)
    expect(get('Total income', 'Food')).toBe(t.spending)
    expect(get('Total income', 'Saved')).toBe(t.income - t.spending)
  })
})
