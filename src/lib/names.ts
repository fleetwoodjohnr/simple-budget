import type { Account, Category, TxnKind } from './types'

export interface CategoryIndex {
  byId: Map<number, Category>
  /** The top-level category a category rolls up into. */
  root: (id: number | null) => Category | undefined
  name: (id: number | null) => string
  /** "Parent › Child" */
  path: (id: number | null) => string
  color: (id: number | null) => string
}

export function categoryIndex(cats: Category[]): CategoryIndex {
  const byId = new Map(cats.map((c) => [c.id, c]))
  const tops = cats.filter((c) => c.parentId === null)
  const root = (id: number | null) => {
    let c = id === null ? undefined : byId.get(id)
    for (let n = 0; c?.parentId != null && n < 16; n++) c = byId.get(c.parentId) ?? c
    return c
  }
  return {
    byId,
    root,
    name: (id) => (id === null ? 'Uncategorized' : (byId.get(id)?.name ?? 'Unknown category')),
    path: (id) => {
      const c = id === null ? undefined : byId.get(id)
      if (!c) return 'Uncategorized'
      const p = c.parentId === null ? undefined : byId.get(c.parentId)
      return p ? `${p.name} › ${c.name}` : c.name
    },
    color: (id) => {
      const r = root(id)
      if (r?.color) return r.color
      const i = r ? tops.indexOf(r) : -1
      return i < 0 ? 'var(--text-3)' : `var(--chart-${(i % 8) + 1})`
    },
  }
}

export const ACCOUNT_GROUPS: { kind: Account['kind'][]; label: string }[] = [
  { kind: ['depository'], label: 'Cash' },
  { kind: ['credit'], label: 'Credit cards' },
  { kind: ['investment'], label: 'Investments' },
  { kind: ['loan'], label: 'Loans' },
  { kind: ['property', 'other'], label: 'Property and other' },
]

export const accountLabel = (a: Account) => [a.institution, a.mask && `••${a.mask}`].filter(Boolean).join(' · ')

/** Why the bank's record of a transaction went away (Transactions → Canceled). */
export const END_LABEL: Record<'canceled' | 'replaced' | 'removed', string> = { canceled: 'Canceled', replaced: 'Replaced', removed: 'Removed' }

export const KIND_LABEL: Record<TxnKind, string> = {
  income: 'Income',
  expense: 'Expense',
  refund: 'Refund',
  reimbursement: 'Reimbursement',
  transfer: 'Transfer',
  cc_payment: 'Card payment',
  inv_contribution: 'Investment contribution',
  inv_withdrawal: 'Investment withdrawal',
  debt_principal: 'Loan principal',
  interest: 'Interest',
  asset_purchase: 'Asset purchase',
  adjustment: 'Adjustment',
}
