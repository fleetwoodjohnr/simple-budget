// Chart types and how a query result becomes an ECharts option. Adapted from Simple Viz
// (simple-viz/src/core/charts/{option,plugins,more}.ts: theme, legend/grid, escaped tooltips, the
// waterfall, gauge, sankey and calendar builders), reduced to the 19 types Simple Budget offers and
// to its own query results and money formatting.
//
// Every data value that reaches tooltip HTML goes through esc(): merchant names come from bank text.
// Options are built only from code here; nothing from a stored or imported dashboard is passed to
// ECharts as a formatter or option fragment.

import type { Value } from './calc'
import { dateLabel, monthLabel } from './finance'
import { formatCompact, formatMoney } from './money'
import type { Col, Result } from './query'

export type ChartType = 'bar' | 'stacked' | 'hbar' | 'line' | 'area' | 'pie' | 'donut' | 'scatter' | 'waterfall' | 'treemap' | 'heatmap' | 'calendar' | 'sankey' | 'kpi' | 'gauge' | 'progress' | 'table' | 'pivot' | 'histogram'

export interface ChartOptions {
  labels?: boolean
  legend?: 'auto' | 'none' | 'top' | 'bottom' | 'right'
  smooth?: boolean
  /** Gauge and progress: the value that counts as 100%. */
  target?: number
  bins?: number
}

export interface TypeInfo {
  id: ChartType
  label: string
  /** What the chart needs, for the builder. */
  needs: string
  /** How well it suits `dims` dimensions (with `date` among them) and `measures` measures; 0..1. */
  score: (s: { dims: number; date: boolean; measures: number }) => number
  render: 'echarts' | 'kpi' | 'progress' | 'table' | 'pivot'
}

export const TYPES: TypeInfo[] = [
  { id: 'bar', label: 'Bar', needs: 'A category or date, and one or more values', render: 'echarts', score: (s) => (s.measures && s.dims === 1 ? (s.date ? 0.7 : 0.85) : s.measures && s.dims === 2 ? 0.5 : 0.1) },
  { id: 'stacked', label: 'Stacked bar', needs: 'A category or date, a second field to stack by, and a value', render: 'echarts', score: (s) => (s.measures === 1 && s.dims === 2 ? (s.date ? 0.9 : 0.6) : 0.05) },
  { id: 'hbar', label: 'Horizontal bar', needs: 'A category and a value', render: 'echarts', score: (s) => (s.measures && s.dims === 1 && !s.date ? 0.8 : 0.05) },
  { id: 'line', label: 'Line', needs: 'A date and one or more values', render: 'echarts', score: (s) => (s.measures && s.date && s.dims <= 2 ? 0.95 : 0.1) },
  { id: 'area', label: 'Area', needs: 'A date and one or more values', render: 'echarts', score: (s) => (s.measures && s.date && s.dims <= 2 ? 0.6 : 0.05) },
  { id: 'pie', label: 'Pie', needs: 'A category and a value', render: 'echarts', score: (s) => (s.measures === 1 && s.dims === 1 && !s.date ? 0.55 : 0.02) },
  { id: 'donut', label: 'Donut', needs: 'A category and a value', render: 'echarts', score: (s) => (s.measures === 1 && s.dims === 1 && !s.date ? 0.75 : 0.02) },
  { id: 'scatter', label: 'Scatter', needs: 'A category and two values', render: 'echarts', score: (s) => (s.measures >= 2 && s.dims <= 1 ? 0.6 : 0.02) },
  { id: 'waterfall', label: 'Waterfall', needs: 'A category and a signed value (money in and out)', render: 'echarts', score: (s) => (s.measures === 1 && s.dims === 1 && !s.date ? 0.35 : 0.02) },
  { id: 'treemap', label: 'Treemap', needs: 'One or two categories and a value', render: 'echarts', score: (s) => (s.measures === 1 && s.dims >= 1 && !s.date ? 0.45 : 0.02) },
  { id: 'heatmap', label: 'Heatmap', needs: 'Two categories (or dates) and a value', render: 'echarts', score: (s) => (s.measures === 1 && s.dims === 2 ? 0.55 : 0.02) },
  { id: 'calendar', label: 'Calendar heatmap', needs: 'A date by day and a value', render: 'echarts', score: (s) => (s.measures === 1 && s.dims === 1 && s.date ? 0.3 : 0.01) },
  { id: 'sankey', label: 'Sankey', needs: 'From, to, and a value (try the Money flow source)', render: 'echarts', score: (s) => (s.measures === 1 && s.dims === 2 && !s.date ? 0.4 : 0.01) },
  { id: 'kpi', label: 'KPI card', needs: 'One value (a comparison adds the change)', render: 'kpi', score: (s) => (s.measures >= 1 && s.dims === 0 ? 0.9 : 0.05) },
  { id: 'gauge', label: 'Gauge', needs: 'One value and a target', render: 'echarts', score: (s) => (s.measures === 1 && s.dims === 0 ? 0.4 : 0.01) },
  { id: 'progress', label: 'Progress bars', needs: 'A category, a value, and a second value or target to measure it against', render: 'progress', score: (s) => (s.measures === 2 && s.dims <= 1 ? 0.6 : 0.05) },
  { id: 'table', label: 'Table', needs: 'Any fields', render: 'table', score: () => 0.3 },
  { id: 'pivot', label: 'Pivot table', needs: 'Two categories (rows and columns) and a value', render: 'pivot', score: (s) => (s.measures === 1 && s.dims === 2 ? 0.5 : 0.05) },
  { id: 'histogram', label: 'Histogram', needs: 'One value; each transaction is counted into ranges', render: 'echarts', score: (s) => (s.measures === 1 && s.dims === 0 ? 0.2 : 0.01) },
]
export const typeInfo = (id: ChartType) => TYPES.find((t) => t.id === id) ?? TYPES[0]

