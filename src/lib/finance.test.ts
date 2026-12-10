import { describe, expect, it } from 'vitest'
import { addMonths, byMonth, monthEnd, netWorth, netWorthSeries, spendingByCategory, totals } from './finance'
import type { Account, Facts, TxnKind } from './types'

function facts(rows: [string, string, number, TxnKind, number | null, number?][]): Facts {
  return {
    txn: rows.map((_, i) => i),
    date: rows.map((r) => r[0]),
    account: rows.map((r) => r[1]),
    merchant: rows.map(() => null),
    category: rows.map((r) => r[4]),
    amount: rows.map((r) => r[2]),
    kind: rows.map((r) => r[3]),
    flags: rows.map((r) => r[5] ?? 0),
    tags: rows.map(() => ''),
  }
}

const acct = (id: string, kind: Account['kind'], bal: number, liquid = true): Account => ({
  id, itemId: null, source: 'manual', name: id, officialName: null, mask: null, institution: null, kind, subtype: null, currency: 'USD',
  balanceCurrent: bal, balanceAvailable: null, creditLimit: null, balanceAsOf: null, balanceSource: 'manual', liquid, hidden: false, closed: false, sort: 0,
})

describe('finance', () => {
  it('counts a card purchase and its payment once', () => {
    const f = facts([
      ['2026-03-02', 'card', -10_000, 'expense', 1],
      ['2026-03-20', 'chk', -10_000, 'cc_payment', 9],
      ['2026-03-20', 'card', 10_000, 'cc_payment', 9],
      ['2026-03-01', 'chk', 300_000, 'income', 2],
      ['2026-03-05', 'card', 2_500, 'refund', 1],
      ['2026-03-06', 'chk', -50_000, 'transfer', 8],
      ['2026-03-07', 'chk', -999, 'expense', 1, 2], // excluded by the user
    ])
    expect(totals(f)).toEqual({ income: 300_000, spending: 7_500, net: 292_500 })
    expect(spendingByCategory(f).get(1)).toBe(7_500)
    expect(spendingByCategory(f).has(9)).toBe(false)
  })

  it('fills empty months', () => {
    const f = facts([['2026-01-15', 'chk', -100, 'expense', 1], ['2026-03-01', 'chk', 500, 'income', 2]])
    expect(byMonth(f, '2026-01-01', '2026-03-31').map((r) => [r.month, r.net])).toEqual([['2026-01', -100], ['2026-02', 0], ['2026-03', 500]])
  })

  it('treats liabilities as owed', () => {
    const nw = netWorth([acct('chk', 'depository', 500_000), acct('card', 'credit', 120_000), acct('home', 'property', 30_000_000, false), acct('mort', 'loan', 20_000_000)])
    expect(nw).toEqual({ assets: 30_500_000, liabilities: 20_120_000, net: 10_380_000, liquid: 500_000 })
  })

  it('carries snapshots forward', () => {
    const b = { account: ['a', 'a', 'c'], date: ['2026-01-01', '2026-02-10', '2026-01-15'], balance: [100, 300, 50] }
    const s = netWorthSeries(b, [acct('a', 'depository', 0), acct('c', 'credit', 0)], ['2025-12-31', '2026-01-31', '2026-02-28'])
    expect(s.map((x) => x.net)).toEqual([0, 50, 250])
  })

  it('clamps month arithmetic', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29')
    expect(monthEnd('2026-02-14')).toBe('2026-02-28')
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15')
  })
})
