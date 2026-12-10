// Reports: fixed layouts read for a period (including custom dates, e.g. a tax year), saved as a PDF
// or picture, with each table's data exportable. Below them, exports of the underlying data.

import { useMemo, useRef, useState } from 'react'
import { FileText } from 'lucide-react'
import { type ChartData, runChart, useChartData } from '../app/chart'
import { DashGrid, ROW, settle } from '../app/dashgrid'
import { toast } from '../app/store'
import { type Dashboard, REPORTS } from '../lib/dashboard'
import { addMonths, today } from '../lib/finance'
import { api, errorMessage } from '../lib/ipc'
import { PRESETS, type Query, type Range, run } from '../lib/query'
import { fileName, toTable } from '../lib/snapshot'
import type { ExportTable } from '../lib/types'
import { Btn, Menu, MenuContent, MenuItem, MenuTrigger, cx, inputCls } from '../ui'
import { Card, Page } from '../ui/page'
import { saveImage, saveTileData } from './Dashboards'

type Fmt = 'csv' | 'xlsx' | 'json'
const FORMATS: [Fmt, string][] = [
  ['csv', 'CSV'],
  ['xlsx', 'Excel'],
  ['json', 'JSON'],
]

let lastReport = REPORTS[0].id

export function Reports() {
  const data = useChartData()
  const [id, setId] = useState(lastReport)
  const report = REPORTS.find((r) => r.id === id) ?? REPORTS[0]
  const [range, setRange] = useState<Range | null>(report.range ? { preset: report.range } : null)
  const pick = (r: (typeof REPORTS)[number]) => ((lastReport = r.id), setId(r.id), setRange(r.range ? { preset: r.range } : null))
  return (
    <Page title="Reports" subtitle="Read a report for any period, save it as a PDF, or export the data behind it." wide>
      <div className="grid grid-cols-[220px_1fr] gap-5">
        <nav aria-label="Reports" className="flex flex-col gap-0.5">
          {REPORTS.map((r) => (
            <button key={r.id} type="button" aria-current={r.id === report.id ? 'page' : undefined} title={r.about} onClick={() => pick(r)} className={cx('rounded-md px-2.5 py-1.5 text-left text-[13px]', r.id === report.id ? 'bg-accent-soft font-medium text-accent-ink' : 'hover:bg-hover')}>
              {r.name}
            </button>
          ))}
        </nav>
        <div className="min-w-0">{data && <ReportView key={report.id} report={report} data={data} range={range} setRange={setRange} />}</div>
      </div>
      {data && <DataExports data={data} />}
    </Page>
  )
}

function ReportView({ report, data, range, setRange }: { report: (typeof REPORTS)[number]; data: ChartData; range: Range | null; setRange: (r: Range | null) => void }) {
  const base = useMemo(() => report.make(), [report.id])
  const grid = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const d: Dashboard = { ...base, range: range?.preset === 'custom' && (!range.from || !range.to) ? null : range }
  // Tables grow to show every row, so the PDF has them all.
  const tiles = useMemo(
    () =>
      settle(
        base.tiles.map((t) => {
          if (!t.chart || (t.chart.type !== 'table' && t.chart.type !== 'pivot')) return t
          const r = runChart(t.chart, data, d)
          const n = t.chart.type === 'pivot' ? new Set(r.rows.map((x) => String(x[0]))).size + 1 : Math.min(500, r.rows.length)
          return { ...t, h: Math.max(t.h, Math.ceil(((n + 1) * 28 + 48) / (ROW + 12))) }
        }),
      ),
    [base, data.version, JSON.stringify(d.range)],
  )
  const image = async (kind: 'png' | 'pdf') => {
    if (!grid.current) return
    setBusy(true)
    await saveImage(grid.current, report.name, d.range, kind)
    setBusy(false)
  }
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-[16px] font-semibold">{report.name}</h2>
          <p className="text-[12.5px] text-text-2">{report.about}</p>
        </div>
        <div className="w-[170px]">
          <select aria-label="Period" className={inputCls} value={range?.preset ?? ''} onChange={(e) => setRange(e.target.value ? (e.target.value === 'custom' ? { preset: 'custom', from: addMonths(today(), -12), to: today() } : { preset: e.target.value as Range['preset'] }) : null)}>
            {!report.range && <option value="">As each chart is set</option>}
            {PRESETS.filter((p) => p.id !== 'next_30').map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
        {range?.preset === 'custom' && (
          <>
            <input type="date" aria-label="From" className={cx(inputCls, '!w-[140px]')} value={range.from ?? ''} onChange={(e) => setRange({ ...range, from: e.target.value })} />
            <input type="date" aria-label="To" className={cx(inputCls, '!w-[140px]')} value={range.to ?? ''} onChange={(e) => setRange({ ...range, to: e.target.value })} />
          </>
        )}
        <Btn disabled={busy} onClick={() => void image('pdf')}>
          Save as PDF
        </Btn>
        <Btn disabled={busy} onClick={() => void image('png')}>
          Save as image
        </Btn>
      </div>
      <div ref={grid}>
        <DashGrid d={{ ...d, tiles }} data={data} edit={false} onChange={() => {}} onEdit={() => {}} onExport={(t, f) => void saveTileData(t, data, d, f)} />
      </div>
    </>
  )
}

