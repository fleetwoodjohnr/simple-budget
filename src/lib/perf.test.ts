// Timings at 100k transactions for the work the window does after every reload. Skipped unless PERF=1:
//   PERF=1 npx vitest run src/lib/perf.test.ts
import { describe, expect, it } from 'vitest'
import * as B from './budget'
import { BUILTIN_CALCS, TEMPLATES, withDashboard } from './dashboard'
import { byMonth, netWorthSeries } from './finance'
import { everydaySpending, forecast } from './forecast'
import { run } from './query'
import { type Ctx, source } from './sources'
import type { Account, Category, Facts, Recurring, TxnKind } from './types'

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {}
const N = 100_000
const today = '2026-12-10'

export function makeCtx(): Ctx {
  let seed = 1
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
  const accounts = ['chk', 'sav', 'card', 'card2', 'brk', 'mort'].map((id, i) => ({ id, itemId: null, source: 'manual', name: id, officialName: null, mask: null, institution: null, kind: (['depository', 'depository', 'credit', 'credit', 'investment', 'loan'] as const)[i], subtype: null, currency: 'USD', balanceCurrent: 100_000, balanceAvailable: null, creditLimit: null, balanceAsOf: null, balanceSource: 'manual', liquid: i < 2, hidden: false, closed: false, sort: i }) as Account)
  const categories: Category[] = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, parentId: i >= 10 ? (i % 10) + 1 : null, name: `Category ${i}`, kind: i === 0 ? 'income' : 'expense', essential: false, color: null, hidden: false, system: null, sort: i }))
  const f: Facts = { txn: [], date: [], account: [], merchant: [], category: [], amount: [], kind: [], flags: [], tags: [] }
  const start = Date.UTC(2024, 11, 10)
  for (let i = 0; i < N; i++) {
    const income = i % 50 === 0
    f.txn.push(i)
    f.date.push(new Date(start + Math.floor((i / N) * 730) * 86_400_000).toISOString().slice(0, 10))
    f.account.push(income ? 'chk' : rnd() < 0.7 ? 'card' : 'chk')
    f.merchant.push(Math.floor(rnd() * 400))
    f.category.push(income ? 1 : 2 + Math.floor(rnd() * 39))
    f.amount.push(income ? 250_000 : -Math.round(rnd() * 15_000))
    f.kind.push((income ? 'income' : rnd() < 0.03 ? 'transfer' : 'expense') as TxnKind)
    f.flags.push(0)
    f.tags.push('')
  }
  const balances = { account: [] as string[], date: [] as string[], balance: [] as number[] }
  for (const a of accounts) for (let d = 0; d < 730; d++) (balances.account.push(a.id), balances.date.push(new Date(start + d * 86_400_000).toISOString().slice(0, 10)), balances.balance.push(100_000 + d * 10))
  const recurring: Recurring[] = Array.from({ length: 30 }, (_, i) => ({ id: i, merchantId: i, name: `Bill ${i}`, accountId: 'chk', categoryId: 5, frequency: 'monthly', amount: -5_000, lastDate: '2026-11-20', nextDate: '2026-12-20', kind: 'bill', status: 'confirmed', source: 'auto', history: [] }))
  const budget = B.parseBudget({ period: 'monthly', start: '2025-01-01', method: 'standard', income: 0, moves: {}, alerts: [80, 100], rejected: [], lines: categories.slice(2, 14).map((c) => ({ id: String(c.id), target: { category: c.id }, amount: 50_000, fixed: false, rollover: true })) })!
  return { accounts, categories, merchants: [], facts: f, balances, tags: [], recurring, holdings: [], debtTerms: [], budgets: [{ name: 'Budget', b: budget }], goals: [], today }
}

describe.skipIf(!env.PERF)('100k transactions', () => {
  it('reload-time work', () => {
    const lines: string[] = []
    const time = <T,>(label: string, f: () => T): T => {
      const t = performance.now()
      const r = f()
      lines.push(`${label}: ${Math.round(performance.now() - t)} ms`)
      return r
    }
    const ctx = makeCtx()
    const json = JSON.stringify(ctx.facts)
    lines.push(`facts JSON: ${(json.length / 1e6).toFixed(1)} MB`)
    time('JSON.parse(facts)', () => JSON.parse(json))
    time('byMonth, 24 months', () => byMonth(ctx.facts, '2024-12-01', today))
    time('net worth series, 24 month ends', () => netWorthSeries(ctx.balances, ctx.accounts, Array.from({ length: 24 }, (_, i) => `20${25 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-28`)))
    const b = ctx.budgets[0].b
    time('budget status (12 lines, rollover)', () => B.status(b, ctx.facts, ctx.categories, B.periodAt(b, today), today, '2024-12-10'))
    // PERF=tiles:<template id> times each chart of one template.
    const only = TEMPLATES.find((t) => env.PERF === `tiles:${t.id}`)
    if (only)
      for (const tile of only.make().tiles)
        if (tile.chart) time(`  tile "${tile.chart.title}" (${tile.chart.query.source}: ${tile.chart.query.dims.map((d) => d.field).join(',')} / ${tile.chart.query.measures.map((m) => m.field).join(',')}, ${tile.chart.query.compare})`, () => run(withDashboard(tile.chart!.query, only.make()), ctx, BUILTIN_CALCS))
    for (const t of TEMPLATES) {
      const d = t.make()
      time(`dashboard "${t.name}" (${d.tiles.filter((x) => x.chart).length} charts)`, () => {
        for (const tile of d.tiles) if (tile.chart) run(withDashboard(tile.chart.query, d), ctx, BUILTIN_CALCS)
      })
    }
    const spm = time('everyday spending', () => everydaySpending(ctx.facts, '2026-09-01', '2026-11-30', ctx.recurring))
    time('cash-flow forecast, 365 days', () => forecast({ today, days: 365, accounts: ctx.accounts, recurring: ctx.recurring, debtTerms: [], spendingPerMonth: spm, planned: [] }))
    console.log(`\n${lines.join('\n')}`)
    expect(ctx.facts.date.length).toBe(N)
  })

  it.skipIf(env.PERF !== 'profile')('one tile, broken down', () => {
    const ctx = makeCtx()
    const d = TEMPLATES.find((t) => t.id === 'annual')!.make()
    const q = withDashboard(d.tiles.find((t) => t.chart?.title === 'Spending by day')!.chart!.query, d)
    let t = performance.now()
    const rows = source('transactions').rows(ctx)
    console.log('rows build', Math.round(performance.now() - t), rows.length)
    for (let k = 0; k < 3; k++) {
      t = performance.now()
      run(q, ctx, BUILTIN_CALCS)
      console.log('run', Math.round(performance.now() - t))
    }
    const src = source('transactions')
    const di = src.fields.findIndex((f) => f.id === 'date')
    t = performance.now()
    const r = rows.filter((x) => (x[di] as string) >= '2026-01-01' && (x[di] as string) <= '2026-12-31')
    console.log('filter by date', Math.round(performance.now() - t), r.length)
    t = performance.now()
    const g = new Map<string, unknown[][]>()
    for (const x of r) {
      const k = JSON.stringify([x[di]])
      const e = g.get(k)
      if (e) e.push(x)
      else g.set(k, [x])
    }
    console.log('group with JSON keys', Math.round(performance.now() - t), g.size)
    console.log('filters', JSON.stringify(q.filters), 'measures', JSON.stringify(q.measures), 'range', JSON.stringify(q.range))
  })
})
