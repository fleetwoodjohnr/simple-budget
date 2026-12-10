import { describe, expect, it } from 'vitest'
import { CalcError, type Scope, check, evaluate, parse } from './calc'

const scope = (fields: Record<string, number | null>, rows = 3): Scope => ({
  field: (n) => fields[n.toLowerCase()] ?? null,
  agg: (fn, n) => (fn === 'COUNT' ? rows : n === null ? null : fn === 'SUM' ? (fields[n.toLowerCase()] ?? null) : fn === 'AVG' ? (fields[n.toLowerCase()] ?? 0) / rows : null),
  months: () => 4,
  days: () => 120,
  today: '2026-12-10',
})
const run = (src: string, f: Record<string, number | null> = {}) => evaluate(parse(src), scope(f))

describe('calculated fields', () => {
  it('the spec examples', () => {
    const f = { income: 5000, spending: 3500, 'essential spending': 2000, assets: 90_000, liabilities: 30_000, budgeted: 600, spent: 640 }
    expect(run('IF([Income] > 0, ([Income] - [Spending]) / [Income] * 100, NULL)', f)).toBe(30)
    expect(run('[Assets] - [Liabilities]', f)).toBe(60_000)
    expect(run('[Income] - [Essential Spending]', f)).toBe(3000)
    expect(run('[Budgeted] - [Spent]', f)).toBe(-40)
    expect(run('[Spending] / MONTHS()', f)).toBe(875)
  })
  it('operators, precedence, nulls and division by zero', () => {
    expect(run('2 + 3 * 4 ^ 2 ^ 0.5')).toBe(14) // spreadsheet rules: (4^2)^0.5
    expect(run('-2 ^ 2')).toBe(4)
    expect(run('(1 + 2) * 3 = 9 AND NOT 1 > 2')).toBe(true)
    expect(run('[Income] / 0', { income: 5 })).toBeNull()
    expect(run('[Missing] + 1')).toBeNull()
    expect(run('IFNULL([Missing], 7)')).toBe(7)
    expect(run('ROUND(2 / 3, 2)')).toBe(0.67)
    expect(run('MIN(4, 2, 9) & "x"')).toBe('2x')
    expect(run('DATEDIFF("month", "2026-01-31", TODAY())')).toBe(11)
    expect(run('YEAR(TODAY()) - 1')).toBe(2025)
    expect(run('SUM([Income]) / COUNT()', { income: 9 })).toBe(3)
  })
  it('refuses anything outside the language', () => {
    for (const bad of ['alert(1)', 'constructor', '[Income].x', 'IF(1)', 'SUM(1 + 2)', 'SUM([A] * 2)', '1 +', '"open', '[Income', '`x`', 'a = b', 'ABS()', 'EVAL("1")'])
      expect(() => parse(bad), bad).toThrow(CalcError)
  })
  it('refuses deep nesting and long input in the parser', () => {
    expect(() => parse('('.repeat(40) + '1' + ')'.repeat(40))).toThrow(/nested too deeply/)
    expect(() => parse('-'.repeat(40) + '1')).toThrow(/nested too deeply/)
    expect(() => parse('1+'.repeat(1100) + '1')).toThrow(/at most 2000 characters/)
    expect(() => parse(Array(600).fill('1').join('+'))).toThrow(/too long/)
  })
  it('unknown fields and cycles between calculated fields', () => {
    const errors = check(
      [
        { name: 'Net', expr: '[Income] - [Spending]' },
        { name: 'Rate', expr: '[Net] / [Income]' },
        { name: 'A', expr: '[B] + 1' },
        { name: 'B', expr: '[A] + 1' },
        { name: 'Self', expr: '[Self]' },
        { name: 'Typo', expr: '[Incme]' },
      ],
      ['Income', 'Spending'],
    )
    expect(errors.has('Net') || errors.has('Rate')).toBe(false)
    expect(errors.get('A')).toMatch(/depends on itself/)
    expect(errors.get('B')).toMatch(/depends on itself/)
    expect(errors.get('Self')).toMatch(/depends on itself/)
    expect(errors.get('Typo')).toMatch(/no field called \[incme\]/)
  })
})
