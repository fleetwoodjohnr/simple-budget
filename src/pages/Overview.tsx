import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, ArrowRight } from 'lucide-react'
import { go, useApp } from '../app/store'
import { api } from '../lib/ipc'
import * as F from '../lib/finance'
import { formatCompact, formatMoney } from '../lib/money'
import { ACCOUNT_GROUPS, accountLabel, categoryIndex } from '../lib/names'
import type { TxnRow } from '../lib/types'
import { Btn, cx } from '../ui'
import { Amount, Card, Empty, Kpi, Page } from '../ui/page'

function pct(now: number, before: number) {
  if (!before) return null
  return Math.round(((now - before) / Math.abs(before)) * 100)
}

export function Overview() {
  const data = useApp((s) => s.data)!
  const { facts, accounts, categories, recurring, version } = data
  const today = F.today()
  const start = F.monthStart(today)
  // Same day of last month, so a half-finished month is compared with the same half.
  const lastStart = F.addMonths(start, -1)
  const lastSameDay = F.addMonths(today, -1)

  const calc = useMemo(() => {
    const now = F.totals(facts, { from: start, to: today })
    const before = F.totals(facts, { from: lastStart, to: lastSameDay })
    const cats = categoryIndex(categories)
    const byRoot = new Map<number | null, number>()
    for (const [id, v] of F.spendingByCategory(facts, { from: start, to: today })) {
      const r = cats.root(id)?.id ?? null
      byRoot.set(r, (byRoot.get(r) ?? 0) + v)
    }
    const top = [...byRoot].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])
    const months = F.byMonth(facts, F.addMonths(start, -5), F.monthEnd(today))
    return { now, before, cats, top, months, nw: F.netWorth(accounts) }
    // `version` changes whenever data reloads.
  }, [version, start, today])

  const [recent, setRecent] = useState<TxnRow[]>([])
  const [review, setReview] = useState(0)
  useEffect(() => {
    void api.getTransactions({ limit: 8, desc: true }).then((p) => setRecent(p.rows))
    void api.getTransactions({ limit: 1, review: 'any' }).then((p) => setReview(p.total))
  }, [version])

  const upcoming = recurring
    .filter((r) => r.status !== 'dismissed' && r.nextDate && r.nextDate >= today && r.nextDate <= F.addDays(today, 14) && r.amount < 0)
    .sort((a, b) => (a.nextDate! < b.nextDate! ? -1 : 1))
  const spendChange = pct(calc.now.spending, calc.before.spending)
  const maxMonth = Math.max(1, ...calc.months.map((m) => Math.max(m.income, m.spending)))
  const totalSpend = calc.top.reduce((s, [, v]) => s + v, 0)
  const acctName = new Map(accounts.map((a) => [a.id, a.name]))

  return (
    <Page title="Overview" subtitle={F.monthLabel(today, true)}>
      {review > 0 && (
        <button onClick={() => go('transactions')} className="mb-4 flex w-full items-center gap-2.5 rounded-xl border border-border bg-panel px-4 py-2.5 text-left text-[13px] hover:border-accent">
          <AlertCircle className="size-4 text-accent-ink" />
          <span className="flex-1">
            <b>{review.toLocaleString()}</b> {review === 1 ? 'transaction needs' : 'transactions need'} a look: uncategorized, possible transfers or duplicates.
          </span>
          <ArrowRight className="size-4 text-text-3" />
        </button>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi
          label="Spent this month"
          value={formatMoney(calc.now.spending)}
          detail={spendChange === null ? 'Nothing to compare yet' : `${spendChange > 0 ? '+' : ''}${spendChange}% vs. this point last month`}
        />
        <Kpi label="Income this month" value={formatMoney(calc.now.income)} detail={`${formatMoney(calc.before.income)} by this point last month`} />
        <Kpi label="Net cash flow" value={formatMoney(calc.now.net, { sign: 'always' })} tone={calc.now.net >= 0 ? 'good' : 'bad'} detail="Income minus spending" />
        <Kpi label="Net worth" value={formatMoney(calc.nw.net)} detail={`${formatMoney(calc.nw.liquid)} in cash`} />
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-[3fr_2fr]">
        <Card title="Spending by category" actions={<span className="text-[12px] text-text-3">This month</span>}>
          {calc.top.length === 0 ? (
            <Empty title="No spending yet this month" />
          ) : (
            <ul className="flex flex-col gap-2.5">
              {calc.top.slice(0, 8).map(([id, v]) => (
                <li key={String(id)}>
                  <div className="mb-1 flex items-baseline justify-between text-[12.5px]">
                    <span className="flex items-center gap-2">
                      <span className="size-2.5 rounded-sm" style={{ background: calc.cats.color(id) }} />
                      {calc.cats.name(id)}
                    </span>
                    <span className="tabular text-text-2">
                      {formatMoney(v)} <span className="text-text-3">· {Math.round((v / totalSpend) * 100)}%</span>
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-hover">
                    <div className="h-full rounded-full" style={{ width: `${(v / calc.top[0][1]) * 100}%`, background: calc.cats.color(id) }} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Last six months" actions={<span className="flex items-center gap-3 text-[11.5px] text-text-3"><span className="flex items-center gap-1"><i className="size-2 rounded-sm bg-[var(--chart-3)]" />Income</span><span className="flex items-center gap-1"><i className="size-2 rounded-sm bg-[var(--chart-2)]" />Spending</span></span>}>
          <div className="flex h-[190px] items-end gap-3" role="img" aria-label="Income and spending for the last six months">
            {calc.months.map((m) => (
              <div key={m.month} className="flex flex-1 flex-col items-center gap-1.5">
                <div className="flex h-[160px] w-full items-end justify-center gap-1">
                  <Bar value={m.income} max={maxMonth} color="var(--chart-3)" title={`Income ${formatMoney(m.income)}`} />
                  <Bar value={m.spending} max={maxMonth} color="var(--chart-2)" title={`Spending ${formatMoney(m.spending)}`} />
                </div>
                <span className="text-[11px] text-text-3">{F.monthLabel(m.month)}</span>
              </div>
            ))}
          </div>
          <p className="mt-2 text-right text-[11.5px] text-text-3">Top of scale {formatCompact(maxMonth)}</p>
        </Card>
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-3">
        <Card title="Recent transactions" className="lg:col-span-2" pad={false} actions={<Btn size="sm" variant="ghost" onClick={() => go('transactions')}>See all</Btn>}>
          {recent.length === 0 ? (
            <Empty title="No transactions yet" />
          ) : (
            <table className="w-full table-fixed text-[12.5px]">
              <colgroup>
                <col className="w-[70px]" />
                <col />
                <col className="w-[150px]" />
                <col className="w-[110px]" />
              </colgroup>
              <tbody>
                {recent.map((t) => (
                  <tr key={t.id} className="border-b border-border last:border-0">
                    <td className="py-2 pl-4 text-text-3">{F.dateLabel(t.date)}</td>
                    <td className="truncate py-2 pr-3" title={acctName.get(t.accountId)}>
                      {t.merchant ?? t.description}
                      {t.pending && <span className="ml-1.5 text-[11px] text-text-3">Pending</span>}
                    </td>
                    <td className="truncate py-2 pr-3 text-text-2">{calc.cats.name(t.categoryId)}</td>
                    <td className="py-2 pr-4 text-right">
                      <Amount cents={t.amount} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card title="Due in the next two weeks" pad={false} actions={<Btn size="sm" variant="ghost" onClick={() => go('recurring')}>All recurring</Btn>}>
          {upcoming.length === 0 ? (
            <Empty title="Nothing due" />
          ) : (
            <ul>
              {upcoming.slice(0, 8).map((r) => (
                <li key={r.id} className="flex items-center gap-3 border-b border-border px-4 py-2 text-[12.5px] last:border-0">
                  <span className="w-[52px] text-text-3">{F.dateLabel(r.nextDate!)}</span>
                  <span className="min-w-0 flex-1 truncate">{r.name}</span>
                  <Amount cents={r.amount} signed={false} className="text-text-2" />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card title="Accounts" className="mt-3" pad={false} actions={<Btn size="sm" variant="ghost" onClick={() => go('accounts')}>Manage</Btn>}>
        <div className="grid sm:grid-cols-2 lg:grid-cols-5">
          {ACCOUNT_GROUPS.map((g) => {
            const list = accounts.filter((a) => g.kind.includes(a.kind) && !a.closed && !a.hidden)
            if (!list.length) return null
            const total = list.reduce((s, a) => s + (a.balanceCurrent ?? 0), 0)
            return (
              <div key={g.label} className="border-border p-4 [&:not(:last-child)]:border-r">
                <p className="text-[12px] font-medium text-text-2">{g.label}</p>
                <p className="mt-0.5 text-[17px] font-semibold tabular">{formatMoney(total)}</p>
                <ul className="mt-2 flex flex-col gap-1">
                  {list.map((a) => (
                    <li key={a.id} className="flex justify-between gap-2 text-[12px]" title={accountLabel(a)}>
                      <span className="truncate text-text-2">{a.name}</span>
                      <span className="tabular text-text-2">{formatMoney(a.balanceCurrent ?? 0)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )
          })}
        </div>
      </Card>
    </Page>
  )
}

function Bar({ value, max, color, title }: { value: number; max: number; color: string; title: string }) {
  return <div title={title} className={cx('w-[38%] max-w-[18px] rounded-t-[3px]')} style={{ height: `${Math.max(1, (value / max) * 100)}%`, background: color }} />
}
