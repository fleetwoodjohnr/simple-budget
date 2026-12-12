// Budgets: periods, which line each transaction counts toward, rollover, progress, recommendations.
// Spending is counted exactly as in finance.ts (see docs/CALCULATIONS.md, "Budgets").

import { EXCLUDED, HOLD, INCOME_KINDS, SPENDING_KINDS, addDays, addMonths, monthStart, parseDate } from './finance'
import { formatMoney } from './money'
import type { Category, Facts, Frequency } from './types'

export type PeriodKind = 'weekly' | 'monthly' | 'annual' | 'paycheck' | 'custom' | 'rolling'
export type Target = { category: number } | { merchant: number } | { account: string }

export interface Line {
  id: string
  target: Target
  /** Cents per period. */
  amount: number
  /** A bill of a known amount (rent): projected as the full amount, not from the pace of spending. */
  fixed: boolean
  /** Carry what's left (or overspent) into the next period. */
  rollover: boolean
}

export interface Budget {
  period: PeriodKind
  /** Periods are counted from this date: the first day of a week, month, year or pay period. */
  start: string
  /** Custom: the last day. */
  end?: string
  /** Rolling: the number of days up to today. */
  days?: number
  /** Paycheck: how often pay arrives. */
  pay?: Frequency
  method: 'standard' | 'zero' | 'envelope'
  /** Zero-based: planned income per period. */
  income: number
  lines: Line[]
  /** Envelope moves: period start → line id → cents moved in (+) or out (−). */
  moves: Record<string, Record<string, number>>
  /** Alert when a line reaches these percentages of its budget. */
  alerts: number[]
  /** Recommendations the user turned down, by target key. */
  rejected: string[]
}

export interface Period {
  start: string
  end: string
}

const DAY = 86_400_000
/** Whole days from a to b (calendar days; no time-of-day or daylight-saving drift). */
export function daysBetween(a: string, b: string): number {
  const u = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)))
  return Math.round((u(b) - u(a)) / DAY)
}
export const periodDays = (p: Period) => daysBetween(p.start, p.end) + 1

type Step = { days: number } | { months: number } | 'half-month'
function step(b: Budget): Step | null {
  if (b.period === 'weekly') return { days: 7 }
  if (b.period === 'monthly') return { months: 1 }
  if (b.period === 'annual') return { months: 12 }
  if (b.period === 'paycheck')
    switch (b.pay) {
      case 'weekly':
        return { days: 7 }
      case 'biweekly':
        return { days: 14 }
      case 'semimonthly':
        return 'half-month'
      case 'monthly':
        return { months: 1 }
      default:
        return null
    }
  return null
}

/** The k-th period after (or before, k < 0) the anchor. */
function nth(b: Budget, s: Step, k: number): Period {
  if (s === 'half-month') {
    const m = addMonths(monthStart(b.start), Math.floor(k / 2))
    const second = ((k % 2) + 2) % 2 === 1
    return second ? { start: `${m.slice(0, 8)}15`, end: addDays(addMonths(m, 1), -1) } : { start: m, end: `${m.slice(0, 8)}14` }
  }
  if ('days' in s) {
    const start = addDays(b.start, k * s.days)
    return { start, end: addDays(start, s.days - 1) }
  }
  // From the anchor each time, so Jan 31 → Feb 28 → Mar 31 (never drifts to the 28th).
  return { start: addMonths(b.start, k * s.months), end: addDays(addMonths(b.start, (k + 1) * s.months), -1) }
}

function indexAt(b: Budget, s: Step, date: string): number {
  let k: number
  if (s === 'half-month') {
    const months = (Number(date.slice(0, 4)) - Number(b.start.slice(0, 4))) * 12 + Number(date.slice(5, 7)) - Number(b.start.slice(5, 7))
    k = months * 2 + (Number(date.slice(8, 10)) >= 15 ? 1 : 0)
  } else if ('days' in s) k = Math.floor(daysBetween(b.start, date) / s.days)
  else {
    k = Math.floor(((Number(date.slice(0, 4)) - Number(b.start.slice(0, 4))) * 12 + Number(date.slice(5, 7)) - Number(b.start.slice(5, 7))) / s.months)
    if (nth(b, s, k).start > date) k--
    if (nth(b, s, k).end < date) k++
  }
  return k
}

