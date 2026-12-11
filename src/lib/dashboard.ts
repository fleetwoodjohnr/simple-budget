// Dashboards as stored: tiles on a 12-column grid, each a chart (a query plus how to draw it) or a
// note. parseDashboard() checks everything field by field, so an imported file can only contain
// what the app itself would save.

import { type ChartOptions, type ChartType, TYPES } from './charts'
import type { CalcDef, Compare, Dim, Filter, Measure, Query, Range } from './query'
import { COMPARES, PRESETS } from './query'
import { SOURCES } from './sources'

export interface ChartSpec {
  type: ChartType
  title: string
  query: Query
  options: ChartOptions
}
export interface Tile {
  id: string
  x: number
  y: number
  w: number
  h: number
  chart?: ChartSpec
  /** A note: plain text, shown as text (never HTML). */
  text?: string
  /** A chart from a Simple Visual file (Simple Viz): its link id; the backend keeps the path. */
  visual?: { id: string; title: string }
}
export interface Dashboard {
  tiles: Tile[]
  /** Replaces every chart's own date range when set. */
  range: Range | null
  compare: Compare | null
  /** Dashboard-wide filters on accounts and categories (charts whose source has those fields). */
  accounts: string[]
  categories: string[]
}

export const COLS = 12
export const MAX_TILES = 60

export const BUILTIN_CALCS: CalcDef[] = [
  { id: 'savings_rate', name: 'Savings rate', source: 'transactions', expr: 'IF([Income] > 0, ([Income] - [Spending]) / [Income] * 100, NULL)', format: 'percent' },
  { id: 'disposable', name: 'Disposable income', source: 'transactions', expr: '[Income] - [Essential spending]', format: 'money' },
  { id: 'monthly_spending', name: 'Average monthly spending', source: 'transactions', expr: '[Spending] / MONTHS()', format: 'money' },
  { id: 'budget_variance', name: 'Budget variance', source: 'budgets', expr: '[Budgeted] - [Spent]', format: 'money' },
  { id: 'debt_ratio', name: 'Debt to assets', source: 'networth', expr: 'IF([Assets] > 0, [Debts] / [Assets] * 100, NULL)', format: 'percent' },
]

// ---------- validation ----------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, max = 200): string | undefined => (typeof v === 'string' && v.length <= max ? v : undefined)
const int = (v: unknown, lo: number, hi: number): number | undefined => (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : undefined)
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined => (list.includes(v as T) ? (v as T) : undefined)
const isDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
const prim = (v: unknown) => v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 200)

const GRAINS = ['day', 'week', 'month', 'quarter', 'year'] as const
const AGGS = ['sum', 'avg', 'min', 'max', 'count', 'countd', 'median', 'last'] as const
const OPS = ['in', 'not_in', 'contains', 'gte', 'lte'] as const
const LEGENDS = ['auto', 'none', 'top', 'bottom', 'right'] as const

function parseRange(v: unknown): Range | null {
  if (!isObj(v)) return null
  const preset = oneOf(v.preset, PRESETS.map((p) => p.id))
  if (!preset) return null
  return preset === 'custom' ? (isDate(v.from) && isDate(v.to) ? { preset, from: v.from as string, to: v.to as string } : null) : { preset }
}

