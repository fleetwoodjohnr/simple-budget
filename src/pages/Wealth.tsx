// Net Worth and Investments. Net worth comes from daily balance snapshots (finance.ts); investments
// show holdings and transactions as the brokerage reports them. Contributions and withdrawals are kept
// apart from market changes, and no rate of return is claimed.

import { useEffect, useMemo, useState } from 'react'
import { Plus, TrendingUp } from 'lucide-react'
import { EChart } from '../app/chart'
import { go, useApp } from '../app/store'
import { theme } from '../lib/charts'
import { accountSlices, addPoint, donutOption, historyOption, mapOption, movesOption, todayOption } from '../lib/livecharts'
import { addDays, addMonths, dateLabel, isLiability, monthEnd, monthStart, netWorth, netWorthSeries, today as todayFn } from '../lib/finance'
import { formatMoney } from '../lib/money'
import type { Account, Holding, InvTxn, Quotes } from '../lib/types'
import { api, isCmdError } from '../lib/ipc'
import { Btn, Segmented, cx, inputCls } from '../ui'
import { Card, Empty, Kpi, Page } from '../ui/page'
import { AddAccount, EditBalance, balanceNote } from './Accounts'
import { lineOpt } from './Debt'
import { investmentChange, investmentHistory, invFlow } from '../lib/invest'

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
  const flow = invFlow(t)
  if (flow) return { label: flow === 'in' ? 'Contribution' : 'Withdrawal', flow }
  if (sub === 'dividend' || sub === 'qualified dividend' || sub === 'non-qualified dividend') return { label: 'Dividend', flow: null }
  if (sub === 'interest') return { label: 'Interest', flow: null }
  if (t.kind === 'fee' || sub.includes('fee')) return { label: 'Fee', flow: null }
  return { label: { buy: 'Buy', sell: 'Sell', transfer: 'Transfer', cancel: 'Cancelled' }[t.kind] ?? (sub ? sub[0].toUpperCase() + sub.slice(1) : 'Other'), flow: null }
}

/** Live prices for the holdings, when the user saved a Finnhub key: about every minute while the
 *  window is visible, at most ~30 requests a minute, every 15 minutes while the market is closed,
 *  and backing off when Finnhub says to slow down. */
function useQuotes(symbols: number) {
  const [state, setState] = useState<{ q: Quotes | null; error: string | null }>({ q: null, error: null })
  useEffect(() => {
    if (!symbols) return
    let stop = false
    let timer = 0
    let backoff = 1
    const base = Math.max(60, symbols * 2) * 1000
    const tick = async () => {
      let next = base
      if (!document.hidden) {
        try {
          const q = await api.getQuotes()
          if (stop) return
          setState({ q, error: null })
          backoff = 1
          if (!q) return // no key
          const newest = Math.max(0, ...Object.values(q.quotes).map((x) => x.time ?? 0))
          if (newest * 1000 < Date.now() - 15 * 60_000) next = 15 * 60_000 // no trade for 15 minutes: market closed
        } catch (e) {
          if (stop) return
          setState((s) => ({ ...s, error: isCmdError(e) ? e.message : 'Couldn’t get live prices.' }))
          if (isCmdError(e) && e.code === 'bad_key') return
          backoff = Math.min(backoff * 2, 15)
          next = base * backoff
        }
      }
      if (!stop) timer = window.setTimeout(tick, next)
    }
    void tick()
    return () => {
      stop = true
      clearTimeout(timer)
    }
  }, [symbols])
  return state
}

/** The day's portfolio line, kept while the app runs (per profile and day, so it survives leaving the page). */
const todayLines = new Map<string, [number, number][]>()

