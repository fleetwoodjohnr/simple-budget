// What Simple Budget serves to apps the user paired with it (docs/SIMPLE_SUITE_LINK.md): the chart sources as
// tables, plus accounts, categories, merchants and tags to join them on. Built from the same data and rules as
// the rest of the app, so Simple Viz shows the same figures. Money leaves as whole cents; the reader makes it
// DECIMAL(18,2) dollars.

import type { Value } from './calc'
import { type PendingPrefs, isLiability, pendingByAccount, projectedBalance } from './finance'
import { categoryIndex } from './names'
import type { CalcDef } from './query'
import { type Ctx, type FieldDef, SOURCES } from './sources'
import type { Facts } from './types'

export type ColType = 'VARCHAR' | 'DATE' | 'BIGINT' | 'DOUBLE' | 'BOOLEAN' | 'DECIMAL(18,2)'
export interface Column {
  name: string
  type: ColType
  label: string
}
/** The chart context, plus what only the link needs: facts regardless of the pending choice, the choice itself
 *  and the saved calculated fields. */
export interface SuiteCtx extends Ctx {
  rawFacts: Facts
  pending: PendingPrefs
  calcs: CalcDef[]
}
interface Dataset {
  name: string
  label: string
  about: string
  columns: Column[]
  rows: (c: SuiteCtx) => Value[][]
}

const TYPE: Record<FieldDef['type'], ColType> = { date: 'DATE', money: 'DECIMAL(18,2)', number: 'DOUBLE', percent: 'DOUBLE', text: 'VARCHAR' }
/** A field's column name in the datasets (the same as its id, but for the transaction's id). */
export const columnName = (id: string) => (id === 'txn' ? 'txn_id' : id)
const col = (f: FieldDef): Column => (f.id === 'txn' ? { name: columnName(f.id), type: 'BIGINT', label: 'Transaction id' } : { name: f.id, type: f.id.endsWith('_id') && f.type === 'number' ? 'BIGINT' : TYPE[f.type], label: f.label })
const c = (name: string, type: ColType, label: string): Column => ({ name, type, label })

const txnSource = SOURCES.find((s) => s.id === 'transactions')!
const txnColumns = [...txnSource.fields, ...(txnSource.keys ?? [])].map(col)
const STATUS = txnColumns.findIndex((x) => x.name === 'status')
const counted = c('counted', 'BOOLEAN', 'Counted in totals')

const DATASETS: Dataset[] = [
  {
    name: 'transactions',
    label: 'Transactions',
    about: 'What every total counts: pending transactions included unless Simple Budget is set to count only posted ones.',
    columns: [...txnColumns, counted],
    rows: (x) => txnSource.rows(x).map((r) => [...r, true]),
  },
  {
    name: 'transactions_all',
    label: 'Transactions, pending and posted',
    about: 'Every transaction whatever the pending choice. Status is the bank’s; Counted says whether totals include it.',
    columns: [...txnColumns, counted],
    rows: (x) => txnSource.rows({ ...x, facts: x.rawFacts }).map((r) => [...r, r[STATUS] === 'Posted' || x.pending.include]),
  },
  {
    name: 'pending_transactions',
    label: 'Pending transactions',
    about: 'Transactions the bank hasn’t posted yet.',
    columns: [...txnColumns, counted],
    rows: (x) =>
      txnSource
        .rows({ ...x, facts: x.rawFacts })
        .filter((r) => r[STATUS] === 'Pending')
        .map((r) => [...r, x.pending.include]),
  },
  {
    name: 'accounts',
    label: 'Accounts and cards',
    about: 'Each account with the bank’s balances (never changed by Simple Budget), its pending total and a projected balance.',
    columns: [
      c('id', 'VARCHAR', 'Account id'),
      c('name', 'VARCHAR', 'Account'),
      c('institution', 'VARCHAR', 'Institution'),
      c('type', 'VARCHAR', 'Account type'),
      c('subtype', 'VARCHAR', 'Subtype'),
      c('mask', 'VARCHAR', 'Last digits'),
      c('currency', 'VARCHAR', 'Currency'),
      c('balance', 'DECIMAL(18,2)', 'Balance (bank, posted)'),
      c('available', 'DECIMAL(18,2)', 'Available (bank)'),
      c('pending', 'DECIMAL(18,2)', 'Pending'),
      c('projected', 'DECIMAL(18,2)', 'Projected balance (estimate)'),
      c('credit_limit', 'DECIMAL(18,2)', 'Credit limit'),
      c('debt', 'BOOLEAN', 'Is a debt'),
      c('liquid', 'BOOLEAN', 'Liquid'),
      c('hidden', 'BOOLEAN', 'Hidden'),
      c('closed', 'BOOLEAN', 'Closed'),
      c('balance_as_of', 'VARCHAR', 'Balance as of'),
    ],
    rows: (x) => {
      const pend = pendingByAccount(x.rawFacts)
      return x.accounts.map((a) => {
        const p = pend.get(a.id)?.sum ?? 0
        return [a.id, a.name, a.institution ?? 'Manual', a.kind, a.subtype, a.mask, a.currency, a.balanceCurrent, a.balanceAvailable, p, a.balanceCurrent === null ? null : projectedBalance(a, a.balanceCurrent, p), a.creditLimit, isLiability(a.kind), a.liquid, a.hidden, a.closed, a.balanceAsOf]
      })
    },
  },
  {
    name: 'categories',
    label: 'Categories',
    about: 'Every category with its group (the top-level category).',
    columns: [c('id', 'BIGINT', 'Category id'), c('parent_id', 'BIGINT', 'Parent id'), c('name', 'VARCHAR', 'Category'), c('group', 'VARCHAR', 'Group'), c('kind', 'VARCHAR', 'Kind'), c('essential', 'BOOLEAN', 'Essential'), c('hidden', 'BOOLEAN', 'Hidden')],
    rows: (x) => {
      const ci = categoryIndex(x.categories)
      return x.categories.map((k) => [k.id, k.parentId, k.name, ci.root(k.id)?.name ?? k.name, k.kind, k.essential, k.hidden])
    },
  },
  {
    name: 'merchants',
    label: 'Merchants',
    about: 'Every merchant with its usual category.',
    columns: [c('id', 'BIGINT', 'Merchant id'), c('name', 'VARCHAR', 'Merchant'), c('category_id', 'BIGINT', 'Category id'), c('transactions', 'BIGINT', 'Transactions')],
    rows: (x) => x.merchants.map((m) => [m.id, m.name, m.categoryId, m.count]),
  },
  {
    name: 'tags',
    label: 'Tags',
    about: 'Your tags.',
    columns: [c('id', 'BIGINT', 'Tag id'), c('name', 'VARCHAR', 'Tag')],
    rows: (x) => x.tags.map((t) => [t.id, t.name]),
  },
  ...SOURCES.filter((s) => s !== txnSource).map((s) => ({ name: s.id, label: s.label, about: s.about, columns: [...s.fields, ...(s.keys ?? [])].map(col), rows: s.rows })),
]

