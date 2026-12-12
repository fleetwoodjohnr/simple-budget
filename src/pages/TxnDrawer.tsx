// The details of one transaction, beside the grid: category (with how far the change reaches),
// type, merchant, notes, tags, splits, receipts, transfer matches and review flags.

import { useEffect, useMemo, useState } from 'react'
import { Download, Paperclip, Plus, Trash2, X } from 'lucide-react'
import { mutate, saved, toast, useApp } from '../app/store'
import { AccountSelect, CategorySelect, KindSelect } from '../app/pickers'
import { api, errorMessage } from '../lib/ipc'
import { dateLabel, today } from '../lib/finance'
import { formatMoney, parseMoney, toDecimal } from '../lib/money'
import { KIND_LABEL } from '../lib/names'
import type { Scope, TxnRow } from '../lib/types'
import { Btn, Field, IconBtn, Modal, Switch, cx, inputCls } from '../ui'
import { Amount } from '../ui/page'

const END_TEXT: Record<'canceled' | 'replaced' | 'removed', string> = {
  canceled: 'Canceled by the bank, not counted',
  replaced: 'Replaced by its posted record, not counted',
  removed: 'Removed by the bank, not counted',
}

const REVIEW: Record<string, string> = {
  uncategorized: 'No category yet.',
  uncertain: 'The category is a guess.',
  duplicate: 'Looks like a duplicate of another transaction.',
  transfer: 'Looks like money moving between your own accounts.',
  split: 'The split lines don’t add up to the amount.',
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-b border-border px-4 py-3">
      <h3 className="mb-2 text-[11.5px] font-semibold uppercase tracking-wide text-text-3">{title}</h3>
      {children}
    </section>
  )
}

