import { describe, expect, it } from 'vitest'
import { type Debt, minimum, simulate } from './debt'

const d = (id: string, balance: number, aprBp: number | null, minPayment: number | null): Debt => ({ id, name: id, balance, aprBp, minPayment })

describe('debt', () => {
  it('a $10,000 loan at 6% with $200 a month: 58 months, like the amortization formula', () => {
    const r = simulate([d('loan', 1_000_000, 600, 20_000)], { strategy: 'minimum', extra: 0 })
    // n = −ln(1 − rP/A) / ln(1 + r) = 57.7 → 58 payments; interest ≈ P·(…) within rounding.
    expect(r.months).toBe(58)
    expect(r.paid).toBe(1_000_000 + r.interest)
    expect(Math.abs(r.interest - 153_606)).toBeLessThan(100) // closed form: 57.68 payments × $200 − $10,000 = $1,536.06
    expect(r.schedule.at(-1)).toBe(0)
  })
  it('snowball pays the smallest first, avalanche the costliest; avalanche never costs more', () => {
    const debts = [d('card', 300_000, 2499, 7_500), d('store', 50_000, 500, 2_500)]
    const snow = simulate(debts, { strategy: 'snowball', extra: 20_000 })
    const aval = simulate(debts, { strategy: 'avalanche', extra: 20_000 })
    expect(snow.each.store!).toBeLessThan(snow.each.card!)
    expect(aval.each.card!).toBeLessThan(aval.each.store!)
    expect(aval.interest).toBeLessThanOrEqual(snow.interest)
    const min = simulate(debts, { strategy: 'minimum', extra: 0 })
    expect(min.months!).toBeGreaterThan(snow.months!)
    // A custom order matching avalanche gives the same result.
    expect(simulate(debts, { strategy: 'custom', extra: 20_000, order: ['card', 'store'] })).toEqual(aval)
  })
  it('fixed payments, extra on one debt, zero interest, and a debt that never ends', () => {
    expect(simulate([d('a', 100_000, 0, 10_000)], { strategy: 'fixed', extra: 0, fixed: { a: 30_000 } }).months).toBe(4)
    const extra = simulate([d('a', 100_000, 0, 10_000), d('b', 100_000, 0, 10_000)], { strategy: 'extra', extra: 15_000, target: 'b' })
    expect(extra.each).toEqual({ a: 10, b: 4 })
    expect(simulate([d('bad', 1_000_000, 3000, 2_000)], { strategy: 'minimum', extra: 0 }).months).toBeNull()
    expect(minimum(d('x', 100_000, 2400, null))).toBe(3_000) // 1% ($10) + a month's interest ($20)
    expect(minimum(d('y', 100_000, 0, null))).toBe(2_500) // at least $25
  })
})