export interface Theme {
  dark: boolean
  text: string
  text2: string
  grid: string
  axis: string
  bg: string
  font: string
  palette: string[]
  seq: [string, string]
  accent: string
  good: string
  bad: string
  motion: boolean
}

/** The current theme, read from the app's CSS variables. */
export function theme(): Theme {
  const s = getComputedStyle(document.documentElement)
  const v = (n: string, fallback: string) => s.getPropertyValue(n).trim() || fallback
  return {
    dark: document.documentElement.classList.contains('dark'),
    text: v('--text', '#17171c'),
    text2: v('--chart-text', '#55555f'),
    grid: v('--chart-grid', '#ececf0'),
    axis: v('--chart-axis', '#d6d6dc'),
    bg: v('--panel', '#ffffff'),
    font: 'Inter Variable, system-ui, sans-serif',
    palette: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => v(`--chart-${i}`, '#888')),
    seq: [v('--chart-seq-lo', '#e0f2f7'), v('--chart-seq-hi', '#0e7490')],
    accent: v('--accent', '#0e7490'),
    good: v('--success', '#15803d'),
    bad: v('--danger', '#b91c1c'),
    motion: !matchMedia('(prefers-reduced-motion: reduce)').matches,
  }
}

// ---------- formatting ----------

/** A value for display. Money is cents; percent is a fraction. */
export function fmt(v: Value | undefined, c?: Pick<Col, 'type' | 'grain'>, mode: 'axis' | 'full' = 'full'): string {
  if (v === null || v === undefined) return '(none)'
  if (typeof v === 'number') {
    switch (c?.type) {
      case 'money':
        return mode === 'axis' ? formatCompact(v) : formatMoney(v)
      case 'percent':
        return `${(v * 100).toFixed(mode === 'axis' ? 0 : 1)}%`
      default:
        return mode === 'axis' && Math.abs(v) >= 10_000 ? new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(v) : new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(v)
    }
  }
  if (typeof v === 'string' && c?.type === 'date' && /^\d{4}-\d{2}-\d{2}/.test(v)) {
    switch (c.grain) {
      case 'year':
        return v.slice(0, 4)
      case 'quarter':
        return `Q${Math.floor((Number(v.slice(5, 7)) - 1) / 3) + 1} ${v.slice(0, 4)}`
      case 'month':
        return monthLabel(v)
      case 'week':
        return `Week of ${dateLabel(v)}`
      default:
        return dateLabel(v, true)
    }
  }
  return String(v)
}

/** HTML-escapes text for tooltips. */
export const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)

