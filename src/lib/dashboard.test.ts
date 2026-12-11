import { describe, expect, it } from 'vitest'
import { BUILTIN_CALCS, COLS, REPORTS, TEMPLATES, parseDashboard, withDashboard } from './dashboard'
import { KIND_LABEL } from './names'
import { run } from './query'
import { type Ctx, SOURCES, scopeToAccounts } from './sources'
import type { Account } from './types'

const fieldsOf = (src: string) => new Set([...SOURCES.find((s) => s.id === src)!.fields.map((f) => f.id), ...BUILTIN_CALCS.filter((c) => c.source === src).map((c) => `calc:${c.id}`)])

describe('dashboards', () => {
  it('has the nine templates the spec lists', () => expect(TEMPLATES.length).toBe(9))
  for (const t of [...TEMPLATES, ...REPORTS]) {
    it(`${t.name}: valid fields, no overlaps, survives a save`, () => {
      const d = t.make()
      expect(parseDashboard(JSON.parse(JSON.stringify(d)))).toEqual(d)
      for (const a of d.tiles) {
        expect(a.x + a.w).toBeLessThanOrEqual(COLS)
        for (const b of d.tiles) if (a !== b) expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h, `${a.chart?.title} overlaps ${b.chart?.title}`).toBe(false)
        const q = a.chart!.query
        const known = fieldsOf(q.source)
        for (const f of [...q.dims, ...q.measures, ...q.filters]) expect(known.has(f.field), `${a.chart!.title}: ${q.source}.${f.field}`).toBe(true)
        for (const f of q.filters) if (f.field === 'type') for (const v of f.values ?? []) expect(Object.values(KIND_LABEL)).toContain(v)
      }
    })
  }
  it('keeps only what the app would save from an imported file', () => {
    const d = parseDashboard({
      tiles: [
        { id: 'a', x: 0, y: 0, w: 6, h: 4, chart: { type: 'bar', title: 'T', query: { source: 'transactions', dims: [{ field: 'category' }], measures: [{ field: 'spending' }], filters: [], range: { preset: 'this_month' } }, options: { labels: true, formatter: 'function(){}', tooltip: { formatter: '<img src=x onerror=alert(1)>' } } } },
        { id: 'b', x: 11, y: 0, w: 6, h: 4, text: 'note' },
        { id: 'c', x: 0, y: 0, w: 6, h: 4, chart: { type: 'evil', query: {} } },
        { id: 'a', x: 0, y: 9, w: 2, h: 2, text: 'duplicate id' },
        { id: 'd', x: 0, y: 0, w: 2, h: 2, html: '<script>' },
        { id: 'e', x: 0, y: 12, w: 6, h: 4, visual: { id: 'v1', title: 'From Viz', path: '/etc/passwd' } },
        { id: 'f', x: 0, y: 16, w: 6, h: 4, visual: { title: 'no id' } },
      ],
      range: { preset: 'nope' },
      extra: 1,
    })!
    expect(d.tiles.map((t) => t.id)).toEqual(['a', 'b', 'e'])
    expect(d.tiles[2].visual).toEqual({ id: 'v1', title: 'From Viz' }) // a path in the file is never kept
    expect(d.tiles[0].chart!.options).toEqual({ labels: true })
    expect(d.tiles[1].x).toBe(6) // pulled back inside the grid
    expect(d.range).toBeNull()
    expect(parseDashboard('nope')).toBeNull()
  })
  it('dashboard dates apply to dated charts only', () => {
    const d = { range: { preset: 'last_12' as const }, compare: 'prev_year' as const, accounts: ['Checking'], categories: [] }
    const q = (source: string, preset: 'this_month' | 'all') => ({ source, dims: [], measures: [{ field: 'amount' }], filters: [], range: { preset } })
    expect(withDashboard(q('transactions', 'this_month'), d).range.preset).toBe('last_12')
    // Accounts scope the data (scopeToAccounts), not the query.
    expect(withDashboard(q('transactions', 'this_month'), d).filters).toEqual([])
    expect(withDashboard(q('networth', 'all'), d).range.preset).toBe('all')
    expect(withDashboard(q('recurring', 'this_month'), d).range.preset).toBe('this_month')
    expect(withDashboard(q('flows', 'this_month'), d).filters).toEqual([])
  })
})