export function TxnDrawer({ row: r, close }: { row: TxnRow; close: () => void }) {
  const accounts = useApp((s) => s.data!.accounts)
  const account = accounts.find((a) => a.id === r.accountId)
  const [scope, setScope] = useState<Scope>('this')
  const [notes, setNotes] = useState(r.notes ?? '')
  const [merchant, setMerchant] = useState(r.merchant ?? '')
  const [editing, setEditing] = useState(false)
  const flags = (r.review ?? '').split(',').filter(Boolean)

  return (
    <aside className="flex w-[380px] shrink-0 flex-col overflow-y-auto border-l border-border bg-panel" aria-label="Transaction details">
      <header className="flex items-start gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold">{r.merchant ?? r.description}</p>
          <p className="mt-0.5 text-[12px] text-text-2">
            {dateLabel(r.date, true)} · {account?.name ?? 'Unknown account'}
            {r.endReason ? ` · ${END_TEXT[r.endReason]}` : r.pending && ' · Pending'}
          </p>
        </div>
        <Amount cents={r.amount} className="text-[17px] font-semibold" />
        <IconBtn label="Close" onClick={close}>
          <X className="size-4" />
        </IconBtn>
      </header>

      {flags.length > 0 && (
        <div className="border-b border-border bg-[color-mix(in_oklab,var(--warn)_9%,transparent)] px-4 py-3 text-[12.5px]">
          {flags.map((f) => (
            <div key={f} className="flex items-center gap-2 py-0.5">
              <span className="flex-1">{REVIEW[f] ?? f}</span>
              {f !== 'transfer' && (
                <Btn size="sm" variant="ghost" onClick={() => mutate(() => api.dismissReview([r.id], f))}>
                  Looks right
                </Btn>
              )}
            </div>
          ))}
        </div>
      )}

      {r.transferStatus === 'confirmed' && (
        <Section title="Transfer">
          <p className="mb-2 text-[12.5px] text-text-2">Money moving between two of your accounts, so it isn’t spending or income.</p>
          <Btn size="sm" onClick={() => mutate(() => api.decideTransfer(r.id, false), 'Separated; it counts on its own now')}>
            Not a transfer
          </Btn>
        </Section>
      )}
      {r.transferStatus === 'suggested' && (
        <Section title="Transfer">
          <p className="mb-2 text-[12.5px] text-text-2">Matched with the opposite amount in another of your accounts. Transfers don’t count as spending or income.</p>
          <div className="flex gap-2">
            <Btn size="sm" variant="primary" onClick={() => mutate(() => api.decideTransfer(r.id, true), 'Marked as a transfer')}>
              It’s a transfer
            </Btn>
            <Btn size="sm" onClick={() => mutate(() => api.decideTransfer(r.id, false))}>
              Not a transfer
            </Btn>
          </div>
        </Section>
      )}

      <Section title="Category">
        {r.splits > 0 ? (
          <p className="text-[12.5px] text-text-2">Split across {r.splits} categories below.</p>
        ) : (
          <div className="flex flex-col gap-2">
            <CategorySelect label="Category" value={r.categoryId} none={null} onChange={(c) => c !== null && mutate(() => api.setCategory([r.id], c, scope), scope === 'this' ? undefined : 'Category updated')} />
            {r.merchantId !== null && (
              <select aria-label="Apply to" className={inputCls} value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
                <option value="this">Only this transaction</option>
                <option value="matching">Every {r.merchant} transaction so far</option>
                <option value="future">{r.merchant}: this one and future ones</option>
                <option value="retroactive">{r.merchant}: past and future</option>
              </select>
            )}
            <p className="text-[11.5px] text-text-3">
              {r.categorySource === 'manual' ? 'Set by you.' : r.categorySource === 'rule' ? 'Set by a rule.' : r.categorySource === 'merchant' ? `Learned from your choices for ${r.merchant}.` : r.categorySource === 'provider' ? 'From the bank’s category.' : 'Not set.'}
              {r.categorySource === 'manual' && (
                <button type="button" className="ml-1 text-accent-ink hover:underline" onClick={() => mutate(() => api.resetCategory([r.id]))}>
                  Back to automatic
                </button>
              )}
            </p>
          </div>
        )}
      </Section>

      <Section title="Type">
        <KindSelect label="Type" value={r.kindSource === 'manual' ? r.kind : null} auto={`Automatic (${KIND_LABEL[r.kind]})`} onChange={(k) => mutate(() => api.setKind([r.id], k))} />
        <p className="mt-1.5 text-[11.5px] text-text-3">Expenses, refunds and interest count as spending; transfers and card payments don’t, so nothing is counted twice.</p>
      </Section>

      <Section title="Merchant">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void mutate(() => api.setMerchant([r.id], merchant.trim() || null))
          }}
        >
          <input className={inputCls} aria-label="Merchant" value={merchant} onChange={(e) => setMerchant(e.target.value)} placeholder="No merchant" />
          {merchant !== (r.merchant ?? '') && (
            <Btn type="submit" size="sm">
              Save
            </Btn>
          )}
        </form>
        <p className="mt-1.5 select-text text-[11.5px] text-text-3">Bank text: {r.original ?? r.description}</p>
      </Section>

      <Section title="Notes">
        <textarea className={cx(inputCls, 'h-16 resize-none py-1.5')} aria-label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== (r.notes ?? '') && mutate(() => api.setNotes(r.id, notes))} />
      </Section>

      <Section title="Tags">
        <Tags r={r} />
      </Section>

      <Section title="Split">
        <Splits r={r} />
      </Section>

      <Section title="Receipts">
        <Receipts r={r} />
      </Section>

      <Section title="Reports">
        <label className="flex items-center justify-between gap-3 text-[13px]">
          Leave out of reports and budgets
          <Switch checked={r.excluded} onChange={(v) => void mutate(() => api.setExcluded([r.id], v))} label="Exclude" />
        </label>
        {r.pending && !r.endReason && (
          <label className="mt-2 flex items-center justify-between gap-3 text-[13px]">
            <span>
              Leave out of budgets until it posts
              <span className="block text-[11.5px] text-text-3">For a hold that will change, like a gas station or hotel deposit. It still counts in spending and reports.</span>
            </span>
            <Switch checked={r.holdExcluded} onChange={(v) => void mutate(() => api.setHoldExcluded([r.id], v))} label="Leave out of budgets until it posts" />
          </label>
        )}
      </Section>

      {r.manual && (
        <div className="flex gap-2 px-4 py-3">
          <Btn size="sm" onClick={() => setEditing(true)}>
            Edit
          </Btn>
          <Btn
            size="sm"
            variant="ghost"
            onClick={async () => {
              await mutate(() => api.deleteTxn(r.id), 'Transaction deleted')
              close()
            }}
          >
            Delete
          </Btn>
        </div>
      )}
      {editing && <ManualTxnDialog row={r} close={() => setEditing(false)} />}
    </aside>
  )
}

