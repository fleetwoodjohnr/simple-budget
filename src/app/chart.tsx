// Draws a chart spec: runs its query against the open profile's data and renders it with ECharts, or
// as a KPI, progress bars, a table or a pivot table.

import { Component, type ReactNode, memo, useEffect, useMemo, useRef, useState } from 'react'
import { BarChart, GaugeChart, HeatmapChart, LineChart, PieChart, SankeyChart, ScatterChart, TreemapChart } from 'echarts/charts'
import { AriaComponent, CalendarComponent, GridComponent, LegendComponent, TitleComponent, TooltipComponent, VisualMapComponent } from 'echarts/components'
import * as echarts from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import { api } from '../lib/ipc'
import * as B from '../lib/budget'
import { parseGoal } from '../lib/goals'
import { type Option, type Theme, fmt, option, theme, typeInfo } from '../lib/charts'
import { BUILTIN_CALCS, type ChartSpec, type Dashboard, withDashboard } from '../lib/dashboard'
import { today as todayFn } from '../lib/finance'
import { type CalcDef, type Result, run } from '../lib/query'
import { type Ctx, scopeToAccounts } from '../lib/sources'
import { cx } from '../ui'
import { useApp } from './store'

echarts.use([BarChart, LineChart, PieChart, ScatterChart, TreemapChart, HeatmapChart, SankeyChart, GaugeChart, GridComponent, TooltipComponent, LegendComponent, TitleComponent, VisualMapComponent, CalendarComponent, AriaComponent, CanvasRenderer])

export interface ChartData {
  ctx: Ctx
  calcs: CalcDef[]
  version: number
}

/** Everything charts read: the store's data plus budgets and calculated fields (stored as documents). */
export function useChartData(): ChartData | null {
  const data = useApp((s) => s.data)
  const [docs, setDocs] = useState<{ budgets: Ctx['budgets']; goals: Ctx['goals']; calcs: CalcDef[]; version: number } | null>(null)
  const version = data?.version ?? 0
  useEffect(() => {
    if (!data) return
    let live = true
    void Promise.all([api.getDocs<unknown>('budget'), api.getDocs<unknown>('calc_field'), api.getDocs<unknown>('goal')])
      .then(([budgets, calcs, goals]) => {
        if (!live) return
        setDocs({
          budgets: budgets.flatMap((d) => {
            const b = B.parseBudget(d.body)
            return b ? [{ name: d.name, b }] : []
          }),
          goals: goals.flatMap((d) => {
            const goal = parseGoal(d.body)
            return goal ? [{ id: d.id, name: d.name, goal }] : []
          }),
          calcs: calcs.flatMap((d) => {
            const c = d.body as Partial<CalcDef>
            return typeof c?.expr === 'string' && typeof c.source === 'string' && ['money', 'number', 'percent'].includes(c.format as string) ? [{ id: d.id, name: d.name, source: c.source, expr: c.expr, format: c.format! }] : []
          }),
          version,
        })
      })
      .catch(() => live && setDocs({ budgets: [], goals: [], calcs: [], version }))
    return () => {
      live = false
    }
  }, [version])
  return useMemo(() => {
    if (!data || !docs) return null
    const ctx: Ctx = { ...data, budgets: docs.budgets, goals: docs.goals, today: todayFn() }
    return { ctx, calcs: [...BUILTIN_CALCS, ...docs.calcs], version: docs.version * 1000 + version }
  }, [docs, version])
}

export function EChart({ opt }: { opt: Option }) {
  const el = useRef<HTMLDivElement>(null)
  const inst = useRef<echarts.ECharts | null>(null)
  useEffect(() => {
    const c = echarts.init(el.current!, undefined, { renderer: 'canvas' })
    inst.current = c
    const ro = new ResizeObserver(() => c.resize())
    ro.observe(el.current!)
    return () => {
      ro.disconnect()
      c.dispose()
    }
  }, [])
  useEffect(() => {
    inst.current?.setOption(opt, true)
  }, [opt])
  return <div ref={el} className="size-full min-h-0" />
}

function Kpi({ r }: { r: Result }) {
  const m = r.cols.findIndex((c) => c.kind === 'measure' && c.of === undefined)
  const cmp = r.cols.findIndex((c) => c.of === m)
  const v = r.rows[0]?.[m] ?? null
  const before = cmp >= 0 ? (r.rows[0]?.[cmp] ?? null) : null
  const pct = r.cols[m]?.type === 'percent'
  // Percentages change by points; other values by percent of where they were.
  const change = typeof v === 'number' && typeof before === 'number' ? (pct ? v - before : before !== 0 ? (v - before) / Math.abs(before) : null) : null
  const others = r.cols.map((c, i) => ({ c, i })).filter((x) => x.c.kind === 'measure' && x.i !== m && x.i !== cmp && x.c.of === undefined)
  return (
    <div className="flex h-full flex-col justify-center">
      <p className="truncate text-[24px] font-semibold tabular tracking-[-0.01em]">{v === null ? '—' : fmt(v, r.cols[m])}</p>
      {cmp >= 0 && (
        <p className="mt-0.5 truncate text-[12px] text-text-3">
          {change !== null && <span className="mr-1 font-medium text-text-2">{`${change > 0 ? '▲' : change < 0 ? '▼' : ''} ${pct ? `${Math.abs(change * 100).toFixed(1)} pts` : `${Math.abs(change * 100).toFixed(0)}%`}`}</span>}
          {fmt(before, r.cols[m])} {r.cols[cmp].label.replace(/^.*\((.*)\)$/, '$1')}
        </p>
      )}
      {others.map((x) => (
        <p key={x.i} className="truncate text-[12px] text-text-2">
          {x.c.label}: <span className="tabular">{fmt(r.rows[0]?.[x.i] ?? null, x.c)}</span>
        </p>
      ))}
    </div>
  )
}