describe('dashboard account filter', () => {
  const acct = (id: string, name: string, kind: Account['kind'], balance: number): Account => ({
    id, itemId: null, source: 'plaid', name, officialName: null, mask: null, institution: 'Bank', kind, subtype: null, currency: 'USD',
    balanceCurrent: balance, balanceAvailable: null, creditLimit: null, balanceAsOf: null, balanceSource: 'cached', liquid: kind === 'depository', hidden: false, closed: false, sort: 0,
  })
  const today = '2026-12-11'
  const accounts = [acct('chk1', 'Checking', 'depository', 100_000), acct('chk2', 'Checking', 'depository', 50_000), acct('trust', 'Family Trust', 'investment', 2_500_000), acct('card', 'Visa', 'credit', 30_000)]
  const ctx: Ctx = {
    accounts,
    categories: [],
    merchants: [],
    facts: { txn: [1, 2, 3], date: ['2026-12-01', '2026-12-02', '2026-12-03'], account: ['chk1', 'card', 'trust'], merchant: [null, null, null], category: [null, null, null], amount: [-1_000, -2_000, -3_000], kind: ['expense', 'expense', 'expense'], flags: [0, 1, 0], tags: ['', '', ''] },
    balances: { account: ['card', 'chk1', 'chk2', 'trust'], date: [today, today, today, today], balance: [30_000, 100_000, 50_000, 2_500_000] },
    tags: [],
    recurring: [
      { id: 1, merchantId: null, name: 'Rent', accountId: 'chk1', categoryId: null, frequency: 'monthly', amount: -150_000, lastDate: '2026-11-20', nextDate: '2026-12-20', kind: 'bill', status: 'confirmed', source: 'auto', history: [] },
      { id: 2, merchantId: null, name: 'Netflix', accountId: 'card', categoryId: null, frequency: 'monthly', amount: -1_500, lastDate: '2026-11-25', nextDate: '2026-12-25', kind: 'subscription', status: 'confirmed', source: 'auto', history: [] },
    ],
    holdings: [{ accountId: 'trust', securityId: 's', name: 'Total Market', ticker: 'VTI', kind: 'etf', quantity: '10', price: '250', value: 2_500_000, costBasis: null, asOf: today }],
    debtTerms: [],
    budgets: [],
    goals: [],
    today,
  }
  const overview = TEMPLATES[0].make()
  const tile = (title: string) => overview.tiles.find((t) => t.chart?.title === title)!.chart!.query
  const value = (title: string, names: string[]) => {
    const d = { ...overview, accounts: names }
    return run(withDashboard(tile(title), d), names.length ? scopeToAccounts(ctx, names) : ctx, BUILTIN_CALCS).rows[0]?.[0] ?? null
  }

  it('every tile follows it, including net worth, cash, debt, investments and bills', () => {
    expect(value('Net worth', [])).toBe(2_620_000)
    expect(value('Net worth', ['Family Trust'])).toBe(2_500_000)
    expect(value('Available cash', ['Family Trust'])).toBe(0)
    expect(value('Total debt', ['Family Trust'])).toBe(0)
    expect(value('Investments', ['Family Trust'])).toBe(2_500_000)
    expect(value('Total debt', ['Visa'])).toBe(30_000)
    expect(value('Bills in the next 30 days', ['Visa'])).toBe(1_500)
    expect(value('Spending this month', ['Family Trust'])).toBe(3_000)
  })
  it('keeps every account that has a filtered name', () => {
    expect(value('Available cash', ['Checking'])).toBe(150_000)
    expect(scopeToAccounts(ctx, ['Checking']).facts.account).toEqual(['chk1'])
    expect(scopeToAccounts(ctx, ['Checking'])).toBe(scopeToAccounts(ctx, ['Checking'])) // memoized
  })
})
