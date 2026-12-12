// Every transaction in a windowed grid: only the rows on screen are fetched (200 at a time) and
// rendered, so 100k transactions scroll like 100. Click a row for its details; tick rows to edit
// many at once; arrow keys move, Space ticks, Enter opens, Escape closes.

import { useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ArrowLeftRight, EyeOff, Paperclip, Plus, Search, Split, StickyNote, X } from 'lucide-react'
import { mutate, set, useApp } from '../app/store'
import { AccountSelect, CategorySelect, KindSelect } from '../app/pickers'
import { api } from '../lib/ipc'
import { dateLabel } from '../lib/finance'
import { categoryIndex, END_LABEL, KIND_LABEL } from '../lib/names'
import type { TxnKind, TxnQuery, TxnRow } from '../lib/types'
import { Btn, IconBtn, Segmented, Tip, cx, inputCls } from '../ui'
import { Amount } from '../ui/page'
import { TxnDrawer, ManualTxnDialog } from './TxnDrawer'

const ROW = 36
const PAGE = 200
type Sort = NonNullable<TxnQuery['sort']>
type Filters = Omit<TxnQuery, 'offset' | 'limit'>

export function Transactions() {
  const version = useApp((s) => s.data!.version)
  const cats = useApp((s) => s.data!.categories)
  const accounts = useApp((s) => s.data!.accounts)
  const ci = useMemo(() => categoryIndex(cats), [cats])
  const accountName = useMemo(() => new Map(accounts.map((a) => [a.id, a.name])), [accounts])
  const [f, setF] = useState<Filters>(() => ({ sort: 'date', desc: true, ...(window.__txnFilter ?? {}) }))
  const [search, setSearch] = useState(f.search ?? '')
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [active, setActive] = useState<number | null>(null)
  const [open, setOpen] = useState<TxnRow | null>(null)
  const [adding, setAdding] = useState(false)
  const [scroll, setScroll] = useState({ top: 0, height: 600 })
  const [totals, setTotals] = useState<{ total: number; sum: number } | null>(null)
  const [, redraw] = useReducer((x: number) => x + 1, 0)
  const box = useRef<HTMLDivElement>(null)

  // Another page (Overview, Budgets) can open this one filtered.
  useEffect(() => void (window.__txnFilter = undefined), [])
  useEffect(() => {
    const t = setTimeout(() => setF((f) => ({ ...f, search: search.trim() || undefined })), 250)
    return () => clearTimeout(t)
  }, [search])

  const pendingPrefs = useApp((s) => s.data!.pending)
  const key = JSON.stringify(f) + '#' + version + (pendingPrefs.separate ? '#p' : '')
  const cache = useRef<{ key: string; pages: Map<number, TxnRow[]> }>({ key: '', pages: new Map() })
  const inflight = useRef(new Set<string>())
  const keyRef = useRef(key)
  keyRef.current = key

  const load = (p: number) => {
    const id = `${key}@${p}`
    if (inflight.current.has(id)) return
    inflight.current.add(id)
    api
      .getTransactions({ ...f, pendingFirst: pendingPrefs.separate && !f.status, offset: p * PAGE, limit: PAGE })
      .then((r) => {
        if (keyRef.current !== key) return
        // The first page of a new query replaces what was shown, so nothing flickers in between.
        if (cache.current.key !== key) cache.current = { key, pages: new Map() }
        cache.current.pages.set(p, r.rows)
        setTotals({ total: r.total, sum: r.sum })
        redraw()
      })
      .finally(() => inflight.current.delete(id))
  }

  const total = totals?.total ?? 0
  const first = Math.max(0, Math.floor(scroll.top / ROW) - 10)
  const last = Math.min(total, Math.ceil((scroll.top + scroll.height) / ROW) + 10)
  useEffect(() => {
    const fresh = cache.current.key === key
    for (let p = Math.floor(first / PAGE); p <= Math.floor(Math.max(first, last - 1) / PAGE); p++) if (!fresh || !cache.current.pages.has(p)) load(p)
    if (!totals) load(0)
  }, [key, first, last])

  // A new query starts at the top with nothing ticked.
  useEffect(() => {
    box.current?.scrollTo({ top: 0 })
    setSelected(new Set())
  }, [JSON.stringify(f)])

  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setScroll((s) => ({ ...s, height: el.clientHeight })))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const rowAt = (i: number) => cache.current.pages.get(Math.floor(i / PAGE))?.[i % PAGE]
  const loaded = () => [...cache.current.pages.values()].flat()
  const byId = (id: number | null) => (id === null ? undefined : loaded().find((r) => r.id === id))
  // Keep the open row in step with fresh data after an edit.
  const openRow = (open && byId(open.id)) ?? open
  const ids = [...selected]

  const sortBy = (s: Sort) => setF((f) => ({ ...f, sort: s, desc: f.sort === s ? !f.desc : s === 'date' || s === 'amount' }))
  const toggle = (id: number) => setSelected((x) => (x.has(id) ? (x.delete(id), new Set(x)) : new Set(x.add(id))))

  const indexOf = (id: number | null) => {
    for (const [p, rows] of cache.current.pages) {
      const j = rows.findIndex((r) => r.id === id)
      if (j >= 0) return p * PAGE + j
    }
    return -1
  }
  const onKey = (e: KeyboardEvent) => {
    const move = (n: number) => {
      const i = Math.min(total - 1, Math.max(0, indexOf(active) + n))
      const r = rowAt(i)
      if (!r || !box.current) return
      setActive(r.id)
      const el = box.current
      if (i * ROW < el.scrollTop) el.scrollTop = i * ROW
      else if ((i + 1) * ROW > el.scrollTop + el.clientHeight) el.scrollTop = (i + 1) * ROW - el.clientHeight
    }
    if (e.key === 'ArrowDown' || e.key === 'j') move(1)
    else if (e.key === 'ArrowUp' || e.key === 'k') move(-1)
    else if (e.key === ' ' && active !== null) toggle(active)
    else if (e.key === 'Enter' && active !== null) setOpen(byId(active) ?? null)
    else if (e.key === 'Escape') {
      if (open) setOpen(null)
      else setSelected(new Set())
    } else return
    e.preventDefault()
  }

  const filtered = !!(f.search || f.accounts?.length || f.categories?.length || f.kinds?.length || f.from || f.to || f.review || f.status || f.merchants?.length || f.tags?.length)
  const head = (label: string, s?: Sort, right?: boolean) => (
    <button type="button" disabled={!s} onClick={() => s && sortBy(s)} className={cx('flex items-center gap-1 truncate font-medium', right && 'justify-end', s && 'hover:text-text')}>
      {label}
      {s && f.sort === s && (f.desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
    </button>
  )
  // With the details open, the account column makes way (the details name the account).
  const narrow = !!openRow
  const cols = cx('grid items-center gap-2 px-3', narrow ? 'grid-cols-[28px_84px_minmax(150px,1fr)_170px_108px_56px]' : 'grid-cols-[32px_92px_minmax(180px,1fr)_210px_150px_112px_64px]')

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col px-6 pb-4 pt-5">
        <header className="mb-3 flex flex-wrap items-center gap-2">
          <h1 className="mr-3 text-[22px] font-semibold tracking-[-0.015em]">Transactions</h1>
          <Segmented
            label="Show"
            value={f.review ? 'review' : f.status === 'pending' || f.status === 'posted' || f.status === 'canceled' ? f.status : 'all'}
            onChange={(v) => setF({ ...f, review: v === 'review' ? 'any' : undefined, status: v === 'pending' || v === 'posted' || v === 'canceled' ? v : undefined })}
            options={[
              { value: 'all', label: 'All' },
              { value: 'pending', label: 'Pending' },
              { value: 'posted', label: 'Posted' },
              { value: 'canceled', label: 'Canceled' },
              { value: 'review', label: 'Needs review' },
            ]}
          />
          <div className="flex-1" />
          <Btn onClick={() => set({ dialog: { kind: 'rules' } })}>Rules</Btn>
          <Btn onClick={() => set({ dialog: { kind: 'import' } })}>Import file</Btn>
          <Btn variant="primary" onClick={() => setAdding(true)}>
            <Plus className="size-4" /> Add transaction
          </Btn>
        </header>

        <div className="mb-3 flex flex-wrap items-center gap-2">
          <label className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-text-3" />
            <input className={cx(inputCls, 'pl-8')} placeholder="Search descriptions, merchants and notes" aria-label="Search transactions" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          {/* inputCls is w-full: each control gets a sized box. */}
          <div className="w-[170px]">
            <AccountSelect label="Account" none="All accounts" value={f.accounts?.[0] ?? null} onChange={(a) => setF({ ...f, accounts: a ? [a] : undefined })} />
          </div>
          <div className="w-[180px]">
            <CategorySelect label="Category" none="All categories" value={f.categories?.[0] ?? null} onChange={(c) => setF({ ...f, categories: c === null ? undefined : [c] })} />
          </div>
          <div className="w-[150px]">
            <KindSelect label="Type" auto="All types" value={(f.kinds?.[0] as TxnKind) ?? null} onChange={(k) => setF({ ...f, kinds: k ? [k] : undefined })} />
          </div>
          <div className="w-[140px]">
            <input type="date" aria-label="From" className={inputCls} value={f.from ?? ''} onChange={(e) => setF({ ...f, from: e.target.value || undefined })} />
          </div>
          <div className="w-[140px]">
            <input type="date" aria-label="To" className={inputCls} value={f.to ?? ''} onChange={(e) => setF({ ...f, to: e.target.value || undefined })} />
          </div>
          {filtered && (
            <Btn
              variant="ghost"
              onClick={() => {
                setSearch('')
                setF({ sort: f.sort, desc: f.desc })
              }}
            >
              <X className="size-4" /> Clear
            </Btn>
          )}
        </div>

        {selected.size > 0 && <BulkBar ids={ids} clear={() => setSelected(new Set())} />}

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-panel">
          <div className={cx(cols, 'h-9 shrink-0 border-b border-border text-[12px] text-text-2')}>
            <input
              type="checkbox"
              aria-label="Select all loaded rows"
              className="accent-[var(--accent)]"
              checked={selected.size > 0 && loaded().every((r) => selected.has(r.id))}
              onChange={(e) => setSelected(e.target.checked ? new Set(loaded().map((r) => r.id)) : new Set())}
            />
            {head('Date', 'date')}
            {head('Description', 'merchant')}
            {head('Category', 'category')}
            {!narrow && head('Account', 'account')}
            {head('Amount', 'amount', true)}
            <span />
          </div>
          <div
            ref={box}
            tabIndex={0}
            role="grid"
            aria-label="Transactions"
            aria-rowcount={total}
            onKeyDown={onKey}
            onScroll={(e) => setScroll({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}
            className="relative min-h-0 flex-1 overflow-y-auto outline-none"
          >
            {totals && total === 0 && (
              <p className="mx-auto max-w-[520px] px-4 py-10 text-center text-[13px] text-text-2">
                {f.status === 'pending'
                  ? 'No pending transactions. Not every bank sends pending transactions through Plaid, and Plaid checks your bank for new ones a few times a day, so a purchase can show up at your bank first.'
                  : f.status === 'canceled'
                    ? 'Nothing canceled. Pending transactions your bank drops (an expired hold, a reversed charge) are listed here, kept for the record. They don’t count in any total.'
                    : filtered
                    ? 'No transactions match these filters.'
                    : 'No transactions yet. Connect a bank, import a file or add one by hand.'}
              </p>
            )}
            <div style={{ height: total * ROW }} />
            {Array.from({ length: Math.max(0, last - first) }, (_, k) => {
              const i = first + k
              const r = rowAt(i)
              return (
                <div key={r?.id ?? `i${i}`} role="row" aria-rowindex={i + 1} style={{ top: i * ROW, height: ROW }} className={cx(cols, 'absolute inset-x-0 border-b border-border text-[13px]', r && 'cursor-default hover:bg-hover', r && active === r.id && 'bg-accent-soft/60', r?.excluded && 'opacity-55')} onClick={() => r && (setActive(r.id), setOpen(r))}>
                  {r ? (
                    <>
                      <input type="checkbox" aria-label="Select" className="accent-[var(--accent)]" checked={selected.has(r.id)} onClick={(e) => e.stopPropagation()} onChange={() => toggle(r.id)} />
                      <span className="tabular text-text-2">{dateLabel(r.date, !sameYear(r.date))}</span>
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="max-w-full shrink-0 truncate font-medium">{r.merchant ?? r.description}</span>
                        {r.endReason ? (
                          <span className="shrink-0 self-center rounded bg-hover px-1.5 py-px text-[10.5px] font-semibold uppercase tracking-wide text-text-3">{END_LABEL[r.endReason]}</span>
                        ) : (
                          r.pending && pendingPrefs.badges && <span className="shrink-0 self-center rounded bg-warn/15 px-1.5 py-px text-[10.5px] font-semibold uppercase tracking-wide text-text-2">Pending</span>
                        )}
                        {r.merchant && <span className="min-w-0 truncate text-[12px] text-text-3">{r.description}</span>}
                      </span>
                      <span className="flex min-w-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                        {r.splits > 0 ? (
                          <span className="truncate text-text-2">Split ({r.splits})</span>
                        ) : (
                          <>
                            <span className="size-2 shrink-0 rounded-full" style={{ background: ci.color(r.categoryId) }} />
                            <CategorySelect
                              label="Category"
                              className={cx('min-w-0 flex-1 appearance-none truncate rounded bg-transparent px-1 py-0.5 text-[13px] outline-none hover:bg-hover focus:bg-hover', r.categoryId === null && 'text-warn')}
                              value={r.categoryId}
                              onChange={(c) => c !== null && mutate(() => api.setCategory([r.id], c, 'this'))}
                            />
                          </>
                        )}
                      </span>
                      {!narrow && <span className="truncate text-text-2">{accountName.get(r.accountId) ?? ''}</span>}
                      <Amount cents={r.amount} className={cx('text-right', r.kind !== 'expense' && r.kind !== 'income' && r.amount < 0 && 'text-text-2')} />
                      <Flags r={r} />
                    </>
                  ) : (
                    <span className="col-span-full h-3 w-1/2 rounded bg-hover" />
                  )}
                </div>
              )
            })}
          </div>
          <div className="flex h-8 shrink-0 items-center justify-between border-t border-border px-3 text-[12px] text-text-2">
            <span>
              {totals ? `${total.toLocaleString()} transaction${total === 1 ? '' : 's'}` : 'Loading…'}
              {selected.size > 0 && ` · ${selected.size} selected`}
            </span>
            {totals && (
              <span>
                Net <Amount cents={totals.sum} />
              </span>
            )}
          </div>
        </div>
      </div>
      {openRow && <TxnDrawer key={openRow.id} row={openRow} close={() => setOpen(null)} />}
      {adding && <ManualTxnDialog close={() => setAdding(false)} />}
    </div>
  )
}