/** The period of `b` that contains `date`. */
export function periodAt(b: Budget, date: string): Period {
  if (b.period === 'custom') return { start: b.start, end: b.end ?? b.start }
  if (b.period === 'rolling') return { start: addDays(date, -Math.max(1, b.days ?? 30) + 1), end: date }
  const s = step(b)
  if (!s) return { start: date, end: date }
  return nth(b, s, indexAt(b, s, date))
}

/** The period `n` steps from `p` (custom and rolling budgets have just the one). */
export function shiftPeriod(b: Budget, p: Period, n: number): Period {
  const s = step(b)
  if (!s) return p
  return nth(b, s, indexAt(b, s, p.start) + n)
}
export const canShift = (b: Budget) => step(b) !== null

// ---------- which line a transaction counts toward ----------

export const targetKey = (t: Target) => ('category' in t ? `c${t.category}` : 'merchant' in t ? `m${t.merchant}` : `a${t.account}`)

/**
 * Each spending row counts toward at most one line, so line totals plus "everything else" equal total
 * spending: a merchant line first, then a line on its category, then on the parent category, then on
 * its account. A line on a top-level category covers its subcategories.
 */
export function resolver(lines: Line[], categories: Pick<Category, 'id' | 'parentId'>[]) {
  const by = new Map(lines.map((l) => [targetKey(l.target), l.id]))
  const parent = new Map(categories.map((c) => [c.id, c.parentId]))
  return (merchant: number | null, category: number | null, account: string): string | null => {
    if (merchant !== null) {
      const m = by.get(`m${merchant}`)
      if (m) return m
    }
    for (let c = category, n = 0; c !== null && c !== undefined && n < 8; c = parent.get(c) ?? null, n++) {
      const l = by.get(`c${c}`)
      if (l) return l
    }
    return by.get(`a${account}`) ?? null
  }
}

export const OTHER = ''

// Results per (facts, lines, categories, period). Every reload brings new facts arrays, so nothing goes stale.
const memo = new WeakMap<Facts, WeakMap<Line[], WeakMap<object, Map<string, Map<string, number>>>>>()
const sortedFacts = new WeakMap<Facts, boolean>()

/** Spending per line in each period (`periods` ascending, not overlapping); unmatched spending under OTHER. */
export function actuals(f: Facts, lines: Line[], categories: Pick<Category, 'id' | 'parentId'>[], periods: Period[]): Map<string, number>[] {
  let a = memo.get(f)
  if (!a) memo.set(f, (a = new WeakMap()))
  let b = a.get(lines)
  if (!b) a.set(lines, (b = new WeakMap()))
  let cache = b.get(categories)
  if (!cache) b.set(categories, (cache = new Map()))
  const key = (p: Period) => `${p.start}|${p.end}`
  const todo = periods.filter((p) => !cache.has(key(p)))
  if (todo.length) scan(f, lines, categories, todo).forEach((m, k) => cache.set(key(todo[k]), m))
  return periods.map((p) => cache.get(key(p))!)
}

