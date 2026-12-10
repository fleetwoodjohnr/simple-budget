// Recurring payments and subscriptions: what repeats, what it costs per month and year, what's due
// next, how prices changed. The user confirms, edits, dismisses or adds series. Nothing here pays,
// cancels or changes anything at a bank.

import { useState } from 'react'
import { CalendarClock, Plus, RefreshCw, TrendingUp } from 'lucide-react'
import { AccountSelect, CategorySelect } from '../app/pickers'
import { mutate, useApp } from '../app/store'
import { addDays, dateLabel, today as todayFn } from '../lib/finance'
import { api } from '../lib/ipc'
import { formatMoney, parseMoney, toDecimal } from '../lib/money'
import { FREQ_LABEL, RKIND_LABEL, average, occurrences, perMonth, perYear, priceChanges } from '../lib/recurring'
import type { Frequency, Recurring as R, RecurringEdit } from '../lib/types'
import { Btn, Field, Modal, Segmented, cx, inputCls } from '../ui'
import { Card, Empty, Kpi, Page } from '../ui/page'

const toEdit = (r: R): RecurringEdit => ({ id: r.id, name: r.name, frequency: r.frequency, amount: r.amount, nextDate: r.nextDate, kind: r.kind, status: r.status, accountId: r.accountId, categoryId: r.categoryId })
const setStatus = (r: R, status: R['status'], done: string) => mutate(() => api.saveRecurring({ ...toEdit(r), status }), done)

export const Recurring = () => <RecurringPage subs={false} />
export const Subscriptions = () => <RecurringPage subs />

