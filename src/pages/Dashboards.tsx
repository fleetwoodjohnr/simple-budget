// Dashboards: any number of them, each a grid of charts and notes stored as a document. Overview is
// the dashboard with id "overview", made from the Personal financial overview template the first time
// it's opened, and edited like any other. Dashboards published from Simple Viz are listed with them and shown by
// src/viz (loaded only when one is opened).

import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { AlertCircle, ArrowRight, Check, FileUp, LayoutDashboard, MoreHorizontal, Pencil, Plus, StickyNote, X } from 'lucide-react'
import { ChartBuilder } from '../app/builder'
import { type ChartData, runChart, useChartData } from '../app/chart'
import { DashGrid, below, settle } from '../app/dashgrid'
import { publishAll, publishSoon } from '../app/publish'
import { go, reload as reloadData, saved, toast, useApp } from '../app/store'
import { check } from '../lib/calc'
import { BUILTIN_CALCS, type ChartSpec, type Dashboard, type Tile, TEMPLATES, newChart, newTileId, parseDashboard, reid } from '../lib/dashboard'
import { monthLabel, today } from '../lib/finance'
import { api, errorMessage } from '../lib/ipc'
import { COMPARES, type CalcDef, PRESETS, type Range } from '../lib/query'
import { fileName, paint, pdfBytes, pngBytes, toTable } from '../lib/snapshot'
import { SOURCES, source } from '../lib/sources'
import type { Doc, VizSummary } from '../lib/types'
import { Btn, Field, IconBtn, Menu, MenuContent, MenuItem, MenuSep, MenuTrigger, Modal, cx, inputCls } from '../ui'
import { Empty, Page } from '../ui/page'

const OVERVIEW = 'overview'
const FILE_FORMAT = 'simple-budget-dashboard'

type DashDoc = Doc<unknown>

async function loadOverview(): Promise<DashDoc> {
  const docs = await api.getDocs<unknown>('dashboard')
  const found = docs.find((d) => d.id === OVERVIEW)
  if (found && parseDashboard(found.body)) return found
  return api.saveDoc<unknown>({ id: OVERVIEW, kind: 'dashboard', name: 'Overview', body: TEMPLATES[0].make() })
}

export function Overview() {
  const version = useApp((s) => s.data?.version)
  const [doc, setDoc] = useState<DashDoc | null>(null)
  /** A Simple Viz dashboard published as the home page: shown instead. */
  const [home, setHome] = useState<VizSummary | null | undefined>(undefined)
  const [review, setReview] = useState(0)
  useEffect(() => {
    const homes = () => api.vizList().then((l) => setHome(l.find((v) => v.home) ?? null), () => setHome(null))
    void homes()
    void loadOverview().then(setDoc, (e) => toast(errorMessage(e), 'error'))
    const off = listen('viz:changed', () => void homes())
    return () => void off.then((f) => f())
  }, [])
  useEffect(() => {
    void api.getTransactions({ limit: 1, review: 'any' }).then((p) => setReview(p.total))
  }, [version])
  const banner =
    review > 0 ? (
      <button onClick={() => go('transactions')} className="mb-4 flex w-full items-center gap-2.5 rounded-xl border border-border bg-panel px-4 py-2.5 text-left text-[13px] hover:border-accent">
        <AlertCircle className="size-4 text-accent-ink" />
        <span className="flex-1">
          <b>{review.toLocaleString()}</b> {review === 1 ? 'transaction needs' : 'transactions need'} a look: uncategorized, possible transfers or duplicates.
        </span>
        <ArrowRight className="size-4 text-text-3" />
      </button>
    ) : null
  if (home === undefined) return <Page title="Overview">{null}</Page>
  if (home)
    return (
      <Suspense fallback={<Page title={home.name}>{banner}</Page>}>
        <VizDashboard key={home.id} summary={home} banner={banner} onChanged={() => void api.vizList().then((l) => setHome(l.find((v) => v.home) ?? null))} />
      </Suspense>
    )
  return doc ? <Board key={doc.id} doc={doc} banner={banner} subtitle={monthLabel(today(), true)} onChange={setDoc} onReset={async () => (await api.deleteDoc(OVERVIEW), setDoc(await loadOverview()))} /> : <Page title="Overview">{banner}</Page>
}

