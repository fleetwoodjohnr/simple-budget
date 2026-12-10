// Runs a chart's question against a source: filter, group by dimensions (dates at a grain), total the
// measures and calculated fields, optionally beside a comparison period. Pure and synchronous: sources
// are a few hundred thousand rows at most, and results are memoized by the caller.

import { daysBetween } from './budget'
import { type Node, type Value, CalcError, evaluate, parse } from './calc'
import { addDays, addMonths, monthStart } from './finance'
import { type Agg, type Ctx, type FieldDef, type FieldType, type Source, source } from './sources'

export type Grain = 'day' | 'week' | 'month' | 'quarter' | 'year'
export interface Dim {
  field: string
  grain?: Grain
}
/** A source field (with an aggregation) or a calculated field (`calc:<id>`). */
export interface Measure {
  field: string
  agg?: Agg
}
export interface Filter {
  field: string
  op: 'in' | 'not_in' | 'contains' | 'gte' | 'lte'
  values?: Value[]
  value?: Value
}
export type Preset = 'all' | 'this_month' | 'last_month' | 'last_3' | 'last_6' | 'last_12' | 'this_year' | 'last_year' | 'next_30' | 'custom'
export interface Range {
  preset: Preset
  from?: string
  to?: string
}
export type Compare = 'none' | 'prev_period' | 'prev_month' | 'prev_quarter' | 'prev_year' | 'average' | 'custom'
export interface Query {
  source: string
  dims: Dim[]
  measures: Measure[]
  filters: Filter[]
  range: Range
  compare?: Compare
  /** Custom comparison: the period starting on this date. */
  compareFrom?: string
  sort?: { col: number; desc: boolean }
  limit?: number
  /** One row per record with the first measure's raw value (histograms). */
  raw?: boolean
}
export interface CalcDef {
  id: string
  name: string
  source: string
  expr: string
  /** money: the expression works in dollars; percent: it gives a percentage (30 means 30%). */
  format: 'money' | 'number' | 'percent'
}
export interface Col {
  id: string
  label: string
  type: FieldType
  kind: 'dim' | 'measure'
  grain?: Grain
  /** A comparison column: which measure it compares. */
  of?: number
}
export interface Result {
  cols: Col[]
  rows: Value[][]
  truncated: boolean
  range: { from: string; to: string } | null
  compareRange: { from: string; to: string } | null
  errors: string[]
}

export const PRESETS: { id: Preset; label: string }[] = [
  { id: 'this_month', label: 'This month' },
  { id: 'last_month', label: 'Last month' },
  { id: 'last_3', label: 'Last 3 months' },
  { id: 'last_6', label: 'Last 6 months' },
  { id: 'last_12', label: 'Last 12 months' },
  { id: 'this_year', label: 'This year' },
  { id: 'last_year', label: 'Last year' },
  { id: 'next_30', label: 'Next 30 days' },
  { id: 'all', label: 'All time' },
  { id: 'custom', label: 'Custom dates' },
]
export const COMPARES: { id: Compare; label: string }[] = [
  { id: 'none', label: 'No comparison' },
  { id: 'prev_period', label: 'Previous period' },
  { id: 'prev_month', label: 'Previous month' },
  { id: 'prev_quarter', label: 'Previous quarter' },
  { id: 'prev_year', label: 'Previous year' },
  { id: 'average', label: 'Average of the 6 periods before' },
  { id: 'custom', label: 'A period starting on…' },
]

/** A preset as dates. Periods in progress end today, so they compare with the same days earlier. */
export function resolveRange(r: Range, today: string): { from: string; to: string } | null {
  const m = monthStart(today)
  switch (r.preset) {
    case 'all':
      return null
    case 'this_month':
      return { from: m, to: today }
    case 'last_month':
      return { from: addMonths(m, -1), to: addDays(m, -1) }
    case 'last_3':
    case 'last_6':
    case 'last_12':
      return { from: addMonths(m, 1 - Number(r.preset.slice(5))), to: today }
    case 'this_year':
      return { from: `${today.slice(0, 4)}-01-01`, to: today }
    case 'last_year': {
      const y = Number(today.slice(0, 4)) - 1
      return { from: `${y}-01-01`, to: `${y}-12-31` }
    }
    case 'next_30':
      return { from: today, to: addDays(today, 30) }
    case 'custom':
      return r.from && r.to && r.from <= r.to ? { from: r.from, to: r.to } : null
  }
}

type Offset = { months: number } | { days: number }
const shift = (d: string, o: Offset, k: number) => ('months' in o ? addMonths(d, -o.months * k) : addDays(d, -o.days * k))

