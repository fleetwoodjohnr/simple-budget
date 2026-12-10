// Budgets: lines per category, merchant or account for a period, with progress, rollover, envelope
// moves, zero-based "left to assign", suggestions from past spending, templates and alerts.
// The arithmetic lives in lib/budget.ts.

import { useEffect, useMemo, useState } from 'react'
import { ArrowLeftRight, ChevronLeft, ChevronRight, PiggyBank, Plus, Settings2 } from 'lucide-react'
import { set, toast, useApp, type Data } from '../app/store'
import { AccountSelect, CategorySelect } from '../app/pickers'
import { api, errorMessage } from '../lib/ipc'
import * as B from '../lib/budget'
import { addMonths, dateLabel, monthEnd, monthLabel, monthStart, today as todayFn } from '../lib/finance'
import { formatMoney, parseMoney, toDecimal } from '../lib/money'
import { categoryIndex } from '../lib/names'
import type { Doc, Facts } from '../lib/types'
import { Btn, Field, IconBtn, Modal, Segmented, Switch, cx, inputCls } from '../ui'
import { Card, Empty, Kpi, Page } from '../ui/page'

type Loaded = { doc: Doc<unknown>; b: B.Budget }
type Dlg = { kind: 'new' } | { kind: 'settings' } | { kind: 'line'; line?: B.Line; target?: B.Target } | { kind: 'move'; from: string }

const firstDate = (f: Facts) => f.date.reduce<string | null>((m, d) => (m === null || d < m ? d : m), null)
const newId = () => crypto.randomUUID()
const money = (c: number) => formatMoney(c)

function labeller(d: Pick<Data, 'categories' | 'merchants' | 'accounts'>) {
  const ci = categoryIndex(d.categories)
  const merchants = new Map(d.merchants.map((m) => [m.id, m.name]))
  const accounts = new Map(d.accounts.map((a) => [a.id, a.name]))
  return {
    label: (t: B.Target) => ('category' in t ? ci.path(t.category) : 'merchant' in t ? (merchants.get(t.merchant) ?? 'Unknown merchant') : (accounts.get(t.account) ?? 'Unknown account')),
    color: (t: B.Target) => ('category' in t ? ci.color(t.category) : 'var(--text-3)'),
    kind: (t: B.Target) => ('category' in t ? null : 'merchant' in t ? 'Merchant' : 'Account'),
  }
}

function periodLabel(p: B.Period) {
  if (p.start.endsWith('-01-01') && p.end.endsWith('-12-31') && p.start.slice(0, 4) === p.end.slice(0, 4)) return p.start.slice(0, 4)
  if (p.start === monthStart(p.start) && p.end === monthEnd(p.start)) return monthLabel(p.start, true)
  return `${dateLabel(p.start)} – ${dateLabel(p.end, true)}`
}