function parseQuery(v: unknown): Query | null {
  if (!isObj(v)) return null
  const src = SOURCES.find((s) => s.id === v.source)
  if (!src) return null
  const dims: Dim[] = (Array.isArray(v.dims) ? v.dims.slice(0, 5) : []).flatMap((d) => (isObj(d) && str(d.field, 100) ? [{ field: d.field as string, ...(oneOf(d.grain, GRAINS) ? { grain: d.grain as Dim['grain'] } : {}) }] : []))
  const measures: Measure[] = (Array.isArray(v.measures) ? v.measures.slice(0, 8) : []).flatMap((m) => (isObj(m) && str(m.field, 100) ? [{ field: m.field as string, ...(oneOf(m.agg, AGGS) ? { agg: m.agg as Measure['agg'] } : {}) }] : []))
  const filters: Filter[] = (Array.isArray(v.filters) ? v.filters.slice(0, 20) : []).flatMap((f) => {
    if (!isObj(f) || !str(f.field, 100) || !oneOf(f.op, OPS)) return []
    const values = Array.isArray(f.values) ? f.values.slice(0, 500).filter(prim) : undefined
    return [{ field: f.field as string, op: f.op as Filter['op'], ...(values ? { values: values as Filter['values'] } : {}), ...(prim(f.value) && f.value !== undefined ? { value: f.value as Filter['value'] } : {}) }]
  })
  const sort = isObj(v.sort) && int(v.sort.col, 0, 20) !== undefined ? { col: v.sort.col as number, desc: v.sort.desc === true } : undefined
  return {
    source: src.id,
    dims,
    measures,
    filters,
    range: parseRange(v.range) ?? { preset: 'last_6' },
    compare: oneOf(v.compare, COMPARES.map((c) => c.id)) ?? 'none',
    ...(isDate(v.compareFrom) ? { compareFrom: v.compareFrom as string } : {}),
    ...(sort ? { sort } : {}),
    ...(int(v.limit, 1, 5000) ? { limit: v.limit as number } : {}),
    ...(v.raw === true ? { raw: true } : {}),
  }
}

export function parseChart(v: unknown): ChartSpec | null {
  if (!isObj(v)) return null
  const type = oneOf(v.type, TYPES.map((t) => t.id))
  const query = parseQuery(v.query)
  if (!type || !query) return null
  const o = isObj(v.options) ? v.options : {}
  const options: ChartOptions = {}
  if (typeof o.labels === 'boolean') options.labels = o.labels
  if (oneOf(o.legend, LEGENDS)) options.legend = o.legend as ChartOptions['legend']
  if (typeof o.smooth === 'boolean') options.smooth = o.smooth
  if (typeof o.target === 'number' && Number.isFinite(o.target) && o.target > 0) options.target = o.target
  if (int(o.bins, 2, 60)) options.bins = o.bins as number
  return { type, title: str(v.title) ?? '', query: { ...query, raw: type === 'histogram' || undefined }, options }
}

/** Checks a stored or imported dashboard. Null if it isn't one. */
export function parseDashboard(v: unknown): Dashboard | null {
  if (!isObj(v) || !Array.isArray(v.tiles)) return null
  const tiles: Tile[] = []
  const ids = new Set<string>()
  for (const t of v.tiles.slice(0, MAX_TILES)) {
    if (!isObj(t)) continue
    const id = str(t.id, 64)
    const w = int(t.w, 1, COLS)
    const h = int(t.h, 1, 40)
    const x = int(t.x, 0, COLS - 1)
    const y = int(t.y, 0, 2000)
    if (!id || ids.has(id) || w === undefined || h === undefined || x === undefined || y === undefined) continue
    const chart = t.chart === undefined ? undefined : parseChart(t.chart)
    const text = t.text === undefined ? undefined : str(t.text, 5000)
    const vid = isObj(t.visual) ? str(t.visual.id, 64) : undefined
    const visual = vid ? { id: vid, title: (isObj(t.visual) && str(t.visual.title, 200)) || '' } : undefined
    if (!chart && text === undefined && !visual) continue
    ids.add(id)
    tiles.push({ id, x: Math.min(x, COLS - w), y, w, h, ...(chart ? { chart } : visual ? { visual } : { text }) })
  }
  const strs = (a: unknown) => (Array.isArray(a) ? a.filter((s): s is string => typeof s === 'string' && s.length <= 200).slice(0, 200) : [])
  return { tiles, range: parseRange(v.range), compare: oneOf(v.compare, COMPARES.map((c) => c.id)) ?? null, accounts: strs(v.accounts), categories: strs(v.categories) }
}

/** Whether a chart follows the dashboard's dates: not "all time" ones (current balances and the like)
 *  and not bills coming up (their dates are in the future). */
export const followsDates = (q: Query) => !!SOURCES.find((s) => s.id === q.source)?.date && q.source !== 'recurring' && q.range.preset !== 'all'

/** A chart's query with the dashboard's range, comparison and category filter applied. The account
 *  filter scopes the data itself (scopeToAccounts), so sources without an account field follow it too. */
