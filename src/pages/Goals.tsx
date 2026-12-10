// Savings goals. A goal sets aside part of one or more account balances; no money moves, and the same
// dollars never count toward two goals (lib/goals.ts).

import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, PiggyBank, Plus } from 'lucide-react'
import { set, toast, useApp, type Data } from '../app/store'
import { dateLabel, isLiability, today as todayFn } from '../lib/finance'
import { GOAL_KIND, type Goal, type GoalKind, allocated, effective, parseGoal, reallocate, status } from '../lib/goals'
import { api, errorMessage } from '../lib/ipc'
import { formatMoney, parseMoney, toDecimal } from '../lib/money'
import { FREQ_LABEL } from '../lib/recurring'
import { MONTHS_PER } from '../lib/sources'
import type { Frequency } from '../lib/types'
import { Btn, Field, Modal, cx, inputCls } from '../ui'
import { Card, Empty, Kpi, Page } from '../ui/page'

type GoalDoc = { id: string; name: string; goal: Goal }

async function loadGoals(): Promise<GoalDoc[]> {
  return (await api.getDocs<unknown>('goal')).flatMap((d) => {
    const goal = parseGoal(d.body)
    return goal ? [{ id: d.id, name: d.name, goal }] : []
  })
}

const per = (f: Frequency) => (f === 'monthly' ? 'a month' : f === 'weekly' ? 'a week' : f === 'annual' ? 'a year' : FREQ_LABEL[f].toLowerCase())

export function Goals() {
  const data = useApp((s) => s.data)!
  const today = todayFn()
  const [goals, setGoals] = useState<GoalDoc[]>([])
  const [edit, setEdit] = useState<GoalDoc | 'new' | null>(null)
  const reload = () => void loadGoals().then(setGoals, (e) => toast(errorMessage(e), 'error'))
  useEffect(reload, [data.version])

  const have = useMemo(() => effective(goals, data.accounts), [goals, data.version])
  const stats = goals.map((g) => ({ g, s: status(g.goal, have.get(g.id) ?? 0, today) }))
  const saved = stats.reduce((t, x) => t + x.s.current, 0)
  const dated = stats.filter((x) => x.g.goal.targetDate && x.s.remaining > 0)
  const short = data.accounts.filter((a) => {
    const asked = allocated(goals.map((g) => g.goal), a.id)
    return asked > 0 && asked > Math.max(0, a.balanceCurrent ?? 0)
  })

  return (
    <Page
      title="Savings Goals"
      subtitle="Set aside part of your balances for what you’re saving toward. Nothing moves between accounts."
      actions={
        <Btn variant="primary" onClick={() => setEdit('new')}>
          <Plus className="size-4" /> New goal
        </Btn>
      }
    >
      {goals.length === 0 ? (
        <Card>
          <Empty icon={<PiggyBank />} title="No goals yet" action={<Btn variant="primary" onClick={() => setEdit('new')}>Create a goal</Btn>}>
            An emergency fund, a down payment, a trip. Pick how much to set aside from which accounts, and Simple Budget tracks your progress.
          </Empty>
        </Card>
      ) : (
        <>
          {short.map((a) => (
            <div key={a.id} role="alert" className="mb-3 flex items-start gap-2.5 rounded-xl border border-warn/40 bg-warn/5 px-4 py-2.5 text-[13px]">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" />
              <span>
                Your goals set aside {formatMoney(allocated(goals.map((g) => g.goal), a.id))} from <b>{a.name}</b>, which holds {formatMoney(Math.max(0, a.balanceCurrent ?? 0))}. Each goal’s share from it is scaled down so nothing is counted twice.
              </span>
            </div>
          ))}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Saved toward goals" value={formatMoney(saved)} detail={`of ${formatMoney(goals.reduce((t, g) => t + g.goal.target, 0))} in all`} />
            <Kpi label="Still to save" value={formatMoney(stats.reduce((t, x) => t + x.s.remaining, 0))} />
            <Kpi label="On track" value={dated.length ? `${dated.filter((x) => !x.s.behind).length} of ${dated.length}` : '—'} detail="Goals with a target date" tone={dated.some((x) => x.s.behind) ? 'bad' : undefined} />
            <Kpi label="Planned each month" value={formatMoney(goals.reduce((t, g) => t + (g.goal.plan ? Math.round(g.goal.plan.amount * MONTHS_PER[g.goal.plan.frequency]) : 0), 0))} detail="Across all goals" />
          </div>
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            {stats.map(({ g, s }) => (
              <GoalCard key={g.id} g={g} s={s} onEdit={() => setEdit(g)} />
            ))}
          </div>
        </>
      )}
      {edit && <GoalDialog g={edit === 'new' ? null : edit} goals={goals} data={data} today={today} close={() => setEdit(null)} saved={() => (setEdit(null), reload())} />}
    </Page>
  )
}