export function Budgets() {
  const data = useApp((s) => s.data)!
  const { facts, categories, version } = data
  const [list, setList] = useState<Loaded[] | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const [at, setAt] = useState<string | null>(null)
  const [dlg, setDlg] = useState<Dlg | null>(null)
  const today = todayFn()

  useEffect(() => {
    api
      .getDocs<unknown>('budget')
      .then((docs) => {
        const ok: Loaded[] = []
        for (const doc of docs) {
          const b = B.parseBudget(doc.body)
          if (b) ok.push({ doc, b })
          else toast(`The budget “${doc.name}” couldn’t be read, so it’s hidden.`, 'error')
        }
        setList(ok)
      })
      .catch((e) => toast(errorMessage(e), 'error'))
  }, [version])

  const cur = list?.find((l) => l.doc.id === sel) ?? list?.[0] ?? null
  const first = useMemo(() => firstDate(facts), [version])
  const names = useMemo(() => labeller(data), [version])
  const period = cur ? B.periodAt(cur.b, at ?? today) : null
  const st = useMemo(() => (cur && period ? B.status(cur.b, facts, categories, period, today, first) : null), [cur, period?.start, period?.end, version, today])
  const suggestions = useMemo(() => {
    if (!cur) return null
    const have = new Set([...cur.b.lines.map((l) => B.targetKey(l.target)), ...cur.b.rejected])
    const targets = categories.filter((c) => c.parentId === null && c.kind === 'expense' && !c.hidden && !have.has(`c${c.id}`)).map((c) => ({ category: c.id }))
    return B.recommend(cur.b, facts, categories, targets, today, first)?.filter((r) => r.amount > 0) ?? null
  }, [cur, version, today])

  const save = async (b: B.Budget, name = cur!.doc.name, id = cur!.doc.id) => {
    try {
      const doc = await api.saveDoc<B.Budget>({ id, kind: 'budget', name, body: b })
      setList((ls) => [...(ls ?? []).filter((x) => x.doc.id !== doc.id), { doc: doc as Doc<unknown>, b }].sort((x, y) => x.doc.sort - y.doc.sort || x.doc.name.localeCompare(y.doc.name)))
      setSel(doc.id)
      return true
    } catch (e) {
      toast(errorMessage(e), 'error')
      return false
    }
  }

  if (!list) return <Page title="Budgets">{null}</Page>
  if (!cur || !st || !period)
    return (
      <Page title="Budgets">
        <Card>
          <Empty icon={<PiggyBank />} title="No budget yet" action={<Btn variant="primary" onClick={() => setDlg({ kind: 'new' })}>Create a budget</Btn>}>
            A budget sets an amount per category, merchant or account for each week, month, paycheck or year. Simple Budget can suggest amounts from your past spending.
          </Empty>
        </Card>
        {dlg?.kind === 'new' && <BudgetDialog close={() => setDlg(null)} save={(b, name) => save(b, name, '')} />}
      </Page>
    )

  const b = cur.b
  const left = st.budgeted - st.actual
  const zero = b.method !== 'standard'
  return (
    <Page
      title="Budgets"
      subtitle={cur.doc.name}
      actions={
        <>
          {list.length > 1 && (
            <select aria-label="Budget" className={cx(inputCls, 'w-[200px]')} value={cur.doc.id} onChange={(e) => (setSel(e.target.value), setAt(null))}>
              {list.map((l) => (
                <option key={l.doc.id} value={l.doc.id}>
                  {l.doc.name}
                </option>
              ))}
            </select>
          )}
          <Btn onClick={() => setDlg({ kind: 'settings' })}>
            <Settings2 className="size-4" /> Budget settings
          </Btn>
          <Btn onClick={() => setDlg({ kind: 'new' })}>New budget</Btn>
          <Btn variant="primary" onClick={() => setDlg({ kind: 'line' })}>
            <Plus className="size-4" /> Add a line
          </Btn>
        </>
      }
    >
      <div className="mb-4 flex items-center gap-2">
        {B.canShift(b) && (
          <IconBtn label="Previous period" onClick={() => setAt(B.shiftPeriod(b, period, -1).start)}>
            <ChevronLeft className="size-4" />
          </IconBtn>
        )}
        <span className="min-w-[190px] text-center text-[14.5px] font-semibold">{periodLabel(period)}</span>
        {B.canShift(b) && (
          <IconBtn label="Next period" onClick={() => setAt(B.shiftPeriod(b, period, 1).start)}>
            <ChevronRight className="size-4" />
          </IconBtn>
        )}
        {!st.current && B.canShift(b) && (
          <Btn size="sm" variant="ghost" onClick={() => setAt(null)}>
            Back to now
          </Btn>
        )}
        <div className="flex-1" />
        <span className="text-[12.5px] text-text-2">{st.current ? `Day ${st.elapsed} of ${st.total}` : st.elapsed ? 'Finished' : 'Not started'}</span>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Budgeted" value={money(st.budgeted)} detail={`${b.lines.length} line${b.lines.length === 1 ? '' : 's'}`} />
        <Kpi label="Spent" value={money(st.actual)} detail={st.other ? `Plus ${money(st.other)} outside the budget` : 'Everything is in a line'} />
        <Kpi label={left >= 0 ? 'Left' : 'Over'} value={money(Math.abs(left))} tone={left < 0 ? 'bad' : undefined} detail={st.current ? `${st.total - st.elapsed + 1} days to go, counting today` : undefined} />
        {zero ? (
          <Kpi label="Left to assign" value={money(st.toAssign)} tone={st.toAssign < 0 ? 'bad' : st.toAssign === 0 ? 'good' : undefined} detail={st.toAssign === 0 ? 'Every dollar has a job' : `Of ${money(b.income)} planned income`} />
        ) : (
          <Kpi label="Projected spending" value={money(st.lines.reduce((t, l) => t + l.projected, 0))} detail={st.current ? 'At the pace so far' : 'For the whole period'} />
        )}
      </div>

      <Card title="Lines" pad={false}>
        {st.lines.length === 0 && <p className="px-4 py-6 text-center text-[13px] text-text-2">No lines yet. Add one, or accept the suggestions below.</p>}
        {st.lines.map((l) => {
          const t = l.line.target
          return (
            <div key={l.line.id} className="grid grid-cols-[minmax(150px,1.2fr)_minmax(160px,2fr)_130px_110px_36px] items-center gap-4 border-b border-border px-4 py-2.5 last:border-0">
              <button type="button" className="flex min-w-0 items-center gap-2 text-left" onClick={() => setDlg({ kind: 'line', line: l.line })}>
                <span className="size-2 shrink-0 rounded-full" style={{ background: names.color(t) }} />
                <span className="truncate text-[13.5px] font-medium hover:underline">{names.label(t)}</span>
                {names.kind(t) && <span className="shrink-0 text-[11px] text-text-3">{names.kind(t)}</span>}
              </button>
              <div>
                <Bar used={l.used} over={l.remaining < 0} expected={l.expected !== null && l.budgeted > 0 ? l.expected / l.budgeted : null} />
                <p className="mt-1 truncate text-[11.5px] text-text-3">
                  {[st.current && `On pace for ${money(l.projected)}`, l.average !== null && `usually ${money(l.average)}`, l.carried !== 0 && `${l.carried > 0 ? '+' : '−'}${money(Math.abs(l.carried))} carried`, l.moved !== 0 && `${l.moved > 0 ? '+' : '−'}${money(Math.abs(l.moved))} moved`, l.line.fixed && 'fixed bill']
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <span className="whitespace-nowrap text-right text-[13px] tabular">
                {money(l.actual)} <span className="text-text-3">of {money(l.budgeted)}</span>
              </span>
              <span className={cx('text-right text-[13px] tabular', l.remaining < 0 && 'text-danger')}>
                {l.remaining >= 0 ? `${money(l.remaining)} left` : `${money(-l.remaining)} over`}
                {l.daily !== null && l.remaining > 0 && <span className="block text-[11.5px] text-text-3">{money(l.daily)} a day</span>}
              </span>
              {b.method === 'envelope' ? (
                <IconBtn label={`Move money from ${names.label(t)}`} size="sm" onClick={() => setDlg({ kind: 'move', from: l.line.id })}>
                  <ArrowLeftRight className="size-3.5" />
                </IconBtn>
              ) : (
                <span />
              )}
            </div>
          )
        })}
        {st.other > 0 && (
          <div className="grid grid-cols-[minmax(150px,1.2fr)_minmax(160px,2fr)_130px_110px_36px] items-center gap-4 bg-panel-2 px-4 py-2.5 text-[13px] text-text-2">
            <span>Everything else</span>
            <span className="text-[11.5px] text-text-3">Spending that no line covers</span>
            <span className="text-right tabular">{money(st.other)}</span>
            <span />
            <span />
          </div>
        )}
      </Card>

      {suggestions === null ? (
        <p className="mt-4 text-[12.5px] text-text-3">Suggestions appear once there are at least 3 full months of transactions.</p>
      ) : (
        suggestions.length > 0 && (
          <Card title="Suggestions from your spending" className="mt-4" pad={false}>
            {suggestions.map((r) => (
              <div key={B.targetKey(r.target)} className="flex items-center gap-4 border-b border-border px-4 py-2.5 last:border-0">
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] font-medium">
                    {names.label(r.target)} <span className="ml-1 tabular">{money(r.amount)}</span>
                  </p>
                  <p className="text-[11.5px] text-text-3">
                    {r.explain}
                    {r.steady && ' About the same every month, so it’s added as a fixed bill.'}
                  </p>
                </div>
                <Btn size="sm" variant="primary" onClick={() => save({ ...b, lines: [...b.lines, { id: newId(), target: r.target, amount: r.amount, fixed: r.steady, rollover: false }] })}>
                  Add
                </Btn>
                <Btn size="sm" onClick={() => setDlg({ kind: 'line', target: r.target })}>
                  Edit
                </Btn>
                <Btn size="sm" variant="ghost" onClick={() => save({ ...b, rejected: [...b.rejected, B.targetKey(r.target)] })}>
                  Not now
                </Btn>
              </div>
            ))}
          </Card>
        )
      )}

      {dlg?.kind === 'new' && <BudgetDialog close={() => setDlg(null)} save={(nb, name) => save(nb, name, '')} />}
      {dlg?.kind === 'settings' && (
        <BudgetDialog
          current={cur}
          close={() => setDlg(null)}
          save={(nb, name) => save(nb, name)}
          remove={async () => {
            try {
              await api.deleteDoc(cur.doc.id)
              setList((ls) => (ls ?? []).filter((x) => x.doc.id !== cur.doc.id))
              setSel(null)
              setDlg(null)
              toast('Budget deleted')
            } catch (e) {
              toast(errorMessage(e), 'error')
            }
          }}
        />
      )}
      {dlg?.kind === 'line' && <LineDialog b={b} line={dlg.line} target={dlg.target} first={first} close={() => setDlg(null)} save={save} />}
      {dlg?.kind === 'move' && <MoveDialog b={b} from={dlg.from} period={period} st={st} close={() => setDlg(null)} save={save} />}
    </Page>
  )
}

