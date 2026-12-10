// Cash Flow: where your cash is headed, day by day, with a calendar of expected money in and out,
// planned transactions, and what-if scenarios compared against the baseline. All projected; nothing
// here changes your records.

import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ChevronLeft, ChevronRight, Plus, Sparkles, Trash2 } from 'lucide-react'
import { EChart } from '../app/chart'
import { AccountSelect } from '../app/pickers'
import { set, toast, useApp, type Data } from '../app/store'
import * as B from '../lib/budget'
import { esc, theme } from '../lib/charts'
import { type Adjustment, type Event, type Forecast, type Planned, type Scenario, everydaySpending, forecast, parsePlanned, parseScenario, rollup } from '../lib/forecast'
import { addDays, addMonths, byMonth, dateLabel, isLiability, monthLabel, monthStart, today as todayFn } from '../lib/finance'
import { api, errorMessage } from '../lib/ipc'
import { formatCompact, formatMoney, parseMoney, toDecimal } from '../lib/money'
import { FREQ_LABEL } from '../lib/recurring'
import { fileName } from '../lib/snapshot'
import type { Frequency, Recurring } from '../lib/types'
import { Btn, Field, IconBtn, Menu, MenuContent, MenuItem, MenuTrigger, Modal, Segmented, cx, inputCls } from '../ui'
import { Card, Kpi, Page } from '../ui/page'

type Basis = 'history' | 'budget' | 'custom'
type Doc<T> = { id: string; name: string; value: T }

/** Average monthly spending over the last three full months. */
export function averageSpending(d: Data, today: string) {
  const from = addMonths(monthStart(today), -3)
  const months = byMonth(d.facts, from, addDays(monthStart(today), -1))
  return months.length ? Math.round(months.reduce((s, m) => s + m.spending, 0) / months.length) : 0
}

async function loadBudgetMonthly(today: string): Promise<number | null> {
  for (const doc of await api.getDocs<unknown>('budget')) {
    const b = B.parseBudget(doc.body)
    if (!b) continue
    const days = B.periodDays(B.periodAt(b, today))
    // Fixed lines are bills, already counted as recurring.
    return Math.round((b.lines.filter((l) => !l.fixed).reduce((s, l) => s + l.amount, 0) * 365.25) / 12 / days)
  }
  return null
}