// ---------- shared pieces (from Viz option.ts) ----------

export type Option = Record<string, unknown>
const num = (v: Value) => (typeof v === 'number' ? v : v === null ? null : Number(v))

function base(t: Theme, title?: string): Option {
  return {
    backgroundColor: 'transparent',
    color: t.palette,
    textStyle: { fontFamily: t.font, color: t.text2 },
    animation: t.motion,
    animationDuration: 300,
    title: title ? { text: title, left: 4, top: 2, textStyle: { color: t.text, fontSize: 13, fontWeight: 600 } } : undefined,
    aria: { enabled: true },
  }
}
const axisStyle = (t: Theme) => ({ axisLine: { lineStyle: { color: t.axis } }, axisTick: { lineStyle: { color: t.axis } }, axisLabel: { color: t.text2, hideOverlap: true }, splitLine: { lineStyle: { color: t.grid } } })
const valueAxis = (t: Theme, c?: Col) => ({ type: 'value', ...axisStyle(t), axisLabel: { color: t.text2, formatter: (v: number) => fmt(v, c, 'axis') } })
function legend(o: ChartOptions, t: Theme, n: number, title: boolean): Option | undefined {
  const pos = o.legend ?? 'auto'
  if (pos === 'none' || (pos === 'auto' && n < 2)) return undefined
  const where = pos === 'auto' ? 'top' : pos
  return { type: 'scroll', [where === 'right' ? 'right' : 'left']: where === 'right' ? 4 : 'center', [where === 'bottom' ? 'bottom' : 'top']: where === 'right' ? 'middle' : title ? 26 : 2, orient: where === 'right' ? 'vertical' : 'horizontal', textStyle: { color: t.text2 }, pageTextStyle: { color: t.text2 } }
}
const grid = (o: ChartOptions, hasLegend: boolean, title: boolean): Option => ({
  left: 8,
  right: o.legend === 'right' ? 130 : 16,
  top: (title ? 30 : 10) + (hasLegend && o.legend !== 'right' && o.legend !== 'bottom' ? 24 : 0),
  bottom: o.legend === 'bottom' ? 34 : 8,
  containLabel: true,
})
const tooltipBox = (t: Theme) => ({ confine: true, backgroundColor: t.dark ? '#2a2a30' : '#ffffff', borderColor: t.axis, textStyle: { color: t.text, fontSize: 12 } })
const line = (label: string, value: string, marker = '') => `<div style="display:flex;justify-content:space-between;gap:16px"><span>${marker}${esc(label)}</span><b>${esc(value)}</b></div>`

/** Long rows → categories × series. Series: one per measure, or one per value of the second dimension. */
function pivot(r: Result) {
  const dims = r.cols.filter((c) => c.kind === 'dim')
  const ms = r.cols.map((c, i) => ({ c, i })).filter((x) => x.c.kind === 'measure')
  const cats: Value[] = []
  const catAt = new Map<string, number>()
  for (const row of r.rows) {
    const k = String(dims.length ? row[0] : '')
    if (!catAt.has(k)) (catAt.set(k, cats.length), cats.push(dims.length ? row[0] : ''))
  }
  const series: { name: string; col: Col; compare: boolean; values: (number | null)[] }[] = []
  if (dims.length >= 2) {
    const m = ms[0]
    const at = new Map<string, number>()
    for (const row of r.rows) {
      const name = fmt(row[1], dims[1])
      if (!at.has(name)) (at.set(name, series.length), series.push({ name, col: m.c, compare: false, values: cats.map(() => null) }))
      series[at.get(name)!].values[catAt.get(String(row[0]))!] = m ? num(row[m.i]) : null
    }
  } else
    for (const m of ms) {
      const s = { name: m.c.label, col: m.c, compare: m.c.of !== undefined, values: cats.map(() => null as number | null) }
      for (const row of r.rows) s.values[catAt.get(String(dims.length ? row[0] : ''))!] = num(row[m.i])
      series.push(s)
    }
  return { cats, labels: cats.map((c) => (dims.length ? fmt(c, dims[0]) : '')), series, dim: dims[0] }
}

// ---------- builders ----------