function scan(f: Facts, lines: Line[], categories: Pick<Category, 'id' | 'parentId'>[], periods: Period[]): Map<string, number>[] {
  const out = periods.map(() => new Map<string, number>())
  const which = resolver(lines, categories)
  const from = periods[0].start
  const to = periods[periods.length - 1].end
  // Facts come from the backend sorted by date: start at the first row in range and stop after the last.
  let sorted = sortedFacts.get(f)
  if (sorted === undefined) sortedFacts.set(f, (sorted = f.date.every((d, i) => i === 0 || f.date[i - 1] <= d)))
  let i0 = 0
  if (sorted) {
    let hi = f.date.length
    while (i0 < hi) {
      const mid = (i0 + hi) >> 1
      if (f.date[mid] < from) i0 = mid + 1
      else hi = mid
    }
  }
  for (let i = i0; i < f.date.length; i++) {
    const d = f.date[i]
    if (sorted && d > to) break
    if (d < from || d > to || f.flags[i] & (EXCLUDED | HOLD) || !SPENDING_KINDS.has(f.kind[i])) continue
    let lo = 0
    let hi = periods.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (periods[mid].start <= d) lo = mid
      else hi = mid - 1
    }
    if (d > periods[lo].end) continue
    const key = which(f.merchant[i], f.category[i], f.account[i]) ?? OTHER
    const m = out[lo]
    m.set(key, (m.get(key) ?? 0) - f.amount[i])
  }
  return out
}

// ---------- progress ----------

export interface LineStatus {
  line: Line
  /** The period's amount, plus rollover, plus envelope moves. */
  budgeted: number
  carried: number
  moved: number
  actual: number
  remaining: number
  /** actual / budgeted, 0..∞ (budgeted 0 with spending counts as 1, i.e. fully used). */
  used: number
  /** Where a steady pace would be by today; null for fixed bills or periods not in progress. */
  expected: number | null
  projected: number
  /** What's left per day, counting today; null outside the current period. */
  daily: number | null
  /** Average of up to the last 6 complete periods before this one, or null without history. */
  average: number | null
}

export interface Status {
  period: Period
  /** Today falls inside the period. */
  current: boolean
  /** 0 before the period, the number of days so far (counting today), or all of them after it. */
  elapsed: number
  total: number
  lines: LineStatus[]
  other: number
  budgeted: number
  actual: number
  /** Zero-based: planned income minus everything budgeted. */
  toAssign: number
}

/** Limits how far back rollover reaches (and how much history is scanned). */
const MAX_BACK = 60

export function status(b: Budget, f: Facts, categories: Pick<Category, 'id' | 'parentId'>[], period: Period, today: string, firstDate: string | null): Status {
  const s = step(b)
  // Earlier periods: back to the budget's start for rollover (bounded), and at least 6 for the average.
  const earlier: Period[] = []
  if (s) {
    const k = indexAt(b, s, period.start)
    const first = Math.max(k - MAX_BACK, Math.min(k - 6, indexAt(b, s, b.start)))
    for (let j = first; j < k; j++) earlier.push(nth(b, s, j))
  }
  const all = actuals(f, b.lines, categories, [...earlier, period])
  const now = all[all.length - 1]
  const total = periodDays(period)
  const elapsed = today < period.start ? 0 : today > period.end ? total : daysBetween(period.start, today) + 1
  const current = today >= period.start && today <= period.end

  const lines = b.lines.map((line): LineStatus => {
    let carried = 0
    if (line.rollover)
      earlier.forEach((p, j) => {
        if (p.start < b.start) return
        carried += line.amount + (b.moves[p.start]?.[line.id] ?? 0) - (all[j].get(line.id) ?? 0)
      })
    const moved = b.moves[period.start]?.[line.id] ?? 0
    const budgeted = line.amount + carried + moved
    const actual = now.get(line.id) ?? 0
    const remaining = budgeted - actual
    const history = earlier.slice(-6).filter((p) => firstDate !== null && p.start >= firstDate)
    const average = history.length ? Math.round(history.reduce((t, p) => t + (all[earlier.indexOf(p)].get(line.id) ?? 0), 0) / history.length) : null
    return {
      line,
      budgeted,
      carried,
      moved,
      actual,
      remaining,
      used: budgeted > 0 ? actual / budgeted : actual > 0 ? 1 : 0,
      expected: current && !line.fixed ? Math.round((budgeted * elapsed) / total) : null,
      projected: !current ? actual : line.fixed ? Math.max(line.amount, actual) : Math.round((actual * total) / elapsed),
      daily: current ? Math.max(0, Math.floor(remaining / (total - elapsed + 1))) : null,
      average,
    }
  })
  const budgeted = lines.reduce((t, l) => t + l.budgeted, 0)
  return {
    period,
    current,
    elapsed,
    total,
    lines,
    other: now.get(OTHER) ?? 0,
    budgeted,
    actual: lines.reduce((t, l) => t + l.actual, 0),
    toAssign: b.income - b.lines.reduce((t, l) => t + l.amount, 0),
  }
}

