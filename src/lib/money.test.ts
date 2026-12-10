import { describe, expect, it } from 'vitest'
import { formatMoney, parseMoney, toDecimal } from './money'

describe('money', () => {
  it('formats integer cents exactly', () => {
    expect(formatMoney(123456)).toBe('$1,234.56')
    expect(formatMoney(-5)).toBe('-$0.05')
    expect(formatMoney(0)).toBe('$0.00')
    expect(formatMoney(1000, { sign: 'always' })).toBe('+$10.00')
    expect(formatMoney(10 + 20)).toBe('$0.30')
    expect(formatMoney(123456789012)).toBe('$1,234,567,890.12')
    expect(formatMoney(149, { whole: true })).toBe('$1')
    expect(formatMoney(150, { whole: true })).toBe('$2')
  })

  it('parses what people type', () => {
    expect(parseMoney('1,234.5')).toBe(123450)
    expect(parseMoney('$-12')).toBe(-1200)
    expect(parseMoney('(45.00)')).toBe(-4500)
    expect(parseMoney('0.105')).toBe(11)
    expect(parseMoney('.5')).toBe(50)
    expect(parseMoney('abc')).toBeNull()
    expect(parseMoney('')).toBeNull()
    expect(parseMoney('1e5')).toBeNull()
  })

  it('round-trips through the input form', () => {
    for (const c of [0, 1, -1, 99, -12345, 100000001]) expect(parseMoney(toDecimal(c))).toBe(c)
  })
})