export function withDashboard(q: Query, d: Pick<Dashboard, 'range' | 'compare' | 'categories'>): Query {
  const src = SOURCES.find((s) => s.id === q.source)
  const has = (f: string) => !!src?.fields.some((x) => x.id === f)
  const filters = [...q.filters]
  if (d.categories.length && has('category')) filters.push({ field: 'category', op: 'in', values: d.categories })
  const dated = followsDates(q)
  return { ...q, filters, range: dated && d.range ? d.range : q.range, compare: dated && d.compare && d.compare !== 'none' ? d.compare : q.compare }
}

// ---------- templates ----------

let n = 0
const id = () => `t${(++n).toString(36)}${Math.random().toString(36).slice(2, 7)}`
const q = (source: string, dims: Dim[], measures: Measure[], range: Range['preset'] = 'last_6', extra: Partial<Query> = {}): Query => ({ source, dims, measures, filters: [], range: { preset: range }, compare: 'none', ...extra })
const month = { field: 'date', grain: 'month' } as const
const chart = (type: ChartType, title: string, query: Query, options: ChartOptions = {}): ChartSpec => ({ type, title, query, options })
const kpi = (title: string, source: string, field: string, range: Range['preset'] = 'this_month', extra: Partial<Query> = {}) => chart('kpi', title, q(source, [], [{ field }], range, { compare: range === 'this_month' ? 'prev_month' : 'none', ...extra }))

/** Lays tiles out left to right, wrapping at 12 columns. */
function layout(items: ({ w: number; h: number } & Omit<Tile, 'id' | 'x' | 'y' | 'w' | 'h'>)[]): Tile[] {
  let x = 0
  let y = 0
  let rowH = 0
  return items.map((it) => {
    if (x + it.w > COLS) (x = 0), (y += rowH), (rowH = 0)
    const t = { ...it, id: id(), x, y }
    x += it.w
    rowH = Math.max(rowH, it.h)
    return t
  })
}
const k = (c: ChartSpec) => ({ w: 3, h: 2, chart: c })
const big = (c: ChartSpec, w = 6, h = 5) => ({ w, h, chart: c })
const dash = (tiles: Tile[]): Dashboard => ({ tiles, range: null, compare: null, accounts: [], categories: [] })

const spendingByCategory = (range: Range['preset'] = 'this_month') => chart('donut', 'Spending by category', q('transactions', [{ field: 'category' }], [{ field: 'spending' }], range))
const incomeVsExpenses = chart('bar', 'Income and spending', q('transactions', [month], [{ field: 'income' }, { field: 'spending' }], 'last_6'))
const netWorthLine = chart('line', 'Net worth', q('networth', [month], [{ field: 'net' }], 'last_12'))
// A ratio over part of a month swings wildly (one paycheck in or not), so this one uses whole months.
const savingsRate = chart('kpi', 'Savings rate last month', q('transactions', [], [{ field: 'calc:savings_rate' }], 'last_month', { compare: 'prev_month' }))

