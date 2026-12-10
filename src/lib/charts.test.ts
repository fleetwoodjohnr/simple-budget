import { describe, expect, it } from 'vitest'
import { type Theme, TYPES, bins, option } from './charts'
import type { Result } from './query'

const t: Theme = { dark: false, text: '#111', text2: '#555', grid: '#eee', axis: '#ddd', bg: '#fff', font: 'Inter', palette: ['#1', '#2', '#3', '#4', '#5', '#6', '#7', '#8'], seq: ['#fff', '#000'], accent: '#0e7490', good: '#0a0', bad: '#a00', motion: false }
const EVIL = '<img src=x onerror=alert(1)>'
const res = (dims: Result['cols'], rows: Result['rows'], measures = 1): Result => ({
  cols: [...dims, ...Array.from({ length: measures }, (_, i) => ({ id: `m${i}`, label: i ? 'Budget' : 'Spending', type: 'money' as const, kind: 'measure' as const }))],
  rows, truncated: false, range: null, compareRange: null, errors: [],
})
const merchant = { id: 'merchant', label: 'Merchant', type: 'text' as const, kind: 'dim' as const }
const date = { id: 'date', label: 'Date', type: 'date' as const, kind: 'dim' as const, grain: 'day' as const }
const to = { id: 'to', label: 'To', type: 'text' as const, kind: 'dim' as const }

const sample: Record<string, Result> = {
  one: res([merchant], [[EVIL, 1200, 900], ['Costco', -300, 100], ['Target', 800, 1000]], 2),
  two: res([merchant, to], [[EVIL, 'Total income', 5000], ['Total income', 'Food', 3000], ['Total income', 'Saved', 2000], ['Food', 'Total income', 100]]),
  dates: res([date, merchant], [['2026-01-05', EVIL, 100], ['2026-02-07', 'Target', 300], ['2025-12-31', EVIL, 50]]),
  none: res([], [[4200]]),
  raw: { cols: [{ id: 'amount', label: 'Amount', type: 'money', kind: 'measure' }], rows: [[100], [250], [-40], [900]], truncated: false, range: null, compareRange: null, errors: [] },
}
const inputFor = (id: string) => (id === 'sankey' || id === 'heatmap' || id === 'stacked' ? sample.two : id === 'calendar' ? sample.dates : id === 'gauge' ? sample.none : id === 'histogram' ? sample.raw : sample.one)

/** Tooltip formatters (the ones whose output is HTML); labels are drawn as text, not HTML. */
function formatters(o: unknown, out: ((...a: unknown[]) => unknown)[] = [], inTooltip = false) {
  if (typeof o === 'function' && inTooltip) out.push(o as never)
  else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) formatters(v, out, inTooltip || k === 'tooltip')
  return out
}
const p = { name: EVIL, seriesName: EVIL, axisValueLabel: EVIL, marker: '', value: [0, 0, 5], percent: 10, dataIndex: 0, seriesIndex: 0, dataType: 'edge', data: { source: EVIL, target: 'x', value: 5 }, treePathInfo: [{ name: 'root' }, { name: EVIL }] }

describe('charts', () => {
  it('has the 19 types the spec lists', () => expect(TYPES.length).toBe(19))
  for (const ty of TYPES) {
    it(`${ty.id} builds an option and escapes data in tooltips`, () => {
      const o = option(ty.id, inputFor(ty.id), { labels: true }, t, 'Title')
      if (ty.render !== 'echarts') return expect(o).toBeNull()
      expect(o).toBeTruthy()
      expect(() => JSON.stringify(o)).not.toThrow()
      if (ty.id !== 'gauge') expect(formatters(o).length).toBeGreaterThan(0)
      for (const f of formatters(o)) {
        // Axis tooltips get a list of points, item tooltips one point.
        for (const arg of [p, [p]]) {
          let s: unknown
          try {
            s = f(arg)
          } catch {
            continue
          }
          if (typeof s === 'string') expect(s).not.toContain('<img')
        }
      }
    })
  }
  it('sankey never loops: opposite links net out, a hub connects', () => {
    const o = option('sankey', sample.two, {}, t) as { series: { links: { source: string; target: string; value: number }[] }[] }
    const links = o.series[0].links
    expect(links.find((l) => l.source === 'Food')).toBeUndefined()
    expect(links.find((l) => l.target === 'Food')?.value).toBe(2900)
    expect(links.some((l) => l.source === 'Total income') && links.some((l) => l.target === 'Total income')).toBe(true)
  })
  it('histogram bins cover every value', () => {
    const b = bins([0, 1, 2, 3, 10], 5)
    expect(b.reduce((s, x) => s + x.n, 0)).toBe(5)
    expect(b[4].n).toBe(1)
  })
})
