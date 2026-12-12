import { useMemo, useState } from 'react'
import { Eye, EyeOff, Landmark, MoreHorizontal, Plus } from 'lucide-react'
import { mutate, set, useApp } from '../app/store'
import { showTransactions } from './Transactions'
import { api } from '../lib/ipc'
import * as F from '../lib/finance'
import { formatMoney, parseMoney, toDecimal } from '../lib/money'
import { ACCOUNT_GROUPS, accountLabel } from '../lib/names'
import type { Account, AccountType } from '../lib/types'
import { Btn, Field, Menu, MenuContent, MenuItem, MenuSep, MenuTrigger, Modal, IconBtn, Switch, cx, inputCls } from '../ui'
import { Card, Empty, Page } from '../ui/page'
import { connectBank } from '../app/bank'

const KIND_LABEL: Record<AccountType, string> = { depository: 'Checking or savings', credit: 'Credit card', loan: 'Loan or mortgage', investment: 'Investment or retirement', property: 'Home, vehicle or other asset', other: 'Other' }

export function balanceNote(a: Account) {
  if (!a.balanceAsOf) return 'No balance yet'
  const d = new Date(a.balanceAsOf)
  const when = d.toDateString() === new Date().toDateString() ? `today ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  // A synced balance is what the bank last reported through Plaid, as of the sync: banks refresh it about daily.
  return a.balanceSource === 'cached' ? `Synced ${when}` : a.balanceSource === 'live' ? `Live balance, ${when}` : `Entered by you, ${when}`
}

const SYNCED_TIP = 'The balance your bank last reported through Plaid, fetched at this time. Banks update it about once a day.'

/** Pending transactions per account: how many and their total. */
export function AddAccount({ onClose, kind: initialKind = 'depository' }: { onClose: () => void; kind?: AccountType }) {
  const [name, setName] = useState('')
  const [kind, setKind] = useState<AccountType>(initialKind)
  const [institution, setInstitution] = useState('')
  const [balance, setBalance] = useState('')
  const cents = parseMoney(balance || '0')
  const save = async () => {
    const id = await mutate(
      () => api.createAccount({ name, kind, subtype: null, institution: institution.trim() || null, balance: cents ?? 0, liquid: kind === 'depository' }),
      'Account added'
    )
    if (id) onClose()
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Add an account by hand"
      description="For cash, an account your bank connection doesn’t cover, or an asset like a house or car. You update its balance yourself."
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn variant="primary" disabled={!name.trim() || cents === null} onClick={save}>
            Add account
          </Btn>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Name">
          <input className={inputCls} autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Emergency fund" />
        </Field>
        <Field label="Type">
          <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value as AccountType)}>
            {Object.entries(KIND_LABEL).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Institution (optional)">
          <input className={inputCls} value={institution} onChange={(e) => setInstitution(e.target.value)} />
        </Field>
        <Field label={kind === 'credit' || kind === 'loan' ? 'Amount owed' : kind === 'property' ? 'Current value' : 'Current balance'} hint={cents === null ? 'Enter an amount like 1,250.00' : undefined}>
          <input className={cx(inputCls, 'tabular')} inputMode="decimal" value={balance} onChange={(e) => setBalance(e.target.value)} placeholder="0.00" />
        </Field>
      </div>
    </Modal>
  )
}

export function EditBalance({ a, onClose }: { a: Account; onClose: () => void }) {
  const [v, setV] = useState(toDecimal(a.balanceCurrent ?? 0))
  const [date, setDate] = useState(F.today())
  const cents = parseMoney(v)
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Update ${a.name}`}
      description="Balances you enter are kept as history, so net worth over time stays right."
      width={400}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn variant="primary" disabled={cents === null} onClick={async () => (await mutate(() => api.setBalance(a.id, date, cents!), 'Balance saved')) !== undefined && onClose()}>
            Save
          </Btn>
        </>
      }
    >
      <div className="flex gap-3">
        <Field label={a.kind === 'credit' || a.kind === 'loan' ? 'Amount owed' : 'Balance'}>
          <input className={cx(inputCls, 'tabular')} autoFocus inputMode="decimal" value={v} onChange={(e) => setV(e.target.value)} />
        </Field>
        <Field label="As of">
          <input className={inputCls} type="date" max={F.today()} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
    </Modal>
  )
}