function Tags({ r }: { r: TxnRow }) {
  const tags = useApp((s) => s.data!.tags)
  const [name, setName] = useState('')
  const add = async () => {
    const n = name.trim()
    if (!n) return
    const existing = tags.find((t) => t.name.toLowerCase() === n.toLowerCase())
    await mutate(async () => api.setTags([r.id], [existing ? existing.id : await api.createTag(n)], []))
    setName('')
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {tags
        .filter((t) => r.tags.includes(t.id))
        .map((t) => (
          <span key={t.id} className="flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[12px] text-accent-ink">
            {t.name}
            <button type="button" aria-label={`Remove ${t.name}`} onClick={() => mutate(() => api.setTags([r.id], [], [t.id]))}>
              <X className="size-3" />
            </button>
          </span>
        ))}
      <form
        className="min-w-[120px] flex-1"
        onSubmit={(e) => {
          e.preventDefault()
          void add()
        }}
      >
        <input className={cx(inputCls, 'h-7')} list="tag-names" placeholder="Add a tag" aria-label="Add a tag" value={name} onChange={(e) => setName(e.target.value)} />
        <datalist id="tag-names">
          {tags.map((t) => (
            <option key={t.id} value={t.name} />
          ))}
        </datalist>
      </form>
    </div>
  )
}

type Line = { categoryId: number | null; amount: string; memo: string }

function Splits({ r }: { r: TxnRow }) {
  const [lines, setLines] = useState<Line[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!r.splits) return setLines(null)
    api
      .getSplits(r.id)
      .then((s) => setLines(s.map(([, c, a, m]) => ({ categoryId: c, amount: toDecimal(Math.abs(a)), memo: m ?? '' }))))
      .catch((e) => setError(errorMessage(e)))
  }, [r.id, r.splits])
  const sign = r.amount < 0 ? -1 : 1
  const cents = (lines ?? []).map((l) => parseMoney(l.amount))
  const left = Math.abs(r.amount) - cents.reduce<number>((s, c) => s + (c ?? 0), 0)

  if (!lines)
    return (
      <Btn size="sm" onClick={() => setLines([{ categoryId: r.categoryId, amount: toDecimal(Math.abs(r.amount)), memo: '' }, { categoryId: null, amount: '', memo: '' }])}>
        Split this transaction
      </Btn>
    )
  const save = () => {
    if (cents.some((c) => c === null || c <= 0)) return setError('Every line needs an amount above zero.')
    if (left !== 0) return setError(`The lines must add up to ${formatMoney(Math.abs(r.amount))}.`)
    setError(null)
    void mutate(() => api.setSplits(r.id, lines.map((l, i) => ({ categoryId: l.categoryId, amount: sign * cents[i]!, memo: l.memo.trim() || null }))), 'Split saved')
  }
  return (
    <div className="flex flex-col gap-2">
      {lines.map((l, i) => (
        <div key={i} className="grid grid-cols-[1fr_88px_24px] gap-1.5">
          <CategorySelect label={`Line ${i + 1} category`} value={l.categoryId} onChange={(c) => setLines(lines.map((x, j) => (j === i ? { ...x, categoryId: c } : x)))} />
          <input className={cx(inputCls, 'text-right tabular')} inputMode="decimal" aria-label={`Line ${i + 1} amount`} value={l.amount} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
          <IconBtn label="Remove line" size="sm" disabled={lines.length <= 2} onClick={() => setLines(lines.filter((_, j) => j !== i))}>
            <Trash2 className="size-3.5" />
          </IconBtn>
          <input className={cx(inputCls, 'col-span-2 h-7 text-[12px]')} placeholder="Memo (optional)" aria-label={`Line ${i + 1} memo`} value={l.memo} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, memo: e.target.value } : x)))} />
        </div>
      ))}
      <p className={cx('text-[12px]', left === 0 ? 'text-text-3' : 'text-warn')}>{left === 0 ? 'Adds up.' : `${formatMoney(Math.abs(left))} ${left > 0 ? 'left to assign' : 'too much'}`}</p>
      {error && <p className="text-[12px] text-danger">{error}</p>}
      <div className="flex gap-2">
        <Btn size="sm" onClick={() => setLines([...lines, { categoryId: null, amount: left > 0 ? toDecimal(left) : '', memo: '' }])} disabled={lines.length >= 50}>
          <Plus className="size-3.5" /> Line
        </Btn>
        <Btn size="sm" variant="primary" onClick={save}>
          Save split
        </Btn>
        {r.splits > 0 && (
          <Btn size="sm" variant="ghost" onClick={() => mutate(() => api.setSplits(r.id, []), 'Split removed')}>
            Remove split
          </Btn>
        )}
      </div>
    </div>
  )
}