function cartesian(kind: 'bar' | 'stacked' | 'hbar' | 'line' | 'area', r: Result, o: ChartOptions, t: Theme, title?: string): Option {
  const p = pivot(r)
  const horizontal = kind === 'hbar'
  const lg = legend(o, t, p.series.length, !!title)
  const cat = { type: 'category', data: p.labels, ...axisStyle(t), ...(horizontal ? { inverse: true } : {}) }
  const val = valueAxis(t, p.series[0]?.col)
  return {
    ...base(t, title),
    legend: lg,
    grid: grid(o, !!lg, !!title),
    tooltip: {
      ...tooltipBox(t),
      trigger: 'axis',
      axisPointer: { type: kind === 'line' || kind === 'area' ? 'line' : 'shadow' },
      formatter: (ps: { axisValueLabel: string; marker: string; seriesName: string; value: number | null; seriesIndex: number }[]) =>
        `<div style="font-weight:600;margin-bottom:4px">${esc(ps[0]?.axisValueLabel ?? '')}</div>` + ps.map((x) => line(x.seriesName, fmt(x.value, p.series[x.seriesIndex]?.col), x.marker)).join(''),
    },
    xAxis: horizontal ? val : cat,
    yAxis: horizontal ? cat : val,
    series: p.series.map((s, i) => ({
      name: s.name,
      type: kind === 'line' || kind === 'area' ? 'line' : 'bar',
      data: s.values,
      stack: (kind === 'stacked' || (kind === 'area' && p.series.length > 1 && !p.series.some((x) => x.compare))) && !s.compare ? 'total' : undefined,
      smooth: !!o.smooth,
      showSymbol: p.cats.length <= 24,
      connectNulls: true,
      areaStyle: kind === 'area' && !s.compare ? { opacity: 0.25 } : undefined,
      barMaxWidth: 40,
      itemStyle: s.compare ? { color: t.palette[i % 8], opacity: 0.35 } : undefined,
      lineStyle: s.compare ? { type: 'dashed', width: 1.5 } : { width: 2 },
      label: o.labels ? { show: true, position: horizontal ? 'right' : kind === 'stacked' ? 'inside' : 'top', color: t.text2, fontSize: 11, formatter: (x: { value: number }) => fmt(x.value, s.col, 'axis') } : undefined,
    })),
  }
}

function pie(r: Result, o: ChartOptions, t: Theme, donut: boolean, title?: string): Option {
  const d = r.cols.findIndex((c) => c.kind === 'dim')
  const m = r.cols.findIndex((c) => c.kind === 'measure')
  // Largest first; past 10 slices the rest become "Other". Negative values can't be slices.
  const items = r.rows.map((row) => ({ name: d < 0 ? r.cols[m]?.label ?? '' : fmt(row[d], r.cols[d]), value: num(row[m]) ?? 0 })).filter((x) => x.value > 0).sort((a, b) => b.value - a.value)
  const shown = items.length > 11 ? [...items.slice(0, 10), { name: 'Other', value: items.slice(10).reduce((s, x) => s + x.value, 0) }] : items
  const lg = legend(o, t, shown.length, !!title)
  return {
    ...base(t, title),
    legend: lg,
    tooltip: { ...tooltipBox(t), trigger: 'item', formatter: (x: { name: string; value: number; percent: number }) => `<b>${esc(x.name)}</b><br>${esc(fmt(x.value, r.cols[m]))} · ${x.percent.toFixed(1)}%` },
    series: [
      {
        type: 'pie',
        radius: donut ? ['48%', '74%'] : '74%',
        center: [o.legend === 'right' ? '40%' : '50%', title ? '56%' : '52%'],
        itemStyle: { borderColor: t.bg, borderWidth: 1.5, borderRadius: 3 },
        label: { show: o.labels !== false, color: t.text2, fontSize: 11, formatter: (x: { name: string; percent: number }) => `${x.name}\n${x.percent.toFixed(0)}%` },
        data: shown,
      },
    ],
  }
}