function GoalCard({ g, s, onEdit }: { g: GoalDoc; s: ReturnType<typeof status>; onEdit: () => void }) {
  const { goal } = g
  const freq = goal.plan?.frequency ?? 'monthly'
  return (
    <section aria-label={g.name} className="rounded-xl border border-border bg-panel px-4 py-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <button type="button" className="truncate text-left text-[14px] font-semibold hover:underline" onClick={onEdit}>
            {g.name}
          </button>
          <p className="text-[12px] text-text-3">
            {GOAL_KIND[goal.kind]}
            {goal.targetDate && ` · by ${dateLabel(goal.targetDate, true)}`}
          </p>
        </div>
        {s.remaining === 0 ? (
          <span className="flex items-center gap-1 text-[12px] font-medium text-success">
            <CheckCircle2 className="size-3.5" /> Reached
          </span>
        ) : goal.targetDate ? (
          <span className={cx('rounded-full px-2 py-0.5 text-[11.5px] font-medium', s.behind ? 'bg-danger/10 text-danger' : 'bg-success/10 text-success')}>{s.behind ? 'Behind' : 'On track'}</span>
        ) : null}
      </div>
      <div className="mt-3 flex items-baseline justify-between text-[13px]">
        <span className="text-[20px] font-semibold tabular">{formatMoney(s.current)}</span>
        <span className="text-text-2 tabular">
          {Math.round(s.progress * 100)}% of {formatMoney(goal.target)}
        </span>
      </div>
      <div className="mt-1.5 h-2 rounded-full bg-hover" role="meter" aria-label={`${g.name} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(s.progress * 100)}>
        <div className={cx('h-full rounded-full', s.remaining === 0 ? 'bg-success' : 'bg-accent')} style={{ width: `${s.progress * 100}%` }} />
      </div>
      <ul className="mt-2.5 space-y-0.5 text-[12.5px] text-text-2">
        {s.needed !== null && s.remaining > 0 && (
          <li>
            Save <b className="text-text tabular">{formatMoney(s.needed)}</b> {per(freq)} to reach it by {dateLabel(goal.targetDate!, true)}.
          </li>
        )}
        {s.remaining > 0 && (
          <li>
            {goal.plan ? (
              s.eta ? (
                <>
                  At {formatMoney(goal.plan.amount)} {per(goal.plan.frequency)}: about <b className="text-text">{dateLabel(s.eta, true)}</b>.
                </>
              ) : (
                <>At {formatMoney(goal.plan.amount)} {per(goal.plan.frequency)} it would take more than 100 years.</>
              )
            ) : s.paceEta ? (
              <>
                At your pace over the last 3 months: about <b className="text-text">{dateLabel(s.paceEta, true)}</b>.
              </>
            ) : (
              'Add a planned contribution to see when you’ll get there.'
            )}
          </li>
        )}
      </ul>
    </section>
  )
}

function GoalDialog({ g, goals, data, today, close, saved }: { g: GoalDoc | null; goals: GoalDoc[]; data: Data; today: string; close: () => void; saved: () => void }) {
  const goal = g?.goal
  const [name, setName] = useState(g?.name ?? '')
  const [kind, setKind] = useState<GoalKind>(goal?.kind ?? 'emergency')
  const [target, setTarget] = useState(goal ? toDecimal(goal.target) : '')
  const [targetDate, setTargetDate] = useState(goal?.targetDate ?? '')
  const [plan, setPlan] = useState(goal?.plan ? toDecimal(goal.plan.amount) : '')
  const [freq, setFreq] = useState<Frequency>(goal?.plan?.frequency ?? 'monthly')
  const [alloc, setAlloc] = useState<Record<string, string>>(Object.fromEntries((goal?.allocations ?? []).map((a) => [a.accountId, toDecimal(a.amount)])))
  const others = goals.filter((x) => x.id !== g?.id).map((x) => x.goal)
  const accounts = data.accounts.filter((a) => !a.closed && !isLiability(a.kind) && a.kind !== 'property' && (a.balanceCurrent ?? 0) > 0)
  const targetCents = parseMoney(target)
  const planCents = plan.trim() ? parseMoney(plan) : 0
  const allocations = Object.entries(alloc).flatMap(([accountId, v]) => {
    const c = v.trim() ? parseMoney(v) : 0
    return c && c > 0 ? [{ accountId, amount: c }] : []
  })
  const badAlloc = Object.values(alloc).some((v) => v.trim() && (parseMoney(v) === null || parseMoney(v)! < 0))
  const ok = name.trim() && targetCents && targetCents > 0 && planCents !== null && planCents >= 0 && !badAlloc

  const run = async (f: () => Promise<unknown>) => {
    try {
      await f()
      saved()
    } catch (e) {
      toast(errorMessage(e), 'error')
    }
  }
  const save = () => {
    const base: Goal = goal ?? { kind, target: targetCents!, targetDate: null, allocations: [], plan: null, history: [] }
    const next = reallocate({ ...base, kind, target: targetCents!, targetDate: targetDate || null, plan: planCents ? { amount: planCents, frequency: freq } : null }, allocations, today)
    return run(() => api.saveDoc({ id: g?.id ?? '', kind: 'goal', name: name.trim(), body: next }))
  }
  const history = [...(goal?.history ?? [])].reverse().slice(0, 12)

  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={g ? g.name : 'New goal'}
      description="Setting money aside here doesn’t move it. It marks part of an account’s balance as meant for this goal."
      width={560}
      footer={
        <>
          {g && (
            <Btn variant="ghost" className="mr-auto" onClick={() => void run(() => api.deleteDoc(g.id))}>
              Delete goal
            </Btn>
          )}
          <Btn onClick={close}>Cancel</Btn>
          <Btn variant="primary" disabled={!ok} onClick={() => void save()}>
            Save
          </Btn>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name">
          <input className={inputCls} value={name} maxLength={100} autoFocus onChange={(e) => setName(e.target.value)} placeholder="e.g. Emergency fund" />
        </Field>
        <Field label="Type">
          <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value as GoalKind)}>
            {(Object.keys(GOAL_KIND) as GoalKind[]).map((k) => (
              <option key={k} value={k}>
                {GOAL_KIND[k]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Target amount">
          <input className={cx(inputCls, 'tabular')} inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="0.00" />
        </Field>
        <Field label="Target date (optional)">
          <input type="date" className={inputCls} value={targetDate} min={today} onChange={(e) => setTargetDate(e.target.value)} />
        </Field>
        <Field label="Planned contribution (optional)">
          <input className={cx(inputCls, 'tabular')} inputMode="decimal" value={plan} onChange={(e) => setPlan(e.target.value)} placeholder="0.00" />
        </Field>
        <Field label="How often">
          <select className={inputCls} value={freq} onChange={(e) => setFreq(e.target.value as Frequency)}>
            {(Object.keys(FREQ_LABEL) as Frequency[]).map((f) => (
              <option key={f} value={f}>
                {FREQ_LABEL[f]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <p className="mb-1.5 mt-4 text-[12.5px] font-medium">Set aside from</p>
      {accounts.length === 0 ? (
        <p className="text-[12.5px] text-text-2">No accounts with a balance to set aside from yet.</p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {accounts.map((a) => {
            const free = Math.max(0, (a.balanceCurrent ?? 0) - allocated(others, a.id))
            return (
              <li key={a.id} className="flex items-center gap-3 px-3 py-2 text-[12.5px]">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{a.name}</p>
                  <p className="text-text-3">
                    {formatMoney(a.balanceCurrent ?? 0)} balance · {formatMoney(free)} not set aside for other goals
                  </p>
                </div>
                <input aria-label={`Set aside from ${a.name}`} className={cx(inputCls, 'tabular !w-[120px]')} inputMode="decimal" placeholder="0.00" value={alloc[a.id] ?? ''} onChange={(e) => setAlloc({ ...alloc, [a.id]: e.target.value })} />
              </li>
            )
          })}
        </ul>
      )}
      {history.length > 0 && (
        <>
          <p className="mb-1.5 mt-4 text-[12.5px] font-medium">Contributions</p>
          <ul className="max-h-[150px] overflow-y-auto text-[12.5px]">
            {history.map(([d, amt], i) => (
              <li key={i} className="flex justify-between py-0.5">
                <span className="text-text-2">{dateLabel(d, true)}</span>
                <span className={cx('tabular', amt > 0 && 'text-success')}>{formatMoney(amt, { sign: 'always' })}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  )
}

const raised = new Set<string>()

/** Notifies when a goal is reached, and once a month while a dated goal is behind schedule. */
export function useGoalAlerts() {
  const version = useApp((s) => s.data?.version)
  useEffect(() => {
    const d = useApp.getState().data
    if (!d) return
    void (async () => {
      const today = todayFn()
      const goals = await loadGoals()
      const have = effective(goals, d.accounts)
      let any = false
      for (const g of goals) {
        const s = status(g.goal, have.get(g.id) ?? 0, today)
        const alert =
          s.remaining === 0
            ? { key: `goal-reached:${g.id}:${g.goal.target}`, title: `You reached ${g.name}`, body: `${formatMoney(s.current)} set aside of your ${formatMoney(g.goal.target)} goal.` }
            : s.behind
              ? { key: `goal-behind:${g.id}:${today.slice(0, 7)}`, title: `${g.name} is behind schedule`, body: `Saving ${formatMoney(s.needed ?? 0)} ${per(g.goal.plan?.frequency ?? 'monthly')} would reach it by ${dateLabel(g.goal.targetDate!, true)}.` }
              : null
        if (!alert || raised.has(alert.key)) continue
        raised.add(alert.key)
        any = true
        await api.notify('goal', alert.key, alert.title, alert.body)
      }
      if (any) {
        const notifications = await api.getNotifications()
        set((st) => (st.data ? { data: { ...st.data, notifications } } : {}))
      }
    })().catch(() => {})
  }, [version])
}
