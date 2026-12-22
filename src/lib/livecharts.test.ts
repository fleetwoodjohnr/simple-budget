import { describe, expect, it } from 'vitest'
import type { Theme } from './charts'
import { accountSlices, addPoint, mapOption, movesOption } from './livecharts'

const t = { dark: false, text: '#000', text2: '#333', grid: '#eee', axis: '#ccc', bg: '#fff', font: 'x', palette: ['#111'], seq: ['#000', '#fff'], accent: '#00f', good: 'green', bad: 'red', motion: false } as Theme

describe('live charts', () => {
  it('orders moves best first, red for down', () => {
    const o = movesOption([{ ticker: 'A', pct: -1 }, { ticker: 'B', pct: 2 }], t) as { xAxis: { data: string[] }; series: { data: { itemStyle: { color: string } }[] }[] }
    expect(o.xAxis.data).toEqual(['B', 'A'])
    expect(o.series[0].data.map((d) => d.itemStyle.color)).toEqual(['green', 'red'])
  })

  it('leaves holdings with no value off the map', () => {
    const o = mapOption([{ name: 'A', value: 100, pct: 1 }, { name: 'B', value: 0, pct: 1 }], t) as { series: { data: unknown[] }[] }
    expect(o.series[0].data).toHaveLength(1)
  })

  it('slices an account by holding, merging a ticker and adding the cash outside', () => {
    const h = (ticker: string, value: number) => ({ ticker, name: null, value })
    expect(accountSlices(10_000, [h('VTI', 3_000), h('VTI', 1_000), h('SWPPX', 5_000)])).toEqual([['SWPPX', 5_000], ['VTI', 4_000], ['Cash', 1_000]])
  })

  it('adds one point per fetch', () => {
    const p = addPoint([], 1, 10)
    expect(addPoint(p, 1, 11)).toBe(p)
    expect(addPoint(p, 2, 11)).toEqual([[1, 10], [2, 11]])
  })
})