/** How far back a comparison looks; null when there's nothing to compare. */
export function compareOffset(q: Query, r: { from: string; to: string } | null): Offset | null {
  const c = q.compare ?? 'none'
  if (c === 'none' || !r) return null
  if (c === 'prev_month') return { months: 1 }
  if (c === 'prev_quarter') return { months: 3 }
  if (c === 'prev_year') return { months: 12 }
  if (c === 'custom') return q.compareFrom ? { days: daysBetween(q.compareFrom, r.from) } : null
  // The previous period of the same length: whole months step by months (Dec 1–10 → Nov 1–10).
  if (r.from === monthStart(r.from)) {
    const span = (Number(r.to.slice(0, 4)) - Number(r.from.slice(0, 4))) * 12 + Number(r.to.slice(5, 7)) - Number(r.from.slice(5, 7)) + 1
    return { months: span }
  }
  return { days: daysBetween(r.from, r.to) + 1 }
}

export function truncate(d: string, g: Grain | undefined): string {
  switch (g) {
    case 'year':
      return `${d.slice(0, 4)}-01-01`
    case 'quarter':
      return `${d.slice(0, 4)}-${String(Math.floor((Number(d.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, '0')}-01`
    case 'month':
      return `${d.slice(0, 7)}-01`
    case 'week': {
      const dow = new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))).getUTCDay()
      return addDays(d.slice(0, 10), -((dow + 6) % 7))
    }
    default:
      return d.slice(0, 10)
  }
}

const cache = new WeakMap<Ctx, Map<string, Value[][]>>()
function table(s: Source, c: Ctx): Value[][] {
  let m = cache.get(c)
  if (!m) cache.set(c, (m = new Map()))
  let rows = m.get(s.id)
  if (!rows) m.set(s.id, (rows = s.rows(c)))
  return rows
}

/** A group's key as a string. */
const keyOf = (key: Value[]) => JSON.stringify(key)