export const TEMPLATES: { id: string; name: string; about: string; make: () => Dashboard }[] = [
  {
    id: 'overview',
    name: 'Personal financial overview',
    about: 'Balances, this month’s money in and out, budgets, bills and where your money goes.',
    make: () =>
      dash(
        layout([
          k(kpi('Net worth', 'networth', 'net', 'all')),
          k(kpi('Available cash', 'networth', 'liquid', 'all')),
          k(kpi('Total debt', 'networth', 'liabilities', 'all')),
          k(kpi('Investments', 'holdings', 'value', 'all')),
          k(kpi('Income this month', 'transactions', 'income')),
          k(kpi('Spending this month', 'transactions', 'spending')),
          k(kpi('Saved this month', 'transactions', 'savings')),
          k(savingsRate),
          k(chart('kpi', 'Budget left', q('budgets', [], [{ field: 'remaining' }], 'all', { filters: [{ field: 'current', op: 'in', values: ['Yes'] }] }))),
          k(chart('kpi', 'Bills in the next 30 days', q('recurring', [], [{ field: 'amount' }], 'next_30', { filters: [{ field: 'direction', op: 'in', values: ['Money out'] }] }))),
          k(kpi('Total assets', 'networth', 'assets', 'all')),
          k(chart('kpi', 'Transactions this month', q('transactions', [], [{ field: 'txn' }], 'this_month'))),
          big(incomeVsExpenses),
          big(spendingByCategory()),
          big(chart('line', 'Monthly cash flow', q('transactions', [month], [{ field: 'savings' }], 'last_12'), { smooth: true })),
          big(chart('hbar', 'Top merchants', q('transactions', [{ field: 'merchant' }], [{ field: 'spending' }], 'this_month', { limit: 10, filters: [{ field: 'merchant', op: 'not_in', values: ['(none)'] }] }))),
          big(chart('progress', 'Budget vs spending', q('budgets', [{ field: 'line' }], [{ field: 'spent' }, { field: 'budgeted' }], 'all', { filters: [{ field: 'current', op: 'in', values: ['Yes'] }] }))),
          big(netWorthLine),
          big(chart('line', 'Account balances', q('balances', [month, { field: 'account' }], [{ field: 'balance' }], 'last_12'))),
          big(chart('table', 'Recurring expenses', q('recurring', [{ field: 'name' }, { field: 'frequency' }, { field: 'next' }], [{ field: 'amount' }, { field: 'monthly' }], 'all', { filters: [{ field: 'direction', op: 'in', values: ['Money out'] }], sort: { col: 4, desc: true } }))),
          big(chart('stacked', 'Spending trend by category', q('transactions', [month, { field: 'category' }], [{ field: 'spending' }], 'last_12')), 12, 5),
          big(chart('table', 'Recent transactions', q('transactions', [{ field: 'date', grain: 'day' }, { field: 'merchant' }, { field: 'category' }, { field: 'account' }, { field: 'status' }], [{ field: 'amount' }], 'last_3', { sort: { col: 0, desc: true }, limit: 12, filters: [{ field: 'type', op: 'not_in', values: ['Transfer', 'Card payment'] }] })), 7, 6),
          big(chart('table', 'Accounts', q('balances', [{ field: 'account' }, { field: 'account_type' }], [{ field: 'balance' }], 'all')), 5, 6),
        ]),
      ),
  },
  {
    id: 'budget',
    name: 'Monthly budget',
    about: 'This period’s budget lines, what’s left, and how each line has gone over the last year.',
    make: () =>
      dash(
        layout([
          k(chart('kpi', 'Budgeted', q('budgets', [], [{ field: 'budgeted' }], 'all', { filters: [{ field: 'current', op: 'in', values: ['Yes'] }] }))),
          k(chart('kpi', 'Spent', q('budgets', [], [{ field: 'spent' }], 'all', { filters: [{ field: 'current', op: 'in', values: ['Yes'] }] }))),
          k(chart('kpi', 'Left', q('budgets', [], [{ field: 'remaining' }], 'all', { filters: [{ field: 'current', op: 'in', values: ['Yes'] }] }))),
          k(chart('kpi', 'Variance', q('budgets', [], [{ field: 'calc:budget_variance' }], 'all', { filters: [{ field: 'current', op: 'in', values: ['Yes'] }] }))),
          big(chart('progress', 'Budget lines', q('budgets', [{ field: 'line' }], [{ field: 'spent' }, { field: 'budgeted' }], 'all', { filters: [{ field: 'current', op: 'in', values: ['Yes'] }] })), 6, 6),
          big(chart('heatmap', 'Utilization by month', q('budgets', [{ field: 'period', grain: 'month' }, { field: 'line' }], [{ field: 'utilization' }], 'last_12'), { labels: true }), 6, 6),
          big(chart('bar', 'Budgeted and spent by month', q('budgets', [{ field: 'period', grain: 'month' }], [{ field: 'budgeted' }, { field: 'spent' }], 'last_12')), 12, 5),
        ]),
      ),
  },
  {
    id: 'income',
    name: 'Income and expenses',
    about: 'Money in and out by month, where income goes, and the categories behind it.',
    make: () =>
      dash(
        layout([
          k(kpi('Income', 'transactions', 'income', 'last_12')),
          k(kpi('Spending', 'transactions', 'spending', 'last_12')),
          k(kpi('Saved', 'transactions', 'savings', 'last_12')),
          k(chart('kpi', 'Savings rate', q('transactions', [], [{ field: 'calc:savings_rate' }], 'last_12'))),
          big(chart('bar', 'Income and spending by month', q('transactions', [month], [{ field: 'income' }, { field: 'spending' }], 'last_12')), 12, 5),
          big(chart('sankey', 'Where income goes', q('flows', [{ field: 'from' }, { field: 'to' }], [{ field: 'amount' }], 'last_3')), 7, 6),
          big(chart('waterfall', 'In and out by category', q('transactions', [{ field: 'category' }], [{ field: 'amount' }], 'last_month', { filters: [{ field: 'type', op: 'in', values: ['Income', 'Expense', 'Refund', 'Interest', 'Reimbursement'] }] })), 5, 6),
          big(chart('pivot', 'Spending by category and month', q('transactions', [{ field: 'category' }, month], [{ field: 'spending' }], 'last_6')), 12, 7),
        ]),
      ),
  },
  {
    id: 'subscriptions',
    name: 'Subscription management',
    about: 'What subscriptions cost each month and year, and what renews next.',
    make: () =>
      dash(
        layout([
          k(chart('kpi', 'Subscriptions per month', q('recurring', [], [{ field: 'monthly' }], 'all', { filters: [{ field: 'kind', op: 'in', values: ['subscription'] }] }))),
          k(chart('kpi', 'Per year', q('recurring', [], [{ field: 'annual' }], 'all', { filters: [{ field: 'kind', op: 'in', values: ['subscription'] }] }))),
          k(chart('kpi', 'Bills per month', q('recurring', [], [{ field: 'monthly' }], 'all', { filters: [{ field: 'kind', op: 'in', values: ['bill', 'loan'] }] }))),
          k(chart('kpi', 'Renewing in 30 days', q('recurring', [], [{ field: 'amount' }], 'next_30', { filters: [{ field: 'kind', op: 'in', values: ['subscription'] }] }))),
          big(chart('hbar', 'Monthly cost by subscription', q('recurring', [{ field: 'name' }], [{ field: 'monthly' }], 'all', { filters: [{ field: 'kind', op: 'in', values: ['subscription'] }] })), 6, 6),
          big(chart('table', 'Upcoming renewals', q('recurring', [{ field: 'next' }, { field: 'name' }, { field: 'frequency' }], [{ field: 'amount' }], 'next_30', { filters: [{ field: 'direction', op: 'in', values: ['Money out'] }], sort: { col: 0, desc: false } })), 6, 6),
        ]),
      ),
  },
  {
    id: 'debt',
    name: 'Debt management',
    about: 'What you owe, at what rate, and how the total has changed.',
    make: () =>
      dash(
        layout([
          k(chart('kpi', 'Total owed', q('debts', [], [{ field: 'owed' }], 'all'))),
          k(chart('kpi', 'Minimum payments', q('debts', [], [{ field: 'minimum' }], 'all'))),
          k(chart('kpi', 'Average APR', q('debts', [], [{ field: 'apr', agg: 'avg' }], 'all'))),
          k(kpi('Interest paid this year', 'transactions', 'spending', 'this_year', { filters: [{ field: 'type', op: 'in', values: ['Interest'] }] })),
          big(chart('table', 'Debts', q('debts', [{ field: 'account' }, { field: 'account_type' }, { field: 'next_due' }], [{ field: 'owed' }, { field: 'apr' }, { field: 'minimum' }], 'all'))),
          big(chart('line', 'Debt over time', q('networth', [month], [{ field: 'liabilities' }], 'last_12'))),
        ]),
      ),
  },
  {
    id: 'investments',
    name: 'Investment tracking',
    about: 'Holdings, allocation and investment account balances. Returns appear only where cost basis is known.',
    make: () =>
      dash(
        layout([
          k(chart('kpi', 'Portfolio value', q('holdings', [], [{ field: 'value' }], 'all'))),
          k(chart('kpi', 'Cost basis', q('holdings', [], [{ field: 'cost' }], 'all'))),
          k(chart('kpi', 'Unrealized gain', q('holdings', [], [{ field: 'gain' }], 'all'))),
          k(kpi('Contributions this year', 'transactions', 'transfers', 'this_year', { filters: [{ field: 'type', op: 'in', values: ['Investment contribution'] }] })),
          big(chart('donut', 'Allocation by type', q('holdings', [{ field: 'security_type' }], [{ field: 'value' }], 'all'))),
          big(chart('treemap', 'Holdings', q('holdings', [{ field: 'account' }, { field: 'security' }], [{ field: 'value' }], 'all'))),
          big(chart('line', 'Investment accounts', q('balances', [month, { field: 'account' }], [{ field: 'balance' }], 'last_12', { filters: [{ field: 'account_type', op: 'in', values: ['investment'] }] })), 12, 5),
        ]),
      ),
  },
  {
    id: 'savings',
    name: 'Savings goals',
    about: 'How much you save each month, your savings rate, and your cash and savings balances.',
    make: () =>
      dash(
        layout([
          k(kpi('Saved this month', 'transactions', 'savings')),
          k(savingsRate),
          k(chart('kpi', 'Saved this year', q('transactions', [], [{ field: 'savings' }], 'this_year'))),
          k(kpi('Cash and savings', 'networth', 'liquid', 'all')),
          big(chart('bar', 'Saved each month', q('transactions', [month], [{ field: 'savings' }], 'last_12'))),
          big(chart('line', 'Savings rate by month', q('transactions', [month], [{ field: 'calc:savings_rate' }], 'last_12'))),
          big(chart('progress', 'Goals', q('goals', [{ field: 'goal' }], [{ field: 'saved' }, { field: 'target' }], 'all'))),
          big(chart('area', 'Cash and liquid assets', q('networth', [month], [{ field: 'liquid' }], 'last_12'))),
        ]),
      ),
  },
  {
    id: 'networth',
    name: 'Net worth',
    about: 'Assets, debts and net worth over time, and the accounts behind them.',
    make: () =>
      dash(
        layout([
          k(kpi('Net worth', 'networth', 'net', 'all')),
          k(kpi('Assets', 'networth', 'assets', 'all')),
          k(kpi('Debts', 'networth', 'liabilities', 'all')),
          k(chart('kpi', 'Debt to assets', q('networth', [], [{ field: 'calc:debt_ratio' }], 'all'))),
          big(netWorthLine, 12, 5),
          big(chart('area', 'Assets and debts', q('networth', [month], [{ field: 'assets' }, { field: 'liabilities' }], 'last_12'))),
          big(chart('hbar', 'By account', q('balances', [{ field: 'account' }], [{ field: 'balance' }], 'all'))),
        ]),
      ),
  },
  {
    id: 'annual',
    name: 'Annual financial review',
    about: 'This year against last: income, spending, savings, the biggest categories and merchants.',
    make: () => {
      const d = dash(
        layout([
          k(kpi('Income', 'transactions', 'income', 'this_year')),
          k(kpi('Spending', 'transactions', 'spending', 'this_year')),
          k(kpi('Saved', 'transactions', 'savings', 'this_year')),
          k(chart('kpi', 'Average monthly spending', q('transactions', [], [{ field: 'calc:monthly_spending' }], 'this_year'))),
          big(chart('line', 'Spending by month', q('transactions', [month], [{ field: 'spending' }], 'this_year', { compare: 'prev_year' })), 12, 5),
          big(chart('hbar', 'Top categories', q('transactions', [{ field: 'category' }], [{ field: 'spending' }], 'this_year', { limit: 12 }))),
          big(chart('hbar', 'Top merchants', q('transactions', [{ field: 'merchant' }], [{ field: 'spending' }], 'this_year', { limit: 12, filters: [{ field: 'merchant', op: 'not_in', values: ['(none)'] }] }))),
          big(chart('calendar', 'Spending by day', q('transactions', [{ field: 'date', grain: 'day' }], [{ field: 'spending' }], 'this_year')), 12, 4),
        ]),
      )
      return { ...d, compare: 'prev_year' }
    },
  },
]

