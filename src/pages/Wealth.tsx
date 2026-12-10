// Net Worth and Investments. Net worth comes from daily balance snapshots (finance.ts); investments
// show holdings and transactions as the brokerage reports them. Contributions and withdrawals are kept
// apart from market changes, and no rate of return is claimed.

import { useMemo, useState } from 'react'
import { Plus, TrendingUp } from 'lucide-react'
import { EChart } from '../app/chart'
import { useApp } from '../app/store'
import { esc, theme } from '../lib/charts'
import { addDays, addMonths, dateLabel, isLiability, monthEnd, monthStart, netWorth, netWorthSeries, today as todayFn } from '../lib/finance'
import { formatMoney } from '../lib/money'
import type { Account, InvTxn } from '../lib/types'
import { Btn, Segmented, cx } from '../ui'
import { Card, Empty, Kpi, Page } from '../ui/page'
import { AddAccount, EditBalance } from './Accounts'
import { lineOpt } from './Debt'

/** Month ends from `months` ago to today (today standing in for this month's end). */
function monthEnds(today: string, months: number): string[] {
  const out: string[] = []
  for (let m = addMonths(monthStart(today), -months); m <= today; m = addMonths(m, 1)) out.push(monthEnd(m) > today ? today : monthEnd(m))
  return out
}

const change = (now: number, then: number, since: string) => `${formatMoney(now - then, { sign: 'always' })} since ${since}`

const GROUPS: { label: string; test: (a: Account) => boolean }[] = [
  { label: 'Cash', test: (a) => a.kind === 'depository' },
  { label: 'Investments', test: (a) => a.kind === 'investment' },
  { label: 'Property', test: (a) => a.kind === 'property' },
  { label: 'Other assets', test: (a) => a.kind === 'other' },
  { label: 'Credit cards', test: (a) => a.kind === 'credit' },
  { label: 'Loans', test: (a) => a.kind === 'loan' },
]