function aggregate(agg: Agg, vals: Value[], dates?: Value[]): Value {
  if (agg === 'count') return vals.filter((v) => v !== null).length
  if (agg === 'countd') return new Set(vals.filter((v) => v !== null)).size
  if (agg === 'last' && dates) {
    let max: string | null = null
    for (const d of dates) if (typeof d === 'string' && (max === null || d > max)) max = d
    let sum: number | null = null
    vals.forEach((v, i) => {
      if (dates[i] === max && typeof v === 'number') sum = (sum ?? 0) + v
    })
    return sum
  }
  const nums = vals.filter((v): v is number => typeof v === 'number')
  if (agg === 'sum' || agg === 'last') return vals.length ? nums.reduce((a, b) => a + b, 0) : null
  if (!nums.length) {
    // MIN/MAX of dates.
    const strs = vals.filter((v): v is string => typeof v === 'string').sort()
    return agg === 'min' ? (strs[0] ?? null) : agg === 'max' ? (strs[strs.length - 1] ?? null) : null
  }
  if (agg === 'avg') return nums.reduce((a, b) => a + b, 0) / nums.length
  if (agg === 'min') return Math.min(...nums)
  if (agg === 'max') return Math.max(...nums)
  const s = [...nums].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

const AGG_OF: Record<string, Agg> = { SUM: 'sum', AVG: 'avg', MIN: 'min', MAX: 'max', MEDIAN: 'median', COUNTD: 'countd', COUNT: 'count' }
export const AGG_LABEL: Record<Agg, string> = { sum: 'Total', avg: 'Average', min: 'Smallest', max: 'Largest', count: 'Count', countd: 'Distinct count', median: 'Median', last: 'Latest' }

const parsed = new Map<string, Node | CalcError>()
function compiled(expr: string): Node {
  let n = parsed.get(expr)
  if (!n) {
    try {
      n = parse(expr)
    } catch (e) {
      n = e instanceof CalcError ? e : new CalcError(String(e))
    }
    if (parsed.size > 500) parsed.clear()
    parsed.set(expr, n)
  }
  if (n instanceof CalcError) throw n
  return n
}

/** Label of a measure as the user sees it. */
export function measureLabel(m: Measure, s: Source, calcs: CalcDef[]): string {
  if (m.field.startsWith('calc:')) return calcs.find((c) => `calc:${c.id}` === m.field)?.name ?? 'Missing field'
  const f = s.fields.find((x) => x.id === m.field)
  if (!f) return 'Missing field'
  const agg = m.agg ?? f.agg ?? 'sum'
  return agg === (f.agg ?? 'sum') ? f.label : `${f.label} (${AGG_LABEL[agg].toLowerCase()})`
}

export function run(q: Query, c: Ctx, calcs: CalcDef[] = []): Result {
  const src = source(q.source)
  const rows = table(src, c)
  const at = new Map(src.fields.map((f, i) => [f.id, i]))
  const di = src.date ? at.get(src.date)! : -1
  const errors: string[] = []
  const range = src.date ? resolveRange(q.range, c.today) : null
  const dims = q.dims.filter((d) => at.has(d.field))
  const mine = calcs.filter((x) => x.source === src.id)
  const measures = q.measures.filter((m) => (m.field.startsWith('calc:') ? mine.some((x) => `calc:${x.id}` === m.field) : at.has(m.field)))
  if (dims.length < q.dims.length || measures.length < q.measures.length) errors.push('Some fields of this chart no longer exist and were left out.')

  const filters = q.filters
    .filter((f) => at.has(f.field))
    .map((f) => {
      const i = at.get(f.field)!
      const set = new Set((f.values ?? []).map((v) => String(v)))
      const needle = String(f.value ?? '').toLowerCase()
      return (r: Value[]) => {
        const v = r[i]
        switch (f.op) {
          case 'in':
            return set.has(String(v))
          case 'not_in':
            return !set.has(String(v))
          case 'contains':
            return String(v ?? '').toLowerCase().includes(needle)
          case 'gte':
            return v !== null && f.value !== undefined && f.value !== null && v >= f.value
          case 'lte':
            return v !== null && f.value !== undefined && f.value !== null && v <= f.value
        }
      }
    })
  const pick = (r: { from: string; to: string } | null) =>
    rows.filter((row) => (!r || (typeof row[di] === 'string' && (row[di] as string) >= r.from && (row[di] as string) <= r.to)) && filters.every((f) => f(row)))

  const cols: Col[] = [
    ...dims.map((d): Col => {
      const f = src.fields[at.get(d.field)!]
      return { id: d.field, label: f.label, type: f.type, kind: 'dim', grain: f.type === 'date' ? (d.grain ?? 'month') : undefined }
    }),
    ...measures.map((m): Col => {
      if (m.field.startsWith('calc:')) {
        const def = mine.find((x) => `calc:${x.id}` === m.field)!
        return { id: m.field, label: def.name, type: def.format, kind: 'measure' }
      }
      const f = src.fields[at.get(m.field)!]
      const agg = m.agg ?? f.agg ?? 'sum'
      return { id: m.field, label: measureLabel(m, src, calcs), type: agg === 'count' || agg === 'countd' ? 'number' : f.type, kind: 'measure' }
    }),
  ]

  if (q.raw) {
    const m = measures.find((x) => !x.field.startsWith('calc:'))
    const i = m ? at.get(m.field)! : -1
    const vals = i < 0 ? [] : pick(range).map((r) => [r[i]])
    return { cols: cols.filter((x) => x.id === m?.field).slice(0, 1), rows: vals, truncated: false, range, compareRange: null, errors }
  }

  const dimIdx = dims.map((d) => at.get(d.field)!)
  const grains = cols.slice(0, dims.length).map((x) => x.grain)
  /** Groups the rows (dates moved forward by `o` × k, to line up with the current period). */
  const group = (list: Value[][], o: Offset | null, k: number) => {
    const g = new Map<string, { key: Value[]; rows: Value[][] }>()
    // Dates repeat across rows: shift and truncate each distinct one once.
    const dates = grains.map(() => new Map<string, string>())
    for (const r of list) {
      const key = dimIdx.map((i, j) => {
        const v = r[i]
        if (!grains[j] || typeof v !== 'string') return v
        let d = dates[j].get(v)
        if (d === undefined) dates[j].set(v, (d = truncate(o ? shift(v, o, -k) : v, grains[j])))
        return d
      })
      const s = keyOf(key)
      let e = g.get(s)
      if (!e) g.set(s, (e = { key, rows: [] }))
      e.rows.push(r)
    }
    return g
  }

  const calcErrors = new Set<string>()
  const values = (grp: Value[][]): Value[] => {
    const memo = new Map<string, Value>()
    const fieldOf = (name: string) => {
      const n = name.toLowerCase()
      return src.fields.find((f) => f.label.toLowerCase() === n || f.id === n)
    }
    const agg = (f: FieldDef, a: Agg) => {
      const i = at.get(f.id)!
      const v = aggregate(a, grp.map((r) => r[i]), a === 'last' && di >= 0 ? grp.map((r) => r[di]) : undefined)
      return f.type === 'money' && typeof v === 'number' && a !== 'count' && a !== 'countd' ? v / 100 : v
    }
    const calc = (def: CalcDef, depth: number): Value => {
      if (memo.has(def.id)) return memo.get(def.id)!
      if (depth > 8) throw new CalcError(`${def.name}: calculated fields nest too deeply.`)
      const v = evaluate(compiled(def.expr), {
        field: (name) => {
          const f = fieldOf(name)
          if (f) return agg(f, f.agg ?? 'sum')
          const other = mine.find((x) => x.name.toLowerCase() === name.toLowerCase())
          if (!other) throw new CalcError(`${def.name}: there’s no field called [${name}].`)
          const ov = calc(other, depth + 1)
          return typeof ov === 'number' && other.format === 'money' ? ov / 100 : typeof ov === 'number' && other.format === 'percent' ? ov * 100 : ov
        },
        agg: (fn, name) => {
          if (name === null) return grp.length
          const f = fieldOf(name)
          if (!f) throw new CalcError(`${def.name}: there’s no field called [${name}].`)
          return agg(f, AGG_OF[fn])
        },
        months: () => (di < 0 ? 0 : new Set(grp.map((r) => String(r[di]).slice(0, 7))).size),
        days: () => (di < 0 ? 0 : new Set(grp.map((r) => r[di])).size),
        today: c.today,
      })
      const out = typeof v === 'number' ? (def.format === 'money' ? Math.round(v * 100) : def.format === 'percent' ? v / 100 : v) : v
      memo.set(def.id, out)
      return out
    }
    return measures.map((m) => {
      if (m.field.startsWith('calc:')) {
        const def = mine.find((x) => `calc:${x.id}` === m.field)!
        try {
          return calc(def, 0)
        } catch (e) {
          calcErrors.add((e as Error).message)
          return null
        }
      }
      const f = src.fields[at.get(m.field)!]
      const a = m.agg ?? f.agg ?? 'sum'
      return aggregate(a, grp.map((r) => r[at.get(m.field)!]), a === 'last' && di >= 0 ? grp.map((r) => r[di]) : undefined)
    })
  }

  const current = group(pick(range), null, 0)
  let out = [...current.values()].map((g) => [...g.key, ...values(g.rows)])

  // Comparison: the same question over an earlier period, lined up by dimension values.
  const o = compareOffset(q, range)
  let compareRange: Result['compareRange'] = null
  if (o && range && measures.length) {
    const ks = q.compare === 'average' ? [1, 2, 3, 4, 5, 6] : [1]
    compareRange = { from: shift(range.from, o, ks[ks.length - 1]), to: shift(range.to, o, 1) }
    const sums = new Map<string, { key: Value[]; v: (number | null)[]; n: number }>()
    for (const k of ks) {
      for (const [s, g] of group(pick({ from: shift(range.from, o, k), to: shift(range.to, o, k) }), o, k)) {
        const v = values(g.rows)
        let e = sums.get(s)
        if (!e) sums.set(s, (e = { key: g.key, v: v.map(() => null), n: 0 }))
        v.forEach((x, j) => {
          if (typeof x === 'number') e!.v[j] = (e!.v[j] ?? 0) + x
        })
      }
    }
    const label = COMPARES.find((x) => x.id === q.compare)!.label.replace(/ starting on…$/, '')
    measures.forEach((_, j) => cols.push({ ...cols[dims.length + j], label: `${cols[dims.length + j].label} (${q.compare === 'average' ? 'average' : label.toLowerCase()})`, of: dims.length + j }))
    const rowKey = (r: Value[]) => keyOf(r.slice(0, dims.length))
    const seen = new Set(out.map(rowKey))
    // Groups only in the comparison period still appear, with nothing in the current one.
    for (const [s, e] of sums) if (!seen.has(s)) out.push([...e.key, ...measures.map(() => null)])
    out = out.map((r) => {
      const e = sums.get(rowKey(r))
      return [...r, ...measures.map((_, j) => (e && e.v[j] !== null ? (ks.length > 1 ? (e.v[j] as number) / ks.length : e.v[j]) : null))]
    })
  }
  if (calcErrors.size) errors.push(...calcErrors)

  // Dates in order; otherwise the first measure, largest first.
  const sort = q.sort && q.sort.col < cols.length ? q.sort : cols[0]?.type === 'date' ? { col: 0, desc: false } : { col: dims.length < cols.length ? dims.length : 0, desc: dims.length < cols.length }
  const cmp = (a: Value, b: Value) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1)
  out.sort((a, b) => (sort.desc ? -1 : 1) * cmp(a[sort.col], b[sort.col]) || cmp(a[0], b[0]))
  const limit = Math.max(1, Math.min(q.limit ?? 1000, 5000))
  return { cols, rows: out.slice(0, limit), truncated: out.length > limit, range, compareRange, errors }
}