declare global {
  interface Window {
    /** Set by another page just before navigating here. */
    __txnFilter?: Filters
  }
}

/** Opens the Transactions page with these filters. */
export function showTransactions(filter: Filters) {
  window.__txnFilter = filter
  set({ page: 'transactions' })
}

const thisYear = new Date().getFullYear()
const sameYear = (d: string) => Number(d.slice(0, 4)) === thisYear

function Flags({ r }: { r: TxnRow }) {
  const flags: [string, ReactNode][] = []
  if (r.review) flags.push(['Needs review', <span className="block size-2 rounded-full bg-warn" />])
  if (r.transferStatus === 'suggested' || r.transferStatus === 'confirmed') flags.push([r.transferStatus === 'suggested' ? 'Possible transfer' : 'Transfer', <ArrowLeftRight className="size-3.5" />])
  if (r.splits) flags.push(['Split', <Split className="size-3.5" />])
  if (r.notes) flags.push(['Has notes', <StickyNote className="size-3.5" />])
  if (r.attachments) flags.push(['Has a receipt', <Paperclip className="size-3.5" />])
  if (r.excluded) flags.push(['Excluded from reports', <EyeOff className="size-3.5" />])
  if (r.kind !== 'expense' && r.kind !== 'income') flags.push([KIND_LABEL[r.kind], <span className="text-[10px] font-semibold uppercase">{r.kind === 'cc_payment' ? 'PMT' : r.kind.slice(0, 3)}</span>])
  return (
    <span className="flex items-center justify-end gap-1 text-text-3">
      {flags.slice(0, 3).map(([label, icon]) => (
        <Tip key={label} label={label}>
          <span aria-label={label} className="flex size-4 items-center justify-center">
            {icon}
          </span>
        </Tip>
      ))}
    </span>
  )
}