function scatter(r: Result, o: ChartOptions, t: Theme, title?: string): Option {
  const d = r.cols.findIndex((c) => c.kind === 'dim')
  const ms = r.cols.map((c, i) => ({ c, i })).filter((x) => x.c.kind === 'measure' && x.c.of === undefined)
  const [mx, my] = ms
  return {
    ...base(t, title),
    grid: grid(o, false, !!title),
    tooltip: { ...tooltipBox(t), trigger: 'item', formatter: (x: { dataIndex: number }) => {
      const row = r.rows[x.dataIndex]
      return (d >= 0 ? `<b>${esc(fmt(row[d], r.cols[d]))}</b>` : '') + ms.map((m) => line(m.c.label, fmt(row[m.i], m.c))).join('')
    } },
    xAxis: { ...valueAxis(t, mx?.c), name: mx?.c.label, nameLocation: 'middle', nameGap: 26, scale: true },
    yAxis: { ...valueAxis(t, my?.c), name: my?.c.label, scale: true },
    series: [{ type: 'scatter', symbolSize: 9, itemStyle: { opacity: 0.8 }, data: r.rows.map((row) => [mx ? row[mx.i] : 0, my ? row[my.i] : 0]) }],
  }
}

function waterfall(r: Result, o: ChartOptions, t: Theme, title?: string): Option {
  const d = r.cols.findIndex((c) => c.kind === 'dim')
  const m = r.cols.findIndex((c) => c.kind === 'measure')
  // Money in first (largest first), then money out (largest first), then where it ends up.
  const steps = r.rows.map((row) => ({ name: fmt(row[d], r.cols[d]), v: num(row[m]) ?? 0 })).filter((s) => s.v !== 0)
  steps.sort((a, b) => (a.v >= 0) !== (b.v >= 0) ? (a.v >= 0 ? -1 : 1) : Math.abs(b.v) - Math.abs(a.v))
  const start: number[] = []
  let run = 0
  for (const s of steps) (start.push(run), (run += s.v))
  const labels = [...steps.map((s) => s.name), 'Net']
  const lo = [...steps.map((s, i) => Math.min(start[i], start[i] + s.v)), Math.min(0, run)]
  const len = [...steps.map((s) => Math.abs(s.v)), Math.abs(run)]
  const color = (i: number) => (i === steps.length ? t.palette[0] : steps[i].v >= 0 ? t.good : t.bad)
  return {
    ...base(t, title),
    grid: grid(o, false, !!title),
    tooltip: { ...tooltipBox(t), trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (ps: { dataIndex: number }[]) => {
      const i = ps[0].dataIndex
      return `<b>${esc(labels[i])}</b>` + (i < steps.length ? line('Change', fmt(steps[i].v, r.cols[m])) + line('Running total', fmt(start[i] + steps[i].v, r.cols[m])) : line('Net', fmt(run, r.cols[m])))
    } },
    xAxis: { type: 'category', data: labels, ...axisStyle(t), axisLabel: { color: t.text2, interval: 0, rotate: labels.length > 8 ? 35 : 0 } },
    yAxis: valueAxis(t, r.cols[m]),
    series: [
      { type: 'bar', stack: 'w', silent: true, itemStyle: { color: 'transparent' }, emphasis: { disabled: true }, data: lo },
      { type: 'bar', stack: 'w', barMaxWidth: 44, data: len.map((v, i) => ({ value: v, itemStyle: { color: color(i) } })), label: o.labels ? { show: true, position: 'top', color: t.text2, fontSize: 11, formatter: (x: { dataIndex: number }) => fmt(x.dataIndex < steps.length ? steps[x.dataIndex].v : run, r.cols[m], 'axis') } : undefined },
    ],
  }
}