// ---------- recommendations ----------

export interface Recommendation {
  target: Target
  amount: number
  months: number
  /** Average per month, in cents (may be fractional). */
  monthly: number
  /** Every month within 5% of the average: probably a bill, so best tracked as fixed. */
  steady: boolean
  explain: string
}

/**
 * Average spending over the last 3–6 full calendar months before today's month (months before the
 * data begins don't count; months with no spending do), plus 5%, scaled to the budget's period,
 * rounded up to the next $25 ($5 for periods shorter than a month). Null with fewer than 3 months.
 */
export function recommend(b: Budget, f: Facts, categories: Pick<Category, 'id' | 'parentId'>[], targets: Target[], today: string, firstDate: string | null): Recommendation[] | null {
  const months: Period[] = []
  for (let k = 6; k >= 1; k--) {
    const start = addMonths(monthStart(today), -k)
    if (firstDate !== null && start >= firstDate) months.push({ start, end: addDays(addMonths(start, 1), -1) })
  }
  if (months.length < 3) return null
  // Score the candidates alongside the lines already there, so a merchant line still takes its own rows.
  const have = new Set(b.lines.map((l) => targetKey(l.target)))
  const lines: Line[] = [...b.lines, ...targets.filter((t) => !have.has(targetKey(t))).map((t) => ({ id: targetKey(t), target: t, amount: 0, fixed: false, rollover: false }))]
  const per = actuals(f, lines, categories, months)
  const n = months.length
  const s = step(b)
  // Period length relative to a month: days × 12 / 365.25 = days × 48 / 1461.
  const [num, den, unit] =
    b.period === 'custom' || b.period === 'rolling'
      ? [periodDays(periodAt(b, today)) * 48, 1461, ` for ${periodDays(periodAt(b, today))} days`]
      : s === 'half-month'
        ? [1, 2, ' per half month']
        : s && 'days' in s
          ? [s.days * 48, 1461, s.days === 7 ? ' per week' : ` per ${s.days} days`]
          : s && 'months' in s
            ? [s.months, 1, s.months === 12 ? ' per year' : ' per month']
            : [1, 1, ' per month']
  const round = num / den < 0.9 ? 500 : 2500
  return targets.map((target) => {
    const id = lines.find((l) => targetKey(l.target) === targetKey(target))!.id
    const sum = Math.max(0, per.reduce((t, m) => t + (m.get(id) ?? 0), 0))
    const amount = Math.ceil((sum * 105 * num) / (n * 100 * den * round)) * round
    const avg = sum / n
    const steady = avg > 0 && per.every((m) => Math.abs((m.get(id) ?? 0) - avg) <= avg * 0.05)
    const scaled = num === den ? '' : ` Scaled to the period: ${formatMoney(Math.round((avg * 1.05 * num) / den))}${unit}.`
    return {
      target,
      amount,
      months: n,
      monthly: avg,
      steady,
      explain: `Average of the last ${n} full months: ${formatMoney(Math.round(avg))}. Plus 5%: ${formatMoney(Math.round(avg * 1.05))}.${scaled} Rounded up to the next ${formatMoney(round)}: ${formatMoney(amount)}.`,
    }
  })
}

/** Average monthly income over the same months as `recommend`, or null with fewer than 3. */
export function averageIncome(f: Facts, today: string, firstDate: string | null): number | null {
  const starts: string[] = []
  for (let k = 6; k >= 1; k--) {
    const s = addMonths(monthStart(today), -k)
    if (firstDate !== null && s >= firstDate) starts.push(s)
  }
  if (starts.length < 3) return null
  let sum = 0
  for (let i = 0; i < f.date.length; i++) {
    const d = f.date[i]
    if (d < starts[0] || d >= monthStart(today) || f.flags[i] & EXCLUDED || !INCOME_KINDS.has(f.kind[i])) continue
    sum += f.amount[i]
  }
  return Math.round(sum / starts.length)
}