/** Remembers which dashboard was open while the app runs. */
let lastOpen: string | null = null

const VizDashboard = lazy(() => import('../viz/DashboardView'))
/** Viz dashboards' ids in the picker, apart from native ones. */
const VIZ = 'viz:'

export function Dashboards() {
  const [docs, setDocs] = useState<DashDoc[] | null>(null)
  const [viz, setViz] = useState<VizSummary[]>([])
  const [open, setOpen] = useState<string | null>(lastOpen)
  const [creating, setCreating] = useState(false)
  const reload = async (select?: string | null) => {
    const [list, published] = await Promise.all([api.getDocs<unknown>('dashboard').then((l) => l.filter((d) => parseDashboard(d.body))), api.vizList()])
    setDocs(list)
    setViz(published)
    const ids = [...list.map((d) => d.id), ...published.map((v) => VIZ + v.id)]
    const want = select === undefined ? open : select
    const pick = want && ids.includes(want) ? want : ((list.find((d) => d.id !== OVERVIEW) ?? list[0])?.id ?? ids[0] ?? null)
    setOpen(pick)
    lastOpen = pick
  }
  useEffect(() => {
    void reload().catch((e) => toast(errorMessage(e), 'error'))
    // Published, changed or deleted from Simple Viz while this page is open.
    const off = listen('viz:changed', () => void reload().catch(() => {}))
    return () => void off.then((f) => f())
  }, [])
  if (!docs) return <Page title="Dashboards">{null}</Page>
  const doc = docs.find((d) => d.id === open)
  const shown = open?.startsWith(VIZ) ? viz.find((v) => VIZ + v.id === open) : undefined
  const picker = (
    <div className="flex items-center gap-1">
      <div className="w-[200px]">
        <select aria-label="Dashboard" className={inputCls} value={open ?? ''} onChange={(e) => ((lastOpen = e.target.value), setOpen(e.target.value))}>
          {docs.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
          {viz.length > 0 && (
            <optgroup label="From Simple Viz">
              {viz.map((v) => (
                <option key={v.id} value={VIZ + v.id}>
                  {v.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </div>
      <IconBtn label="New dashboard" onClick={() => setCreating(true)}>
        <Plus className="size-4" />
      </IconBtn>
    </div>
  )
  return (
    <>
      {shown ? (
        <Suspense fallback={<Page title={shown.name}>{null}</Page>}>
          <VizDashboard key={shown.id} summary={shown} picker={picker} onChanged={(id) => void reload(id === null ? null : VIZ + id)} />
        </Suspense>
      ) : doc ? (
        <Board key={doc.id} doc={doc} picker={picker} onNew={() => setCreating(true)} onChange={(d) => setDocs(docs.map((x) => (x.id === d.id ? d : x)))} onListChange={reload} />
      ) : (
        <Page title="Dashboards">
          <Empty icon={<LayoutDashboard />} title="No dashboards yet" action={<Btn variant="primary" onClick={() => setCreating(true)}><Plus className="size-4" /> New dashboard</Btn>}>
            Start from a template or a blank grid, then add charts, KPI cards, tables and notes.
          </Empty>
        </Page>
      )}
      {creating && <NewDashboard close={() => setCreating(false)} created={(id) => (setCreating(false), void reload(id))} />}
    </>
  )
}

function Board({ doc, picker, banner, subtitle, onChange, onListChange, onNew, onReset }: { doc: DashDoc; picker?: React.ReactNode; banner?: React.ReactNode; subtitle?: string; onChange: (d: DashDoc) => void; onListChange?: (select?: string) => Promise<void>; onNew?: () => void; onReset?: () => Promise<void> }) {
  const data = useChartData()
  const [d, setD] = useState<Dashboard>(() => parseDashboard(doc.body)!)
  const [edit, setEdit] = useState(false)
  const [chart, setChart] = useState<{ tile?: Tile; spec: ChartSpec } | null>(null)
  const [note, setNote] = useState<{ tile?: Tile; text: string } | null>(null)
  const [dialog, setDialog] = useState<'rename' | 'filters' | 'template' | 'delete' | null>(null)
  /** "Open in Simple Viz": the converted dashboard and what didn't carry over, shown before it's made. */
  const [toViz, setToViz] = useState<{ body: string; report: string[] } | null>(null)
  const [publishing, setPublishing] = useState<Tile | null>(null)
  const [published, setPublished] = useState<Set<string>>(new Set())
  const outputs = () => api.visualOutputs().then((o) => setPublished(new Set(o.filter((x) => x.key.startsWith(`${doc.id}/`)).map((x) => x.key.slice(doc.id.length + 1)))), () => {})
  useEffect(() => void outputs(), [doc.id])
  const [busy, setBusy] = useState(false)
  const grid = useRef<HTMLDivElement>(null)

  const save = (next: Dashboard, name = doc.name) => {
    setD(next)
    api.saveDoc<unknown>({ id: doc.id, kind: 'dashboard', name, body: next }).then((x) => (onChange(x), publishSoon()), (e) => toast(errorMessage(e), 'error'))
  }
  const addVisual = async () => {
    try {
      const l = await api.visualAdd()
      if (l) addTile({ w: 6, h: 5, visual: { id: l.id, title: l.visual.title } })
    } catch (e) {
      toast(errorMessage(e), 'error')
    }
  }
  const togglePublish = async (t: Tile) => {
    if (!published.has(t.id)) return setPublishing(t)
    await api.visualUnpublish(`${doc.id}/${t.id}`).then(() => toast('No longer published. The file stays where it is.'), (e) => toast(errorMessage(e), 'error'))
    void outputs()
  }
  const publish = async (t: Tile) => {
    setPublishing(null)
    try {
      const file = await api.visualPublish(`${doc.id}/${t.id}`, t.chart?.title || doc.name)
      if (!file) return
      await publishAll()
      void outputs()
      toast(`Published to ${file}. In Simple Viz, choose Add from Simple Budget and pick this file.`, 'success')
    } catch (e) {
      toast(errorMessage(e), 'error')
    }
  }
  const addTile = (t: Omit<Tile, 'id' | 'x' | 'y'>) => save({ ...d, tiles: settle([...d.tiles, { ...t, id: newTileId(), x: 0, y: below(d.tiles) }]) })

  const exportImage = async (kind: 'png' | 'pdf') => {
    if (!grid.current) return
    setBusy(true)
    await saveImage(grid.current, doc.name, d.range, kind)
    setBusy(false)
  }
  const exportFile = async () => {
    if (!data) return
    const used = new Set(d.tiles.flatMap((t) => t.chart?.query.measures.map((m) => m.field) ?? []))
    const calcs = data.calcs.filter((c) => used.has(`calc:${c.id}`) && !BUILTIN_CALCS.some((b) => b.id === c.id))
    const body = { format: FILE_FORMAT, version: 1, name: doc.name, dashboard: d, calcs }
    try {
      if (await api.saveExport(fileName(doc.name, 'json'), new TextEncoder().encode(JSON.stringify(body, null, 2)))) saved('Dashboard file saved')
    } catch (e) {
      toast(errorMessage(e), 'error')
    }
  }
  const openInViz = async () => {
    if (!data) return
    const { nativeToPackage } = await import('../viz/convert')
    const { pkg, report } = nativeToPackage(doc.name, d, data.calcs, (await api.appInfo()).version)
    setToViz({ body: JSON.stringify(pkg), report })
  }
  const makeViz = async () => {
    try {
      const r = await api.vizSave(toViz!.body, null)
      if ('conflict' in r) throw new Error('This dashboard couldn’t be copied. Try again.')
      setToViz(null)
      await onListChange?.(`viz:${r.saved.id}`)
      await api.vizEdit(r.saved.id).then(() => toast('Opening it in Simple Viz…'), (e) => toast(`${errorMessage(e)} The copy is under Dashboards → From Simple Viz.`, 'error'))
    } catch (e) {
      toast(errorMessage(e), 'error')
    }
  }
  const exportData = (t: Tile, format: 'csv' | 'xlsx' | 'json') => data && saveTileData(t, data, d, format)
  const duplicate = async () => {
    const copy = await api.saveDoc<unknown>({ id: '', kind: 'dashboard', name: `${doc.name} copy`.slice(0, 100), body: reid(d) })
    await onListChange?.(copy.id)
    toast('Dashboard duplicated', 'success')
  }
  const filtered = d.accounts.length + d.categories.length

  const actions = edit ? (
    <>
      <Btn onClick={() => setChart({ spec: newChart() })}>
        <Plus className="size-4" /> Chart
      </Btn>
      <Btn onClick={() => setNote({ text: '' })}>
        <StickyNote className="size-4" /> Note
      </Btn>
      <Btn onClick={() => void addVisual()} title="Show a chart Simple Viz published (.svisual file)">
        <FileUp className="size-4" /> From Simple Viz
      </Btn>
      <Btn variant="primary" onClick={() => setEdit(false)}>
        <Check className="size-4" /> Done
      </Btn>
    </>
  ) : (
    <>
      {picker}
      <div className="w-[180px]">
      <select aria-label="Dates" className={inputCls} value={d.range?.preset ?? ''} onChange={(e) => save({ ...d, range: e.target.value ? ({ preset: e.target.value } as Range) : null })}>
        <option value="">Each chart’s dates</option>
        {PRESETS.filter((p) => p.id !== 'custom' && p.id !== 'next_30' && p.id !== 'all').map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </select>
      </div>
      <div className="w-[220px]">
      <select aria-label="Compare with" className={inputCls} value={d.compare ?? 'none'} onChange={(e) => save({ ...d, compare: e.target.value === 'none' ? null : (e.target.value as Dashboard['compare']) })}>
        {COMPARES.filter((c) => c.id !== 'custom').map((c) => (
          <option key={c.id} value={c.id}>
            {c.id === 'none' ? 'Each chart’s comparison' : c.label}
          </option>
        ))}
      </select>
      </div>
      <Btn onClick={() => setDialog('filters')}>Filters{filtered ? ` (${filtered})` : ''}</Btn>
      <Btn onClick={() => setEdit(true)}>
        <Pencil className="size-4" /> Edit
      </Btn>
      <Menu>
        <MenuTrigger asChild>
          <IconBtn label="More" disabled={busy}>
            <MoreHorizontal className="size-4" />
          </IconBtn>
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem onSelect={() => void exportImage('png')}>Save as image (PNG)</MenuItem>
          <MenuItem onSelect={() => void exportImage('pdf')}>Save as PDF</MenuItem>
          <MenuItem onSelect={() => void exportFile()}>Export dashboard file</MenuItem>
          <MenuItem onSelect={() => void openInViz()}>Open in Simple Viz…</MenuItem>
          <MenuSep />
          {onNew && <MenuItem onSelect={onNew}>New dashboard…</MenuItem>}
          {onListChange && <MenuItem onSelect={() => setDialog('rename')}>Rename…</MenuItem>}
          {onListChange && <MenuItem onSelect={() => void duplicate()}>Duplicate</MenuItem>}
          <MenuItem onSelect={() => setDialog('template')}>Save as template…</MenuItem>
          <MenuSep />
          {onReset ? <MenuItem onSelect={() => setDialog('delete')}>Reset to the standard layout…</MenuItem> : <MenuItem onSelect={() => setDialog('delete')}>Delete…</MenuItem>}
        </MenuContent>
      </Menu>
    </>
  )

  return (
    <Page title={doc.name} subtitle={edit ? 'Drag a tile by its top bar; resize from its corner. Arrow keys move a selected tile; Shift+arrows resize it.' : subtitle} actions={actions} wide>
      {banner}
      {!data ? null : d.tiles.length === 0 ? (
        <Empty icon={<LayoutDashboard />} title="This dashboard is empty" action={<Btn variant="primary" onClick={() => (setEdit(true), setChart({ spec: newChart() }))}><Plus className="size-4" /> Add a chart</Btn>}>
          Add charts, KPI cards, tables and notes.
        </Empty>
      ) : (
        <div ref={grid}>
          <DashGrid d={d} data={data} edit={edit} onChange={save} onEdit={(t) => (t.chart ? setChart({ tile: t, spec: t.chart }) : setNote({ tile: t, text: t.text ?? '' }))} onExport={exportData} publish={{ on: published, toggle: (t) => void togglePublish(t) }} />
        </div>
      )}
      {publishing && (
        <Modal
          open
          onOpenChange={(o) => !o && setPublishing(null)}
          title="Publish this chart for Simple Viz?"
          width={480}
          footer={
            <>
              <Btn onClick={() => setPublishing(null)}>Cancel</Btn>
              <Btn variant="primary" onClick={() => void publish(publishing)}>
                Choose where to save…
              </Btn>
            </>
          }
        >
          <div className="flex flex-col gap-2 text-[13px] leading-relaxed text-text-2">
            <p>Simple Budget writes the numbers this chart shows to a file you choose, and writes it again whenever your data changes, so Simple Viz can show the chart and keep it up to date.</p>
            <p className="font-medium text-text">The file isn’t encrypted. Anyone who can open it can read these numbers, so keep it out of shared or synced folders you don’t trust.</p>
            <p>To stop, choose Stop publishing in this chart’s menu. The file stays where it is until you delete it.</p>
          </div>
        </Modal>
      )}
      {chart && data && (
        <ChartBuilder
          initial={chart.spec}
          data={data}
          close={() => setChart(null)}
          save={(spec) => {
            const t = chart.tile
            if (t) save({ ...d, tiles: d.tiles.map((x) => (x.id === t.id ? { ...x, chart: spec } : x)) })
            else addTile({ w: spec.type === 'kpi' ? 3 : 6, h: spec.type === 'kpi' ? 2 : 5, chart: spec })
            setChart(null)
          }}
        />
      )}
      {note && (
        <Modal open onOpenChange={(o) => !o && setNote(null)} title={note.tile ? 'Edit note' : 'Add a note'} width={520} footer={<Btn variant="primary" disabled={!note.text.trim()} onClick={() => (note.tile ? save({ ...d, tiles: d.tiles.map((x) => (x.id === note.tile!.id ? { ...x, text: note.text } : x)) }) : addTile({ w: 4, h: 2, text: note.text }), setNote(null))}>Save</Btn>}>
          <textarea aria-label="Note" className={cx(inputCls, 'h-36 resize-none py-2')} maxLength={5000} value={note.text} onChange={(e) => setNote({ ...note, text: e.target.value })} placeholder="A heading, a reminder, what to look for…" autoFocus />
        </Modal>
      )}
      {dialog === 'filters' && data && <FiltersDialog d={d} data={data} close={() => setDialog(null)} save={(f) => (save({ ...d, ...f }), setDialog(null))} />}
      {dialog === 'rename' && <NameDialog title="Rename dashboard" initial={doc.name} close={() => setDialog(null)} done={(name) => (save(d, name), setDialog(null), void onListChange?.(doc.id))} />}
      {toViz && (
        <Modal
          open
          onOpenChange={(o) => !o && setToViz(null)}
          title="Open in Simple Viz"
          description="Makes a Simple Viz copy of this dashboard, listed under Dashboards → From Simple Viz, and opens it in Simple Viz to change. This dashboard stays as it is."
          width={520}
          footer={
            <>
              <Btn onClick={() => setToViz(null)}>Cancel</Btn>
              <Btn variant="primary" onClick={() => void makeViz()}>
                Make the copy and open it
              </Btn>
            </>
          }
        >
          {toViz.report.length ? (
            <>
              <p className="mb-2 text-[13px]">Not everything has an equivalent in Simple Viz:</p>
              <ul aria-label="Not carried over" className="max-h-[40vh] list-disc space-y-1 overflow-y-auto pl-5 text-[12.5px] text-text-2">
                {toViz.report.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-[13px] text-text-2">Every chart, calculated field and note carries over.</p>
          )}
        </Modal>
      )}
      {dialog === 'template' && (
        <NameDialog
          title="Save as template"
          initial={doc.name}
          close={() => setDialog(null)}
          done={(name) =>
            void api.saveDoc<unknown>({ id: '', kind: 'dashboard_template', name, body: { ...d, tiles: d.tiles } }).then(
              () => (setDialog(null), toast('Template saved. Pick it when you make a new dashboard.', 'success')),
              (e) => toast(errorMessage(e), 'error'),
            )
          }
        />
      )}
      {dialog === 'delete' && (
        <Modal
          open
          onOpenChange={(o) => !o && setDialog(null)}
          title={onReset ? 'Reset Overview?' : `Delete ${doc.name}?`}
          description={onReset ? 'Your changes to this layout are replaced by the standard one.' : 'The dashboard is removed. Your data isn’t touched.'}
          footer={
            <>
              <Btn onClick={() => setDialog(null)}>Cancel</Btn>
              <Btn variant="danger" onClick={async () => (setDialog(null), onReset ? await onReset() : (await api.deleteDoc(doc.id), await onListChange?.()))}>
                {onReset ? 'Reset' : 'Delete'}
              </Btn>
            </>
          }
        />
      )}
    </Page>
  )
}

/** Saves a dashboard or report as a picture or a PDF. */
export async function saveImage(el: HTMLElement, title: string, range: Range | null, kind: 'png' | 'pdf') {
  try {
    const label = !range ? null : range.preset === 'custom' ? `${range.from} to ${range.to}` : PRESETS.find((p) => p.id === range.preset)?.label
    const { canvas, breaks } = await paint(el, title, [label && `Dates: ${label}`, `Made ${new Date().toLocaleDateString()}`].filter(Boolean).join(' · '))
    const bytes = kind === 'png' ? await pngBytes(canvas) : await pdfBytes(canvas, breaks, navigator.language === 'en-US' ? 'letter' : 'a4')
    if (await api.saveExport(fileName(title, kind), bytes)) saved(kind === 'png' ? 'Image saved' : 'PDF saved')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

/** Saves one tile's data (all of it, not just what the chart shows). */
export async function saveTileData(t: Tile, data: ChartData, d: Dashboard, format: 'csv' | 'xlsx' | 'json') {
  if (!t.chart) return
  try {
    const r = runChart({ ...t.chart, query: { ...t.chart.query, limit: undefined } }, data, d)
    if (await api.exportTable(fileName(t.chart.title || 'chart', format), format, toTable(r))) saved('Data exported')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

function NameDialog({ title, initial, close, done }: { title: string; initial: string; close: () => void; done: (name: string) => void }) {
  const [name, setName] = useState(initial)
  return (
    <Modal open onOpenChange={(o) => !o && close()} title={title} width={420} footer={<Btn variant="primary" disabled={!name.trim()} onClick={() => done(name.trim().slice(0, 100))}>Save</Btn>}>
      <Field label="Name">
        <input className={inputCls} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && done(name.trim())} autoFocus />
      </Field>
    </Modal>
  )
}

function FiltersDialog({ d, data, close, save }: { d: Dashboard; data: ChartData; close: () => void; save: (f: Pick<Dashboard, 'accounts' | 'categories'>) => void }) {
  const [accounts, setAccounts] = useState(d.accounts)
  const [categories, setCategories] = useState(d.categories)
  const acctNames = [...new Set(data.ctx.accounts.map((a) => a.name))].sort()
  const catNames = [...new Set(data.ctx.categories.filter((c) => c.parentId === null).map((c) => c.name)), 'Uncategorized'].sort()
  const list = (label: string, all: string[], picked: string[], set: (v: string[]) => void) => (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <p className="text-[12px] font-medium text-text-2">{label}</p>
        {picked.length > 0 && (
          <Btn size="sm" variant="ghost" onClick={() => set([])}>
            All
          </Btn>
        )}
      </div>
      <div className="h-[260px] overflow-y-auto rounded-lg border border-border p-1.5">
        {all.map((v) => (
          <label key={v} className="flex items-center gap-2 rounded px-1.5 py-0.5 text-[12.5px] hover:bg-hover">
            <input type="checkbox" className="accent-[var(--accent)]" checked={picked.includes(v)} onChange={(e) => set(e.target.checked ? [...picked, v] : picked.filter((x) => x !== v))} />
            <span className="truncate">{v}</span>
          </label>
        ))}
      </div>
    </div>
  )
  return (
    <Modal open onOpenChange={(o) => !o && close()} title="Dashboard filters" description="Every chart with these fields shows only what’s ticked. Nothing ticked means everything." width={560} footer={<Btn variant="primary" onClick={() => save({ accounts, categories })}>Apply</Btn>}>
      <div className="grid grid-cols-2 gap-3">
        {list('Accounts', acctNames, accounts, setAccounts)}
        {list('Categories', catNames, categories, setCategories)}
      </div>
    </Modal>
  )
}

/** Checks a dashboard file: the dashboard itself and any calculated fields it brings. */
export function parseDashboardFile(text: string): { name: string; dashboard: Dashboard; calcs: CalcDef[] } | string {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return 'This isn’t a dashboard file.'
  }
  const o = v as Record<string, unknown>
  if (!o || typeof o !== 'object' || o.format !== FILE_FORMAT) return 'This isn’t a Simple Budget dashboard file.'
  if (o.version !== 1) return 'This dashboard file is from a newer version of Simple Budget.'
  const dashboard = parseDashboard(o.dashboard)
  if (!dashboard) return 'This dashboard file is damaged.'
  const calcs: CalcDef[] = []
  for (const c of Array.isArray(o.calcs) ? o.calcs.slice(0, 50) : []) {
    const x = c as Record<string, unknown>
    const src = SOURCES.find((s) => s.id === x?.source)
    if (!src || typeof x.id !== 'string' || typeof x.name !== 'string' || !x.name.trim() || x.name.length > 100 || typeof x.expr !== 'string' || !['money', 'number', 'percent'].includes(x.format as string)) return 'A calculated field in this file is damaged.'
    const err = check([{ name: x.name, expr: x.expr }], source(src.id).fields.flatMap((f) => [f.label, f.id])).get(x.name)
    if (err) return `The calculated field “${x.name}” can’t be used: ${err}`
    calcs.push({ id: x.id, name: x.name.trim(), source: src.id, expr: x.expr, format: x.format as CalcDef['format'] })
  }
  return { name: typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 100) : 'Imported dashboard', dashboard, calcs }
}

function NewDashboard({ close, created }: { close: () => void; created: (id: string) => void }) {
  const [name, setName] = useState('')
  const [from, setFrom] = useState<string>('blank')
  const [mine, setMine] = useState<DashDoc[]>([])
  const [imported, setImported] = useState<{ name: string; dashboard: Dashboard; calcs: CalcDef[] } | null>(null)
  /** A Simple Viz dashboard (.simpleviz): kept as it is, shown by the shared runtime. */
  const [viz, setViz] = useState<{ name: string; text: string; dashboards: number } | null>(null)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => {
    void api.getDocs<unknown>('dashboard_template').then((l) => setMine(l.filter((t) => parseDashboard(t.body))))
  }, [])
  const create = async () => {
    try {
      if (viz && from === 'viz') {
        const { importPackage } = await import('../viz/package')
        const r = await importPackage(viz.text, name)
        if (r.problems.length) toast(r.problems.join(' '), 'info')
        return created(VIZ + r.id)
      }
      let body: Dashboard
      if (imported && from === 'file') {
        // Calculated fields come along under new ids.
        const ids = new Map<string, string>()
        for (const c of imported.calcs) {
          const saved = await api.saveDoc<unknown>({ id: '', kind: 'calc_field', name: c.name, body: { source: c.source, expr: c.expr, format: c.format } })
          ids.set(`calc:${c.id}`, `calc:${saved.id}`)
        }
        body = reid({ ...imported.dashboard, tiles: imported.dashboard.tiles.map((t) => (t.chart ? { ...t, chart: { ...t.chart, query: { ...t.chart.query, measures: t.chart.query.measures.map((m) => ({ ...m, field: ids.get(m.field) ?? m.field })) } } } : t)) })
      } else if (from === 'blank') body = { tiles: [], range: null, compare: null, accounts: [], categories: [] }
      else body = TEMPLATES.find((t) => t.id === from)?.make() ?? reid(parseDashboard(mine.find((m) => m.id === from)!.body)!)
      const doc = await api.saveDoc<unknown>({ id: '', kind: 'dashboard', name: name.trim(), body })
      // New calculated fields: charts pick them up on the next load.
      if (imported?.calcs.length) await reloadData()
      created(doc.id)
    } catch (e) {
      toast(errorMessage(e), 'error')
    }
  }
  const pick = (id: string, label: string) => (setFrom(id), (!name || name === nameFor(from)) && setName(label))
  const nameFor = (id: string) => (id === 'viz' ? (viz?.name ?? '') : id === 'file' ? (imported?.name ?? '') : (TEMPLATES.find((t) => t.id === id)?.name ?? mine.find((m) => m.id === id)?.name ?? ''))
  const option = (id: string, label: string, about: string, remove?: () => void) => (
    <div key={id} role="radio" aria-checked={from === id} tabIndex={0} onClick={() => pick(id, label === 'Blank' ? '' : label)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), pick(id, label === 'Blank' ? '' : label))} className={cx('flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-left', from === id ? 'border-accent bg-accent-soft' : 'border-border hover:bg-hover')}>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium">{label}</p>
        <p className="text-[11.5px] leading-snug text-text-2">{about}</p>
      </div>
      {remove && (
        <IconBtn label={`Delete template ${label}`} size="sm" onClick={(e) => (e.stopPropagation(), remove())}>
          <X className="size-3.5" />
        </IconBtn>
      )}
    </div>
  )
  return (
    <Modal open onOpenChange={(o) => !o && close()} title="New dashboard" width={720} footer={<><Btn onClick={close}>Cancel</Btn><Btn variant="primary" disabled={!name.trim() || (from === 'file' && !imported)} onClick={() => void create()}>Create</Btn></>}>
      <div className="flex flex-col gap-3">
        <Field label="Name">
          <input className={inputCls} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="e.g. Household" autoFocus />
        </Field>
        <div role="radiogroup" aria-label="Start from" className="grid max-h-[50vh] grid-cols-2 gap-2 overflow-y-auto pr-1">
          {option('blank', 'Blank', 'An empty grid.')}
          {TEMPLATES.map((t) => option(t.id, t.name, t.about))}
          {mine.map((t) => option(t.id, t.name, 'Your template.', () => void api.deleteDoc(t.id).then(() => (setMine(mine.filter((m) => m.id !== t.id)), from === t.id && setFrom('blank')))))}
          {viz && option('viz', viz.name, `A Simple Viz dashboard${viz.dashboards > 1 ? ` with ${viz.dashboards} pages` : ''}: shown live with your data.`)}
          {imported && option('file', imported.name, `From a file: ${imported.dashboard.tiles.length} tiles${imported.calcs.length ? `, ${imported.calcs.length} calculated field${imported.calcs.length === 1 ? '' : 's'}` : ''}.`)}
        </div>
        <div>
          <input
            ref={file}
            type="file"
            accept=".json,.simpleviz,application/json"
            className="hidden"
            data-testid="dashboard-file"
            onChange={async (e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (!f) return
              if (f.name.toLowerCase().endsWith('.simpleviz')) {
                if (f.size > 20 * 1024 * 1024) return toast('This file is larger than 20 MB.', 'error')
                const text = await f.text()
                try {
                  const { parsePackage } = await import('simple-viz-to-budget-core/package/index')
                  const { pkg } = parsePackage(text)
                  setViz({ name: pkg.name, text, dashboards: pkg.dashboards.length })
                  setFrom('viz')
                  setName(pkg.name)
                } catch (err) {
                  toast(errorMessage(err), 'error')
                }
                return
              }
              if (f.size > 2 * 1024 * 1024) return toast('This file is too large to be a dashboard.', 'error')
              const r = parseDashboardFile(await f.text())
              if (typeof r === 'string') return toast(r, 'error')
              setImported(r)
              setFrom('file')
              setName(r.name)
            }}
          />
          <Btn size="sm" variant="ghost" onClick={() => file.current?.click()}>
            <FileUp className="size-3.5" /> Import a dashboard file (.json or Simple Viz .simpleviz)…
          </Btn>
        </div>
      </div>
    </Modal>
  )
}