/** The data behind the app, as files (spec: exports of transactions, balances, budgets, categories…). */
function DataExports({ data }: { data: ChartData }) {
  const all: Range = { preset: 'all' }
  const q = (source: string, dims: Query['dims'], measures: Query['measures']): Query => ({ source, dims, measures, filters: [], range: all })
  const month = { field: 'date', grain: 'month' } as const
  const fromQuery = (query: Query) => () => toTable(run(query, data.ctx, data.calcs))
  const items: { name: string; about: string; table?: () => ExportTable }[] = [
    { name: 'Transactions', about: 'Every transaction; split ones as one row per line, so amounts add up.' },
    { name: 'Account balances', about: 'Each account at the end of every month.', table: fromQuery(q('balances', [month, { field: 'account' }, { field: 'account_type' }], [{ field: 'balance' }])) },
    { name: 'Net worth history', about: 'Assets, debts, net worth and cash by month.', table: fromQuery(q('networth', [month], [{ field: 'assets' }, { field: 'liabilities' }, { field: 'net' }, { field: 'liquid' }])) },
    { name: 'Budgets', about: 'Every budget line for each period: budgeted, spent, remaining.', table: fromQuery(q('budgets', [{ field: 'budget' }, { field: 'line' }, { field: 'period', grain: 'day' }], [{ field: 'budgeted' }, { field: 'spent' }, { field: 'remaining' }])) },
    {
      name: 'Categories',
      about: 'Your categories and how they’re set up.',
      table: () => {
        const name = new Map(data.ctx.categories.map((c) => [c.id, c.name]))
        return {
          columns: [{ label: 'Category', type: 'text' }, { label: 'Parent', type: 'text' }, { label: 'Kind', type: 'text' }, { label: 'Essential', type: 'text' }, { label: 'Hidden', type: 'text' }],
          rows: data.ctx.categories.map((c) => [c.name, c.parentId === null ? null : (name.get(c.parentId) ?? null), c.kind, c.essential, c.hidden]),
        }
      },
    },
    { name: 'Recurring and subscriptions', about: 'Bills, subscriptions and income that repeat, with monthly and yearly costs.', table: fromQuery(q('recurring', [{ field: 'name' }, { field: 'kind' }, { field: 'frequency' }, { field: 'direction' }, { field: 'next', grain: 'day' }], [{ field: 'amount' }, { field: 'monthly' }, { field: 'annual' }])) },
    { name: 'Investments', about: 'Holdings by account with value and cost basis where known.', table: fromQuery(q('holdings', [{ field: 'account' }, { field: 'security' }, { field: 'ticker' }, { field: 'security_type' }], [{ field: 'value' }, { field: 'cost' }])) },
    { name: 'Debts', about: 'What you owe, the rate and the minimum payment.', table: fromQuery(q('debts', [{ field: 'account' }, { field: 'account_type' }, { field: 'next_due', grain: 'day' }], [{ field: 'owed' }, { field: 'apr' }, { field: 'minimum' }])) },
  ]
  const save = async (it: (typeof items)[number], f: Fmt) => {
    try {
      const ok = it.table ? await api.exportTable(fileName(it.name, f), f, it.table()) : await api.exportTransactions(fileName(it.name, f), f, {})
      if (ok) toast(`${it.name} exported`, 'success')
    } catch (e) {
      toast(errorMessage(e), 'error')
    }
  }
  return (
    <Card title="Export your data" className="mt-6" pad={false}>
      <p className="px-4 pt-3 text-[12.5px] text-text-2">
        Money is written as exact amounts; text that a spreadsheet could run as a formula is prefixed with an apostrophe. Bank connection details are never included. For a complete copy of everything, use a backup.
      </p>
      <ul className="divide-y divide-border">
        {items.map((it) => (
          <li key={it.name} className="flex items-center gap-3 px-4 py-2.5">
            <FileText className="size-4 shrink-0 text-text-3" />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium">{it.name}</p>
              <p className="truncate text-[12px] text-text-2">{it.about}</p>
            </div>
            <Menu>
              <MenuTrigger asChild>
                <Btn size="sm" aria-label={`Export ${it.name}`}>
                  Export
                </Btn>
              </MenuTrigger>
              <MenuContent align="end">
                {FORMATS.map(([f, label]) => (
                  <MenuItem key={f} onSelect={() => void save(it, f)}>
                    {label}
                  </MenuItem>
                ))}
              </MenuContent>
            </Menu>
          </li>
        ))}
      </ul>
    </Card>
  )
}