function Bar({ used, over, expected }: { used: number; over: boolean; expected: number | null }) {
  return (
    <div className="relative h-2 rounded-full bg-hover" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(999, Math.round(used * 100))} aria-label="Spent">
      <div className={cx('h-full rounded-full', over ? 'bg-danger' : used > 0.9 ? 'bg-warn' : 'bg-accent')} style={{ width: `${Math.min(1, used) * 100}%` }} />
      {expected !== null && <div className="absolute -top-0.5 h-3 w-[2px] rounded bg-text-2" style={{ left: `${Math.min(1, expected) * 100}%` }} title="Where steady spending would be today" />}
    </div>
  )
}

function MoneyField({ label, value, set: setV, hint }: { label: string; value: string; set: (v: string) => void; hint?: React.ReactNode }) {
  return (
    <Field label={label} hint={hint}>
      <input className={cx(inputCls, 'tabular')} inputMode="decimal" placeholder="0.00" value={value} onChange={(e) => setV(e.target.value)} />
    </Field>
  )
}

function LineDialog({ b, line, target: initial, first, close, save }: { b: B.Budget; line?: B.Line; target?: B.Target; first: string | null; close: () => void; save: (b: B.Budget) => Promise<boolean> }) {
  const data = useApp((s) => s.data)!
  const [kind, setKind] = useState<'category' | 'merchant' | 'account'>(line ? (Object.keys(line.target)[0] as 'category') : initial ? (Object.keys(initial)[0] as 'category') : 'category')
  const [cat, setCat] = useState<number | null>(line && 'category' in line.target ? line.target.category : initial && 'category' in initial ? initial.category : null)
  const [merchant, setMerchant] = useState<number | null>(line && 'merchant' in line.target ? line.target.merchant : null)
  const [account, setAccount] = useState<string | null>(line && 'account' in line.target ? line.target.account : null)
  const target: B.Target | null = kind === 'category' ? (cat === null ? null : { category: cat }) : kind === 'merchant' ? (merchant === null ? null : { merchant }) : account === null ? null : { account }
  const rec = useMemo(() => (target ? B.recommend(b, data.facts, data.categories, [target], todayFn(), first)?.[0] : undefined), [target && B.targetKey(target)])
  const [amount, setAmount] = useState(line ? toDecimal(line.amount) : '')
  const [fixed, setFixed] = useState(line?.fixed ?? false)
  const [rollover, setRollover] = useState(line?.rollover ?? false)
  useEffect(() => {
    if (!line && rec && !amount) setAmount(toDecimal(rec.amount))
  }, [rec])
  const cents = parseMoney(amount)
  const taken = target !== null && b.lines.some((l) => l.id !== line?.id && B.targetKey(l.target) === B.targetKey(target))
  const ok = target !== null && cents !== null && cents >= 0 && !taken
  const merchants = useMemo(() => [...data.merchants].sort((x, y) => x.name.localeCompare(y.name)), [data.merchants])

  const submit = async () => {
    if (!ok) return
    const next: B.Line = { id: line?.id ?? newId(), target: target!, amount: Math.abs(cents!), fixed, rollover }
    if (await save({ ...b, lines: line ? b.lines.map((l) => (l.id === line.id ? next : l)) : [...b.lines, next] })) close()
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={line ? 'Edit line' : 'Add a line'}
      width={500}
      footer={
        <>
          {line && (
            <Btn variant="ghost" className="mr-auto" onClick={async () => (await save({ ...b, lines: b.lines.filter((l) => l.id !== line.id) })) && close()}>
              Remove line
            </Btn>
          )}
          <Btn onClick={close}>Cancel</Btn>
          <Btn variant="primary" disabled={!ok} onClick={submit}>
            {line ? 'Save' : 'Add'}
          </Btn>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        {!line && (
          <Segmented
            label="Budget for"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'category', label: 'Category' },
              { value: 'merchant', label: 'Merchant' },
              { value: 'account', label: 'Account' },
            ]}
          />
        )}
        {kind === 'category' && (
          <Field label="Category" hint="A top-level category includes its subcategories, except ones with their own line.">
            <CategorySelect label="Category" none={null} value={cat} onChange={setCat} />
          </Field>
        )}
        {kind === 'merchant' && (
          <Field label="Merchant" hint="Counts before any category line.">
            <select className={inputCls} value={merchant ?? ''} onChange={(e) => setMerchant(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Choose…</option>
              {merchants.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {kind === 'account' && (
          <Field label="Account" hint="Counts spending from this account that no category or merchant line covers.">
            <AccountSelect label="Account" none="Choose…" value={account} onChange={setAccount} />
          </Field>
        )}
        {taken && <p className="text-[12.5px] text-danger">This budget already has a line for that.</p>}
        <MoneyField
          label="Amount per period"
          value={amount}
          set={setAmount}
          hint={
            rec ? (
              <>
                {rec.explain}{' '}
                <button type="button" className="text-accent-ink hover:underline" onClick={() => setAmount(toDecimal(rec.amount))}>
                  Use {formatMoney(rec.amount)}
                </button>
              </>
            ) : target ? (
              'No suggestion: it takes 3 full months of history.'
            ) : undefined
          }
        />
        <label className="flex items-center justify-between gap-3 text-[13px]">
          <span>
            Fixed bill
            <span className="block text-[11.5px] text-text-3">The same amount each period, like rent. Projected as the full amount.</span>
          </span>
          <Switch checked={fixed} onChange={setFixed} label="Fixed bill" />
        </label>
        <label className="flex items-center justify-between gap-3 text-[13px]">
          <span>
            Roll over
            <span className="block text-[11.5px] text-text-3">Carry what’s left, or what was overspent, into the next period.</span>
          </span>
          <Switch checked={rollover} onChange={setRollover} label="Roll over" />
        </label>
      </form>
    </Modal>
  )
}

function MoveDialog({ b, from, period, st, close, save }: { b: B.Budget; from: string; period: B.Period; st: B.Status; close: () => void; save: (b: B.Budget) => Promise<boolean> }) {
  const data = useApp((s) => s.data)!
  const names = useMemo(() => labeller(data), [data.version])
  const [to, setTo] = useState<string>('')
  const [amount, setAmount] = useState('')
  const cents = parseMoney(amount)
  const src = st.lines.find((l) => l.line.id === from)!
  const ok = to && cents !== null && cents > 0
  const submit = async () => {
    if (!ok) return
    const m = { ...(b.moves[period.start] ?? {}) }
    m[from] = (m[from] ?? 0) - Math.abs(cents!)
    m[to] = (m[to] ?? 0) + Math.abs(cents!)
    if (await save({ ...b, moves: { ...b.moves, [period.start]: m } })) close()
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={`Move money from ${names.label(src.line.target)}`}
      description={`${formatMoney(src.remaining)} left there this period. Moves apply to this period only.`}
      width={440}
      footer={
        <Btn variant="primary" disabled={!ok} onClick={submit}>
          Move
        </Btn>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="To">
          <select className={inputCls} value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose a line…</option>
            {st.lines
              .filter((l) => l.line.id !== from)
              .map((l) => (
                <option key={l.line.id} value={l.line.id}>
                  {names.label(l.line.target)} ({formatMoney(l.remaining)} left)
                </option>
              ))}
          </select>
        </Field>
        <MoneyField label="Amount" value={amount} set={setAmount} />
      </div>
    </Modal>
  )
}

type Tpl = { method: B.Budget['method']; lines: B.Line[] }

function BudgetDialog({ current, close, save, remove }: { current?: Loaded; close: () => void; save: (b: B.Budget, name: string) => Promise<boolean>; remove?: () => void }) {
  const data = useApp((s) => s.data)!
  const today = todayFn()
  const b0 = current?.b
  const [name, setName] = useState(current?.doc.name ?? 'Monthly budget')
  const [period, setPeriod] = useState<B.PeriodKind>(b0?.period ?? 'monthly')
  const [weekStart, setWeekStart] = useState(b0?.period === 'weekly' ? b0.start : today)
  const [from, setFrom] = useState(b0?.period === 'custom' ? b0.start : today)
  const [to, setTo] = useState(b0?.period === 'custom' ? b0.end! : monthEnd(addMonths(today, 2)))
  const [days, setDays] = useState(String(b0?.days ?? 30))
  const pays = data.recurring.filter((r) => r.kind === 'income' && r.status !== 'dismissed' && r.lastDate && ['weekly', 'biweekly', 'semimonthly', 'monthly'].includes(r.frequency))
  const [pay, setPay] = useState<number | null>(pays[0]?.id ?? null)
  const [method, setMethod] = useState<B.Budget['method']>(b0?.method ?? 'standard')
  const [income, setIncome] = useState(b0 ? toDecimal(b0.income) : '')
  const [alerts, setAlerts] = useState((b0?.alerts ?? [80, 100]).join(', '))
  const [startWith, setStartWith] = useState<string>('suggested')
  const [templates, setTemplates] = useState<Doc<unknown>[]>([])
  const first = useMemo(() => firstDate(data.facts), [data.version])
  const avgIncome = useMemo(() => B.averageIncome(data.facts, today, first), [data.version])
  useEffect(() => {
    if (!current) void api.getDocs<unknown>('budget_template').then(setTemplates)
  }, [])

  const build = (): B.Budget | string => {
    const keep = { lines: b0?.lines ?? [], moves: b0?.moves ?? {}, rejected: b0?.rejected ?? [] }
    const base = { method, income: Math.abs(parseMoney(income) ?? 0), alerts: alerts.split(/[\s,]+/).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n <= 1000).slice(0, 5), ...keep }
    switch (period) {
      case 'monthly':
        // Keep the original start so rollover history isn't lost.
        return { ...base, period, start: b0?.period === 'monthly' ? b0.start : monthStart(today) }
      case 'annual':
        return { ...base, period, start: b0?.period === 'annual' ? b0.start : `${today.slice(0, 4)}-01-01` }
      case 'weekly':
        return { ...base, period, start: weekStart }
      case 'paycheck': {
        const r = pays.find((p) => p.id === pay)
        if (!r) return 'Choose the paycheck to follow.'
        return { ...base, period, start: r.lastDate!, pay: r.frequency }
      }
      case 'custom':
        return to < from ? 'The end date is before the start.' : { ...base, period, start: from, end: to }
      case 'rolling': {
        const n = Number(days)
        return Number.isInteger(n) && n >= 1 && n <= 366 ? { ...base, period, start: today, days: n } : 'Choose between 1 and 366 days.'
      }
    }
  }
  const built = build()
  const problem = typeof built === 'string' ? built : !name.trim() ? 'Name the budget.' : null

  const submit = async () => {
    if (typeof built === 'string' || problem) return
    let b = built
    if (!current) {
      if (startWith === 'suggested') {
        const targets = data.categories.filter((c) => c.parentId === null && c.kind === 'expense' && !c.hidden).map((c) => ({ category: c.id }))
        const recs = B.recommend(b, data.facts, data.categories, targets, today, first) ?? []
        b = { ...b, lines: recs.filter((r) => r.amount > 0).map((r) => ({ id: newId(), target: r.target, amount: r.amount, fixed: r.steady, rollover: false })) }
        if (!recs.length) toast('There isn’t 3 months of history yet, so the budget starts empty.')
      } else if (startWith !== 'blank') {
        const t = templates.find((x) => x.id === startWith)?.body as Tpl | undefined
        const parsed = B.parseBudget({ period: 'monthly', start: today, lines: t?.lines ?? [] })
        b = { ...b, method: t?.method ?? b.method, lines: (parsed?.lines ?? []).map((l) => ({ ...l, id: newId() })) }
      }
    }
    if (await save(b, name.trim())) close()
  }

  const saveTemplate = async () => {
    if (!b0) return
    try {
      await api.saveDoc<Tpl>({ id: '', kind: 'budget_template', name: `${name.trim()} template`, body: { method: b0.method, lines: b0.lines } })
      toast('Saved as a template for new budgets')
    } catch (e) {
      toast(errorMessage(e), 'error')
    }
  }

  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={current ? 'Budget settings' : 'New budget'}
      width={560}
      footer={
        <>
          {remove && (
            <Btn variant="ghost" className="mr-auto" onClick={remove}>
              Delete budget
            </Btn>
          )}
          {current && <Btn onClick={saveTemplate}>Save as template</Btn>}
          <Btn variant="primary" disabled={!!problem} onClick={submit}>
            {current ? 'Save' : 'Create'}
          </Btn>
        </>
      }
    >
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <Field label="Name">
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} autoFocus={!current} />
        </Field>
        <Field label="Period">
          <select className={inputCls} value={period} onChange={(e) => setPeriod(e.target.value as B.PeriodKind)}>
            <option value="monthly">Monthly (calendar months)</option>
            <option value="weekly">Weekly</option>
            <option value="paycheck" disabled={!pays.length}>
              Each paycheck{pays.length ? '' : ' (no regular paycheck found yet)'}
            </option>
            <option value="annual">Yearly</option>
            <option value="custom">Custom dates</option>
            <option value="rolling">Rolling (the last N days)</option>
          </select>
        </Field>
        {period === 'weekly' && (
          <Field label="Weeks start on" hint="Each week runs 7 days from this date’s weekday.">
            <input type="date" className={inputCls} value={weekStart} onChange={(e) => setWeekStart(e.target.value)} />
          </Field>
        )}
        {period === 'paycheck' && (
          <Field label="Follow this paycheck" hint="Each period runs from one payday to the day before the next.">
            <select className={inputCls} value={pay ?? ''} onChange={(e) => setPay(Number(e.target.value))}>
              {pays.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.frequency}, last {dateLabel(p.lastDate!, true)})
                </option>
              ))}
            </select>
          </Field>
        )}
        {period === 'custom' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="From">
              <input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="To">
              <input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
          </div>
        )}
        {period === 'rolling' && (
          <Field label="Days" hint="Always the most recent days, ending today. Rolling budgets don’t roll over.">
            <input className={inputCls} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
          </Field>
        )}
        <Field
          label="Method"
          hint={method === 'standard' ? 'Set an amount per line and track spending against it.' : method === 'zero' ? 'Give every dollar of planned income a line until nothing is left to assign.' : 'Like zero-based, and you can move money between lines during a period.'}
        >
          <Segmented
            label="Method"
            value={method}
            onChange={setMethod}
            options={[
              { value: 'standard', label: 'Standard' },
              { value: 'zero', label: 'Zero-based' },
              { value: 'envelope', label: 'Envelopes' },
            ]}
          />
        </Field>
        {method !== 'standard' && (
          <MoneyField
            label="Planned income per period"
            value={income}
            set={setIncome}
            hint={
              avgIncome !== null && (
                <>
                  Your income averaged {formatMoney(avgIncome)} a month.{' '}
                  <button type="button" className="text-accent-ink hover:underline" onClick={() => setIncome(toDecimal(avgIncome))}>
                    Use it
                  </button>
                </>
              )
            }
          />
        )}
        <Field label="Alert me at (% of a line)" hint="A notification when a line reaches each of these, once per period.">
          <input className={inputCls} value={alerts} onChange={(e) => setAlerts(e.target.value)} placeholder="80, 100" />
        </Field>
        {!current && (
          <Field label="Start with">
            <select className={inputCls} value={startWith} onChange={(e) => setStartWith(e.target.value)}>
              <option value="suggested">Suggested amounts from my spending</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  Template: {t.name}
                </option>
              ))}
              <option value="blank">Nothing (add lines myself)</option>
            </select>
          </Field>
        )}
        {problem && <p className="text-[12.5px] text-text-3">{problem}</p>}
      </form>
    </Modal>
  )
}

/** Raises budget alerts after each data load, whether or not the Budgets page is open. */
const raised = new Set<string>()
export function useBudgetAlerts() {
  const version = useApp((s) => s.data?.version)
  useEffect(() => {
    const d = useApp.getState().data
    if (!d) return
    let live = true
    void (async () => {
      const today = todayFn()
      const first = firstDate(d.facts)
      const names = labeller(d)
      let any = false
      for (const doc of await api.getDocs<unknown>('budget')) {
        const b = B.parseBudget(doc.body)
        if (!b) continue
        const s = B.status(b, d.facts, d.categories, B.periodAt(b, today), today, first)
        for (const a of B.alerts(doc.id, doc.name, b, s, names.label)) {
          if (raised.has(a.dedupe)) continue
          raised.add(a.dedupe)
          any = true
          await api.notify('budget', a.dedupe, a.title, a.body)
        }
      }
      if (any && live) {
        const notifications = await api.getNotifications()
        set((s) => (s.data ? { data: { ...s.data, notifications } } : {}))
      }
    })().catch(() => {})
    return () => {
      live = false
    }
  }, [version])
}