function treemap(r: Result, _o: ChartOptions, t: Theme, title?: string): Option {
  const ds = r.cols.map((c, i) => ({ c, i })).filter((x) => x.c.kind === 'dim')
  const m = r.cols.findIndex((c) => c.kind === 'measure')
  type N = { name: string; value?: number; children?: N[] }
  const root: N[] = []
  for (const row of r.rows) {
    const v = num(row[m]) ?? 0
    if (v <= 0) continue
    let level = root
    ds.forEach((d, j) => {
      const name = fmt(row[d.i], d.c)
      let n = level.find((x) => x.name === name)
      if (!n) level.push((n = { name, ...(j < ds.length - 1 ? { children: [] } : {}) }))
      if (j === ds.length - 1) n.value = (n.value ?? 0) + v
      else level = n.children!
    })
  }
  return {
    ...base(t, title),
    tooltip: { ...tooltipBox(t), formatter: (x: { value: number; treePathInfo: { name: string }[] }) => `${esc(x.treePathInfo.slice(1).map((p) => p.name).join(' › '))}<br><b>${esc(fmt(x.value, r.cols[m]))}</b>` },
    series: [{ type: 'treemap', top: title ? 30 : 4, left: 4, right: 4, bottom: ds.length > 1 ? 28 : 4, roam: false, nodeClick: ds.length > 1 ? 'zoomToNode' : false, breadcrumb: { show: ds.length > 1 }, label: { color: '#fff', fontSize: 12 }, upperLabel: { show: ds.length > 1, color: '#fff', height: 20 }, itemStyle: { borderColor: t.bg, gapWidth: 2 }, levels: [{ itemStyle: { borderWidth: 0, gapWidth: 3 } }, { colorSaturation: [0.35, 0.6], itemStyle: { gapWidth: 1 } }], data: root }],
  }
}

function heatmap(r: Result, o: ChartOptions, t: Theme, title?: string): Option {
  const ds = r.cols.map((c, i) => ({ c, i })).filter((x) => x.c.kind === 'dim')
  const m = r.cols.findIndex((c) => c.kind === 'measure')
  const [x, y] = ds
  const uniq = (i: number) => [...new Set(r.rows.map((row) => row[i]))].sort((a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1))
  const xs = x ? uniq(x.i) : ['']
  const ys = y ? uniq(y.i) : ['']
  const vals = r.rows.map((row) => num(row[m]) ?? 0)
  return {
    ...base(t, title),
    tooltip: { ...tooltipBox(t), trigger: 'item', formatter: (p: { value: [number, number, number] }) => `${esc(fmt(xs[p.value[0]], x?.c))} · ${esc(fmt(ys[p.value[1]], y?.c))}<br><b>${esc(fmt(p.value[2], r.cols[m]))}</b>` },
    grid: { ...grid(o, false, !!title), bottom: 44 },
    xAxis: { type: 'category', data: xs.map((v) => fmt(v, x?.c)), ...axisStyle(t), splitArea: { show: false } },
    yAxis: { type: 'category', data: ys.map((v) => fmt(v, y?.c)), ...axisStyle(t) },
    visualMap: { min: Math.min(0, ...vals), max: Math.max(1, ...vals), calculable: true, orient: 'horizontal', left: 'center', bottom: 0, itemHeight: 120, inRange: { color: t.seq }, textStyle: { color: t.text2 }, formatter: (v: number) => fmt(v, r.cols[m], 'axis') },
    series: [{ type: 'heatmap', itemStyle: { borderColor: t.bg, borderWidth: 1 }, label: { show: !!o.labels, color: t.text, fontSize: 10, formatter: (p: { value: [number, number, number] }) => fmt(p.value[2], r.cols[m], 'axis') }, data: r.rows.map((row, k) => [x ? xs.indexOf(row[x.i]) : 0, y ? ys.indexOf(row[y.i]) : 0, vals[k]]) }],
  }
}

function calendar(r: Result, _o: ChartOptions, t: Theme, title?: string): Option {
  const d = r.cols.findIndex((c) => c.kind === 'dim' && c.type === 'date')
  const m = r.cols.findIndex((c) => c.kind === 'measure')
  const pts = d < 0 ? [] : r.rows.filter((row) => typeof row[d] === 'string').map((row) => [String(row[d]).slice(0, 10), num(row[m]) ?? 0] as [string, number])
  const years = [...new Set(pts.map((p) => p[0].slice(0, 4)))].sort().slice(-3)
  const vals = pts.map((p) => p[1])
  const top = title ? 50 : 26
  return {
    ...base(t, title),
    tooltip: { ...tooltipBox(t), trigger: 'item', formatter: (p: { value: [string, number] }) => `${esc(dateLabel(p.value[0], true))}<br><b>${esc(fmt(p.value[1], r.cols[m]))}</b>` },
    visualMap: { min: Math.min(0, ...vals), max: Math.max(1, ...vals), calculable: true, orient: 'horizontal', left: 'center', bottom: 0, itemHeight: 120, inRange: { color: t.seq }, textStyle: { color: t.text2 }, formatter: (v: number) => fmt(v, r.cols[m], 'axis') },
    calendar: years.map((y, i) => ({ range: y, top: top + i * 140, left: 36, right: 12, cellSize: ['auto', 14], splitLine: { lineStyle: { color: t.axis } }, itemStyle: { borderColor: t.bg, color: t.dark ? '#232329' : '#f4f4f6' }, yearLabel: { color: t.text2 }, monthLabel: { color: t.text2 }, dayLabel: { color: t.text2, firstDay: 1 } })),
    series: years.map((y, i) => ({ type: 'heatmap', coordinateSystem: 'calendar', calendarIndex: i, data: pts.filter((p) => p[0].startsWith(y)) })),
  }
}

