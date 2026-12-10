import { describe, expect, it } from 'vitest'
import { average, occurrences, perMonth, perYear, priceChanges } from './recurring'

describe('recurring', () => {
  it('monthly dates come back to the 31st after a short month', () => {
    expect(occurrences({ nextDate: '2026-01-31', frequency: 'monthly' }, '2026-01-01', '2026-04-30')).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'])
    expect(occurrences({ nextDate: '2026-01-05', frequency: 'biweekly' }, '2026-01-10', '2026-02-10')).toEqual(['2026-01-19', '2026-02-02'])
    expect(occurrences({ nextDate: null, frequency: 'weekly' }, '2026-01-01', '2026-12-31')).toEqual([])
  })
  it('costs per month and year', () => {
    expect(perMonth({ amount: -1200, frequency: 'weekly' })).toBe(5200)
    expect(perYear({ amount: -12000, frequency: 'annual' })).toBe(12000)
    expect(perMonth({ amount: 300000, frequency: 'biweekly' })).toBe(650000)
  })
  it('average and price changes', () => {
    const r = { amount: -1799, history: [['2026-01-05', -1549], ['2026-02-05', -1549], ['2026-03-05', -1799], ['2026-04-05', -1800]] as [string, number][] }
    expect(average(r)).toBe(1674)
    expect(priceChanges(r)).toEqual([{ date: '2026-03-05', from: 1549, to: 1799 }])
    // A variable bill: one high month isn't a price change; a new level that holds is.
    const bill = { history: [['2026-01-01', -10_000], ['2026-02-01', -13_000], ['2026-03-01', -10_100], ['2026-04-01', -12_000], ['2026-05-01', -12_100]] as [string, number][] }
    expect(priceChanges(bill)).toEqual([{ date: '2026-04-01', from: 10_000, to: 12_000 }])
  })
})