export function CashFlow() {
  const data = useApp((s) => s.data)!
  const today = todayFn()
  const [horizon, setHorizon] = useState(180)
  const [basis, setBasis] = useState<Basis>('history')
  const [custom, setCustom] = useState('')
  const [budgetMonthly, setBudgetMonthly] = useState<number | null>(null)
  const [planned, setPlanned] = useState<Doc<Planned>[]>([])
  const [scenarios, setScenarios] = useState<Doc<Scenario>[]>([])
  const [compare, setCompare] = useState('')
  const [view, setView] = useState<'month' | 'week' | 'day'>('month')
  const [editPlanned, setEditPlanned] = useState<Doc<Planned> | 'new' | null>(null)
  const [editScenario, setEditScenario] = useState<{ id: string; s: Scenario } | null>(null)

  const loadDocs = async () => {
    const [p, s] = await Promise.all([api.getDocs<unknown>('planned'), api.getDocs<unknown>('scenario')])
    setPlanned(p.flatMap((d) => (parsePlanned(d.id, d.name, d.body) ? [{ id: d.id, name: d.name, value: parsePlanned(d.id, d.name, d.body)! }] : [])))
    setScenarios(s.flatMap((d) => (parseScenario(d.name, d.body) ? [{ id: d.id, name: d.name, value: parseScenario(d.name, d.body)! }] : [])))
  }
  useEffect(() => {
    void loadDocs().catch((e) => toast(errorMessage(e), 'error'))
    void loadBudgetMonthly(today).then(setBudgetMonthly)
  }, [data.version])

  const history = useMemo(() => everydaySpending(averageSpending(data, today), data.recurring), [data.version])
  const spendingPerMonth = basis === 'budget' && budgetMonthly !== null ? budgetMonthly : basis === 'custom' ? Math.abs(parseMoney(custom) ?? history) : history
  const input = { today, days: horizon, accounts: data.accounts, recurring: data.recurring, debtTerms: data.debtTerms, spendingPerMonth, planned: planned.map((p) => p.value) }
  const base = useMemo(() => forecast(input), [data.version, horizon, spendingPerMonth, planned])
  const alt = useMemo(() => {
    const s = scenarios.find((x) => x.id === compare)
    return s ? forecast(input, s.value) : null
  }, [data.version, horizon, spendingPerMonth, planned, scenarios, compare])
  const altName = scenarios.find((x) => x.id === compare)?.name ?? ''
  const next30 = base.days.slice(0, 30)
  const end = base.days.at(-1)!

  const exportTable = async (format: 'csv' | 'xlsx' | 'json') => {
    const rows = rollup(base.days, 'month')
    const altRows = alt ? rollup(alt.days, 'month') : []
    try {
      const ok = await api.exportTable(fileName('Cash flow forecast', format), format, {
        columns: [{ label: 'Month (projected)', type: 'date' }, { label: 'Money in', type: 'money' }, { label: 'Money out', type: 'money' }, { label: 'Cash at end', type: 'money' }, ...(alt ? [{ label: `Cash at end (${altName})`, type: 'money' as const }] : [])],
        rows: rows.map((r, i) => [r.start, r.in, r.out, r.end, ...(alt ? [altRows[i]?.end ?? null] : [])]),
      })
      if (ok) toast('Forecast exported', 'success')
    } catch (e) {
      toast(errorMessage(e), 'error')
    }
  }

  return (
    <Page
      title="Cash Flow"
      subtitle="Projected from your recurring income and bills, everyday spending and plans. Forecasts are estimates, not records."
      wide
      actions={
        <>
          <div className="w-[150px]">
            <select aria-label="How far ahead" className={inputCls} value={horizon} onChange={(e) => setHorizon(Number(e.target.value))}>
              <option value={90}>Next 3 months</option>
              <option value={180}>Next 6 months</option>
              <option value={365}>Next 12 months</option>
              <option value={730}>Next 2 years</option>
            </select>
          </div>
          <div className="w-[200px]">
            <select aria-label="Compare with a what-if" className={inputCls} value={compare} onChange={(e) => setCompare(e.target.value)}>
              <option value="">No what-if</option>
              {scenarios.map((s) => (
                <option key={s.id} value={s.id}>
                  What if: {s.name}
                </option>
              ))}
            </select>
          </div>
          <Menu>
            <MenuTrigger asChild>
              <Btn>Export</Btn>
            </MenuTrigger>
            <MenuContent align="end">
              <MenuItem onSelect={() => void exportTable('csv')}>Monthly forecast (CSV)</MenuItem>
              <MenuItem onSelect={() => void exportTable('xlsx')}>Monthly forecast (Excel)</MenuItem>
              <MenuItem onSelect={() => void exportTable('json')}>Monthly forecast (JSON)</MenuItem>
            </MenuContent>
          </Menu>
        </>
      }
    >
      {base.shortfalls.length > 0 && (
        <div role="alert" className="mb-3 flex items-start gap-2.5 rounded-xl border border-danger/40 bg-danger/5 px-4 py-2.5 text-[13px]">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" />
          <span>
            Your cash could run short around <b>{dateLabel(base.shortfalls[0].date, true)}</b> ({formatMoney(base.shortfalls[0].balance)}, projected). Lowest point: {formatMoney(base.low.balance)} on {dateLabel(base.low.date, true)}.
          </span>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Cash now" value={formatMoney(base.start)} detail="Checking and other everyday accounts" />
        <Kpi label="Lowest point (projected)" value={formatMoney(base.low.balance)} tone={base.low.balance < 0 ? 'bad' : undefined} detail={base.low.date === today ? 'Today' : dateLabel(base.low.date, true)} />
        <Kpi label={`Cash on ${dateLabel(end.date, true)}`} value={formatMoney(end.balance)} detail={`${formatMoney(end.balance - base.start, { sign: 'always' })} from today${alt ? ` · what-if: ${formatMoney(alt.days.at(-1)!.balance)}` : ''}`} />
        <Kpi label="Next 30 days" value={formatMoney(next30.reduce((s, d) => s + d.in - d.out, 0), { sign: 'always' })} detail={`${formatMoney(next30.reduce((s, d) => s + d.in, 0))} in · ${formatMoney(next30.reduce((s, d) => s + d.out, 0))} out`} />
      </div>

      <Card title="Projected cash" className="mt-3" actions={<span className="text-[11.5px] text-text-3">Projected · {alt ? `solid: as things are, dashed: ${altName}` : 'as things are'}</span>}>
        <div className="h-[280px]">
          <ForecastChart base={base} alt={alt} altName={altName} />
        </div>
      </Card>

      <div className="mt-3 grid gap-3 xl:grid-cols-[1fr_440px]">
        <Card title="By period" pad={false} actions={<Segmented label="Group by" value={view} onChange={setView} options={[{ value: 'month', label: 'Month' }, { value: 'week', label: 'Week' }, { value: 'day', label: 'Day' }]} />}>
          <PeriodTable base={base} alt={alt} altName={altName} view={view} />
        </Card>
        <Calendar base={base} today={today} />
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <Card title="Planned" pad={false} actions={<Btn size="sm" onClick={() => setEditPlanned('new')}><Plus className="size-3.5" /> Plan a transaction</Btn>}>
          {planned.length === 0 ? (
            <p className="px-4 py-5 text-[12.5px] text-text-2">Expected one-offs or new regular amounts: a tax refund, a trip, a new insurance bill. They only affect the forecast.</p>
          ) : (
            <ul className="divide-y divide-border">
              {planned.map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-4 py-2 text-[12.5px]">
                  <button type="button" className="min-w-0 flex-1 truncate text-left font-medium hover:underline" onClick={() => setEditPlanned(p)}>
                    {p.name}
                  </button>
                  <span className="text-text-2">
                    {p.value.repeat === 'once' ? dateLabel(p.value.date, true) : `${FREQ_LABEL[p.value.repeat]} from ${dateLabel(p.value.date, true)}`}
                  </span>
                  <span className={cx('w-[90px] text-right tabular', p.value.amount > 0 && 'text-success')}>{formatMoney(p.value.amount, { sign: p.value.amount > 0 ? 'always' : 'auto' })}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="What if…" pad={false}>
          <p className="px-4 pt-3 text-[12.5px] text-text-2">Try a change without touching your records, then compare it with the forecast above.</p>
          <div className="flex flex-wrap gap-1.5 px-4 py-2.5">
            {quickStarts(data, today).map((q) => (
              <Btn key={q.label} size="sm" onClick={() => setEditScenario({ id: '', s: q.make() })}>
                <Sparkles className="size-3.5" /> {q.label}
              </Btn>
            ))}
          </div>
          {scenarios.length > 0 && (
            <ul className="divide-y divide-border border-t border-border">
              {scenarios.map((s) => {
                const f = forecast(input, s.value)
                const diff = f.days.at(-1)!.balance - end.balance
                return (
                  <li key={s.id} className="flex items-center gap-3 px-4 py-2 text-[12.5px]">
                    <button type="button" className="min-w-0 flex-1 truncate text-left font-medium hover:underline" onClick={() => setEditScenario({ id: s.id, s: s.value })}>
                      {s.name}
                    </button>
                    <span className={cx('tabular', diff < 0 ? 'text-danger' : 'text-success')} title="Difference in cash at the end of the forecast">
                      {formatMoney(diff, { sign: 'always' })}
                    </span>
                    {f.shortfalls.length > 0 && <AlertTriangle className="size-3.5 text-danger" aria-label="Runs short" />}
                    <Btn size="sm" variant={compare === s.id ? 'primary' : 'secondary'} onClick={() => setCompare(compare === s.id ? '' : s.id)}>
                      {compare === s.id ? 'Comparing' : 'Compare'}
                    </Btn>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>
      </div>

      <Card title="Assumptions" className="mt-3">
        <ul className="list-disc space-y-1 pl-5 text-[12.5px] text-text-2">
          <li>Starts from the cash in your everyday accounts ({formatMoney(base.start)}) as of their last update.</li>
          <li>Recurring income, bills, subscriptions and loan payments repeat as detected or confirmed; dismissed ones and transfers between your own accounts are left out.</li>
          <li>Credit card balances already owed are paid in full on their next due date (or in two weeks if unknown). New card spending counts as cash leaving the day it’s spent.</li>
          <li className="flex flex-wrap items-center gap-2">
            <span>Everyday spending beyond bills:</span>
            <Segmented
              label="Everyday spending"
              value={basis}
              onChange={setBasis}
              options={[{ value: 'history', label: `Last 3 months (${formatCompact(history)}/mo)` }, ...(budgetMonthly !== null ? [{ value: 'budget' as const, label: `Your budget (${formatCompact(budgetMonthly)}/mo)` }] : []), { value: 'custom', label: 'My own amount' }]}
            />
            {basis === 'custom' && <input aria-label="Everyday spending per month" className={cx(inputCls, '!w-[110px]')} inputMode="decimal" value={custom} placeholder={toDecimal(history)} onChange={(e) => setCustom(e.target.value)} />}
          </li>
          <li>Interest, investment returns and taxes aren’t projected.</li>
        </ul>
      </Card>

      {editPlanned && <PlannedDialog p={editPlanned === 'new' ? null : editPlanned} close={() => setEditPlanned(null)} saved={() => (setEditPlanned(null), void loadDocs())} />}
      {editScenario && (
        <ScenarioDialog
          id={editScenario.id}
          initial={editScenario.s}
          data={data}
          today={today}
          close={() => setEditScenario(null)}
          saved={(id) => (setEditScenario(null), void loadDocs().then(() => id && setCompare(id)))}
        />
      )}
    </Page>
  )
}

function ForecastChart({ base, alt, altName }: { base: Forecast; alt: Forecast | null; altName: string }) {
  const dark = useApp((s) => s.dark)
  const opt = useMemo(() => {
    const t = theme()
    const pts = (f: Forecast) => [[base.days[0] ? addDays(base.days[0].date, -1) : '', f.start], ...f.days.map((d) => [d.date, d.balance])]
    return {
      backgroundColor: 'transparent',
      textStyle: { fontFamily: t.font, color: t.text2 },
      animation: t.motion,
      grid: { left: 8, right: 16, top: 16, bottom: 8, containLabel: true },
      tooltip: {
        trigger: 'axis',
        confine: true,
        backgroundColor: t.dark ? '#2a2a30' : '#fff',
        borderColor: t.axis,
        textStyle: { color: t.text, fontSize: 12 },
        formatter: (ps: { value: [string, number]; seriesName: string; marker: string }[]) =>
          `<b>${esc(dateLabel(ps[0].value[0], true))}</b> <span style="opacity:.6">projected</span>` + ps.map((p) => `<div>${p.marker}${esc(p.seriesName)}: <b>${esc(formatMoney(p.value[1]))}</b></div>`).join(''),
      },
      xAxis: { type: 'time', axisLine: { lineStyle: { color: t.axis } }, axisLabel: { color: t.text2, hideOverlap: true }, splitLine: { show: false } },
      yAxis: { type: 'value', axisLabel: { color: t.text2, formatter: (v: number) => formatCompact(v) }, splitLine: { lineStyle: { color: t.grid } } },
      series: [
        { name: 'As things are', type: 'line', showSymbol: false, data: pts(base), lineStyle: { width: 2, color: t.accent }, itemStyle: { color: t.accent }, areaStyle: { opacity: 0.08, color: t.accent }, markLine: { silent: true, symbol: 'none', lineStyle: { color: t.bad, type: 'dashed' }, label: { show: false }, data: [{ yAxis: 0 }] } },
        ...(alt ? [{ name: `What if: ${altName}`, type: 'line', showSymbol: false, data: pts(alt), lineStyle: { width: 2, type: 'dashed', color: t.palette[1] }, itemStyle: { color: t.palette[1] } }] : []),
      ],
    }
  }, [base, alt, altName, dark])
  return <EChart opt={opt} />
}

function PeriodTable({ base, alt, altName, view }: { base: Forecast; alt: Forecast | null; altName: string; view: 'month' | 'week' | 'day' }) {
  const rows = view === 'day' ? base.days.slice(0, 92).map((d) => ({ start: d.date, in: d.in, out: d.out, end: d.balance })) : rollup(base.days, view)
  const altRows = alt ? (view === 'day' ? alt.days.slice(0, 92).map((d) => ({ end: d.balance })) : rollup(alt.days, view)) : []
  const label = (s: string) => (view === 'month' ? monthLabel(s, true) : view === 'week' ? `Week of ${dateLabel(s)}` : dateLabel(s, true))
  return (
    <div className="max-h-[420px] overflow-auto">
      <table className="w-full text-[12.5px]">
        <thead className="sticky top-0 bg-panel">
          <tr className="border-b border-border text-text-2">
            <th className="px-4 py-2 text-left font-medium">{view === 'month' ? 'Month' : view === 'week' ? 'Week' : 'Day'}</th>
            <th className="px-2 py-2 text-right font-medium">Money in</th>
            <th className="px-2 py-2 text-right font-medium">Money out</th>
            <th className="px-2 py-2 text-right font-medium">Cash at end</th>
            {alt && <th className="px-4 py-2 text-right font-medium">{altName}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.start} className="border-b border-border last:border-0">
              <td className="px-4 py-1.5">{label(r.start)}</td>
              <td className="px-2 py-1.5 text-right tabular text-success">{r.in ? formatMoney(r.in) : ''}</td>
              <td className="px-2 py-1.5 text-right tabular">{formatMoney(r.out)}</td>
              <td className={cx('px-2 py-1.5 text-right font-medium tabular', r.end < 0 && 'text-danger')}>{formatMoney(r.end)}</td>
              {alt && <td className={cx('px-4 py-1.5 text-right tabular', (altRows[i]?.end ?? 0) < 0 && 'text-danger')}>{altRows[i] ? formatMoney(altRows[i].end) : ''}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="px-4 py-2 text-[11.5px] text-text-3">Projected. Money out includes everyday spending spread evenly across the days.</p>
    </div>
  )
}

const EVENT_STYLE: Record<Event['kind'], string> = { income: 'bg-success/15 text-success', bill: 'bg-hover', subscription: 'bg-accent-soft text-accent-ink', loan: 'bg-hover', other: 'bg-hover', card: 'bg-warn/15', planned: 'bg-[var(--chart-5)]/15', 'what-if': 'bg-hover' }

/** A month calendar of expected paychecks, bills, subscriptions and planned amounts. */
function Calendar({ base, today }: { base: Forecast; today: string }) {
  const [month, setMonth] = useState(monthStart(today))
  const lastMonth = monthStart(base.days.at(-1)!.date)
  const first = new Date(`${month}T12:00:00Z`)
  const lead = (first.getUTCDay() + 6) % 7
  const days = new Date(first.getUTCFullYear(), first.getUTCMonth() + 1, 0).getDate()
  const byDay = new Map<string, Event[]>()
  for (const e of base.events) if (e.date.startsWith(month.slice(0, 7))) byDay.set(e.date, [...(byDay.get(e.date) ?? []), e])
  return (
    <Card
      title={`Calendar · ${monthLabel(month, true)}`}
      actions={
        <>
          <IconBtn label="Previous month" size="sm" disabled={month <= monthStart(today)} onClick={() => setMonth(addMonths(month, -1))}>
            <ChevronLeft className="size-4" />
          </IconBtn>
          <IconBtn label="Next month" size="sm" disabled={month >= lastMonth} onClick={() => setMonth(addMonths(month, 1))}>
            <ChevronRight className="size-4" />
          </IconBtn>
        </>
      }
    >
      <div className="grid grid-cols-7 gap-px text-[11px]">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <div key={d} className="pb-1 text-center font-medium text-text-3">
            {d}
          </div>
        ))}
        {Array.from({ length: lead }, (_, i) => (
          <div key={`x${i}`} />
        ))}
        {Array.from({ length: days }, (_, i) => {
          const date = `${month.slice(0, 8)}${String(i + 1).padStart(2, '0')}`
          const evs = byDay.get(date) ?? []
          return (
            <div key={date} className={cx('min-h-[58px] rounded-md border p-0.5', date === today ? 'border-accent' : 'border-border', date < today && 'opacity-50')} title={evs.map((e) => `${e.name}: ${formatMoney(e.amount)}`).join('\n')}>
              <p className="px-0.5 text-text-3">{i + 1}</p>
              {evs.slice(0, 3).map((e, k) => (
                <p key={k} className={cx('truncate rounded px-0.5 leading-[15px]', EVENT_STYLE[e.kind])}>
                  {e.name}
                </p>
              ))}
              {evs.length > 3 && <p className="px-0.5 text-text-3">+{evs.length - 3} more</p>}
            </div>
          )
        })}
      </div>
      <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-text-3">
        <span><i className="mr-1 inline-block size-2 rounded-sm bg-success/40" />Income</span>
        <span><i className="mr-1 inline-block size-2 rounded-sm bg-accent-soft" />Subscriptions</span>
        <span><i className="mr-1 inline-block size-2 rounded-sm bg-hover" />Bills and loans</span>
        <span><i className="mr-1 inline-block size-2 rounded-sm bg-warn/30" />Card balances</span>
        <span>Projected; hover a day for amounts.</span>
      </p>
    </Card>
  )
}

function MoneyFields({ amount, setAmount, dir, setDir }: { amount: string; setAmount: (v: string) => void; dir: 'out' | 'in'; setDir: (d: 'out' | 'in') => void }) {
  return (
    <div className="flex gap-1.5">
      <div className="w-[120px] shrink-0">
        <select aria-label="Direction" className={inputCls} value={dir} onChange={(e) => setDir(e.target.value as 'out' | 'in')}>
          <option value="out">Money out</option>
          <option value="in">Money in</option>
        </select>
      </div>
      <input aria-label="Amount" className={inputCls} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
    </div>
  )
}

function RepeatSelect({ value, onChange }: { value: 'once' | Frequency; onChange: (v: 'once' | Frequency) => void }) {
  return (
    <select aria-label="Repeats" className={inputCls} value={value} onChange={(e) => onChange(e.target.value as 'once' | Frequency)}>
      <option value="once">Once</option>
      {(Object.keys(FREQ_LABEL) as Frequency[]).map((f) => (
        <option key={f} value={f}>
          {FREQ_LABEL[f]}
        </option>
      ))}
    </select>
  )
}

function PlannedDialog({ p, close, saved }: { p: Doc<Planned> | null; close: () => void; saved: () => void }) {
  const [name, setName] = useState(p?.name ?? '')
  const [date, setDate] = useState(p?.value.date ?? addDays(todayFn(), 7))
  const [repeat, setRepeat] = useState<Planned['repeat']>(p?.value.repeat ?? 'once')
  const [dir, setDir] = useState<'out' | 'in'>(p && p.value.amount > 0 ? 'in' : 'out')
  const [amount, setAmount] = useState(p ? toDecimal(Math.abs(p.value.amount)) : '')
  const cents = parseMoney(amount)
  const ok = name.trim() && date && cents
  const run = async (f: () => Promise<unknown>) => {
    try {
      await f()
      saved()
    } catch (e) {
      toast(errorMessage(e), 'error')
    }
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={p ? 'Planned transaction' : 'Plan a transaction'}
      description="Only the forecast uses this. Nothing is added to your transactions."
      width={480}
      footer={
        <>
          {p && (
            <Btn variant="ghost" className="mr-auto" onClick={() => void run(() => api.deleteDoc(p.id))}>
              Delete
            </Btn>
          )}
          <Btn onClick={close}>Cancel</Btn>
          <Btn variant="primary" disabled={!ok} onClick={() => void run(() => api.saveDoc({ id: p?.id ?? '', kind: 'planned', name: name.trim(), body: { date, repeat, amount: dir === 'out' ? -Math.abs(cents!) : Math.abs(cents!) } }))}>
            Save
          </Btn>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2">
          <Field label="What">
            <input className={inputCls} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="e.g. Tax refund" autoFocus />
          </Field>
        </div>
        <Field label="Date">
          <input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Repeats">
          <RepeatSelect value={repeat} onChange={setRepeat} />
        </Field>
        <div className="col-span-2">
          <Field label="Amount">
            <MoneyFields amount={amount} setAmount={setAmount} dir={dir} setDir={setDir} />
          </Field>
        </div>
      </div>
    </Modal>
  )
}

/** One-click starting points for the spec's what-if examples; each opens in the editor to adjust. */
function quickStarts(d: Data, today: string): { label: string; make: () => Scenario }[] {
  const active = d.recurring.filter((r) => r.status !== 'dismissed')
  const biggest = (pred: (r: Recurring) => boolean) => active.filter(pred).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))[0]
  const rent = active.find((r) => /rent|mortgage/i.test(r.name)) ?? biggest((r) => r.kind === 'bill')
  const income = biggest((r) => r.kind === 'income')
  const card = d.accounts.find((a) => !a.closed && isLiability(a.kind) && (a.balanceCurrent ?? 0) > 0)
  const next = addMonths(monthStart(today), 1)
  return [
    { label: 'Salary up 5%', make: () => ({ name: 'Salary up 5%', adjustments: [{ kind: 'income_pct', pct: 5 }] }) },
    ...(rent ? [{ label: `${rent.name} up $300`, make: (): Scenario => ({ name: `${rent.name} up $300`, adjustments: [{ kind: 'change', recurringId: rent.id, amount: rent.amount - 30_000 }] }) }] : []),
    { label: 'Buy a car', make: () => ({ name: 'Buy a car', adjustments: [{ kind: 'add', name: 'Car down payment', date: addDays(today, 30), amount: -500_000, repeat: 'once' }, { kind: 'add', name: 'Car payment', date: addMonths(next, 1), amount: -45_000, repeat: 'monthly' }] }) },
    { label: 'Cancel subscriptions', make: () => ({ name: 'Cancel subscriptions', adjustments: active.filter((r) => r.kind === 'subscription').map((r) => ({ kind: 'stop' as const, recurringId: r.id })) }) },
    { label: 'Save $500 more a month', make: () => ({ name: 'Save $500 more a month', adjustments: [{ kind: 'add', name: 'Extra savings', date: next, amount: -50_000, repeat: 'monthly' }] }) },
    ...(card ? [{ label: `Pay off ${card.name} now`, make: (): Scenario => ({ name: `Pay off ${card.name} now`, adjustments: [{ kind: 'payoff', accountId: card.id, date: addDays(today, 3) }] }) }] : []),
    ...(income ? [{ label: `Lose ${income.name}`, make: (): Scenario => ({ name: `Lose ${income.name}`, adjustments: [{ kind: 'stop', recurringId: income.id }] }) }] : []),
  ]
}

const ADJ_LABEL: Record<Adjustment['kind'], string> = { income_pct: 'Change income by a percentage', change: 'Change a recurring amount', stop: 'Stop a recurring payment or income', add: 'Add an amount', payoff: 'Pay off a card or loan early' }

function ScenarioDialog({ id, initial, data, today, close, saved }: { id: string; initial: Scenario; data: Data; today: string; close: () => void; saved: (id: string) => void }) {
  const [name, setName] = useState(initial.name)
  const [adj, setAdj] = useState<Adjustment[]>(initial.adjustments)
  const series = data.recurring.filter((r) => r.status !== 'dismissed' && r.kind !== 'transfer')
  const debts = data.accounts.filter((a) => !a.closed && isLiability(a.kind))
  const upd = (i: number, a: Adjustment) => setAdj(adj.map((x, j) => (j === i ? a : x)))
  const fresh = (k: Adjustment['kind']): Adjustment =>
    k === 'income_pct' ? { kind: k, pct: 5 } : k === 'change' ? { kind: k, recurringId: series[0]?.id ?? 0, amount: series[0]?.amount ?? 0 } : k === 'stop' ? { kind: k, recurringId: series[0]?.id ?? 0 } : k === 'add' ? { kind: k, name: '', date: addDays(today, 7), amount: -10_000, repeat: 'once' } : { kind: k, accountId: debts[0]?.id ?? '', date: addDays(today, 7) }
  const ok = name.trim() && adj.length > 0 && adj.every((a) => (a.kind === 'add' ? a.name.trim() && a.amount !== 0 : a.kind === 'payoff' ? !!a.accountId : a.kind === 'change' || a.kind === 'stop' ? series.some((r) => r.id === a.recurringId) : true))
  const run = async (f: () => Promise<string>) => {
    try {
      saved(await f())
    } catch (e) {
      toast(errorMessage(e), 'error')
    }
  }
  const seriesSelect = (value: number, onChange: (id: number) => void) => (
    <select aria-label="Recurring payment" className={inputCls} value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {series.map((r) => (
        <option key={r.id} value={r.id}>
          {r.name} ({formatMoney(r.amount)} {FREQ_LABEL[r.frequency].toLowerCase()})
        </option>
      ))}
    </select>
  )
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={id ? `What if: ${initial.name}` : 'New what-if'}
      description="Changes here apply only to this projection. Your accounts, transactions and budgets stay as they are."
      width={640}
      footer={
        <>
          {id && (
            <Btn variant="ghost" className="mr-auto" onClick={() => void run(async () => (await api.deleteDoc(id), ''))}>
              Delete
            </Btn>
          )}
          <Btn onClick={close}>Cancel</Btn>
          <Btn variant="primary" disabled={!ok} onClick={() => void run(async () => (await api.saveDoc({ id, kind: 'scenario', name: name.trim(), body: { adjustments: adj } })).id)}>
            Save and compare
          </Btn>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Name">
          <input className={inputCls} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </Field>
        {adj.map((a, i) => (
          <div key={i} className="rounded-lg border border-border p-2.5">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-[12px] font-medium text-text-2">{ADJ_LABEL[a.kind]}</p>
              <IconBtn label="Remove this change" size="sm" onClick={() => setAdj(adj.filter((_, j) => j !== i))}>
                <Trash2 className="size-3.5" />
              </IconBtn>
            </div>
            {a.kind === 'income_pct' && (
              <div className="flex items-center gap-2 text-[12.5px]">
                <input aria-label="Percent" className={cx(inputCls, '!w-[90px]')} inputMode="decimal" value={a.pct} onChange={(e) => upd(i, { ...a, pct: Math.max(-100, Math.min(1000, Number(e.target.value) || 0)) })} />
                <span className="text-text-2">% on every recurring income (negative for a cut)</span>
              </div>
            )}
            {a.kind === 'change' && (
              <div className="grid grid-cols-[1fr_150px] gap-2">
                {seriesSelect(a.recurringId, (rid) => upd(i, { ...a, recurringId: rid, amount: series.find((r) => r.id === rid)?.amount ?? a.amount }))}
                <input aria-label="New amount each time" className={inputCls} inputMode="decimal" defaultValue={toDecimal(Math.abs(a.amount))} onChange={(e) => {
                  const c = parseMoney(e.target.value)
                  const r = series.find((x) => x.id === a.recurringId)
                  if (c !== null) upd(i, { ...a, amount: (r && r.amount > 0 ? 1 : -1) * Math.abs(c) })
                }} />
              </div>
            )}
            {a.kind === 'stop' && seriesSelect(a.recurringId, (rid) => upd(i, { ...a, recurringId: rid }))}
            {a.kind === 'add' && (
              <div className="grid grid-cols-2 gap-2">
                <input aria-label="What" className={inputCls} value={a.name} maxLength={100} placeholder="e.g. New car payment" onChange={(e) => upd(i, { ...a, name: e.target.value })} />
                <input aria-label="Starting" type="date" className={inputCls} value={a.date} onChange={(e) => e.target.value && upd(i, { ...a, date: e.target.value })} />
                <RepeatSelect value={a.repeat} onChange={(repeat) => upd(i, { ...a, repeat })} />
                <MoneyFields amount={toDecimal(Math.abs(a.amount))} setAmount={(v) => upd(i, { ...a, amount: (a.amount > 0 ? 1 : -1) * Math.abs(parseMoney(v) ?? 0) })} dir={a.amount > 0 ? 'in' : 'out'} setDir={(dir) => upd(i, { ...a, amount: (dir === 'in' ? 1 : -1) * Math.abs(a.amount) })} />
              </div>
            )}
            {a.kind === 'payoff' && (
              <div className="grid grid-cols-[1fr_150px] gap-2">
                <AccountSelect label="Card or loan" value={a.accountId} onChange={(acc) => acc && upd(i, { ...a, accountId: acc })} />
                <input aria-label="Pay on" type="date" className={inputCls} value={a.date} onChange={(e) => e.target.value && upd(i, { ...a, date: e.target.value })} />
                <div className="col-span-2">
                  <select aria-label="Payment that stops" className={inputCls} value={a.stopRecurringId ?? ''} onChange={(e) => upd(i, { ...a, stopRecurringId: e.target.value ? Number(e.target.value) : undefined })}>
                    <option value="">No regular payment stops</option>
                    {series.filter((r) => r.amount < 0).map((r) => (
                      <option key={r.id} value={r.id}>
                        Stops: {r.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </div>
        ))}
        <div className="w-[300px]">
          <select aria-label="Add a change" className={inputCls} value="" onChange={(e) => e.target.value && setAdj([...adj, fresh(e.target.value as Adjustment['kind'])])}>
            <option value="">Add a change…</option>
            {(Object.keys(ADJ_LABEL) as Adjustment['kind'][]).map((k) => (
              <option key={k} value={k} disabled={(k === 'payoff' && !debts.length) || ((k === 'change' || k === 'stop') && !series.length)}>
                {ADJ_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
      </div>
    </Modal>
  )
}

/** Raises a notification when the baseline forecast runs short in the next 30 days. */
export function useForecastAlerts() {
  const version = useApp((s) => s.data?.version)
  useEffect(() => {
    const d = useApp.getState().data
    if (!d) return
    void (async () => {
      const today = todayFn()
      const planned = (await api.getDocs<unknown>('planned')).flatMap((x) => parsePlanned(x.id, x.name, x.body) ?? [])
      const f = forecast({ today, days: 30, accounts: d.accounts, recurring: d.recurring, debtTerms: d.debtTerms, spendingPerMonth: everydaySpending(averageSpending(d, today), d.recurring), planned })
      const s = f.shortfalls[0]
      if (!s) return
      await api.notify('forecast', `shortfall:${s.date.slice(0, 7)}`, `Cash could run short around ${dateLabel(s.date, true)}`, `The forecast shows ${formatMoney(s.balance)} on ${dateLabel(s.date, true)}. It’s a projection from your recurring bills and usual spending; see Cash Flow.`)
      const notifications = await api.getNotifications()
      set((st) => (st.data ? { data: { ...st.data, notifications } } : {}))
    })().catch(() => {})
  }, [version])
}
