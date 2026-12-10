// The chart builder: pick a source, drag (or click) fields onto shelves, choose a chart type (the
// best fits are marked), filters, dates, comparison and options, with a live preview. Also the
// calculated-field editor.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Plus, Sparkles, X } from 'lucide-react'
import { type ChartData, ChartView } from './chart'
import { mutate } from './store'
import { api } from '../lib/ipc'
import { check, FUNCTIONS } from '../lib/calc'
import { type ChartType, TYPES, recommend } from '../lib/charts'
import { BUILTIN_CALCS, type ChartSpec } from '../lib/dashboard'
import { parseMoney, toDecimal } from '../lib/money'
import { AGG_LABEL, COMPARES, type CalcDef, type Dim, type Filter, type Measure, PRESETS, type Query, run } from '../lib/query'
import { type Agg, type FieldDef, SOURCES, source } from '../lib/sources'
import { Btn, Field, IconBtn, Modal, cx, inputCls } from '../ui'

const GRAINS: Dim['grain'][] = ['day', 'week', 'month', 'quarter', 'year']
type Shelf = 'x' | 'color' | 'values'

/** Ready-made charts, offered when the data for them exists. */
function suggestions(data: ChartData): { label: string; spec: ChartSpec }[] {
  const q = (source: string, dims: Dim[], measures: Measure[], range: Query['range']['preset'], extra: Partial<Query> = {}): Query => ({ source, dims, measures, filters: [], range: { preset: range }, compare: 'none', ...extra })
  const month: Dim = { field: 'date', grain: 'month' }
  const out: { label: string; spec: ChartSpec; when?: boolean }[] = [
    { label: 'Net worth by month', spec: { type: 'line', title: 'Net worth', query: q('networth', [month], [{ field: 'net' }], 'last_12'), options: {} }, when: data.ctx.balances.date.length > 0 },
    { label: 'Spending by category', spec: { type: 'donut', title: 'Spending by category', query: q('transactions', [{ field: 'category' }], [{ field: 'spending' }], 'this_month'), options: {} } },
    { label: 'Monthly spending by category', spec: { type: 'stacked', title: 'Spending by category', query: q('transactions', [month, { field: 'category' }], [{ field: 'spending' }], 'last_6'), options: {} } },
    { label: 'Income and expenses', spec: { type: 'waterfall', title: 'Income and expenses', query: q('transactions', [{ field: 'category' }], [{ field: 'amount' }], 'last_month', { filters: [{ field: 'type', op: 'in', values: ['Income', 'Expense', 'Refund', 'Interest', 'Reimbursement'] }] }), options: {} } },
    { label: 'Where income goes', spec: { type: 'sankey', title: 'Where income goes', query: q('flows', [{ field: 'from' }, { field: 'to' }], [{ field: 'amount' }], 'last_3'), options: {} } },
    { label: 'Top merchants', spec: { type: 'hbar', title: 'Top merchants', query: q('transactions', [{ field: 'merchant' }], [{ field: 'spending' }], 'last_3', { limit: 10, filters: [{ field: 'merchant', op: 'not_in', values: ['(none)'] }] }), options: {} } },
    { label: 'Budget vs spending', spec: { type: 'progress', title: 'Budget vs spending', query: q('budgets', [{ field: 'line' }], [{ field: 'spent' }, { field: 'budgeted' }], 'all', { filters: [{ field: 'current', op: 'in', values: ['Yes'] }] }), options: {} }, when: data.ctx.budgets.length > 0 },
    { label: 'Spending this month vs last', spec: { type: 'kpi', title: 'Spending this month', query: q('transactions', [], [{ field: 'spending' }], 'this_month', { compare: 'prev_month' }), options: {} } },
    { label: 'Investment allocation', spec: { type: 'donut', title: 'Allocation', query: q('holdings', [{ field: 'security_type' }], [{ field: 'value' }], 'all'), options: {} }, when: data.ctx.holdings.length > 0 },
    { label: 'Transaction sizes', spec: { type: 'histogram', title: 'Transaction sizes', query: q('transactions', [], [{ field: 'spending' }], 'last_3', { raw: true, filters: [{ field: 'type', op: 'in', values: ['Expense'] }] }), options: { bins: 15 } } },
  ]
  return out.filter((s) => s.when !== false)
}

