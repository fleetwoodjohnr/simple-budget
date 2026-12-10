import { describe, expect, it } from 'vitest'
import { BUILTIN_CALCS, COLS, REPORTS, TEMPLATES, parseDashboard, withDashboard } from './dashboard'
import { KIND_LABEL } from './names'
import { SOURCES } from './sources'

const fieldsOf = (src: string) => new Set([...SOURCES.find((s) => s.id === src)!.fields.map((f) => f.id), ...BUILTIN_CALCS.filter((c) => c.source === src).map((c) => `calc:${c.id}`)])

describe('dashboards', () => {
  it('has the nine templates the spec lists', () => expect(TEMPLATES.length).toBe(9))
  for (const t of [...TEMPLATES, ...REPORTS]) {
    it(`${t.name}: valid fields, no overlaps, survives a save`, () => {
      const d = t.make()
      expect(parseDashboard(JSON.parse(JSON.stringify(d)))).toEqual(d)
      for (const a of d.tiles) {
        expect(a.x + a.w).toBeLessThanOrEqual(COLS)
        for (const b of d.tiles) if (a !== b) expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h, `${a.chart?.title} overlaps ${b.chart?.title}`).toBe(false)
        const q = a.chart!.query
        const known = fieldsOf(q.source)
        for (const f of [...q.dims, ...q.measures, ...q.filters]) expect(known.has(f.field), `${a.chart!.title}: ${q.source}.${f.field}`).toBe(true)
        for (const f of q.filters) if (f.field === 'type') for (const v of f.values ?? []) expect(Object.values(KIND_LABEL)).toContain(v)
      }
    })
  }
  it('keeps only what the app would save from an imported file', () => {
    const d = parseDashboard({
      tiles: [
        { id: 'a', x: 0, y: 0, w: 6, h: 4, chart: { type: 'bar', title: 'T', query: { source: 'transactions', dims: [{ field: 'category' }], measures: [{ field: 'spending' }], filters: [], range: { preset: 'this_month' } }, options: { labels: true, formatter: 'function(){}', tooltip: { formatter: '<img src=x onerror=alert(1)>' } } } },
        { id: 'b', x: 11, y: 0, w: 6, h: 4, text: 'note' },
        { id: 'c', x: 0, y: 0, w: 6, h: 4, chart: { type: 'evil', query: {} } },
        { id: 'a', x: 0, y: 9, w: 2, h: 2, text: 'duplicate id' },
        { id: 'd', x: 0, y: 0, w: 2, h: 2, html: '<script>' },
      ],
      range: { preset: 'nope' },
      extra: 1,
    })!
    expect(d.tiles.map((t) => t.id)).toEqual(['a', 'b'])
    expect(d.tiles[0].chart!.options).toEqual({ labels: true })
    expect(d.tiles[1].x).toBe(6) // pulled back inside the grid
    expect(d.range).toBeNull()
    expect(parseDashboard('nope')).toBeNull()
  })
  it('dashboard dates apply to dated charts only', () => {
    const d = { range: { preset: 'last_12' as const }, compare: 'prev_year' as const, accounts: ['Checking'], categories: [] }
    const q = (source: string, preset: 'this_month' | 'all') => ({ source, dims: [], measures: [{ field: 'amount' }], filters: [], range: { preset } })
    expect(withDashboard(q('transactions', 'this_month'), d).range.preset).toBe('last_12')
    expect(withDashboard(q('transactions', 'this_month'), d).filters).toEqual([{ field: 'account', op: 'in', values: ['Checking'] }])
    expect(withDashboard(q('networth', 'all'), d).range.preset).toBe('all')
    expect(withDashboard(q('recurring', 'this_month'), d).range.preset).toBe('this_month')
    expect(withDashboard(q('flows', 'this_month'), d).filters).toEqual([])
  })
})
