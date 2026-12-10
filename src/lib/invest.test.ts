import { describe, expect, it } from 'vitest'
import { investmentChange, investmentHistory } from './invest'
import type { Account, Balances, InvTxn } from './types'

const acct = (id: string, balance: number) => ({ id, kind: 'investment', balanceCurrent: balance, closed: false, liquid: false }) as Account
const txn = (accountId: string, date: string, amount: number, subtype: string): InvTxn => ({ id: `${accountId}${date}${subtype}`, accountId, securityId: null, date, name: '', kind: 'cash', subtype, quantity: null, price: null, amount, fees: null })

// "old" has history from 2025; "new" was connected last month with $50,000 already in it.
const b: Balances = {
  account: ['new', 'old', 'old', 'old'],
  date: ['2026-11-15', '2025-01-01', '2025-12-01', '2026-12-01'],
  balance: [50_000_00, 80_000_00, 100_000_00, 115_000_00],
}
const accounts = [acct('old', 115_000_00), acct('new', 51_000_00)]
const txns = [txn('old', '2026-03-05', 5_000_00, 'contribution'), txn('old', '2026-06-05', -1_000_00, 'withdrawal'), txn('new', '2026-11-20', 1_000_00, 'contribution'), txn('old', '2026-07-01', 300_00, 'dividend')]

describe('investments', () => {
  it('a newly connected account is never counted as a gain', () => {
    const c = investmentChange(b, accounts, txns, '2025-12-10')
    expect(c).toEqual({ counted: 1, of: 2, change: 15_000_00, put: 5_000_00, taken: 1_000_00, other: 11_000_00 })
    expect(investmentChange(b, accounts, txns, '2024-12-31').counted).toBe(0)
  })
  it('what you put in starts at each account’s first value on the chart', () => {
    const h = investmentHistory(b, accounts, txns, ['2025-12-31', '2026-11-30', '2026-12-10'])
    expect(h[0]).toEqual({ date: '2025-12-31', value: 100_000_00, putIn: 100_000_00 })
    // By Nov 30 "new" appears: its value then joins both lines (its earlier deposit is in neither), so
    // the gap moves only with "old": its contributions minus withdrawals, against its recorded value.
    expect(h[1]).toEqual({ date: '2026-11-30', value: 100_000_00 + 50_000_00, putIn: 100_000_00 + 4_000_00 + 50_000_00 })
    expect(h[2]).toEqual({ date: '2026-12-10', value: 115_000_00 + 50_000_00, putIn: 154_000_00 })
  })
})
