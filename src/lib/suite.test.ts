import { describe, expect, it } from 'vitest'
import { PENDING, PENDING_DEFAULTS, effectiveFacts, totals } from './finance'
import type { Ctx } from './sources'
import { DATASET_NAMES, type SuiteCtx, describe as describeAll, fingerprints, read } from './suite'
import type { Account, Category, Facts } from './types'

const raw: Facts = {
  txn: [1, 2, 3],
  date: ['2026-12-01', '2026-12-02', '2026-12-09'],
  account: ['card', 'chk', 'card'],
  merchant: [7, null, 7],
  category: [1, 9, 1],
  amount: [-5_000, 300_000, -6_000],
  kind: ['expense', 'income', 'expense'],
  flags: [0, 0, PENDING],
  tags: ['', '', ''],
}
const acct = (id: string, kind: Account['kind'], balanceCurrent: number): Account => ({
  id, itemId: null, source: 'manual', name: id, officialName: null, mask: null, institution: null, kind, subtype: null, currency: 'USD',
  balanceCurrent, balanceAvailable: null, creditLimit: null, balanceAsOf: null, balanceSource: 'manual', liquid: true, hidden: false, closed: false, sort: 0,
})
const cat = (id: number, name: string, kind: Category['kind'] = 'expense'): Category => ({ id, parentId: null, name, kind, essential: false, color: null, hidden: false, system: null, sort: 0 })
const base: Ctx = {
  accounts: [acct('card', 'credit', 5_000), acct('chk', 'depository', 100_000)],
  categories: [cat(1, 'Food'), cat(9, 'Paycheck', 'income')],
  merchants: [{ id: 7, name: 'Cafe', categoryId: 1, count: 2 }],
  facts: raw,
  balances: { account: [], date: [], balance: [] },
  tags: [], recurring: [], holdings: [], debtTerms: [], budgets: [], goals: [], today: '2026-12-10',
}
const ctx = (include: boolean, facts = raw): SuiteCtx => ({ ...base, facts: effectiveFacts(facts, { include }), rawFacts: facts, pending: { ...PENDING_DEFAULTS, include }, calcs: [] })
const col = (t: ReturnType<typeof read>, name: string) => t.rows.map((r) => r[t.columns.findIndex((c) => c.name === name)])

describe('the Simple Suite link', () => {
  it('describes every table once, with a column per value', () => {
    const d = describeAll(ctx(true))
    expect(new Set(DATASET_NAMES).size).toBe(DATASET_NAMES.length)
    for (const t of d.datasets) {
      const r = read(ctx(true), t.name, 0, 50_000)
      for (const row of r.rows) expect(row).toHaveLength(t.columns.length)
    }
    for (const rel of d.relationships) for (const [t, c] of [rel.from, rel.to]) expect(d.datasets.find((x) => x.name === t)?.columns.some((x) => x.name === c), `${t}.${c}`).toBe(true)
  })

  it('transactions follow the pending choice; the other tables show the bank’s status', () => {
    const spending = (x: SuiteCtx) => (col(read(x, 'transactions', 0, 100), 'spending') as number[]).reduce((a, b) => a + b, 0)
    // The same figure as every total in the app.
    expect(spending(ctx(true))).toBe(totals(effectiveFacts(raw, { include: true }), '2026-12-01', '2026-12-31').spending)
    expect(spending(ctx(true))).toBe(11_000)
    expect(spending(ctx(false))).toBe(5_000)
    const all = read(ctx(false), 'transactions_all', 0, 100)
    expect(col(all, 'status')).toEqual(['Posted', 'Posted', 'Pending'])
    expect(col(all, 'counted')).toEqual([true, true, false])
    expect(col(read(ctx(true), 'pending_transactions', 0, 100), 'txn_id')).toEqual([3])
  })

  it('accounts keep the bank’s balance and add pending and projected ones', () => {
    const a = read(ctx(true), 'accounts', 0, 10)
    expect(col(a, 'balance')).toEqual([5_000, 100_000])
    expect(col(a, 'pending')).toEqual([-6_000, 0])
    expect(col(a, 'projected')).toEqual([11_000, 100_000])
  })

  it('pages a table, and fingerprints change only with its rows', () => {
    const p = read(ctx(true), 'transactions', 1, 1)
    expect(p.rows).toHaveLength(1)
    expect(p.total).toBe(3)
    const before = fingerprints(ctx(true), ['transactions', 'merchants', 'nope'])
    expect(Object.keys(before)).toEqual(['transactions', 'merchants'])
    const after = fingerprints(ctx(true, { ...raw, amount: [-5_000, 300_000, -6_600] }), ['transactions', 'merchants'])
    expect(after.transactions).not.toBe(before.transactions)
    expect(after.merchants).toBe(before.merchants)
    expect(() => read(ctx(true), 'secrets', 0, 1)).toThrow()
  })
})