/** A holding's value at the live price, in cents; null without a quote. */
const liveValue = (h: Holding, q: Quotes | null) => {
  const p = h.ticker ? q?.quotes[h.ticker.trim().toUpperCase()] : undefined
  return p ? Math.round(Number(h.quantity) * p.price * 100) : null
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
  const change = investmentChange(data.balances, accounts, data.invTxns, yearAgo)
  const withBasis = data.holdings.filter((h) => h.value !== null && h.costBasis !== null)
  const gain = withBasis.reduce((s, h) => s + h.value! - h.costBasis!, 0)
  const tickers = useMemo(() => [...new Set([...data.holdings].sort((a, b) => (b.value ?? 0) - (a.value ?? 0)).flatMap((h) => (h.ticker ? [h.ticker.trim().toUpperCase()] : [])))], [data.version])
  const live = useQuotes(tickers.length)
  const priced = data.holdings.filter((h) => liveValue(h, live.q) !== null)
  const liveTotal = total + priced.reduce((s, h) => s + liveValue(h, live.q)! - (h.value ?? 0), 0)
  const dayChange = priced.reduce((s, h) => s + Math.round(Number(h.quantity) * (live.q!.quotes[h.ticker!.trim().toUpperCase()].change ?? 0) * 100), 0)
  const liveAt = live.q ? new Date(live.q.fetchedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : null

  const profile = useApp((s) => s.profile)
  const dayKey = `${profile}:${today}`
  const fetched = live.q ? Date.parse(live.q.fetchedAt) : 0
  const line = priced.length ? addPoint(todayLines.get(dayKey) ?? [], fetched, liveTotal) : (todayLines.get(dayKey) ?? [])
  todayLines.set(dayKey, line)

  // One entry per ticker, over every account that holds it.
  const positions = tickers.flatMap((ticker) => {
    const q = live.q?.quotes[ticker]
    if (!q) return []
    const value = data.holdings.filter((h) => h.ticker?.trim().toUpperCase() === ticker).reduce((s, h) => s + (liveValue(h, live.q) ?? 0), 0)
    return [{ ticker, name: ticker, value, pct: q.changePct ?? 0, moved: q.changePct !== null }]
  })
  const recorded = tickers.filter((t) => live.q?.history[t]?.length)
  const [picked, setPicked] = useState('')
  const shown = recorded.includes(picked) ? picked : (recorded[0] ?? '')
  const liveOpts = useMemo(() => {
    const t = theme()
    return { moves: movesOption(positions.filter((p) => p.moved), t), map: mapOption(positions, t), today: todayOption(line, t), past: historyOption(live.q?.history[shown] ?? [], t) }
  }, [live.q, data.version, dark, shown])
  const perAccount = useMemo(() => {
    const t = theme()
    return accounts.flatMap((a) => {
      const slices = accountSlices(a.balanceCurrent ?? 0, data.holdings.filter((h) => h.accountId === a.id))
      return data.holdings.some((h) => h.accountId === a.id && h.value) ? [{ id: a.id, name: a.name, opt: donutOption(slices, t) }] : []
    })
  }, [data.version, dark])

  const history = useMemo(() => {
    const h = investmentHistory(data.balances, accounts, data.invTxns, monthEnds(today, 24))
    return lineOpt([{ name: 'Value', data: h.map((p) => [p.date, p.value]) }, { name: 'What you put in (net)', data: h.map((p) => [p.date, p.putIn]), dashed: true }], '')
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
    return donutOption([...by], t)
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
      {live.q && tickers.some((t) => live.q!.quotes[t]) && (
        <div className="mb-3 flex gap-2 overflow-x-auto rounded-xl border border-border bg-panel px-3 py-2" role="list" aria-label="Live prices">
          {tickers.flatMap((t) => {
            const p = live.q!.quotes[t]
            if (!p) return []
            const up = (p.change ?? 0) >= 0
            return [
              <div key={t} role="listitem" className="flex shrink-0 items-baseline gap-1.5 rounded-md px-2 py-1 text-[12.5px] tabular">
                <span className="font-semibold">{t}</span>
                <span>{p.price.toLocaleString(undefined, { style: 'currency', currency: 'USD' })}</span>
                {p.change !== null && (
                  <span className={up ? 'text-success' : 'text-danger'}>
                    {up ? '▲' : '▼'} {Math.abs(p.change).toFixed(2)}
                    {p.changePct !== null && ` (${Math.abs(p.changePct).toFixed(2)}%)`}
                  </span>
                )}
              </div>,
            ]
          })}
        </div>
      )}
      {live.error && <p className="mb-3 text-[12px] text-danger">{live.error}</p>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {priced.length ? (
          <Kpi
            label={`Value at live prices, ${liveAt}`}
            value={formatMoney(liveTotal)}
            tone={dayChange > 0 ? 'good' : dayChange < 0 ? 'bad' : undefined}
            detail={`${formatMoney(dayChange, { sign: 'always' })} today on ${priced.length} of ${data.holdings.length} holdings · ${formatMoney(total)} as your brokerage last reported`}
          />
        ) : (
          <Kpi label="Total value" value={formatMoney(total)} detail={`${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'}, ${accounts.filter((a) => RETIREMENT.test(a.subtype ?? '') || RETIREMENT.test(a.name)).length} for retirement`} />
        )}
        <Kpi label="Put in, last 12 months" value={formatMoney(contributed - withdrawn, { sign: 'always' })} detail={`${formatMoney(contributed)} contributed · ${formatMoney(withdrawn)} withdrawn`} />
        <Kpi
          label="Market change and income, last 12 months"
          value={change.counted ? formatMoney(change.other, { sign: 'always' }) : 'Not available'}
          detail={!change.counted ? 'Needs balances from a year ago' : `Change in value minus what you put in${change.counted < change.of ? `, for ${change.counted} of ${change.of} accounts with a year of history` : ''}. Not a rate of return.`}
        />
        <Kpi label="Unrealized gain" value={withBasis.length ? formatMoney(gain, { sign: 'always' }) : 'Not available'} detail={withBasis.length ? `On ${withBasis.length} of ${data.holdings.length} holdings with a cost basis` : 'Your brokerage didn’t report cost basis'} />
      </div>
      {positions.length > 0 && (
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <Card title="Today’s move">
            <div className="h-[240px]">
              <EChart opt={liveOpts.moves} />
            </div>
          </Card>
          <Card title="Holdings by live value">
            <div className="h-[240px]">
              <EChart opt={liveOpts.map} />
            </div>
          </Card>
          <Card title="Value today">
            <div className="h-[240px]">
              <EChart opt={liveOpts.today} />
            </div>
            <p className="mt-1 text-[11.5px] text-text-3">One point for each price refresh since you opened the app today.</p>
          </Card>
          <Card
            title="Price history"
            actions={
              recorded.length > 0 && (
                <div className="w-[120px]">
                  <select aria-label="Ticker" className={inputCls} value={shown} onChange={(e) => setPicked(e.target.value)}>
                    {recorded.map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                </div>
              )
            }
          >
            <div className="h-[240px]">{shown ? <EChart opt={liveOpts.past} /> : <p className="text-[12.5px] text-text-2">Nothing recorded yet.</p>}</div>
            <p className="mt-1 text-[11.5px] text-text-3">Recorded on this computer on the days you view live prices here. Earlier days aren’t filled in.</p>
          </Card>
        </div>
      )}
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
      {perAccount.length > 0 && (
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          {perAccount.map((a) => (
            <Card key={a.id} title={`What’s in ${a.name}`}>
              <div className="h-[220px]">
                <EChart opt={a.opt} />
              </div>
            </Card>
          ))}
        </div>
      )}
      <Card title="Accounts" pad={false} className="mt-3">
        <table className="w-full text-[12.5px]">
          <tbody>
            {accounts.map((a) => (
              <tr key={a.id} className="border-b border-border last:border-0">
                <td className="px-4 py-2 font-medium">{a.name}</td>
                <td className="px-3 py-2 text-text-2">{RETIREMENT.test(a.subtype ?? '') || RETIREMENT.test(a.name) ? `Retirement${a.subtype ? ` (${a.subtype})` : ''}` : (a.subtype ? a.subtype[0].toUpperCase() + a.subtype.slice(1) : 'Investment')}</td>
                <td className="px-3 py-2 text-text-3">{balanceNote(a)}</td>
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
                {['Holding', 'Account', 'Type', 'Quantity', 'Price', 'Value', ...(live.q ? ['Live price', 'Live value'] : []), 'Cost basis', 'Gain'].map((h, i, all) => (
                  <th key={h} className={cx('px-3 py-2 font-medium', i < 3 ? 'text-left' : 'text-right', i === 0 && 'pl-4', i === all.length - 1 && 'pr-4')}>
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
                    {live.q && (
                      <>
                        <td className="px-3 py-1.5 text-right tabular">{h.ticker && live.q.quotes[h.ticker.trim().toUpperCase()] ? live.q.quotes[h.ticker.trim().toUpperCase()].price.toLocaleString(undefined, { style: 'currency', currency: 'USD' }) : '—'}</td>
                        <td className="px-3 py-1.5 text-right font-medium tabular">{liveValue(h, live.q) === null ? '—' : formatMoney(liveValue(h, live.q)!)}</td>
                      </>
                    )}
                    <td className="px-3 py-1.5 text-right tabular">{h.costBasis === null ? '—' : formatMoney(h.costBasis)}</td>
                    <td className={cx('py-1.5 pl-3 pr-4 text-right tabular', g !== null && g > 0 && 'text-success', g !== null && g < 0 && 'text-danger')}>{g === null ? '—' : formatMoney(g, { sign: 'always' })}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p className="px-4 py-2 text-[11.5px] text-text-3">
            Price, value, cost basis and gain are as of the last update from your brokerage.{' '}
            {live.q ? (
              `Live prices from Finnhub, ${liveAt}${live.q.skipped ? `; the ${live.q.skipped} smallest holdings aren’t priced live` : ''}. Live values are shown beside your brokerage’s figures, never in place of them.`
            ) : (
              <>
                For live prices, add a free Finnhub key in{' '}
                <button type="button" className="font-medium text-accent-ink hover:underline" onClick={() => go('settings')}>
                  Settings
                </button>
                .
              </>
            )}
          </p>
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