function RecurringPage({ subs }: { subs: boolean }) {
  const data = useApp((s) => s.data)!
  const [edit, setEdit] = useState<R | 'new' | null>(null)
  const [show, setShow] = useState<'all' | 'out' | 'in'>('all')
  const [dismissedOpen, setDismissedOpen] = useState(false)
  const today = todayFn()
  const soon = addDays(today, 30)
  const list = data.recurring.filter((r) => !subs || r.kind === 'subscription')
  const active = list.filter((r) => r.status !== 'dismissed')
  const review = active.filter((r) => r.status === 'detected')
  const dismissed = list.filter((r) => r.status === 'dismissed')
  const out = active.filter((r) => r.amount < 0)
  const inn = active.filter((r) => r.amount > 0)
  const sum = (rs: R[], f: (r: R) => number) => rs.reduce((s, r) => s + f(r), 0)
  const upcoming = active
    .flatMap((r) => occurrences(r, today, soon).map((date) => ({ r, date })))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.r.name.localeCompare(b.r.name)))
  const shown = active.filter((r) => show === 'all' || (show === 'out' ? r.amount < 0 : r.amount > 0)).sort((a, b) => perMonth(b) - perMonth(a))

  return (
    <Page
      title={subs ? 'Subscriptions' : 'Recurring'}
      subtitle={subs ? 'Services that charge you on a schedule. Simple Budget never cancels anything: to stop one, contact the company.' : 'Bills, subscriptions, loan payments and paychecks that repeat.'}
      actions={
        <>
          <Btn onClick={() => mutate(async () => ((await api.detectRecurring()), true), 'Checked your history for repeating payments')}>
            <RefreshCw className="size-4" /> Look for new ones
          </Btn>
          <Btn variant="primary" onClick={() => setEdit('new')}>
            <Plus className="size-4" /> Add
          </Btn>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {subs ? (
          <>
            <Kpi label="Per month" value={formatMoney(sum(out, perMonth))} detail={`${out.length} subscription${out.length === 1 ? '' : 's'}`} />
            <Kpi label="Per year" value={formatMoney(sum(out, perYear))} />
            <Kpi label="Renewing in 30 days" value={formatMoney(-sum(upcoming.filter((u) => u.r.amount < 0).map((u) => u.r), (r) => r.amount))} detail={`${upcoming.length} payment${upcoming.length === 1 ? '' : 's'}`} />
            <Kpi label="Waiting for you" value={String(review.length)} detail="Found in your history, not yet confirmed" />
          </>
        ) : (
          <>
            <Kpi label="Money out per month" value={formatMoney(sum(out, perMonth))} detail={`${formatMoney(sum(out, perYear))} a year`} />
            <Kpi label="Money in per month" value={formatMoney(sum(inn, perMonth))} detail={`${formatMoney(sum(inn, perYear))} a year`} />
            <Kpi label="Left after recurring" value={formatMoney(sum(inn, perMonth) - sum(out, perMonth), { sign: 'always' })} tone={sum(inn, perMonth) >= sum(out, perMonth) ? 'good' : 'bad'} detail="Per month, before other spending" />
            <Kpi label="Due in 30 days" value={formatMoney(-sum(upcoming.filter((u) => u.r.amount < 0).map((u) => u.r), (r) => r.amount))} detail={`${upcoming.filter((u) => u.r.amount < 0).length} payments out`} />
          </>
        )}
      </div>

      {review.length > 0 && (
        <Card title="Is this recurring?" className="mt-3" pad={false}>
          <ul className="divide-y divide-border">
            {review.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-4 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium">{r.name}</p>
                  <p className="text-[12px] text-text-2">
                    {RKIND_LABEL[r.kind]} · {FREQ_LABEL[r.frequency]} · about {formatMoney(average(r))}
                    {r.lastDate && ` · last ${dateLabel(r.lastDate, true)}`}
                  </p>
                </div>
                <Btn size="sm" variant="ghost" onClick={() => setEdit(r)}>
                  Edit
                </Btn>
                <Btn size="sm" onClick={() => void setStatus(r, 'dismissed', `${r.name} won’t be treated as recurring`)}>
                  Not recurring
                </Btn>
                <Btn size="sm" variant="primary" onClick={() => void setStatus(r, 'confirmed', `${r.name} confirmed`)}>
                  Confirm
                </Btn>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="mt-3 grid gap-3 xl:grid-cols-[1fr_320px]">
        <Card title={subs ? 'Your subscriptions' : 'Everything that repeats'} pad={false} actions={!subs && <Segmented label="Show" value={show} onChange={setShow} options={[{ value: 'all', label: 'All' }, { value: 'out', label: 'Money out' }, { value: 'in', label: 'Money in' }]} />}>
          {shown.length === 0 ? (
            <Empty icon={<CalendarClock />} title={subs ? 'No subscriptions yet' : 'Nothing recurring yet'}>
              They’re found automatically once there are a few months of history. You can also add one.
            </Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-[12.5px]">
                <thead>
                  <tr className="border-b border-border text-left text-text-2">
                    <th className="px-4 py-2 font-medium">Name</th>
                    <th className="px-2 py-2 font-medium">How often</th>
                    <th className="px-2 py-2 text-right font-medium">Average</th>
                    <th className="px-2 py-2 font-medium">Last</th>
                    <th className="px-2 py-2 font-medium">Next</th>
                    <th className="px-2 py-2 text-right font-medium">Per month</th>
                    <th className="px-4 py-2 text-right font-medium">Per year</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => {
                    const change = priceChanges(r).at(-1)
                    const recent = (r.kind === 'subscription' || r.kind === 'loan') && change && change.date >= addDays(today, -120) && change.to > change.from
                    return (
                      <tr key={r.id} className="cursor-pointer border-b border-border last:border-0 hover:bg-hover" onClick={() => setEdit(r)}>
                        <td className="max-w-[260px] px-4 py-2">
                          <button type="button" className="flex max-w-full items-center gap-1.5 text-left font-medium" onClick={(e) => (e.stopPropagation(), setEdit(r))}>
                            <span className="truncate">{r.name}</span>
                            {recent && <TrendingUp className="size-3.5 shrink-0 text-warn" aria-label={`Price went up from ${formatMoney(change.from)} to ${formatMoney(change.to)}`} />}
                          </button>
                          <p className="text-[11.5px] text-text-3">
                            {RKIND_LABEL[r.kind]}
                            {r.status === 'detected' && ' · not confirmed'}
                            {r.source === 'manual' && ' · added by you'}
                          </p>
                        </td>
                        <td className="px-2 py-2 text-text-2">{FREQ_LABEL[r.frequency]}</td>
                        <td className={cx('px-2 py-2 text-right tabular', r.amount > 0 && 'text-success')}>{formatMoney(average(r))}</td>
                        <td className="whitespace-nowrap px-2 py-2 text-text-2">{r.lastDate ? dateLabel(r.lastDate) : '—'}</td>
                        <td className={cx('whitespace-nowrap px-2 py-2', r.nextDate && r.nextDate < today ? 'text-warn' : 'text-text-2')}>{r.nextDate ? dateLabel(r.nextDate) : '—'}</td>
                        <td className="px-2 py-2 text-right tabular">{formatMoney(perMonth(r))}</td>
                        <td className="px-4 py-2 text-right tabular text-text-2">{formatMoney(perYear(r))}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="Next 30 days" pad={false}>
          {upcoming.length === 0 ? (
            <p className="px-4 py-6 text-center text-[12.5px] text-text-3">Nothing expected.</p>
          ) : (
            <ul className="max-h-[520px] divide-y divide-border overflow-y-auto">
              {upcoming.map(({ r, date }) => (
                <li key={`${r.id}:${date}`} className="flex items-center gap-3 px-4 py-2 text-[12.5px]">
                  <span className="w-[54px] shrink-0 text-text-2">{dateLabel(date)}</span>
                  <span className="min-w-0 flex-1 truncate">{r.name}</span>
                  <span className={cx('tabular', r.amount > 0 && 'text-success')}>{formatMoney(r.amount, { sign: r.amount > 0 ? 'always' : 'auto' })}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="border-t border-border px-4 py-2 text-[11.5px] text-text-3">Expected from past payments. Amounts and dates can differ.</p>
        </Card>
      </div>

      {dismissed.length > 0 && (
        <div className="mt-3">
          <Btn size="sm" variant="ghost" onClick={() => setDismissedOpen(!dismissedOpen)} aria-expanded={dismissedOpen}>
            {dismissedOpen ? 'Hide' : 'Show'} {dismissed.length} marked “not recurring”
          </Btn>
          {dismissedOpen && (
            <ul className="mt-1 divide-y divide-border rounded-xl border border-border bg-panel">
              {dismissed.map((r) => (
                <li key={r.id} className="flex items-center gap-3 px-4 py-2 text-[12.5px]">
                  <span className="min-w-0 flex-1 truncate">{r.name}</span>
                  <span className="text-text-2">
                    {FREQ_LABEL[r.frequency]} · {formatMoney(average(r))}
                  </span>
                  <Btn size="sm" onClick={() => void setStatus(r, 'confirmed', `${r.name} restored`)}>
                    It is recurring
                  </Btn>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {edit && <EditDialog r={edit === 'new' ? null : edit} subs={subs} close={() => setEdit(null)} />}
    </Page>
  )
}

function EditDialog({ r, subs, close }: { r: R | null; subs: boolean; close: () => void }) {
  const [name, setName] = useState(r?.name ?? '')
  const [kind, setKind] = useState<R['kind']>(r?.kind ?? (subs ? 'subscription' : 'bill'))
  const [dir, setDir] = useState<'out' | 'in'>(r && r.amount > 0 ? 'in' : 'out')
  const [amount, setAmount] = useState(r ? toDecimal(Math.abs(r.amount)) : '')
  const [frequency, setFrequency] = useState<Frequency>(r?.frequency ?? 'monthly')
  const [nextDate, setNextDate] = useState(r?.nextDate ?? '')
  const [accountId, setAccountId] = useState(r?.accountId ?? null)
  const [categoryId, setCategoryId] = useState(r?.categoryId ?? null)
  const cents = parseMoney(amount)
  const ok = name.trim() && cents !== null && cents > 0
  const changes = r ? priceChanges(r) : []
  const save = () =>
    ok &&
    void mutate(
      () => api.saveRecurring({ id: r?.id ?? 0, name: name.trim(), frequency, amount: dir === 'out' ? -Math.abs(cents!) : Math.abs(cents!), nextDate: nextDate || null, kind, status: r?.status === 'dismissed' || !r ? 'confirmed' : r.status === 'detected' ? 'confirmed' : r.status, accountId, categoryId }),
      r ? 'Saved' : 'Added',
    ).then((x) => x !== undefined && close())
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={r ? r.name : subs ? 'Add a subscription' : 'Add a recurring payment'}
      description={r?.source === 'auto' ? 'Found in your history. Saving your changes keeps them from being overwritten.' : undefined}
      width={560}
      footer={
        <>
          {r && r.source === 'manual' && (
            <Btn variant="ghost" className="mr-auto" onClick={() => void mutate(() => api.deleteRecurring(r.id), 'Removed').then(close)}>
              Delete
            </Btn>
          )}
          {r && r.source === 'auto' && r.status !== 'dismissed' && (
            <Btn variant="ghost" className="mr-auto" onClick={() => void setStatus(r, 'dismissed', `${r.name} won’t be treated as recurring`).then(close)}>
              Not recurring
            </Btn>
          )}
          <Btn onClick={close}>Cancel</Btn>
          <Btn variant="primary" disabled={!ok} onClick={save}>
            {r?.status === 'detected' ? 'Confirm' : 'Save'}
          </Btn>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2">
          <Field label="Name">
            <input className={inputCls} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="e.g. Rent" autoFocus={!r} />
          </Field>
        </div>
        <Field label="Type">
          <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value as R['kind'])}>
            {(Object.keys(RKIND_LABEL) as R['kind'][]).map((k) => (
              <option key={k} value={k}>
                {RKIND_LABEL[k]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="How often">
          <select className={inputCls} value={frequency} onChange={(e) => setFrequency(e.target.value as Frequency)}>
            {(Object.keys(FREQ_LABEL) as Frequency[]).map((f) => (
              <option key={f} value={f}>
                {FREQ_LABEL[f]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Amount">
          <div className="flex gap-1.5">
            <div className="w-[120px] shrink-0">
              <select aria-label="Direction" className={inputCls} value={dir} onChange={(e) => setDir(e.target.value as 'out' | 'in')}>
                <option value="out">Money out</option>
                <option value="in">Money in</option>
              </select>
            </div>
            <input className={inputCls} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" aria-label="Amount" />
          </div>
        </Field>
        <Field label="Next date">
          <input type="date" className={inputCls} value={nextDate} onChange={(e) => setNextDate(e.target.value)} />
        </Field>
        <Field label="Account">
          <AccountSelect label="Account" value={accountId} onChange={setAccountId} none="Not set" />
        </Field>
        <Field label="Category">
          <CategorySelect label="Category" value={categoryId} onChange={setCategoryId} none="Not set" />
        </Field>
      </div>
      {r && r.history.length > 0 && (
        <div className="mt-4">
          <p className="mb-1 text-[12px] font-medium text-text-2">
            Payments ({r.history.length}) · average {formatMoney(average(r))}
          </p>
          {changes.length > 0 && (
            <ul className="mb-1.5 text-[12px] text-text-2">
              {changes.slice(-4).map((c) => (
                <li key={c.date}>
                  <span className={c.to > c.from ? 'text-warn' : 'text-success'}>{c.to > c.from ? 'Up' : 'Down'}</span> from {formatMoney(c.from)} to {formatMoney(c.to)} on {dateLabel(c.date, true)}
                </li>
              ))}
            </ul>
          )}
          <div className="flex max-h-[120px] flex-wrap gap-1 overflow-y-auto">
            {r.history
              .slice()
              .reverse()
              .map(([d, a]) => (
                <span key={d} className="rounded bg-hover px-1.5 py-0.5 text-[11.5px] tabular text-text-2">
                  {dateLabel(d, true)} · {formatMoney(Math.abs(a))}
                </span>
              ))}
          </div>
        </div>
      )}
    </Modal>
  )
}