// ---------- the stored document ----------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(parseDate(v).getTime())
const isCents = (v: unknown): v is number => Number.isSafeInteger(v)

function parseTarget(v: unknown): Target | null {
  if (!isObj(v)) return null
  if (Number.isSafeInteger(v.category)) return { category: v.category as number }
  if (Number.isSafeInteger(v.merchant)) return { merchant: v.merchant as number }
  if (typeof v.account === 'string' && v.account.length <= 200) return { account: v.account }
  return null
}

/** Checks a stored budget, filling defaults. Null if it can't be used. */
export function parseBudget(v: unknown): Budget | null {
  if (!isObj(v) || !isDate(v.start)) return null
  const period = v.period as PeriodKind
  if (!['weekly', 'monthly', 'annual', 'paycheck', 'custom', 'rolling'].includes(period)) return null
  if (period === 'custom' && (!isDate(v.end) || v.end < v.start)) return null
  if (period === 'paycheck' && !['weekly', 'biweekly', 'semimonthly', 'monthly'].includes(v.pay as string)) return null
  const lines: Line[] = []
  const seen = new Set<string>()
  for (const l of Array.isArray(v.lines) ? v.lines.slice(0, 500) : []) {
    const target = isObj(l) && parseTarget(l.target)
    // One line per target, or a transaction couldn't count toward exactly one line.
    if (!target || typeof l.id !== 'string' || !isCents(l.amount) || seen.has(targetKey(target))) continue
    seen.add(targetKey(target))
    lines.push({ id: l.id, target, amount: l.amount as number, fixed: l.fixed === true, rollover: l.rollover === true })
  }
  const moves: Budget['moves'] = {}
  if (isObj(v.moves))
    for (const [k, m] of Object.entries(v.moves)) {
      if (!isDate(k) || !isObj(m)) continue
      moves[k] = Object.fromEntries(Object.entries(m).filter(([, c]) => isCents(c))) as Record<string, number>
    }
  return {
    period,
    start: v.start,
    end: period === 'custom' ? (v.end as string) : undefined,
    days: period === 'rolling' ? Math.min(366, Math.max(1, Number.isSafeInteger(v.days) ? (v.days as number) : 30)) : undefined,
    pay: period === 'paycheck' ? (v.pay as Frequency) : undefined,
    method: v.method === 'zero' || v.method === 'envelope' ? v.method : 'standard',
    income: isCents(v.income) ? v.income : 0,
    lines,
    moves,
    alerts: Array.isArray(v.alerts) ? v.alerts.filter((a): a is number => Number.isSafeInteger(a) && a > 0 && a <= 1000).slice(0, 5) : [80, 100],
    rejected: Array.isArray(v.rejected) ? v.rejected.filter((r): r is string => typeof r === 'string').slice(0, 1000) : [],
  }
}

/** Threshold crossings in the current period, as notifications (deduplicated by the backend). */
export function alerts(docId: string, name: string, b: Budget, s: Status, label: (t: Target) => string) {
  const out: { dedupe: string; title: string; body: string }[] = []
  if (!s.current) return out
  for (const l of s.lines) {
    if (l.budgeted <= 0) continue
    const pct = (l.actual / l.budgeted) * 100
    const hit = b.alerts.filter((a) => pct >= a).sort((x, y) => y - x)[0]
    if (hit === undefined) continue
    out.push({
      dedupe: `budget:${docId}:${l.line.id}:${s.period.start}:${hit}`,
      title: hit >= 100 ? `${label(l.line.target)} is over budget` : `${label(l.line.target)} has reached ${hit}% of its budget`,
      body: `${formatMoney(l.actual)} of ${formatMoney(l.budgeted)} spent in ${name}.`,
    })
  }
  return out
}