export function ChartBuilder({ initial, data, save, close }: { initial: ChartSpec; data: ChartData; save: (s: ChartSpec) => void; close: () => void }) {
  const [spec, setSpec] = useState<ChartSpec>(initial)
  const [calcFor, setCalcFor] = useState<CalcDef | 'new' | null>(null)
  const [ghost, setGhost] = useState<{ f: FieldDef | CalcDef; x: number; y: number; moved: boolean } | null>(null)
  const q = spec.query
  const src = source(q.source)
  const calcs = data.calcs.filter((c) => c.source === src.id)
  const setQ = (p: Partial<Query>) => setSpec({ ...spec, query: { ...q, ...p } })
  const fieldOf = (id: string) => src.fields.find((f) => f.id === id)
  const label = (id: string) => (id.startsWith('calc:') ? (calcs.find((c) => `calc:${c.id}` === id)?.name ?? 'Missing') : (fieldOf(id)?.label ?? 'Missing'))
  const isMeasure = (f: FieldDef | CalcDef) => 'expr' in f || f.agg !== undefined
  const fid = (f: FieldDef | CalcDef) => ('expr' in f ? `calc:${f.id}` : f.id)

  const drop = (f: FieldDef | CalcDef, shelf: Shelf | null) => {
    const id = fid(f)
    const target = shelf ?? (isMeasure(f) ? 'values' : !q.dims[0] ? 'x' : 'color')
    if (target === 'values') {
      if (!q.measures.some((m) => m.field === id)) setQ({ measures: [...q.measures, { field: id }].slice(0, 8) })
    } else {
      if ('expr' in f || f.agg) return
      const d: Dim = { field: id, ...(f.type === 'date' ? { grain: 'month' as const } : {}) }
      // Tables take up to four dimensions; charts two.
      const dims = q.dims.filter((x) => x.field !== id)
      if (target === 'x') dims[0] = d
      else if (spec.type === 'table' && dims.length) dims.push(d)
      else dims[1] = d
      setQ({ dims: dims.filter(Boolean).slice(0, spec.type === 'table' ? 4 : 2) })
    }
  }

  // Pointer drag from the field list onto a shelf; a click without moving adds to the usual shelf.
  const live = useRef(ghost)
  live.current = ghost
  useEffect(() => {
    if (!ghost) return
    const move = (e: PointerEvent) => setGhost((g) => (g ? { ...g, x: e.clientX, y: e.clientY, moved: g.moved || Math.hypot(e.clientX - g.x, e.clientY - g.y) > 4 } : g))
    const up = (e: PointerEvent) => {
      const g = live.current
      setGhost(null)
      if (!g) return
      const shelf = g.moved ? ((document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-shelf]') as HTMLElement | null)?.dataset.shelf as Shelf | undefined) : null
      if (!g.moved || shelf) drop(g.f, shelf ?? null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up, { once: true })
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [!!ghost])

  const shape = { dims: q.dims.length, date: q.dims.some((d) => fieldOf(d.field)?.type === 'date'), measures: q.measures.length }
  const best = new Set(recommend(shape).slice(0, 3).map((t) => t.id))
  const preview = useMemo(() => ({ ...spec, query: { ...q, raw: spec.type === 'histogram' || undefined } }), [spec])
  const cols = useMemo(() => {
    try {
      return run({ ...preview.query, limit: 1 }, data.ctx, data.calcs).cols
    } catch {
      return []
    }
  }, [JSON.stringify(preview.query), data.version])

  return (
    <Modal open onOpenChange={(o) => !o && close()} title={initial.title ? `Edit ${initial.title}` : 'Chart'} width={1180} footer={<><Btn onClick={close}>Cancel</Btn><Btn variant="primary" disabled={!q.measures.length} onClick={() => save(preview)}>Save chart</Btn></>}>
      <div className="grid h-[68vh] min-h-[520px] grid-cols-[220px_1fr_250px] gap-4">
        {/* fields */}
        <div className="flex min-h-0 flex-col gap-2">
          <Field label="Data">
            <select className={inputCls} value={q.source} onChange={(e) => setQ({ source: e.target.value, dims: [], measures: [], filters: [], sort: undefined })}>
              {SOURCES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </Field>
          <p className="text-[11.5px] leading-snug text-text-3">{src.about} Drag a field onto a shelf, or click it.</p>
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            {(['Dimensions', 'Measures'] as const).map((group) => (
              <div key={group} className="mb-2">
                <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-text-3">{group}</p>
                {[...src.fields.filter((f) => (group === 'Measures') === (f.agg !== undefined)), ...(group === 'Measures' ? calcs : [])].map((f) => (
                  <button
                    key={fid(f)}
                    type="button"
                    title={'expr' in f ? f.expr : f.about}
                    className={cx('mb-0.5 flex w-full touch-none select-none items-center gap-1.5 rounded-md px-2 py-1 text-left text-[12.5px] hover:bg-hover', isMeasure(f) ? 'text-accent-ink' : '')}
                    onPointerDown={(e) => {
                      e.preventDefault()
                      setGhost({ f, x: e.clientX, y: e.clientY, moved: false })
                    }}
                    onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), drop(f, null))}
                  >
                    <span className="min-w-0 flex-1 truncate">{'expr' in f ? f.name : f.label}</span>
                    {'expr' in f && <span className="text-[10px] text-text-3">calc</span>}
                  </button>
                ))}
              </div>
            ))}
          </div>
          <Btn size="sm" onClick={() => setCalcFor('new')}>
            <Plus className="size-3.5" /> Calculated field
          </Btn>
        </div>

        {/* shelves and preview */}
        <div className="flex min-h-0 min-w-0 flex-col gap-2.5">
          <ShelfBox shelf="x" label={shape.dims && spec.type === 'pivot' ? 'Rows' : 'Categories (x axis)'} empty="Drop a dimension">
            {q.dims[0] && <DimChip d={q.dims[0]} label={label(q.dims[0].field)} date={fieldOf(q.dims[0].field)?.type === 'date'} set={(d) => setQ({ dims: [d, ...q.dims.slice(1)] })} remove={() => setQ({ dims: q.dims.slice(1) })} />}
          </ShelfBox>
          <ShelfBox shelf="color" label={spec.type === 'pivot' ? 'Columns' : spec.type === 'table' ? 'More columns' : 'Split by (color, stack, to)'} empty="Optional: a second dimension">
            {q.dims.slice(1).map((dm, i) => (
              <DimChip key={dm.field} d={dm} label={label(dm.field)} date={fieldOf(dm.field)?.type === 'date'} set={(d) => setQ({ dims: q.dims.map((x, j) => (j === i + 1 ? d : x)) })} remove={() => setQ({ dims: q.dims.filter((_, j) => j !== i + 1) })} />
            ))}
          </ShelfBox>
          <ShelfBox shelf="values" label="Values" empty="Drop a measure">
            {q.measures.map((m, i) => (
              <span key={m.field} className="flex items-center gap-1 rounded-md bg-accent-soft py-0.5 pl-2 pr-0.5 text-[12.5px] text-accent-ink">
                {label(m.field)}
                {!m.field.startsWith('calc:') && (
                  <select aria-label={`Aggregation for ${label(m.field)}`} className="rounded bg-transparent text-[11.5px]" value={m.agg ?? fieldOf(m.field)?.agg ?? 'sum'} onChange={(e) => setQ({ measures: q.measures.map((x, j) => (j === i ? { ...x, agg: e.target.value as Agg } : x)) })}>
                    {(Object.keys(AGG_LABEL) as Agg[]).map((a) => (
                      <option key={a} value={a}>
                        {AGG_LABEL[a]}
                      </option>
                    ))}
                  </select>
                )}
                <IconBtn label={`Remove ${label(m.field)}`} size="sm" onClick={() => setQ({ measures: q.measures.filter((_, j) => j !== i) })}>
                  <X className="size-3" />
                </IconBtn>
              </span>
            ))}
          </ShelfBox>
          <Filters q={q} data={data} set={(filters) => setQ({ filters })} />
          <div className="min-h-0 flex-1 rounded-xl border border-border p-3">
            {q.measures.length ? <ChartView spec={preview} data={data} /> : <p className="flex h-full items-center justify-center text-[12.5px] text-text-3">Add a value to see the chart.</p>}
          </div>
        </div>

        {/* type and options */}
        <div className="flex min-h-0 flex-col gap-2.5 overflow-y-auto pr-1">
          <Field label="Title">
            <input className={inputCls} value={spec.title} onChange={(e) => setSpec({ ...spec, title: e.target.value })} placeholder="Untitled chart" />
          </Field>
          <div>
            <p className="mb-1 text-[12px] font-medium text-text-2">Chart type</p>
            <div className="grid grid-cols-2 gap-1">
              {TYPES.map((t) => (
                <button key={t.id} type="button" title={t.needs} aria-pressed={spec.type === t.id} className={cx('flex items-center justify-between rounded-md border px-2 py-1 text-left text-[12px]', spec.type === t.id ? 'border-accent bg-accent-soft text-accent-ink' : 'border-border hover:bg-hover')} onClick={() => setSpec({ ...spec, type: t.id as ChartType })}>
                  <span className="truncate">{t.label}</span>
                  {best.has(t.id) && <Sparkles className="size-3 shrink-0 text-accent-ink" aria-label="Suggested" />}
                </button>
              ))}
            </div>
            <p className="mt-1 text-[11px] text-text-3">
              <Sparkles className="inline size-3" /> suits the fields chosen. {TYPES.find((t) => t.id === spec.type)?.needs}.
            </p>
          </div>
          <Field label="Dates">
            <select className={inputCls} value={q.range.preset} onChange={(e) => setQ({ range: { preset: e.target.value as Query['range']['preset'], from: q.range.from, to: q.range.to } })} disabled={!src.date}>
              {PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </Field>
          {q.range.preset === 'custom' && (
            <div className="grid grid-cols-2 gap-1.5">
              <input type="date" aria-label="From" className={inputCls} value={q.range.from ?? ''} onChange={(e) => setQ({ range: { ...q.range, from: e.target.value } })} />
              <input type="date" aria-label="To" className={inputCls} value={q.range.to ?? ''} onChange={(e) => setQ({ range: { ...q.range, to: e.target.value } })} />
            </div>
          )}
          <Field label="Compare with">
            <select className={inputCls} value={q.compare ?? 'none'} onChange={(e) => setQ({ compare: e.target.value as Query['compare'] })} disabled={!src.date}>
              {COMPARES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </Field>
          {q.compare === 'custom' && <input type="date" aria-label="Compare with the period starting" className={inputCls} value={q.compareFrom ?? ''} onChange={(e) => setQ({ compareFrom: e.target.value })} />}
          <Field label="Sort by">
            <div className="flex gap-1.5">
              <select className={inputCls} value={q.sort?.col ?? ''} onChange={(e) => setQ({ sort: e.target.value === '' ? undefined : { col: Number(e.target.value), desc: q.sort?.desc ?? true } })}>
                <option value="">Automatic</option>
                {cols.map((c, i) => (
                  <option key={i} value={i}>
                    {c.label}
                  </option>
                ))}
              </select>
              <select aria-label="Direction" className={cx(inputCls, 'w-[96px]')} value={q.sort?.desc ? 'desc' : 'asc'} disabled={!q.sort} onChange={(e) => q.sort && setQ({ sort: { ...q.sort, desc: e.target.value === 'desc' } })}>
                <option value="desc">High–low</option>
                <option value="asc">Low–high</option>
              </select>
            </div>
          </Field>
          <Field label="Show at most">
            <input className={inputCls} inputMode="numeric" placeholder="All" value={q.limit ?? ''} onChange={(e) => setQ({ limit: Number(e.target.value) > 0 ? Math.min(5000, Math.floor(Number(e.target.value))) : undefined })} />
          </Field>
          <label className="flex items-center gap-2 text-[12.5px]">
            <input type="checkbox" className="accent-[var(--accent)]" checked={!!spec.options.labels} onChange={(e) => setSpec({ ...spec, options: { ...spec.options, labels: e.target.checked } })} />
            Value labels
          </label>
          {(spec.type === 'line' || spec.type === 'area') && (
            <label className="flex items-center gap-2 text-[12.5px]">
              <input type="checkbox" className="accent-[var(--accent)]" checked={!!spec.options.smooth} onChange={(e) => setSpec({ ...spec, options: { ...spec.options, smooth: e.target.checked } })} />
              Smooth lines
            </label>
          )}
          <Field label="Legend">
            <select className={inputCls} value={spec.options.legend ?? 'auto'} onChange={(e) => setSpec({ ...spec, options: { ...spec.options, legend: e.target.value as never } })}>
              {['auto', 'top', 'bottom', 'right', 'none'].map((l) => (
                <option key={l} value={l}>
                  {l === 'auto' ? 'Automatic' : l === 'none' ? 'Hidden' : l[0].toUpperCase() + l.slice(1)}
                </option>
              ))}
            </select>
          </Field>
          {(spec.type === 'gauge' || spec.type === 'progress') && (
            <Field label="Target" hint={spec.type === 'progress' ? 'Used when there’s no second value.' : undefined}>
              <input className={inputCls} inputMode="decimal" placeholder="0.00" defaultValue={spec.options.target ? toDecimal(spec.options.target) : ''} onChange={(e) => setSpec({ ...spec, options: { ...spec.options, target: Math.abs(parseMoney(e.target.value) ?? 0) || undefined } })} />
            </Field>
          )}
          {spec.type === 'histogram' && (
            <Field label="Ranges">
              <input className={inputCls} inputMode="numeric" value={spec.options.bins ?? 12} onChange={(e) => setSpec({ ...spec, options: { ...spec.options, bins: Math.max(2, Math.min(60, Number(e.target.value) || 12)) } })} />
            </Field>
          )}
          <div className="mt-1 border-t border-border pt-2">
            <p className="mb-1 text-[12px] font-medium text-text-2">Suggested charts</p>
            {suggestions(data).map((s) => (
              <button key={s.label} type="button" className="block w-full truncate rounded px-1.5 py-0.5 text-left text-[12px] text-accent-ink hover:bg-hover" onClick={() => setSpec(s.spec)}>
                {s.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      {ghost?.moved && (
        <div className="pointer-events-none fixed z-[200] rounded-md bg-accent px-2 py-1 text-[12px] text-accent-fg shadow-lg" style={{ left: ghost.x + 8, top: ghost.y + 8 }}>
          {'expr' in ghost.f ? ghost.f.name : ghost.f.label}
        </div>
      )}
      {calcFor && <CalcDialog def={calcFor === 'new' ? null : calcFor} sourceId={src.id} close={() => setCalcFor(null)} />}
    </Modal>
  )
}

function ShelfBox({ shelf, label, empty, children }: { shelf: Shelf; label: string; empty: string; children: React.ReactNode }) {
  const has = Array.isArray(children) ? children.some(Boolean) : !!children
  return (
    <div data-shelf={shelf} className="flex min-h-[38px] items-center gap-2 rounded-lg border border-dashed border-border-strong px-2 py-1">
      <span className="w-[150px] shrink-0 text-[11.5px] font-medium text-text-2">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap gap-1">{has ? children : <span className="text-[12px] text-text-3">{empty}</span>}</div>
    </div>
  )
}

function DimChip({ d, label, date, set, remove }: { d: Dim; label: string; date: boolean; set: (d: Dim) => void; remove: () => void }) {
  return (
    <span className="flex items-center gap-1 rounded-md bg-hover py-0.5 pl-2 pr-0.5 text-[12.5px]">
      {label}
      {date && (
        <select aria-label={`${label} by`} className="rounded bg-transparent text-[11.5px]" value={d.grain ?? 'month'} onChange={(e) => set({ ...d, grain: e.target.value as Dim['grain'] })}>
          {GRAINS.map((g) => (
            <option key={g} value={g}>
              by {g}
            </option>
          ))}
        </select>
      )}
      <IconBtn label={`Remove ${label}`} size="sm" onClick={remove}>
        <X className="size-3" />
      </IconBtn>
    </span>
  )
}

function Filters({ q, data, set }: { q: Query; data: ChartData; set: (f: Filter[]) => void }) {
  const src = source(q.source)
  const [adding, setAdding] = useState(false)
  const values = (field: string) => {
    const i = src.fields.findIndex((f) => f.id === field)
    const seen = new Set<string>()
    for (const r of src.rows(data.ctx)) {
      if (seen.size >= 300) break
      if (r[i] !== null) seen.add(String(r[i]))
    }
    return [...seen].sort()
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-dashed border-border-strong px-2 py-1">
      <span className="w-[150px] shrink-0 text-[11.5px] font-medium text-text-2">Filters</span>
      {q.filters.map((f, i) => {
        const def = src.fields.find((x) => x.id === f.field)
        const text = f.op === 'in' || f.op === 'not_in' ? `${def?.label ?? f.field} ${f.op === 'in' ? 'is' : 'is not'} ${(f.values ?? []).slice(0, 3).join(', ')}${(f.values?.length ?? 0) > 3 ? '…' : ''}` : `${def?.label ?? f.field} ${f.op === 'contains' ? 'contains' : f.op === 'gte' ? '≥' : '≤'} ${def?.type === 'money' && typeof f.value === 'number' ? toDecimal(f.value) : f.value}`
        return (
          <span key={i} className="flex items-center gap-1 rounded-md bg-hover py-0.5 pl-2 pr-0.5 text-[12px]">
            <span className="max-w-[260px] truncate">{text}</span>
            <IconBtn label="Remove filter" size="sm" onClick={() => set(q.filters.filter((_, j) => j !== i))}>
              <X className="size-3" />
            </IconBtn>
          </span>
        )
      })}
      <Btn size="sm" variant="ghost" onClick={() => setAdding(true)}>
        <Plus className="size-3.5" /> Filter
      </Btn>
      {adding && <FilterDialog fields={src.fields.filter((f) => f.type !== 'date')} values={values} close={() => setAdding(false)} add={(f) => (set([...q.filters, f]), setAdding(false))} />}
    </div>
  )
}

function FilterDialog({ fields, values, add, close }: { fields: FieldDef[]; values: (field: string) => string[]; add: (f: Filter) => void; close: () => void }) {
  const [field, setField] = useState(fields[0]?.id ?? '')
  const def = fields.find((f) => f.id === field)
  const [op, setOp] = useState<Filter['op']>('in')
  const [picked, setPicked] = useState<string[]>([])
  const [text, setText] = useState('')
  const options = useMemo(() => (def && !def.agg ? values(field) : []), [field])
  const numeric = def?.agg !== undefined
  const ok = numeric ? text.trim() !== '' : op === 'contains' ? text.trim() !== '' : picked.length > 0
  const submit = () => {
    if (!ok || !def) return
    if (numeric) add({ field, op: op === 'lte' ? 'lte' : 'gte', value: def.type === 'money' ? (parseMoney(text) ?? 0) : def.type === 'percent' ? Number(text) / 100 : Number(text) })
    else add(op === 'contains' ? { field, op, value: text.trim() } : { field, op, values: picked })
  }
  return (
    <Modal open onOpenChange={(o) => !o && close()} title="Add a filter" width={440} footer={<Btn variant="primary" disabled={!ok} onClick={submit}>Add filter</Btn>}>
      <div className="flex flex-col gap-3">
        <Field label="Field">
          <select className={inputCls} value={field} onChange={(e) => (setField(e.target.value), setPicked([]), setOp(fields.find((f) => f.id === e.target.value)?.agg ? 'gte' : 'in'))}>
            {fields.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </Field>
        <select aria-label="Condition" className={inputCls} value={op} onChange={(e) => setOp(e.target.value as Filter['op'])}>
          {numeric ? (
            <>
              <option value="gte">is at least</option>
              <option value="lte">is at most</option>
            </>
          ) : (
            <>
              <option value="in">is one of</option>
              <option value="not_in">is none of</option>
              <option value="contains">contains</option>
            </>
          )}
        </select>
        {numeric || op === 'contains' ? (
          <input className={inputCls} aria-label="Value" inputMode={numeric ? 'decimal' : undefined} value={text} onChange={(e) => setText(e.target.value)} placeholder={def?.type === 'money' ? '0.00' : ''} />
        ) : (
          <div className="max-h-[240px] overflow-y-auto rounded-lg border border-border p-1.5">
            {options.map((v) => (
              <label key={v} className="flex items-center gap-2 rounded px-1.5 py-0.5 text-[12.5px] hover:bg-hover">
                <input type="checkbox" className="accent-[var(--accent)]" checked={picked.includes(v)} onChange={(e) => setPicked(e.target.checked ? [...picked, v] : picked.filter((x) => x !== v))} />
                <span className="truncate">{v}</span>
              </label>
            ))}
            {!options.length && <p className="px-1.5 py-1 text-[12px] text-text-3">No values.</p>}
          </div>
        )}
      </div>
    </Modal>
  )
}

/** Create or edit a calculated field (stored as a document; built-in ones are read-only). */
export function CalcDialog({ def, sourceId, close }: { def: CalcDef | null; sourceId: string; close: () => void }) {
  const [name, setName] = useState(def?.name ?? '')
  const [src, setSrc] = useState(def?.source ?? sourceId)
  const [expr, setExpr] = useState(def?.expr ?? '')
  const [format, setFormat] = useState<CalcDef['format']>(def?.format ?? 'money')
  const fields = source(src).fields
  const builtin = !!def && BUILTIN_CALCS.some((b) => b.id === def.id)
  const error = useMemo(() => {
    if (!expr.trim()) return null
    const others = BUILTIN_CALCS.filter((b) => b.source === src && b.name !== name)
    return check([...others, { name: name || 'This field', expr }], fields.flatMap((f) => [f.label, f.id])).get(name || 'This field') ?? null
  }, [expr, src, name])
  const ok = !builtin && name.trim() && expr.trim() && !error
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={def ? (builtin ? def.name : `Edit ${def.name}`) : 'New calculated field'}
      description="Combine fields with + − × ÷, comparisons and functions. Fields work on each group in a chart (a month, a category…); money is in dollars."
      width={620}
      footer={
        <>
          {def && !builtin && (
            <Btn variant="ghost" className="mr-auto" onClick={() => mutate(() => api.deleteDoc(def.id), 'Field deleted').then(close)}>
              Delete
            </Btn>
          )}
          <Btn onClick={close}>Cancel</Btn>
          <Btn variant="primary" disabled={!ok} onClick={() => mutate(() => api.saveDoc({ id: def?.id ?? '', kind: 'calc_field', name: name.trim(), body: { source: src, expr, format } }), 'Field saved').then(close)}>
            Save
          </Btn>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-[1fr_170px_130px] gap-2">
          <Field label="Name">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} disabled={builtin} placeholder="e.g. Fun money" />
          </Field>
          <Field label="Data">
            <select className={inputCls} value={src} onChange={(e) => setSrc(e.target.value)} disabled={builtin}>
              {SOURCES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Shows as">
            <select className={inputCls} value={format} onChange={(e) => setFormat(e.target.value as CalcDef['format'])} disabled={builtin}>
              <option value="money">Money</option>
              <option value="percent">Percent</option>
              <option value="number">Number</option>
            </select>
          </Field>
        </div>
        <Field label="Formula" hint={error ? <span className="text-danger">{error}</span> : 'Example: IF([Income] > 0, ([Income] - [Spending]) / [Income] * 100, NULL)'}>
          <textarea className={cx(inputCls, 'h-20 resize-none py-1.5 font-mono text-[12.5px]')} value={expr} onChange={(e) => setExpr(e.target.value)} disabled={builtin} spellCheck={false} />
        </Field>
        <div className="grid grid-cols-2 gap-3 text-[11.5px] text-text-2">
          <div>
            <p className="mb-1 font-medium">Fields</p>
            <div className="flex flex-wrap gap-1">
              {fields.map((f) => (
                <button key={f.id} type="button" disabled={builtin} className="rounded bg-hover px-1.5 py-0.5 hover:text-accent-ink" onClick={() => setExpr(`${expr}[${f.label}]`)}>
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-1 font-medium">Functions</p>
            <p className="leading-relaxed">{FUNCTIONS.join(', ')}</p>
            <p className="mt-1 text-text-3">MONTHS() counts the months in a group. Aggregates take a field: SUM([Amount]).</p>
          </div>
        </div>
      </div>
    </Modal>
  )
}