export function NetWorth() {
  const data = useApp((s) => s.data)!
  const dark = useApp((s) => s.dark)
  const today = todayFn()
  const [months, setMonths] = useState<'12' | '24' | '60'>('12')
  const [dialog, setDialog] = useState<Account | 'add' | null>(null)
  const accounts = data.accounts.filter((a) => !a.closed)
  const nw = netWorth(accounts)
  const series = useMemo(() => netWorthSeries(data.balances, accounts, monthEnds(today, Number(months))), [data.version, months])
  const first = series.find((p) => p.assets || p.liabilities)
  const since = first ? dateLabel(first.date, true) : ''
  const monthAgo = useMemo(() => new Map(accounts.map((a) => [a.id, netWorthSeries(data.balances, [a], [addDays(today, -30)])[0]])), [data.version])
  const opt = useMemo(
    () =>
      lineOpt(
        [
          { name: 'Net worth', data: series.map((p) => [p.date, p.net]) },
          { name: 'Assets', data: series.map((p) => [p.date, p.assets]), dashed: true },
          { name: 'Debts', data: series.map((p) => [p.date, p.liabilities]), dashed: true },
        ],
        '',
      ),
    [series, dark],
  )
  const manual = accounts.filter((a) => a.source === 'manual' && !isLiability(a.kind) && a.kind !== 'depository')

  return (
    <Page
      title="Net Worth"
      subtitle="Everything you own minus everything you owe, from your account balances over time."
      wide
      actions={<Segmented label="Period" value={months} onChange={setMonths} options={[{ value: '12', label: '1 year' }, { value: '24', label: '2 years' }, { value: '60', label: '5 years' }]} />}
    >
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Net worth" value={formatMoney(nw.net)} detail={first ? change(nw.net, first.net, since) : undefined} tone={nw.net < 0 ? 'bad' : undefined} />
        <Kpi label="Total assets" value={formatMoney(nw.assets)} detail={first ? change(nw.assets, first.assets, since) : undefined} />
        <Kpi label="Total debts" value={formatMoney(nw.liabilities)} detail={first ? change(nw.liabilities, first.liabilities, since) : undefined} />
        <Kpi label="Liquid net worth" value={formatMoney(nw.liquid - nw.liabilities)} detail={`${formatMoney(nw.liquid)} in cash and liquid assets, minus all debts`} />
      </div>
      <Card title="Over time" className="mt-3">
        <div className="h-[280px]">
          <EChart opt={opt} />
        </div>
        <p className="mt-1 text-[11.5px] text-text-3">Each month uses the last balance recorded for each account by then. Accounts count from their first recorded balance.</p>
      </Card>
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        {(['Assets', 'Debts'] as const).map((side) => (
          <Card key={side} title={side} pad={false} actions={<span className="text-[13px] font-semibold tabular">{formatMoney(side === 'Assets' ? nw.assets : nw.liabilities)}</span>}>
            <table className="w-full text-[12.5px]">
              <tbody>
                {GROUPS.filter((g) => (side === 'Debts') === (g.label === 'Credit cards' || g.label === 'Loans')).flatMap((g) => {
                  const list = accounts.filter(g.test)
                  if (!list.length) return []
                  return [
                    <tr key={g.label} className="border-b border-border bg-hover/40 text-text-2">
                      <td className="px-4 py-1.5 font-medium">{g.label}</td>
                      <td className="px-4 py-1.5 text-right font-medium tabular">{formatMoney(list.reduce((s, a) => s + (a.balanceCurrent ?? 0), 0))}</td>
                      <td className="w-[120px] px-4 py-1.5 text-right text-[11.5px]">30-day change</td>
                    </tr>,
                    ...list.map((a) => {
                      const then = monthAgo.get(a.id)
                      const prev = then ? then.assets + then.liabilities : null
                      const diff = prev === null ? null : (a.balanceCurrent ?? 0) - prev
                      return (
                        <tr key={a.id} className="border-b border-border last:border-0">
                          <td className="px-4 py-1.5">
                            {a.name}
                            {a.source === 'manual' && <span className="ml-1.5 text-[11px] text-text-3">entered by you</span>}
                          </td>
                          <td className="px-4 py-1.5 text-right tabular">{formatMoney(a.balanceCurrent ?? 0)}</td>
                          <td className={cx('px-4 py-1.5 text-right tabular text-text-2', diff !== null && diff !== 0 && (diff > 0) !== isLiability(a.kind) && 'text-success')}>{diff ? formatMoney(diff, { sign: 'always' }) : ''}</td>
                        </tr>
                      )
                    }),
                  ]
                })}
              </tbody>
            </table>
          </Card>
        ))}
      </div>
      <Card
        title="Assets you track by hand"
        className="mt-3"
        pad={false}
        actions={
          <Btn size="sm" onClick={() => setDialog('add')}>
            <Plus className="size-3.5" /> Add an asset
          </Btn>
        }
      >
        {manual.length === 0 ? (
          <p className="px-4 py-4 text-[12.5px] text-text-2">A home, a car, collectibles, cash at home: add them to include them in your net worth, and update their value now and then.</p>
        ) : (
          <ul className="divide-y divide-border">
            {manual.map((a) => (
              <li key={a.id} className="flex items-center gap-3 px-4 py-2 text-[12.5px]">
                <span className="min-w-0 flex-1 truncate font-medium">{a.name}</span>
                <span className="text-text-3">{a.balanceAsOf ? `as of ${dateLabel(a.balanceAsOf.slice(0, 10), true)}` : ''}</span>
                <span className="w-[110px] text-right tabular">{formatMoney(a.balanceCurrent ?? 0)}</span>
                <Btn size="sm" onClick={() => setDialog(a)}>
                  Update value
                </Btn>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {dialog === 'add' && <AddAccount kind="property" onClose={() => setDialog(null)} />}
      {dialog && dialog !== 'add' && <EditBalance a={dialog} onClose={() => setDialog(null)} />}
    </Page>
  )
}

const RETIREMENT = /401|403|457|ira|roth|pension|retirement|sep|simple|tsp|keogh/i
const KIND_NAME: Record<string, string> = { equity: 'Stocks', etf: 'ETFs', 'mutual fund': 'Mutual funds', 'fixed income': 'Bonds', cash: 'Cash', cryptocurrency: 'Crypto', derivative: 'Options and derivatives', loan: 'Loans', other: 'Other' }
const kindName = (k: string | null) => KIND_NAME[k ?? 'other'] ?? k ?? 'Other'

/** Plaid investment transaction types, in words; money moving in or out is told apart from trades. */
function txnLabel(t: InvTxn): { label: string; flow: 'in' | 'out' | null } {
  const sub = t.subtype ?? ''
  if (['contribution', 'deposit'].includes(sub)) return { label: 'Contribution', flow: 'in' }
  if (['withdrawal', 'distribution'].includes(sub)) return { label: 'Withdrawal', flow: 'out' }
  if (sub === 'dividend' || sub === 'qualified dividend' || sub === 'non-qualified dividend') return { label: 'Dividend', flow: null }
  if (sub === 'interest') return { label: 'Interest', flow: null }
  if (t.kind === 'fee' || sub.includes('fee')) return { label: 'Fee', flow: null }
  return { label: { buy: 'Buy', sell: 'Sell', transfer: 'Transfer', cancel: 'Cancelled' }[t.kind] ?? (sub ? sub[0].toUpperCase() + sub.slice(1) : 'Other'), flow: null }
}

export function Investments() {
  const data = useApp((s) => s.data)!
  const dark = useApp((s) => s.dark)
  const today = todayFn()
  const accounts = data.accounts.filter((a) => !a.closed && a.kind === 'investment')
  const total = accounts.reduce((s, a) => s + (a.balanceCurrent ?? 0), 0)
  const yearAgo = addDays(today, -365)
  const recent = data.invTxns.filter((t) => t.date > yearAgo)
  const contributed = recent.reduce((s, t) => s + (txnLabel(t).flow === 'in' ? Math.abs(t.amount) : 0), 0)
  const withdrawn = recent.reduce((s, t) => s + (txnLabel(t).flow === 'out' ? Math.abs(t.amount) : 0), 0)
  const then = netWorthSeries(data.balances, accounts, [yearAgo])[0].assets
  const other = then ? total - then - (contributed - withdrawn) : null
  const withBasis = data.holdings.filter((h) => h.value !== null && h.costBasis !== null)
  const gain = withBasis.reduce((s, h) => s + h.value! - h.costBasis!, 0)

  const history = useMemo(() => {
    const dates = monthEnds(today, 24)
    const values = netWorthSeries(data.balances, accounts, dates)
    // Net money put in since the start of the chart, on top of the starting value.
    let put = values[0]?.assets ?? 0
    const flows = [...data.invTxns].sort((a, b) => a.date.localeCompare(b.date))
    let k = 0
    while (k < flows.length && flows[k].date <= dates[0]) k++
    const putIn = dates.map((d) => {
      for (; k < flows.length && flows[k].date <= d; k++) {
        const f = txnLabel(flows[k]).flow
        if (f) put += f === 'in' ? Math.abs(flows[k].amount) : -Math.abs(flows[k].amount)
      }
      return [d, put] as [string, number]
    })
    return lineOpt([{ name: 'Value', data: values.map((v) => [v.date, v.assets]) }, { name: 'What you put in (net)', data: putIn, dashed: true }], '')
  }, [data.version, dark])

  const allocation = useMemo(() => {
    const t = theme()
    const by = new Map<string, number>()
    for (const h of data.holdings) if (h.value) by.set(kindName(h.kind), (by.get(kindName(h.kind)) ?? 0) + h.value)
    // Cash an account holds outside its listed positions.
    for (const a of accounts) {
      const held = data.holdings.filter((h) => h.accountId === a.id).reduce((s, h) => s + (h.value ?? 0), 0)
      if ((a.balanceCurrent ?? 0) - held > 100) by.set('Cash', (by.get('Cash') ?? 0) + (a.balanceCurrent ?? 0) - held)
    }
    return {
      backgroundColor: 'transparent',
      textStyle: { fontFamily: t.font, color: t.text2 },
      animation: t.motion,
      color: t.palette,
      tooltip: { trigger: 'item', confine: true, backgroundColor: t.dark ? '#2a2a30' : '#fff', borderColor: t.axis, textStyle: { color: t.text, fontSize: 12 }, formatter: (p: { name: string; value: number; percent: number }) => `${esc(p.name)}: <b>${esc(formatMoney(p.value))}</b> (${p.percent}%)` },
      legend: { orient: 'vertical', right: 0, top: 'middle', textStyle: { color: t.text2 } },
      series: [{ type: 'pie', radius: ['50%', '78%'], center: ['35%', '50%'], label: { show: false }, data: [...by].sort((a, b) => b[1] - a[1]).map(([name, value]) => ({ name, value })) }],
    }
  }, [data.version, dark])

  if (!accounts.length)
    return (
      <Page title="Investments" subtitle="Brokerage and retirement accounts.">
        <Card>
          <Empty icon={<TrendingUp />} title="No investment accounts">
            Connect a brokerage or retirement account (with investments turned on in the bank connection), or add one by hand on the Accounts page.
          </Empty>
        </Card>
      </Page>
    )

  const name = new Map(data.accounts.map((a) => [a.id, a.name]))
  return (
    <Page title="Investments" subtitle="Holdings and activity as your brokerage reports them. Money you put in or take out is shown apart from market changes." wide>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Total value" value={formatMoney(total)} detail={`${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'}, ${accounts.filter((a) => RETIREMENT.test(a.subtype ?? '') || RETIREMENT.test(a.name)).length} for retirement`} />
        <Kpi label="Put in, last 12 months" value={formatMoney(contributed - withdrawn, { sign: 'always' })} detail={`${formatMoney(contributed)} contributed · ${formatMoney(withdrawn)} withdrawn`} />
        <Kpi label="Market change and income, last 12 months" value={other === null ? 'Not available' : formatMoney(other, { sign: 'always' })} detail={other === null ? 'Needs a balance from a year ago' : 'Change in value minus what you put in. Not a rate of return.'} />
        <Kpi label="Unrealized gain" value={withBasis.length ? formatMoney(gain, { sign: 'always' }) : 'Not available'} detail={withBasis.length ? `On ${withBasis.length} of ${data.holdings.length} holdings with a cost basis` : 'Your brokerage didn’t report cost basis'} />
      </div>
      <div className="mt-3 grid gap-3 xl:grid-cols-[1fr_420px]">
        <Card title="Value and what you put in">
          <div className="h-[260px]">
            <EChart opt={history} />
          </div>
          <p className="mt-1 text-[11.5px] text-text-3">The gap between the lines is market change, dividends and fees since the start of the chart. Simple Budget doesn’t calculate rates of return: it would need complete cash-flow and price history it can’t verify.</p>
        </Card>
        <Card title="Allocation">
          <div className="h-[260px]">{data.holdings.length ? <EChart opt={allocation} /> : <p className="text-[12.5px] text-text-2">No holdings reported.</p>}</div>
        </Card>
      </div>
      <Card title="Accounts" pad={false} className="mt-3">
        <table className="w-full text-[12.5px]">
          <tbody>
            {accounts.map((a) => (
              <tr key={a.id} className="border-b border-border last:border-0">
                <td className="px-4 py-2 font-medium">{a.name}</td>
                <td className="px-3 py-2 text-text-2">{RETIREMENT.test(a.subtype ?? '') || RETIREMENT.test(a.name) ? `Retirement${a.subtype ? ` (${a.subtype})` : ''}` : (a.subtype ? a.subtype[0].toUpperCase() + a.subtype.slice(1) : 'Investment')}</td>
                <td className="px-3 py-2 text-text-3">{a.balanceAsOf ? `as of ${dateLabel(a.balanceAsOf.slice(0, 10), true)}` : ''}</td>
                <td className="px-4 py-2 text-right font-medium tabular">{formatMoney(a.balanceCurrent ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card title="Holdings" pad={false} className="mt-3">
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px]">
            <thead>
              <tr className="border-b border-border text-text-2">
                {['Holding', 'Account', 'Type', 'Quantity', 'Price', 'Value', 'Cost basis', 'Gain'].map((h, i) => (
                  <th key={h} className={cx('px-3 py-2 font-medium', i < 3 ? 'text-left' : 'text-right', i === 0 && 'pl-4', i === 7 && 'pr-4')}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...data.holdings].sort((a, b) => (b.value ?? 0) - (a.value ?? 0)).map((h) => {
                const g = h.value !== null && h.costBasis !== null ? h.value - h.costBasis : null
                return (
                  <tr key={h.accountId + h.securityId} className="border-b border-border last:border-0">
                    <td className="py-1.5 pl-4 pr-3">
                      {h.name ?? 'Unknown'} {h.ticker && <span className="text-text-3">{h.ticker}</span>}
                    </td>
                    <td className="px-3 py-1.5 text-text-2">{name.get(h.accountId)}</td>
                    <td className="px-3 py-1.5 text-text-2">{kindName(h.kind)}</td>
                    <td className="px-3 py-1.5 text-right tabular">{Number(h.quantity).toLocaleString(undefined, { maximumFractionDigits: 4 })}</td>
                    <td className="px-3 py-1.5 text-right tabular">{h.price === null ? '—' : `$${Number(h.price).toLocaleString(undefined, { minimumFractionDigits: 2 })}`}</td>
                    <td className="px-3 py-1.5 text-right font-medium tabular">{h.value === null ? '—' : formatMoney(h.value)}</td>
                    <td className="px-3 py-1.5 text-right tabular">{h.costBasis === null ? '—' : formatMoney(h.costBasis)}</td>
                    <td className={cx('py-1.5 pl-3 pr-4 text-right tabular', g !== null && g > 0 && 'text-success', g !== null && g < 0 && 'text-danger')}>{g === null ? '—' : formatMoney(g, { sign: 'always' })}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p className="px-4 py-2 text-[11.5px] text-text-3">Prices and values as of the last update from your brokerage; Simple Budget doesn’t fetch market prices.</p>
        </div>
      </Card>
      <Card title="Activity" pad={false} className="mt-3">
        <div className="max-h-[420px] overflow-auto">
          <table className="w-full text-[12.5px]">
            <thead className="sticky top-0 bg-panel">
              <tr className="border-b border-border text-text-2">
                {['Date', 'Account', 'What', 'Type', 'Amount'].map((h, i) => (
                  <th key={h} className={cx('px-3 py-2 font-medium', i === 4 ? 'pr-4 text-right' : 'text-left', i === 0 && 'pl-4')}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...data.invTxns].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 200).map((t) => {
                const l = txnLabel(t)
                return (
                  <tr key={t.id} className="border-b border-border last:border-0">
                    <td className="py-1.5 pl-4 pr-3 whitespace-nowrap">{dateLabel(t.date, true)}</td>
                    <td className="px-3 py-1.5 text-text-2">{name.get(t.accountId)}</td>
                    <td className="px-3 py-1.5">{t.name}</td>
                    <td className="px-3 py-1.5">{l.flow ? <span className={cx('rounded px-1.5 py-0.5 text-[11.5px] font-medium', l.flow === 'in' ? 'bg-success/10 text-success' : 'bg-warn/15')}>{l.label}</span> : l.label}</td>
                    <td className={cx('py-1.5 pl-3 pr-4 text-right tabular', t.amount > 0 && 'text-success')}>{formatMoney(t.amount, { sign: 'always' })}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </Page>
  )
}