/** Sankey links by node name, so a hub (Total income) connects in and out. Links that would close a loop are left out. */
function sankey(r: Result, _o: ChartOptions, t: Theme, title?: string): Option {
  const ds = r.cols.map((c, i) => ({ c, i })).filter((x) => x.c.kind === 'dim')
  const m = r.cols.findIndex((c) => c.kind === 'measure')
  const links = new Map<string, { source: string; target: string; value: number }>()
  for (const row of r.rows) {
    if (ds.length < 2) break
    let a = fmt(row[ds[0].i], ds[0].c)
    let b = fmt(row[ds[1].i], ds[1].c)
    let v = num(row[m]) ?? 0
    if (v < 0) [a, b, v] = [b, a, -v]
    if (a === b || v === 0) continue
    const k = `${a}\u0001${b}`
    const l = links.get(k) ?? { source: a, target: b, value: 0 }
    l.value += v
    links.set(k, l)
  }
  // Opposite links net out; then keep links in order of size unless they'd make a cycle.
  for (const [k, l] of links) {
    const back = links.get(`${l.target}\u0001${l.source}`)
    if (back && links.has(k)) {
      const net = l.value - back.value
      links.delete(k)
      links.delete(`${l.target}\u0001${l.source}`)
      if (net > 0) links.set(k, { ...l, value: net })
      else if (net < 0) links.set(`${l.target}\u0001${l.source}`, { ...back, value: -net })
    }
  }
  const out = new Map<string, string[]>()
  const reaches = (from: string, to: string): boolean => {
    const seen = new Set<string>()
    const stack = [from]
    while (stack.length) {
      const n = stack.pop()!
      if (n === to) return true
      if (seen.has(n)) continue
      seen.add(n)
      stack.push(...(out.get(n) ?? []))
    }
    return false
  }
  const kept: { source: string; target: string; value: number }[] = []
  for (const l of [...links.values()].sort((a, b) => b.value - a.value)) {
    if (reaches(l.target, l.source)) continue
    kept.push(l)
    out.set(l.source, [...(out.get(l.source) ?? []), l.target])
  }
  const nodes = [...new Set(kept.flatMap((l) => [l.source, l.target]))].map((name) => ({ name }))
  return {
    ...base(t, title),
    tooltip: { ...tooltipBox(t), trigger: 'item', formatter: (p: { dataType: string; name: string; value: number; data: { source: string; target: string; value: number } }) => (p.dataType === 'edge' ? `${esc(p.data.source)} → ${esc(p.data.target)}<br><b>${esc(fmt(p.data.value, r.cols[m]))}</b>` : `<b>${esc(p.name)}</b><br>${esc(fmt(p.value, r.cols[m]))}`) },
    series: [{ type: 'sankey', top: title ? 36 : 10, bottom: 10, left: 8, right: 120, nodeGap: 8, emphasis: { focus: 'adjacency' }, lineStyle: { color: 'gradient', opacity: 0.35 }, label: { color: t.text, fontSize: 11 }, data: nodes, links: kept }],
  }
}

/** A round number at or above v (from Viz). */
export const niceMax = (v: number) => {
  if (!(v > 0)) return 1
  const p = 10 ** Math.floor(Math.log10(v))
  return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((k) => Number((k * p).toPrecision(12))).find((k) => k >= v)!
}