const RELATIONSHIPS: { from: [string, string]; to: [string, string] }[] = [
  ...['transactions', 'transactions_all', 'pending_transactions'].flatMap((t) => [
    { from: [t, 'account_id'] as [string, string], to: ['accounts', 'id'] as [string, string] },
    { from: [t, 'category_id'] as [string, string], to: ['categories', 'id'] as [string, string] },
    { from: [t, 'merchant_id'] as [string, string], to: ['merchants', 'id'] as [string, string] },
  ]),
  { from: ['categories', 'parent_id'], to: ['categories', 'id'] },
  { from: ['merchants', 'category_id'], to: ['categories', 'id'] },
]

export const DATASET_NAMES = DATASETS.map((d) => d.name)
/** Each dataset's column names. */
export const DATASET_COLUMNS: Record<string, string[]> = Object.fromEntries(DATASETS.map((d) => [d.name, d.columns.map((c) => c.name)]))

/** A 53-bit hash (cyrb53) of a table's rows: equal tables, equal fingerprints. */
function hash(rows: Value[][]): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  const add = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      const ch = s.charCodeAt(i)
      h1 = Math.imul(h1 ^ ch, 2654435761)
      h2 = Math.imul(h2 ^ ch, 1597334677)
    }
  }
  for (const r of rows) {
    for (const v of r) add(v === null ? '\u0000' : `${(typeof v)[0]}${String(v)}\u0001`)
    add('\u0002')
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

const memo = new WeakMap<SuiteCtx, Map<string, { rows: Value[][]; fingerprint: string }>>()

/** A dataset's rows and fingerprint, built once per load of the data (pages of one read reuse them). */
function table(x: SuiteCtx, name: string) {
  const d = DATASETS.find((s) => s.name === name)
  if (!d) throw new Error(`Simple Budget has no table named ${name}.`)
  let m = memo.get(x)
  if (!m) memo.set(x, (m = new Map()))
  let t = m.get(name)
  if (!t) {
    const rows = d.rows(x)
    m.set(name, (t = { rows, fingerprint: hash(rows) }))
  }
  return { d, ...t }
}

export function describe(x: SuiteCtx) {
  const datasets = DATASETS.map(({ name, label, about, columns }) => ({ name, label, about, columns }))
  return {
    schemaHash: hash(datasets.map((d) => [d.name, ...d.columns.map((k) => `${k.name}:${k.type}`)])),
    datasets,
    relationships: RELATIONSHIPS,
    calcs: x.calcs.map((k) => ({ name: k.name, table: k.source, expr: k.expr, format: k.format })),
    pending: { include: x.pending.include, reconcile: x.pending.reconcile },
  }
}

export function read(x: SuiteCtx, name: string, offset: number, limit: number) {
  const t = table(x, name)
  return { columns: t.d.columns, rows: t.rows.slice(offset, offset + limit), total: t.rows.length, fingerprint: t.fingerprint }
}

export function fingerprints(x: SuiteCtx, names: Iterable<string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const n of names) if (DATASET_NAMES.includes(n)) out[n] = table(x, n).fingerprint
  return out
}