function Progress({ r, target }: { r: Result; target?: number }) {
  const d = r.cols.findIndex((c) => c.kind === 'dim')
  const ms = r.cols.map((c, i) => ({ c, i })).filter((x) => x.c.kind === 'measure' && x.c.of === undefined)
  const [v, goal] = ms
  if (!v) return null
  return (
    <div className="flex h-full flex-col gap-2.5 overflow-y-auto pr-1">
      {r.rows.map((row, k) => {
        const n = typeof row[v.i] === 'number' ? (row[v.i] as number) : 0
        const g = goal ? (typeof row[goal.i] === 'number' ? (row[goal.i] as number) : 0) : (target ?? 0)
        const used = g > 0 ? n / g : n > 0 ? 1.01 : 0
        return (
          <div key={k}>
            <div className="mb-1 flex justify-between gap-3 text-[12.5px]">
              <span className="truncate">{d >= 0 ? fmt(row[d], r.cols[d]) : v.c.label}</span>
              <span className="shrink-0 tabular text-text-2">
                {fmt(n, v.c)} <span className="text-text-3">of {fmt(g, goal?.c ?? v.c)}</span>
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-hover" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(999, Math.round(used * 100))} aria-label={d >= 0 ? fmt(row[d], r.cols[d]) : v.c.label}>
              <div className={cx('h-full rounded-full', used > 1 ? 'bg-danger' : used > 0.9 ? 'bg-warn' : 'bg-accent')} style={{ width: `${Math.min(1, used) * 100}%` }} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

function Table({ r }: { r: Result }) {
  const rows = r.rows.slice(0, 500)
  return (
    <div className="h-full overflow-auto">
      <table className="w-full text-[12.5px]">
        <thead className="sticky top-0 bg-panel">
          <tr>
            {r.cols.map((c, i) => (
              <th key={i} className={cx('border-b border-border px-2 py-1.5 font-medium text-text-2', c.kind === 'measure' ? 'text-right' : 'text-left')}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, k) => (
            <tr key={k} className="border-b border-border last:border-0">
              {row.map((v, i) => (
                <td key={i} className={cx('px-2 py-1', r.cols[i].kind === 'measure' ? 'text-right tabular' : 'max-w-[240px] truncate')}>
                  {v === null && r.cols[i].kind === 'measure' ? '—' : fmt(v, r.cols[i])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {r.rows.length > rows.length && <p className="px-2 py-1.5 text-[11.5px] text-text-3">First 500 of {r.rows.length} rows. Export for all of them.</p>}
    </div>
  )
}

function Pivot({ r }: { r: Result }) {
  const dims = r.cols.map((c, i) => ({ c, i })).filter((x) => x.c.kind === 'dim')
  const m = r.cols.findIndex((c) => c.kind === 'measure')
  const [rd, cd] = dims
  if (!rd || !cd || m < 0) return <Table r={r} />
  const key = (v: unknown) => String(v)
  // Rows and columns with nothing in them (e.g. income categories in a spending pivot) are left out.
  const some = (k: number, v: unknown) => r.rows.some((row) => key(row[k]) === key(v) && typeof row[m] === 'number' && row[m] !== 0)
  const rowKeys = [...new Map(r.rows.map((row) => [key(row[rd.i]), row[rd.i]])).values()].filter((v) => some(rd.i, v))
  const colKeys = [...new Map(r.rows.map((row) => [key(row[cd.i]), row[cd.i]])).values()].filter((v) => some(cd.i, v)).sort((a, b) => (String(a) < String(b) ? -1 : 1))
  const cell = new Map(r.rows.map((row) => [`${key(row[rd.i])}\u0001${key(row[cd.i])}`, row[m]]))
  const total = (vals: unknown[]) => vals.reduce<number>((s, v) => s + (typeof v === 'number' ? v : 0), 0)
  return (
    <div className="h-full overflow-auto">
      <table className="text-[12px]">
        <thead className="sticky top-0 bg-panel">
          <tr>
            <th className="sticky left-0 border-b border-border bg-panel px-2 py-1.5 text-left font-medium text-text-2">{rd.c.label}</th>
            {colKeys.map((c, i) => (
              <th key={i} className="whitespace-nowrap border-b border-border px-2 py-1.5 text-right font-medium text-text-2">
                {fmt(c as never, cd.c)}
              </th>
            ))}
            <th className="border-b border-border px-2 py-1.5 text-right font-semibold">Total</th>
          </tr>
        </thead>
        <tbody>
          {rowKeys.map((rk, k) => {
            const vals = colKeys.map((ck) => cell.get(`${key(rk)}\u0001${key(ck)}`) ?? null)
            return (
              <tr key={k} className="border-b border-border">
                <td className="sticky left-0 max-w-[200px] truncate bg-panel px-2 py-1">{fmt(rk as never, rd.c)}</td>
                {vals.map((v, i) => (
                  <td key={i} className="px-2 py-1 text-right tabular">
                    {v === null ? '' : fmt(v, r.cols[m])}
                  </td>
                ))}
                <td className="px-2 py-1 text-right font-medium tabular">{fmt(total(vals), r.cols[m])}</td>
              </tr>
            )
          })}
          <tr>
            <td className="sticky left-0 bg-panel px-2 py-1 font-semibold">Total</td>
            {colKeys.map((ck, i) => (
              <td key={i} className="px-2 py-1 text-right font-medium tabular">
                {fmt(total(r.rows.filter((row) => key(row[cd.i]) === key(ck)).map((row) => row[m])), r.cols[m])}
              </td>
            ))}
            <td className="px-2 py-1 text-right font-semibold tabular">{fmt(total(r.rows.map((row) => row[m])), r.cols[m])}</td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}

/** Keeps one chart that fails to draw from taking the page down with it. */
class Contain extends Component<{ children: ReactNode; reset: string }, { failed: string | null }> {
  state = { failed: null as string | null }
  static getDerivedStateFromError() {
    return { failed: 'x' }
  }
  componentDidUpdate(prev: { reset: string }) {
    if (prev.reset !== this.props.reset && this.state.failed) this.setState({ failed: null })
  }
  render() {
    return this.state.failed ? <p className="flex h-full items-center justify-center text-[12.5px] text-text-3">This chart couldn’t be drawn. Try another chart type.</p> : this.props.children
  }
}

/** Runs and draws a chart. */
export const ChartView = memo(function ChartView({ spec, data, dash, title = true }: { spec: ChartSpec; data: ChartData; dash?: Pick<Dashboard, 'range' | 'compare' | 'accounts' | 'categories'>; title?: boolean }) {
  const dark = useApp((s) => s.dark)
  const query = dash ? withDashboard(spec.query, dash) : spec.query
  const qkey = JSON.stringify(query)
  // The scoped data is memoized per filter, so its identity says when to run again.
  const ctx = scope(data, dash)
  const result = useMemo(() => {
    try {
      return run(query, ctx, data.calcs)
    } catch (e) {
      return { cols: [], rows: [], truncated: false, range: null, compareRange: null, errors: [(e as Error).message] } as Result
    }
  }, [qkey, ctx, data.calcs])
  const info = typeInfo(spec.type)
  const t: Theme | null = useMemo(() => (info.render === 'echarts' ? theme() : null), [dark, info.render])
  const opt = useMemo(() => (t ? option(spec.type, result, spec.options, t) : null), [result, t, spec.type, JSON.stringify(spec.options)])

  const empty = !result.rows.length
  return (
    <div className="flex size-full min-h-0 flex-col">
      {title && spec.title && <p className="mb-1 truncate text-[13px] font-semibold">{spec.title}</p>}
      {result.errors.length > 0 && <p className="mb-1 text-[11.5px] text-warn">{result.errors[0]}</p>}
      <div className="min-h-0 flex-1">
        <Contain reset={spec.type + qkey}>
        {empty ? (
          <p className="flex h-full items-center justify-center text-[12.5px] text-text-3">Nothing for this period.</p>
        ) : info.render === 'kpi' ? (
          <Kpi r={result} />
        ) : info.render === 'progress' ? (
          <Progress r={result} target={spec.options.target} />
        ) : info.render === 'table' ? (
          <Table r={result} />
        ) : info.render === 'pivot' ? (
          <Pivot r={result} />
        ) : opt ? (
          <EChart opt={opt} />
        ) : null}
        </Contain>
      </div>
    </div>
  )
})

/** The data a chart on this dashboard sees: only the filtered accounts, when there's an account filter. */
const scope = (data: ChartData, dash?: Pick<Dashboard, 'accounts'>) => (dash?.accounts.length ? scopeToAccounts(data.ctx, dash.accounts) : data.ctx)

/** Runs a chart's query (for exporting its data). */
export function runChart(spec: ChartSpec, data: ChartData, dash?: Pick<Dashboard, 'range' | 'compare' | 'accounts' | 'categories'>): Result {
  return run(dash ? withDashboard(spec.query, dash) : spec.query, scope(data, dash), data.calcs)
}