function Receipts({ r }: { r: TxnRow }) {
  const [list, setList] = useState<[number, string, string, number][]>([])
  const [view, setView] = useState<{ url: string; name: string } | null>(null)
  const refresh = () => api.getAttachments(r.id).then(setList).catch(() => setList([]))
  useEffect(() => void refresh(), [r.id, r.attachments])
  useEffect(() => () => void (view && URL.revokeObjectURL(view.url)), [view])
  const saveReceipt = (id: number) => api.saveAttachment(id).then((ok) => ok && saved('Receipt saved'), (e) => toast(errorMessage(e), 'error'))
  const open = async (id: number, name: string, mime: string) => {
    if (mime === 'application/pdf') return void saveReceipt(id)
    const bytes = await api.getAttachment(id)
    setView({ url: URL.createObjectURL(new Blob([bytes], { type: mime })), name })
  }
  return (
    <div className="flex flex-col gap-1.5">
      {list.map(([id, name, mime, size]) => (
        <div key={id} className="flex items-center gap-2 text-[12.5px]">
          <Paperclip className="size-3.5 text-text-3" />
          <button type="button" className="min-w-0 flex-1 truncate text-left text-accent-ink hover:underline" onClick={() => open(id, name, mime)}>
            {name}
          </button>
          <span className="text-text-3">{Math.max(1, Math.round(size / 1024))} KB</span>
          <IconBtn label="Save a copy" size="sm" onClick={() => void saveReceipt(id)}>
            <Download className="size-3.5" />
          </IconBtn>
          <IconBtn label="Delete receipt" size="sm" onClick={() => mutate(() => api.deleteAttachment(id)).then(refresh)}>
            <Trash2 className="size-3.5" />
          </IconBtn>
        </div>
      ))}
      <Btn size="sm" className="self-start" onClick={() => mutate(() => api.addAttachment(r.id)).then(refresh)}>
        <Plus className="size-3.5" /> Add receipt
      </Btn>
      <p className="text-[11.5px] text-text-3">Images and PDFs up to 15 MB, stored encrypted with your data.</p>
      {view && (
        <Modal open onOpenChange={(o) => !o && setView(null)} title={view.name} width={720}>
          <img src={view.url} alt={view.name} className="max-h-[70vh] w-full object-contain" />
        </Modal>
      )}
    </div>
  )
}

/** Add or edit a transaction entered by hand. */
export function ManualTxnDialog({ row, close }: { row?: TxnRow; close: () => void }) {
  const accounts = useApp((s) => s.data!.accounts)
  const [accountId, setAccountId] = useState<string | null>(row?.accountId ?? accounts.find((a) => !a.closed)?.id ?? null)
  const [date, setDate] = useState(row?.date ?? today())
  const [out, setOut] = useState(row ? row.amount < 0 : true)
  const [amount, setAmount] = useState(row ? toDecimal(Math.abs(row.amount)) : '')
  const [description, setDescription] = useState(row?.description ?? '')
  const [categoryId, setCategoryId] = useState<number | null>(row?.categoryId ?? null)
  const [notes, setNotes] = useState(row?.notes ?? '')
  const cents = useMemo(() => parseMoney(amount), [amount])
  const ok = accountId && date && cents !== null && cents > 0 && description.trim()
  const save = async () => {
    if (!ok) return
    const txn = { accountId: accountId!, date, amount: out ? -cents! : cents!, description: description.trim(), categoryId, notes: notes.trim() || null }
    const saved = await mutate(async () => {
      await (row ? api.editTxn(row.id, txn) : api.createTxn(txn))
      return true
    }, row ? 'Transaction saved' : 'Transaction added')
    if (saved) close()
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={row ? 'Edit transaction' : 'Add a transaction'}
      description={row ? undefined : 'For cash, or an account without a bank connection.'}
      width={480}
      footer={
        <>
          <Btn onClick={close}>Cancel</Btn>
          <Btn variant="primary" disabled={!ok} onClick={save}>
            {row ? 'Save' : 'Add'}
          </Btn>
        </>
      }
    >
      <form
        className="grid grid-cols-2 gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <div className="col-span-2">
          <Field label="Description">
            <input className={inputCls} autoFocus value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
        </div>
        <Field label="Account">
          <AccountSelect label="Account" value={accountId} onChange={setAccountId} />
        </Field>
        <Field label="Date">
          <input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Amount">
          <div className="flex gap-1.5">
            <select aria-label="Direction" className={cx(inputCls, 'w-[110px]')} value={out ? 'out' : 'in'} onChange={(e) => setOut(e.target.value === 'out')}>
              <option value="out">Money out</option>
              <option value="in">Money in</option>
            </select>
            <input className={cx(inputCls, 'text-right tabular')} inputMode="decimal" placeholder="0.00" aria-label="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
        </Field>
        <Field label="Category">
          <CategorySelect label="Category" value={categoryId} onChange={setCategoryId} />
        </Field>
        <div className="col-span-2">
          <Field label="Notes">
            <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}