/** Reports: fixed layouts with a period, read like a statement and saved as PDF or data. */
export const REPORTS: { id: string; name: string; about: string; range: Range['preset'] | null; make: () => Dashboard }[] = [
  {
    id: 'spending',
    name: 'Spending',
    about: 'Where the money went: by category, merchant and day.',
    range: 'last_month',
    make: () =>
      dash(
        layout([
          k(chart('kpi', 'Spending', q('transactions', [], [{ field: 'spending' }], 'last_month'))),
          k(chart('kpi', 'Income', q('transactions', [], [{ field: 'income' }], 'last_month'))),
          k(chart('kpi', 'Saved', q('transactions', [], [{ field: 'savings' }], 'last_month'))),
          k(chart('kpi', 'Essential spending', q('transactions', [], [{ field: 'essential_spending' }], 'last_month'))),
          big(chart('donut', 'By category', q('transactions', [{ field: 'category' }], [{ field: 'spending' }], 'last_month')), 6, 6),
          big(chart('hbar', 'Top merchants', q('transactions', [{ field: 'merchant' }], [{ field: 'spending' }], 'last_month', { limit: 15, filters: [{ field: 'merchant', op: 'not_in', values: ['(none)'] }] })), 6, 6),
          big(chart('table', 'Categories in detail', q('transactions', [{ field: 'category' }, { field: 'subcategory' }], [{ field: 'spending' }, { field: 'txn' }], 'last_month', { filters: [{ field: 'type', op: 'in', values: ['Expense', 'Refund', 'Interest', 'Reimbursement'] }] })), 12, 5),
          big(chart('calendar', 'By day', q('transactions', [{ field: 'date', grain: 'day' }], [{ field: 'spending' }], 'last_month')), 12, 4),
        ]),
      ),
  },
  {
    id: 'cashflow',
    name: 'Cash flow by month',
    about: 'Income, spending, what was saved and the savings rate, month by month.',
    range: 'last_12',
    make: () =>
      dash(
        layout([
          big(chart('bar', 'Income and spending', q('transactions', [month], [{ field: 'income' }, { field: 'spending' }], 'last_12')), 7, 5),
          big(chart('line', 'Saved each month', q('transactions', [month], [{ field: 'savings' }], 'last_12')), 5, 5),
          big(chart('table', 'Month by month', q('transactions', [month], [{ field: 'income' }, { field: 'spending' }, { field: 'savings' }, { field: 'calc:savings_rate' }], 'last_12')), 12, 5),
        ]),
      ),
  },
  {
    id: 'merchants',
    name: 'Merchants',
    about: 'Every merchant you paid, how often and how much.',
    range: 'last_3',
    make: () =>
      dash(
        layout([
          big(chart('treemap', 'Spending by merchant', q('transactions', [{ field: 'merchant' }], [{ field: 'spending' }], 'last_3', { filters: [{ field: 'merchant', op: 'not_in', values: ['(none)'] }] })), 12, 6),
          big(chart('table', 'All merchants', q('transactions', [{ field: 'merchant' }, { field: 'category' }], [{ field: 'spending' }, { field: 'txn' }], 'last_3', { filters: [{ field: 'type', op: 'in', values: ['Expense', 'Refund'] }, { field: 'merchant', op: 'not_in', values: ['(none)'] }] })), 12, 5),
        ]),
      ),
  },
  ...['income', 'budget', 'networth', 'subscriptions', 'debt', 'investments', 'annual'].map((tid) => {
    const t = TEMPLATES.find((x) => x.id === tid)!
    return { id: t.id, name: t.name, about: t.about, range: null, make: t.make }
  }),
]

/** A new chart for the builder. */
export const newChart = (): ChartSpec => chart('bar', '', q('transactions', [{ field: 'category' }], [{ field: 'spending' }], 'this_month'))

/** Fresh tile ids, so a copy doesn't share ids with its original. */
export const reid = (d: Dashboard): Dashboard => ({ ...d, tiles: d.tiles.map((t) => ({ ...t, id: id() })) })
export const newTileId = id