function Rename({ a, onClose }: { a: Account; onClose: () => void }) {
  const [name, setName] = useState(a.name)
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Rename account"
      width={400}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn variant="primary" disabled={!name.trim()} onClick={async () => (await mutate(() => api.updateAccount(a.id, { name }))) !== undefined && onClose()}>
            Save
          </Btn>
        </>
      }
    >
      <input className={inputCls} autoFocus aria-label="Account name" value={name} onChange={(e) => setName(e.target.value)} />
    </Modal>
  )
}

function DeleteAccount({ a, onClose }: { a: Account; onClose: () => void }) {
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Delete ${a.name}?`}
      description="Its transactions and balance history are deleted too. This can’t be undone. To keep the history, mark the account closed instead."
      width={440}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn variant="danger" onClick={async () => (await mutate(() => api.deleteAccount(a.id), 'Account deleted')) !== undefined && onClose()}>
            Delete account
          </Btn>
        </>
      }
    />
  )
}

type Edit = { kind: 'add' } | { kind: 'balance' | 'rename' | 'delete'; a: Account } | null

export function Accounts() {
  const accounts = useApp((s) => s.data!.accounts)
  const facts = useApp((s) => s.data!.rawFacts)
  const pending = useMemo(() => F.pendingByAccount(facts), [facts])
  const profile = useApp((s) => s.profile)
  const [edit, setEdit] = useState<Edit>(null)
  const [showHidden, setShowHidden] = useState(false)
  const nw = F.netWorth(accounts)
  const done = () => setEdit(null)
  const hiddenCount = accounts.filter((a) => a.hidden || a.closed).length

  return (
    <Page
      title="Accounts"
      subtitle={`Net worth ${formatMoney(nw.net)} · ${formatMoney(nw.assets)} in assets, ${formatMoney(nw.liabilities)} owed`}
      actions={
        <>
          {hiddenCount > 0 && (
            <Btn variant="ghost" onClick={() => setShowHidden(!showHidden)}>
              {showHidden ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              {showHidden ? 'Hide' : 'Show'} hidden and closed ({hiddenCount})
            </Btn>
          )}
          <Btn onClick={() => set({ dialog: { kind: 'import' } })}>Import file</Btn>
          {profile !== 'demo' && <Btn onClick={connectBank}>Connect a bank</Btn>}
          <Btn variant="primary" onClick={() => setEdit({ kind: 'add' })}>
            <Plus className="size-4" /> Add account
          </Btn>
        </>
      }
    >
      {accounts.length === 0 && (
        <Card>
          <Empty icon={<Landmark />} title="No accounts yet" action={<Btn variant="primary" onClick={() => setEdit({ kind: 'add' })}>Add an account</Btn>}>
            Connect a bank, import a file, or add accounts by hand.
          </Empty>
        </Card>
      )}
      <div className="flex flex-col gap-3">
        {ACCOUNT_GROUPS.map((g) => {
          const list = accounts.filter((a) => g.kind.includes(a.kind) && (showHidden || (!a.hidden && !a.closed)))
          if (!list.length) return null
          const total = list.filter((a) => !a.closed).reduce((s, a) => s + (a.balanceCurrent ?? 0), 0)
          const owed = g.kind.includes('credit') || g.kind.includes('loan')
          return (
            <Card key={g.label} title={g.label} pad={false} actions={<span className="text-[13px] font-semibold tabular">{owed ? `${formatMoney(total)} owed` : formatMoney(total)}</span>}>
              <ul>
                {list.map((a) => (
                  <li key={a.id} className={cx('flex items-center gap-3 border-b border-border px-4 py-2.5 last:border-0', (a.hidden || a.closed) && 'opacity-60')}>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium">
                        {a.name}
                        {a.closed && <span className="ml-2 text-[11px] font-normal text-text-3">Closed</span>}
                        {a.hidden && <span className="ml-2 text-[11px] font-normal text-text-3">Hidden</span>}
                      </p>
                      <p className="truncate text-[12px] text-text-3">{[accountLabel(a), a.subtype].filter(Boolean).join(' · ') || KIND_LABEL[a.kind]}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-[13px] font-semibold tabular">{a.balanceCurrent === null ? '—' : formatMoney(a.balanceCurrent)}</p>
                      <p className="text-[11.5px] text-text-3" title={a.balanceSource === 'cached' ? SYNCED_TIP : undefined}>
                        {balanceNote(a)}
                      </p>
                      {a.kind === 'credit' && a.creditLimit !== null && <p className="text-[11.5px] text-text-3">{formatMoney(a.creditLimit - (a.balanceCurrent ?? 0))} available</p>}
                      {a.kind === 'depository' && a.balanceAvailable !== null && a.balanceAvailable !== a.balanceCurrent && <p className="text-[11.5px] text-text-3">{formatMoney(a.balanceAvailable)} available</p>}
                      {pending.has(a.id) && (
                        <button type="button" className="text-[11.5px] font-medium text-accent-ink hover:underline" onClick={() => showTransactions({ sort: 'date', desc: true, accounts: [a.id], status: 'pending' })}>
                          {pending.get(a.id)!.n} pending · {formatMoney(pending.get(a.id)!.sum, { sign: 'always' })}
                        </button>
                      )}
                      {pending.has(a.id) && a.balanceCurrent !== null && (
                        <p className="text-[11.5px] text-text-3" title="An estimate: the bank’s posted balance with the pending transactions applied. Banks usually leave pending transactions out of the posted balance. Net worth uses the bank’s balance.">
                          ≈ {formatMoney(F.projectedBalance(a, a.balanceCurrent, pending.get(a.id)!.sum))} {F.isLiability(a.kind) ? 'owed, projected' : 'projected'}
                        </p>
                      )}
                    </div>
                    <Menu>
                      <MenuTrigger asChild>
                        <IconBtn label={`Options for ${a.name}`}>
                          <MoreHorizontal className="size-4" />
                        </IconBtn>
                      </MenuTrigger>
                      <MenuContent align="end">
                        <MenuItem onSelect={() => setEdit({ kind: 'balance', a })}>{a.source === 'plaid' ? 'Record a balance…' : 'Update balance…'}</MenuItem>
                        <MenuItem onSelect={() => setEdit({ kind: 'rename', a })}>Rename…</MenuItem>
                        <MenuSep />
                        <div className="flex h-8 items-center justify-between gap-6 px-2.5 text-[13px]">
                          Counts as cash
                          <Switch label="Counts as cash" checked={a.liquid} onChange={(liquid) => mutate(() => api.updateAccount(a.id, { liquid }))} />
                        </div>
                        <MenuItem onSelect={() => mutate(() => api.updateAccount(a.id, { hidden: !a.hidden }))}>{a.hidden ? 'Show in lists' : 'Hide from lists'}</MenuItem>
                        <MenuItem onSelect={() => mutate(() => api.updateAccount(a.id, { closed: !a.closed }))}>{a.closed ? 'Reopen' : 'Mark as closed'}</MenuItem>
                        {a.source !== 'plaid' && (
                          <>
                            <MenuSep />
                            <MenuItem className="text-danger" onSelect={() => setEdit({ kind: 'delete', a })}>
                              Delete…
                            </MenuItem>
                          </>
                        )}
                      </MenuContent>
                    </Menu>
                  </li>
                ))}
              </ul>
            </Card>
          )
        })}
      </div>
      {edit?.kind === 'add' && <AddAccount onClose={done} />}
      {edit?.kind === 'balance' && <EditBalance a={edit.a} onClose={done} />}
      {edit?.kind === 'rename' && <Rename a={edit.a} onClose={done} />}
      {edit?.kind === 'delete' && <DeleteAccount a={edit.a} onClose={done} />}
    </Page>
  )
}