function gauge(r: Result, o: ChartOptions, t: Theme, title?: string): Option {
  const m = r.cols.findIndex((c) => c.kind === 'measure')
  const c = r.cols[m]
  const v = num(r.rows[0]?.[m] ?? null) ?? 0
  const max = o.target && o.target > 0 ? o.target : niceMax(Math.abs(v))
  return {
    ...base(t, title),
    series: [
      {
        type: 'gauge',
        min: 0,
        max,
        center: ['50%', '60%'],
        radius: '90%',
        progress: { show: true, width: 12, itemStyle: { color: o.target && v > o.target ? t.bad : t.accent } },
        axisLine: { lineStyle: { width: 12, color: [[1, t.grid]] } },
        axisTick: { show: false },
        splitLine: { length: 6, lineStyle: { color: t.axis } },
        axisLabel: { color: t.text2, distance: 16, fontSize: 10, formatter: (x: number) => fmt(x, c, 'axis') },
        pointer: { width: 4, itemStyle: { color: t.text2 } },
        anchor: { show: true, size: 8, itemStyle: { color: t.text2 } },
        title: { show: true, offsetCenter: [0, '75%'], color: t.text2, fontSize: 11 },
        detail: { offsetCenter: [0, '42%'], color: t.text, fontSize: 20, fontWeight: 600, formatter: (x: number) => fmt(x, c) },
        data: [{ value: v, name: o.target ? `of ${fmt(o.target, c)}` : (c?.label ?? '') }],
      },
    ],
  }
}

/** Equal-width ranges over the values; counts per range. */
export function bins(values: number[], n: number) {
  const vs = values.filter(Number.isFinite)
  if (!vs.length) return []
  const lo = Math.min(...vs)
  const hi = Math.max(...vs)
  const k = Math.max(1, Math.min(60, Math.round(n)))
  const w = hi > lo ? (hi - lo) / k : 1
  const out = Array.from({ length: k }, (_, i) => ({ lo: lo + i * w, hi: lo + (i + 1) * w, n: 0 }))
  for (const v of vs) out[Math.min(k - 1, Math.floor((v - lo) / w))].n++
  return out
}

function histogram(r: Result, o: ChartOptions, t: Theme, title?: string): Option {
  const c = r.cols[0]
  const b = bins(r.rows.map((row) => num(row[0])).filter((v): v is number => v !== null), o.bins ?? 12)
  return {
    ...base(t, title),
    grid: grid(o, false, !!title),
    tooltip: { ...tooltipBox(t), trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (ps: { dataIndex: number }[]) => {
      const x = b[ps[0].dataIndex]
      return `${esc(fmt(x.lo, c))} to ${esc(fmt(x.hi, c))}<br><b>${x.n}</b> transaction${x.n === 1 ? '' : 's'}`
    } },
    xAxis: { type: 'category', data: b.map((x) => fmt(x.lo, c, 'axis')), name: c?.label, nameLocation: 'middle', nameGap: 26, ...axisStyle(t) },
    yAxis: { type: 'value', ...axisStyle(t), minInterval: 1 },
    series: [{ type: 'bar', barCategoryGap: '4%', data: b.map((x) => x.n), itemStyle: { color: t.palette[0] } }],
  }
}

/** The ECharts option for a chart type, or null for types drawn by React (KPI, progress, tables). */
export function option(type: ChartType, r: Result, o: ChartOptions, t: Theme, title?: string): Option | null {
  switch (type) {
    case 'bar':
    case 'stacked':
    case 'hbar':
    case 'line':
    case 'area':
      return cartesian(type, r, o, t, title)
    case 'pie':
    case 'donut':
      return pie(r, o, t, type === 'donut', title)
    case 'scatter':
      return scatter(r, o, t, title)
    case 'waterfall':
      return waterfall(r, o, t, title)
    case 'treemap':
      return treemap(r, o, t, title)
    case 'heatmap':
      return heatmap(r, o, t, title)
    case 'calendar':
      return calendar(r, o, t, title)
    case 'sankey':
      return sankey(r, o, t, title)
    case 'gauge':
      return gauge(r, o, t, title)
    case 'histogram':
      return histogram(r, o, t, title)
    default:
      return null
  }
}

/** Charts that suit these fields, best first. */
export function recommend(r: { dims: number; date: boolean; measures: number }): TypeInfo[] {
  return [...TYPES].sort((a, b) => b.score(r) - a.score(r))
}
