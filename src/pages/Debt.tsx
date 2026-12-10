// Debt: what you owe, the terms behind it, and repayment plans compared side by side (lib/debt.ts).
// Terms come from the bank connection where it provides them; anything missing can be entered here.

import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, CreditCard } from 'lucide-react'
import { EChart } from '../app/chart'
import { mutate, useApp, type Data } from '../app/store'
import { esc, theme } from '../lib/charts'
import { type Debt as D, type Plan, STRATEGY_LABEL, type Strategy, minimum, monthlyInterest, simulate } from '../lib/debt'
import { addDays, addMonths, dateLabel, isLiability, monthEnd, monthLabel, monthStart, netWorthSeries, today as todayFn } from '../lib/finance'
import { api } from '../lib/ipc'
import { formatCompact, formatMoney, parseMoney, toDecimal } from '../lib/money'
import type { Account, DebtTerms } from '../lib/types'
import { Btn, Field, Modal, cx, inputCls } from '../ui'
import { Card, Empty, Kpi, Page } from '../ui/page'

const pct = (bp: number | null) => (bp === null ? '—' : `${(bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`)
const when = (today: string, months: number | null) => (months === null ? 'Not within 50 years' : monthLabel(addMonths(today, months), true))

export function Debt() {
  const data = useApp((s) => s.data)!
  const today = todayFn()
  const [edit, setEdit] = useState<Account | null>(null)
  const [strategy, setStrategy] = useState<Strategy>('avalanche')
  const [extra, setExtra] = useState('200')
  const [order, setOrder] = useState<string[]>([])
  const [fixed, setFixed] = useState<Record<string, string>>({})
  const [target, setTarget] = useState('')

  const terms = new Map(data.debtTerms.map((t) => [t.accountId, t]))
  const accounts = data.accounts.filter((a) => !a.closed && isLiability(a.kind))
  const open = accounts.filter((a) => (a.balanceCurrent ?? 0) > 0)
  const debts: D[] = open.map((a) => ({ id: a.id, name: a.name, balance: a.balanceCurrent ?? 0, aprBp: terms.get(a.id)?.aprBp ?? null, minPayment: terms.get(a.id)?.minPayment ?? null }))
  const extraCents = Math.max(0, parseMoney(extra || '0') ?? 0)
  const ids = order.filter((id) => debts.some((d) => d.id === id)).concat(debts.filter((d) => !order.includes(d.id)).map((d) => d.id))
  const plan: Plan = { strategy, extra: extraCents, order: ids, target: target || debts[0]?.id, fixed: Object.fromEntries(Object.entries(fixed).map(([k, v]) => [k, Math.max(0, parseMoney(v) ?? 0)])) }
  const results = useMemo(() => {
    const run = (p: Plan) => simulate(debts, p)
    return { minimum: run({ strategy: 'minimum', extra: 0 }), snowball: run({ ...plan, strategy: 'snowball' }), avalanche: run({ ...plan, strategy: 'avalanche' }), chosen: run(plan) }
  }, [data.version, JSON.stringify(plan)])

  const owed = open.reduce((s, a) => s + (a.balanceCurrent ?? 0), 0)
  const cards = accounts.filter((a) => a.kind === 'credit' && a.creditLimit)
  const limit = cards.reduce((s, a) => s + (a.creditLimit ?? 0), 0)
  const yearAgo = addDays(today, -365)
  const interestPaid = (id?: string) => {
    let s = 0
    for (let i = 0; i < data.facts.date.length; i++) if (data.facts.kind[i] === 'interest' && data.facts.date[i] > yearAgo && (!id || data.facts.account[i] === id) && accounts.some((a) => a.id === data.facts.account[i])) s -= data.facts.amount[i]
    return s
  }
  const missing = debts.filter((d) => d.aprBp === null || d.minPayment === null)

  if (!accounts.length)
    return (
      <Page title="Debt" subtitle="Credit cards, loans and mortgages.">
        <Card>
          <Empty icon={<CreditCard />} title="No debts">
            Connect a bank or add a credit card or loan on the Accounts page to track what you owe and plan how to pay it off.
          </Empty>
        </Card>
      </Page>
    )

  return (
    <Page title="Debt" subtitle="What you owe, what it costs, and how fast different plans pay it off. Plans are estimates; Simple Budget never makes payments." wide>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Total owed" value={formatMoney(owed)} detail={`${open.length} ${open.length === 1 ? 'debt' : 'debts'}`} />
        <Kpi label="Minimum payments" value={formatMoney(debts.reduce((s, d) => s + minimum(d), 0))} detail="A month" />
        <Kpi label="Interest" value={formatMoney(debts.reduce((s, d) => s + monthlyInterest(d.balance, d.aprBp), 0))} detail={`About, next month${interestPaid() ? ` · ${formatMoney(interestPaid())} charged in the last year` : ''}`} />
        <Kpi label="Card utilization" value={limit ? `${Math.round((cards.reduce((s, a) => s + Math.max(0, a.balanceCurrent ?? 0), 0) / limit) * 100)}%` : '—'} detail={limit ? `of ${formatMoney(limit)} in credit limits` : 'No credit limits known'} />
      </div>
      {missing.length > 0 && (
        <p className="mt-3 rounded-xl border border-border bg-panel px-4 py-2.5 text-[12.5px] text-text-2">
          Missing terms for {missing.map((d) => d.name).join(', ')}. Plans count an unknown rate as 0% and estimate unknown minimums, so add them for a truer picture: choose a debt below.
        </p>
      )}

      <Card title="Your debts" pad={false} className="mt-3">
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px]">
            <thead>
              <tr className="border-b border-border text-text-2">
                {['Debt', 'Owed', 'Rate (APR)', 'Minimum', 'Next due', 'Interest, last year', 'Principal paid', 'Paid off (your plan)'].map((h, i) => (
                  <th key={h} className={cx('px-3 py-2 font-medium', i === 0 ? 'pl-4 text-left' : 'text-right')}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => {
                const t = terms.get(a.id)
                const d = debts.find((x) => x.id === a.id)
                const paidOff = results.chosen.each[a.id]
                return (
                  <tr key={a.id} className="border-b border-border last:border-0">
                    <td className="py-2 pl-4 pr-3">
                      <button type="button" className="text-left font-medium hover:underline" onClick={() => setEdit(a)}>
                        {a.name}
                      </button>
                      <p className="text-[11.5px] text-text-3">
                        {a.kind === 'credit' ? 'Credit card' : a.subtype ? a.subtype[0].toUpperCase() + a.subtype.slice(1) : 'Loan'}
                        {a.kind === 'credit' && a.creditLimit ? ` · ${Math.round((Math.max(0, a.balanceCurrent ?? 0) / a.creditLimit) * 100)}% of ${formatCompact(a.creditLimit)} limit` : ''}
                        {t?.source === 'manual' ? ' · terms entered by you' : ''}
                      </p>
                    </td>
                    <td className="px-3 py-2 text-right font-medium tabular">{formatMoney(a.balanceCurrent ?? 0)}</td>
                    <td className="px-3 py-2 text-right tabular">{pct(t?.aprBp ?? null)}</td>
                    <td className="px-3 py-2 text-right tabular">{d ? (t?.minPayment ? formatMoney(t.minPayment) : <span title="Estimated: 1% of the balance plus a month’s interest">{formatMoney(minimum(d))} est.</span>) : '—'}</td>
                    <td className="px-3 py-2 text-right">{t?.nextDue ? dateLabel(t.nextDue, true) : t?.dueDay ? `Day ${t.dueDay}` : '—'}</td>
                    <td className="px-3 py-2 text-right tabular" title="Interest charges recorded as transactions; loan interest inside a payment isn't shown separately">{interestPaid(a.id) ? formatMoney(interestPaid(a.id)) : '—'}</td>
                    <td className="px-3 py-2 text-right tabular">{t?.originalPrincipal ? `${formatMoney(Math.max(0, t.originalPrincipal - (a.balanceCurrent ?? 0)))} of ${formatCompact(t.originalPrincipal)}` : '—'}</td>
                    <td className="px-3 py-2 pr-4 text-right">{d ? when(today, paidOff ?? null) : 'Paid off'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="mt-3 grid gap-3 xl:grid-cols-[400px_1fr]">
        <Card title="Repayment plan">
          <div className="flex flex-col gap-3">
            <Field label="Strategy">
              <select className={inputCls} value={strategy} onChange={(e) => setStrategy(e.target.value as Strategy)}>
                {(Object.keys(STRATEGY_LABEL) as Strategy[]).map((s) => (
                  <option key={s} value={s}>
                    {STRATEGY_LABEL[s]}
                  </option>
                ))}
              </select>
            </Field>
            {strategy !== 'minimum' && strategy !== 'fixed' && (
              <Field label="Extra each month, on top of the minimums" hint={strategy === 'extra' ? undefined : 'When a debt is paid off, its minimum joins the extra.'}>
                <input className={cx(inputCls, 'tabular')} inputMode="decimal" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="0.00" />
              </Field>
            )}
            {strategy === 'extra' && (
              <Field label="Put the extra toward">
                <select className={inputCls} value={plan.target} onChange={(e) => setTarget(e.target.value)}>
                  {debts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {strategy === 'custom' && (
              <div>
                <p className="mb-1 text-[12.5px] font-medium">Pay off in this order</p>
                <ol className="divide-y divide-border rounded-lg border border-border text-[12.5px]">
                  {ids.map((id, i) => (
                    <li key={id} className="flex items-center gap-2 px-3 py-1.5">
                      <span className="w-4 text-text-3">{i + 1}</span>
                      <span className="flex-1 truncate">{debts.find((d) => d.id === id)?.name}</span>
                      <Btn size="sm" variant="ghost" aria-label="Earlier" disabled={i === 0} onClick={() => setOrder(swap(ids, i, i - 1))}>
                        <ArrowUp className="size-3.5" />
                      </Btn>
                      <Btn size="sm" variant="ghost" aria-label="Later" disabled={i === ids.length - 1} onClick={() => setOrder(swap(ids, i, i + 1))}>
                        <ArrowDown className="size-3.5" />
                      </Btn>
                    </li>
                  ))}
                </ol>
              </div>
            )}
            {strategy === 'fixed' && (
              <div className="flex flex-col gap-1.5">
                <p className="text-[12.5px] font-medium">Monthly payment for each</p>
                {debts.map((d) => (
                  <label key={d.id} className="flex items-center gap-2 text-[12.5px]">
                    <span className="flex-1 truncate">{d.name}</span>
                    <input aria-label={`Payment for ${d.name}`} className={cx(inputCls, 'tabular !w-[120px]')} inputMode="decimal" placeholder={toDecimal(minimum(d))} value={fixed[d.id] ?? ''} onChange={(e) => setFixed({ ...fixed, [d.id]: e.target.value })} />
                  </label>
                ))}
              </div>
            )}
            <p className="text-[11.5px] text-text-3">Interest is added each month at the APR ÷ 12; minimums stay at today’s amount. Real lenders may compound daily and lower minimums as you pay down.</p>
          </div>
        </Card>
        <Card title="Compare plans" pad={false}>
          <table className="w-full text-[12.5px]">
            <thead>
              <tr className="border-b border-border text-text-2">
                {['Plan', 'Debt-free', 'Interest', 'Total paid', 'Saves'].map((h, i) => (
                  <th key={h} className={cx('px-3 py-2 font-medium', i === 0 ? 'pl-4 text-left' : 'text-right', i === 4 && 'pr-4')}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(
                [
                  ['Minimums only', results.minimum],
                  [`Snowball, ${formatMoney(extraCents)} extra`, results.snowball],
                  [`Avalanche, ${formatMoney(extraCents)} extra`, results.avalanche],
                  ...(strategy === 'snowball' || strategy === 'avalanche' || strategy === 'minimum' ? [] : [[`Your plan: ${STRATEGY_LABEL[strategy]}`, results.chosen] as const]),
                ] as const
              ).map(([label, r]) => (
                <tr key={label} className={cx('border-b border-border last:border-0', r === results.chosen && 'bg-accent-soft/40')}>
                  <td className="py-2 pl-4 pr-3">{label}</td>
                  <td className="px-3 py-2 text-right">{r.months === null ? 'Never' : when(today, r.months)}</td>
                  <td className="px-3 py-2 text-right tabular">{r.months === null ? '—' : formatMoney(r.interest)}</td>
                  <td className="px-3 py-2 text-right tabular">{r.months === null ? '—' : formatMoney(r.paid)}</td>
                  <td className="px-3 py-2 pr-4 text-right tabular text-success">{r.months !== null && results.minimum.months !== null && r !== results.minimum ? formatMoney(results.minimum.interest - r.interest) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {results.minimum.months === null && <p className="px-4 pt-2 text-[12px] text-danger">At the minimums alone, interest outpaces the payments on at least one debt.</p>}
          <div className="h-[230px] px-2 pb-2">
            <PayoffChart today={today} lines={[['Minimums only', results.minimum.schedule], [`Your plan`, results.chosen.schedule]]} start={owed} />
          </div>
        </Card>
      </div>

      <Card title="What you owed" className="mt-3">
        <div className="h-[240px]">
          <HistoryChart data={data} accounts={accounts} today={today} />
        </div>
      </Card>
      {edit && <TermsDialog a={edit} t={terms.get(edit.id)} close={() => setEdit(null)} />}
    </Page>
  )
}

const swap = (xs: string[], i: number, j: number) => {
  const out = [...xs]
  ;[out[i], out[j]] = [out[j], out[i]]
  return out
}

export function lineOpt(series: { name: string; data: [string, number][]; dashed?: boolean }[], tipNote: string) {
  const t = theme()
  return {
    backgroundColor: 'transparent',
    textStyle: { fontFamily: t.font, color: t.text2 },
    animation: t.motion,
    color: t.palette,
    legend: { top: 0, textStyle: { color: t.text2 } },
    grid: { left: 8, right: 16, top: 32, bottom: 8, containLabel: true },
    tooltip: {
      trigger: 'axis',
      confine: true,
      backgroundColor: t.dark ? '#2a2a30' : '#fff',
      borderColor: t.axis,
      textStyle: { color: t.text, fontSize: 12 },
      formatter: (ps: { value: [string, number]; seriesName: string; marker: string }[]) =>
        `<b>${esc(monthLabel(ps[0].value[0], true))}</b>${tipNote ? ` <span style="opacity:.6">${esc(tipNote)}</span>` : ''}` + ps.map((p) => `<div>${p.marker}${esc(p.seriesName)}: <b>${esc(formatMoney(p.value[1]))}</b></div>`).join(''),
    },
    xAxis: { type: 'time', axisLine: { lineStyle: { color: t.axis } }, axisLabel: { color: t.text2, hideOverlap: true }, splitLine: { show: false } },
    yAxis: { type: 'value', axisLabel: { color: t.text2, formatter: (v: number) => formatCompact(v) }, splitLine: { lineStyle: { color: t.grid } } },
    series: series.map((s) => ({ name: s.name, type: 'line', showSymbol: false, data: s.data, lineStyle: { width: 2, type: s.dashed ? 'dashed' : 'solid' } })),
  }
}

function PayoffChart({ today, lines, start }: { today: string; lines: [string, number[]][]; start: number }) {
  const dark = useApp((s) => s.dark)
  const opt = useMemo(() => lineOpt(lines.map(([name, s], i) => ({ name, dashed: i === 0, data: [[today, start], ...s.slice(0, 360).map((v, m) => [addMonths(today, m + 1), v] as [string, number])] })), 'projected'), [JSON.stringify(lines), dark])
  return <EChart opt={opt} />
}

function HistoryChart({ data, accounts, today }: { data: Data; accounts: Account[]; today: string }) {
  const dark = useApp((s) => s.dark)
  const opt = useMemo(() => {
    const dates: string[] = []
    for (let m = addMonths(monthStart(today), -23); m <= today; m = addMonths(m, 1)) dates.push(monthEnd(m) > today ? today : monthEnd(m))
    return lineOpt(
      accounts.map((a) => ({ name: a.name, data: netWorthSeries(data.balances, [a], dates).map((p) => [p.date, p.liabilities] as [string, number]) })),
      '',
    )
  }, [data.version, dark])
  return <EChart opt={opt} />
}

function TermsDialog({ a, t, close }: { a: Account; t: DebtTerms | undefined; close: () => void }) {
  const [apr, setApr] = useState(t?.aprBp == null ? '' : String(t.aprBp / 100))
  const [min, setMin] = useState(t?.minPayment == null ? '' : toDecimal(t.minPayment))
  const [dueDay, setDueDay] = useState(t?.dueDay == null ? '' : String(t.dueDay))
  const [nextDue, setNextDue] = useState(t?.nextDue ?? '')
  const [principal, setPrincipal] = useState(t?.originalPrincipal == null ? '' : toDecimal(t.originalPrincipal))
  const [maturity, setMaturity] = useState(t?.maturityDate ?? '')
  const aprBp = apr.trim() ? Math.round(Number(apr) * 100) : null
  const money = (v: string) => (v.trim() ? parseMoney(v) : null)
  const day = dueDay.trim() ? Number(dueDay) : null
  const ok = (aprBp === null || (Number.isFinite(aprBp) && aprBp >= 0 && aprBp <= 10_000)) && (!min.trim() || money(min) !== null) && (!principal.trim() || money(principal) !== null) && (day === null || (Number.isInteger(day) && day >= 1 && day <= 31))
  const save = async () => {
    const done = await mutate(
      () => api.saveDebtTerms({ accountId: a.id, aprBp, minPayment: money(min), dueDay: day, nextDue: nextDue || null, lastPayment: t?.lastPayment ?? null, lastPaymentDate: t?.lastPaymentDate ?? null, originalPrincipal: money(principal), maturityDate: maturity || null, source: 'manual' }),
      'Terms saved',
    )
    if (done !== undefined) close()
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={`${a.name} terms`}
      description={t?.source === 'plaid' ? 'These came from your bank. Changes you make here are kept, and later syncs won’t overwrite them.' : 'Enter what your statement shows. Leave anything you don’t know blank.'}
      width={480}
      footer={
        <>
          <Btn onClick={close}>Cancel</Btn>
          <Btn variant="primary" disabled={!ok} onClick={() => void save()}>
            Save
          </Btn>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Interest rate (APR %)">
          <input className={cx(inputCls, 'tabular')} inputMode="decimal" value={apr} onChange={(e) => setApr(e.target.value)} placeholder="e.g. 24.99" />
        </Field>
        <Field label="Minimum payment">
          <input className={cx(inputCls, 'tabular')} inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} placeholder="0.00" />
        </Field>
        <Field label="Due day of the month">
          <input className={cx(inputCls, 'tabular')} inputMode="numeric" value={dueDay} onChange={(e) => setDueDay(e.target.value)} placeholder="1–31" />
        </Field>
        <Field label="Next payment due">
          <input type="date" className={inputCls} value={nextDue} onChange={(e) => setNextDue(e.target.value)} />
        </Field>
        <Field label="Original amount borrowed">
          <input className={cx(inputCls, 'tabular')} inputMode="decimal" value={principal} onChange={(e) => setPrincipal(e.target.value)} placeholder="Loans only" />
        </Field>
        <Field label="Final payment date">
          <input type="date" className={inputCls} value={maturity} onChange={(e) => setMaturity(e.target.value)} />
        </Field>
      </div>
    </Modal>
  )
}