function BulkBar({ ids, clear }: { ids: number[]; clear: () => void }) {
  const tags = useApp((s) => s.data!.tags)
  const n = ids.length
  const done = (what: string) => `${what} for ${n} transaction${n === 1 ? '' : 's'}`
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-accent/40 bg-accent-soft/50 px-3 py-2 text-[13px]">
      <span className="mr-1 font-medium">{n} selected</span>
      {n === 2 && (
        <Btn size="sm" onClick={() => mutate(() => api.linkTransfer(ids[0], ids[1]), 'Matched as a transfer').then(clear)}>
          Match as a transfer
        </Btn>
      )}
      <div className="w-[190px]">
        <CategorySelect label="Set category" none="Set category…" value={null} onChange={(c) => c !== null && mutate(() => api.setCategory(ids, c, 'this'), done('Category set')).then(clear)} />
      </div>
      <div className="w-[160px]">
        <KindSelect label="Set type" auto="Set type…" value={null} onChange={(k) => k && mutate(() => api.setKind(ids, k), done('Type set')).then(clear)} />
      </div>
      {tags.length > 0 && (
        <div className="w-[140px]">
          <select aria-label="Add tag" className={inputCls} value="" onChange={(e) => e.target.value && mutate(() => api.setTags(ids, [Number(e.target.value)], []), done('Tag added'))}>
            <option value="">Add tag…</option>
            {tags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <Btn size="sm" onClick={() => mutate(() => api.dismissReview(ids, 'all'), done('Marked reviewed')).then(clear)}>
        Mark reviewed
      </Btn>
      <Btn size="sm" onClick={() => mutate(() => api.setExcluded(ids, true), done('Excluded'))}>
        Exclude
      </Btn>
      <Btn size="sm" onClick={() => mutate(() => api.setExcluded(ids, false), done('Included'))}>
        Include
      </Btn>
      <div className="flex-1" />
      <IconBtn label="Clear selection" onClick={clear}>
        <X className="size-4" />
      </IconBtn>
    </div>
  )
}
