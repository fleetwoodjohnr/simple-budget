// Simple Visual files (docs/SIMPLE_VISUAL_FORMAT.md): a chart's finished rows, shared with Simple Viz.
// The backend checks every file against the format's limits; this only converts between the file and a
// chart result. Money is cents here and currency units (dollars) in the file.

import type { Value } from './calc'
import type { ChartType } from './charts'
import type { ChartSpec } from './dashboard'
import type { Col, Grain, Result } from './query'
import type { FieldType } from './sources'

export interface VisualColumn {
  name: string
  role: 'dimension' | 'measure'
  type: 'text' | 'number' | 'date' | 'datetime' | 'boolean'
  grain?: Grain
  format?: 'number' | 'currency' | 'percent'
  currency?: string
}

export interface Visual {
  format: 'simple-visual'
  version: 1
  title: string
  chart: string
  source?: { app: string; appVersion: string }
  updatedAt?: string
  columns: VisualColumn[]
  rows: (string | number | boolean | null)[][]
}

const TO: Record<ChartType, string> = {
  bar: 'bar', stacked: 'stacked-bar', hbar: 'horizontal-bar', line: 'line', area: 'area', pie: 'pie', donut: 'donut', scatter: 'scatter', waterfall: 'waterfall',
  treemap: 'treemap', heatmap: 'heatmap', calendar: 'calendar', sankey: 'sankey', kpi: 'kpi', gauge: 'gauge', progress: 'horizontal-bar', table: 'table', pivot: 'crosstab', histogram: 'bar',
}
const FROM: Record<string, ChartType> = {
  bar: 'bar', 'stacked-bar': 'stacked', 'horizontal-bar': 'hbar', line: 'line', area: 'area', pie: 'pie', donut: 'donut', scatter: 'scatter', waterfall: 'waterfall',
  treemap: 'treemap', heatmap: 'heatmap', calendar: 'calendar', sankey: 'sankey', kpi: 'kpi', gauge: 'gauge', table: 'table', crosstab: 'pivot',
}

const MAX_ROWS = 10_000

function column(c: Col): VisualColumn {
  const name = (c.label || c.id).slice(0, 200)
  const role = c.kind === 'dim' ? 'dimension' : 'measure'
  switch (c.type) {
    case 'date':
      return c.kind === 'dim' ? { name, role, type: 'date', ...(c.grain ? { grain: c.grain } : {}) } : { name, role, type: 'number' }
    case 'text':
      return c.kind === 'dim' ? { name, role, type: 'text' } : { name, role, type: 'number' }
    case 'money':
      return { name, role, type: 'number', format: 'currency', currency: 'USD' }
    case 'percent':
      return { name, role, type: 'number', format: 'percent' }
    default:
      return { name, role, type: 'number' }
  }
}

function cellOut(v: Value, c: VisualColumn, t: FieldType): string | number | boolean | null {
  if (v === null || v === undefined) return null
  if (c.type === 'number') return typeof v === 'number' && Number.isFinite(v) ? (t === 'money' ? v / 100 : v) : null
  if (c.type === 'date') return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.slice(0, 10)) ? v.slice(0, 10) : null
  return String(v).slice(0, 1000)
}

/** A chart's result as a Simple Visual file. */
export function toVisual(spec: Pick<ChartSpec, 'type' | 'title'>, r: Result, appVersion: string): Visual {
  const cols = r.cols.slice(0, 50)
  const seen = new Set<string>()
  const columns = cols.map((c) => {
    const v = column(c)
    // Names are unique, ignoring case: "Amount (2)" for a repeat.
    for (let n = 2; seen.has(v.name.toLowerCase()); n++) v.name = `${(c.label || c.id).slice(0, 190)} (${n})`
    seen.add(v.name.toLowerCase())
    return v
  })
  return {
    format: 'simple-visual',
    version: 1,
    title: spec.title.slice(0, 200),
    chart: TO[spec.type] ?? 'table',
    source: { app: 'Simple Budget', appVersion },
    updatedAt: new Date().toISOString(),
    columns,
    rows: r.rows.slice(0, MAX_ROWS).map((row) => cols.map((c, i) => cellOut(row[i], columns[i], c.type))),
  }
}

function fieldType(c: VisualColumn): FieldType {
  if (c.type === 'date') return 'date'
  if (c.type !== 'number') return 'text'
  // Simple Budget shows money in dollars; other currencies are drawn as plain numbers.
  if (c.format === 'currency' && (c.currency ?? 'USD') === 'USD') return 'money'
  return c.format === 'percent' ? 'percent' : 'number'
}

/** A file's rows as a chart result, dimensions first, with the chart type to draw it as (a table if
 *  Simple Budget has no such chart). Markup in names and values stays text: charts escape everything. */
export function fromVisual(v: Visual): { type: ChartType; title: string; result: Result } {
  const order = v.columns.map((_, i) => i).sort((a, b) => Number(v.columns[a].role === 'measure') - Number(v.columns[b].role === 'measure') || a - b)
  const cols: Col[] = order.map((i) => {
    const c = v.columns[i]
    return { id: `c${i}`, label: c.name, kind: c.role === 'measure' ? 'measure' : 'dim', type: fieldType(c), ...(c.type === 'date' ? { grain: c.grain ?? 'day' } : {}) }
  })
  const rows = v.rows.map((row) =>
    order.map((i, j) => {
      const x = row[i]
      if (x === null || x === undefined) return null
      if (typeof x === 'boolean') return x ? 'Yes' : 'No'
      return cols[j].type === 'money' && typeof x === 'number' ? Math.round(x * 100) : x
    }),
  )
  return { type: FROM[v.chart] ?? 'table', title: v.title, result: { cols, rows, truncated: false, range: null, compareRange: null, errors: [] } }
}
