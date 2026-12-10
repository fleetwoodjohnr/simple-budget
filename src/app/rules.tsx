// Categorization rules: an AND/OR tree of conditions and what to do on a match. Rules higher in the
// list win. Your own category choices on a transaction always beat rules.

import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import { close } from './Dialogs'
import { AccountSelect, CategorySelect, KindSelect } from './pickers'
import { mutate, toast, useApp } from './store'
import { api, errorMessage } from '../lib/ipc'
import { dateLabel, today } from '../lib/finance'
import { parseMoney, toDecimal } from '../lib/money'
import type { Rule } from '../lib/types'
import { Btn, Field, IconBtn, Modal, Segmented, Switch, cx, inputCls } from '../ui'
import { Amount } from '../ui/page'

type FieldName = 'merchant' | 'description' | 'institution' | 'keywords' | 'amount' | 'direction' | 'account' | 'kind' | 'category' | 'date' | 'recurring'
type Op = 'is' | 'is_not' | 'contains' | 'not_contains' | 'starts_with' | 'ends_with' | 'matches' | 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'between' | 'before' | 'after' | 'day_of_month'
export interface Cond {
  field: FieldName
  op: Op
  value: unknown
}
export type Node = { all: Node[] } | { any: Node[] } | Cond
export interface Actions {
  category?: number
  merchant?: string
  kind?: string
  tags?: number[]
  exclude?: boolean
}

const TEXT: Op[] = ['contains', 'not_contains', 'is', 'is_not', 'starts_with', 'ends_with', 'matches']
const FIELDS: Record<FieldName, { label: string; ops: Op[]; value: () => unknown }> = {
  merchant: { label: 'Merchant', ops: TEXT, value: () => '' },
  description: { label: 'Bank description', ops: TEXT, value: () => '' },
  institution: { label: 'Bank', ops: TEXT, value: () => '' },
  keywords: { label: 'Description or merchant', ops: ['contains', 'not_contains'], value: () => '' },
  amount: { label: 'Amount', ops: ['eq', 'gt', 'gte', 'lt', 'lte', 'between'], value: () => 0 },
  direction: { label: 'Money', ops: ['is'], value: () => 'out' },
  account: { label: 'Account', ops: ['is', 'is_not'], value: () => '' },
  kind: { label: 'Type', ops: ['is', 'is_not'], value: () => 'expense' },
  category: { label: 'Category', ops: ['is', 'is_not'], value: () => null },
  date: { label: 'Date', ops: ['after', 'before', 'between', 'day_of_month'], value: () => today() },
  recurring: { label: 'Repeats', ops: ['is'], value: () => 'monthly' },
}
const OP_LABEL: Record<Op, string> = {
  is: 'is',
  is_not: 'is not',
  contains: 'contains',
  not_contains: 'doesn’t contain',
  starts_with: 'starts with',
  ends_with: 'ends with',
  matches: 'matches the pattern',
  eq: 'is exactly',
  gt: 'is more than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  between: 'is between',
  before: 'is before',
  after: 'is after',
  day_of_month: 'is on day of month',
}

const isGroup = (n: Node): n is { all: Node[] } | { any: Node[] } => 'all' in n || 'any' in n
const kids = (n: { all: Node[] } | { any: Node[] }) => ('all' in n ? n.all : n.any)
const withKids = (n: { all: Node[] } | { any: Node[] }, k: Node[]): Node => ('all' in n ? { all: k } : { any: k })
const blank = (field: FieldName = 'merchant'): Cond => ({ field, op: FIELDS[field].ops[0], value: FIELDS[field].value() })
const conds = (n: Node): Cond[] => (isGroup(n) ? kids(n).flatMap(conds) : [n])

interface Draft {
  id: number
  name: string
  priority: number
  enabled: boolean
  conditions: Node
  actions: Actions
}

export function RulesDialog() {
  const [rules, setRules] = useState<Rule[] | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const refresh = () =>
    api
      .getRules()
      .then(setRules)
      .catch((e) => toast(errorMessage(e), 'error'))
  useEffect(() => void refresh(), [])

  const top = Math.max(0, ...(rules ?? []).map((r) => r.priority))
  const move = async (i: number, d: -1 | 1) => {
    if (!rules) return
    const order = [...rules]
    ;[order[i], order[i + d]] = [order[i + d], order[i]]
    // Highest priority first: renumber the whole list so ties can't hide the new order.
    const n = order.length
    await mutate(() => Promise.all(order.map((r, j) => (r.priority === n - j ? null : api.saveRule({ ...r, priority: n - j })))))
    void refresh()
  }

  return (
    <Modal open onOpenChange={(o) => !o && close()} title="Rules" description="Rules set the category, merchant or type of matching transactions as they arrive. Rules higher in the list win, and your own choices on a transaction always beat rules." width={980}>
      <div className="grid min-h-[480px] grid-cols-[280px_1fr] gap-4">
        <div className="flex flex-col gap-1.5">
          <Btn variant="primary" onClick={() => setDraft({ id: 0, name: '', priority: top + 1, enabled: true, conditions: { all: [blank()] }, actions: {} })}>
            <Plus className="size-4" /> New rule
          </Btn>
          {rules?.length === 0 && <p className="px-1 py-3 text-[12.5px] text-text-2">No rules yet. Tip: changing a category with “past and future” creates the same effect for one merchant.</p>}
          <ul className="flex flex-col gap-1">
            {rules?.map((r, i) => (
              <li key={r.id} className={cx('flex items-center gap-1 rounded-lg border px-2 py-1.5', draft?.id === r.id ? 'border-accent bg-accent-soft' : 'border-border')}>
                <button type="button" className={cx('min-w-0 flex-1 truncate text-left text-[13px]', !r.enabled && 'text-text-3 line-through')} onClick={() => setDraft({ ...r, conditions: r.conditions as Node, actions: r.actions as Actions })}>
                  {r.name}
                </button>
                <IconBtn label="Move up" size="sm" disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp className="size-3.5" />
                </IconBtn>
                <IconBtn label="Move down" size="sm" disabled={i === rules.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDown className="size-3.5" />
                </IconBtn>
              </li>
            ))}
          </ul>
          <div className="flex-1" />
          <Btn onClick={() => mutate(() => api.applyRules(), 'Rules applied to past transactions')}>Apply rules to past transactions</Btn>
          <p className="px-1 text-[11.5px] text-text-3">Categories you chose yourself are never changed.</p>
        </div>
        {draft ? (
          <Editor
            key={draft.id}
            draft={draft}
            set={setDraft}
            done={() => {
              void refresh()
              setDraft(null)
            }}
          />
        ) : (
          <div className="flex items-center justify-center rounded-xl border border-dashed border-border text-[13px] text-text-3">Choose a rule, or create one.</div>
        )}
      </div>
    </Modal>
  )
}

function Editor({ draft, set, done }: { draft: Draft; set: (d: Draft) => void; done: () => void }) {
  const tags = useApp((s) => s.data!.tags)
  const [preview, setPreview] = useState<({ n: number; rows: [number, string, string, number][] } | { error: string }) & { key: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const a = draft.actions
  const setA = (p: Partial<Actions>) => set({ ...draft, actions: Object.fromEntries(Object.entries({ ...a, ...p }).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length))) as Actions })
  const key = JSON.stringify(draft.conditions)

  useEffect(() => {
    const t = setTimeout(() => {
      api
        .previewRule(draft.conditions)
        .then(([n, rows]) => setPreview({ n, rows, key }))
        .catch((e) => setPreview({ error: errorMessage(e), key }))
    }, 350)
    return () => clearTimeout(t)
  }, [key])

  const all = conds(draft.conditions)
  const blankValue = (v: unknown) => v === null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && v.some(blankValue))
  const problem = !draft.name.trim() ? 'Name the rule.' : all.length === 0 ? 'Add a condition.' : all.some((c) => blankValue(c.value)) ? 'Fill in every condition.' : Object.keys(a).length === 0 ? 'Choose what the rule does.' : null

  const save = async (apply: boolean) => {
    setBusy(true)
    const id = await mutate(async () => {
      const id = await api.saveRule({ ...draft, name: draft.name.trim() })
      if (apply) await api.applyRules()
      return id
    }, apply ? 'Rule saved and applied' : 'Rule saved')
    setBusy(false)
    if (id) done()
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex items-end gap-3">
        <div className="flex-1">
          <Field label="Rule name">
            <input className={inputCls} value={draft.name} autoFocus={!draft.id} onChange={(e) => set({ ...draft, name: e.target.value })} placeholder="e.g. Gym membership" />
          </Field>
        </div>
        <label className="flex h-8 items-center gap-2 text-[13px]">
          On <Switch checked={draft.enabled} onChange={(v) => set({ ...draft, enabled: v })} label="Rule on" />
        </label>
      </div>

      <div>
        <p className="mb-2 text-[12px] font-medium text-text-2">When a transaction matches</p>
        <Group node={isGroup(draft.conditions) ? draft.conditions : { all: [draft.conditions] }} onChange={(n) => set({ ...draft, conditions: n })} depth={0} />
      </div>

      <div>
        <p className="mb-2 text-[12px] font-medium text-text-2">Then</p>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Set the category">
            <CategorySelect label="Set the category" none="Don’t change" value={a.category ?? null} onChange={(c) => setA({ category: c ?? undefined })} />
          </Field>
          <Field label="Set the type">
            <KindSelect label="Set the type" auto="Don’t change" value={(a.kind as never) ?? null} onChange={(k) => setA({ kind: k ?? undefined })} />
          </Field>
          <Field label="Rename the merchant to">
            <input className={inputCls} placeholder="Don’t change" value={a.merchant ?? ''} onChange={(e) => setA({ merchant: e.target.value })} />
          </Field>
          <Field label="Add a tag">
            <select className={inputCls} value={a.tags?.[0] ?? ''} onChange={(e) => setA({ tags: e.target.value ? [Number(e.target.value)] : [] })}>
              <option value="">None</option>
              {tags.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <label className="mt-2 flex items-center gap-2 text-[13px]">
          <input type="checkbox" className="accent-[var(--accent)]" checked={!!a.exclude} onChange={(e) => setA({ exclude: e.target.checked || undefined })} />
          Leave matching transactions out of reports and budgets
        </label>
      </div>

      <div className={cx('rounded-xl border border-border bg-panel-2 p-3', preview?.key !== key && 'opacity-60')} aria-busy={preview?.key !== key}>
        {!preview ? (
          <p className="text-[12.5px] text-text-3">Checking…</p>
        ) : 'error' in preview ? (
          <p className="text-[12.5px] text-danger">{preview.error}</p>
        ) : (
          <>
            <p className="mb-1.5 text-[12.5px] font-medium">
              Matches {preview.n.toLocaleString()} transaction{preview.n === 1 ? '' : 's'}
              {preview.n > preview.rows.length && `, the latest ${preview.rows.length} shown`}
            </p>
            <ul className="max-h-[150px] overflow-y-auto text-[12.5px]">
              {preview.rows.map(([id, date, name, amount]) => (
                <li key={id} className="flex gap-3 py-0.5">
                  <span className="w-[90px] shrink-0 text-text-3">{dateLabel(date, true)}</span>
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  <Amount cents={amount} />
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div className="flex items-center gap-2">
        {problem && <p className="text-[12.5px] text-text-3">{problem}</p>}
        <div className="flex-1" />
        {draft.id > 0 && (
          <Btn variant="ghost" onClick={() => mutate(() => api.deleteRule(draft.id), 'Rule deleted').then(done)}>
            Delete
          </Btn>
        )}
        <Btn disabled={busy || !!problem} onClick={() => save(false)}>
          Save
        </Btn>
        <Btn variant="primary" disabled={busy || !!problem} onClick={() => save(true)}>
          Save and apply to past transactions
        </Btn>
      </div>
    </div>
  )
}

function Group({ node, onChange, depth, remove }: { node: { all: Node[] } | { any: Node[] }; onChange: (n: Node) => void; depth: number; remove?: () => void }) {
  const list = kids(node)
  const mode = 'all' in node ? 'all' : 'any'
  const setKid = (i: number, n: Node) => onChange(withKids(node, list.map((x, j) => (j === i ? n : x))))
  const drop = (i: number) => onChange(withKids(node, list.filter((_, j) => j !== i)))
  return (
    <div className={cx('flex flex-col gap-2', depth > 0 && 'rounded-lg border border-border p-2.5')}>
      <div className="flex items-center gap-2 text-[12.5px] text-text-2">
        <Segmented
          label="Match"
          value={mode}
          onChange={(m) => onChange(m === 'all' ? { all: list } : { any: list })}
          options={[
            { value: 'all', label: 'All of these' },
            { value: 'any', label: 'Any of these' },
          ]}
        />
        <div className="flex-1" />
        {remove && (
          <IconBtn label="Remove group" size="sm" onClick={remove}>
            <Trash2 className="size-3.5" />
          </IconBtn>
        )}
      </div>
      {list.map((n, i) => (isGroup(n) ? <Group key={i} node={n} depth={depth + 1} onChange={(x) => setKid(i, x)} remove={() => drop(i)} /> : <CondRow key={i} c={n} onChange={(x) => setKid(i, x)} remove={() => drop(i)} />))}
      <div className="flex gap-2">
        <Btn size="sm" onClick={() => onChange(withKids(node, [...list, blank()]))}>
          <Plus className="size-3.5" /> Condition
        </Btn>
        {depth < 2 && (
          <Btn size="sm" variant="ghost" onClick={() => onChange(withKids(node, [...list, { any: [blank()] }]))}>
            <Plus className="size-3.5" /> Group
          </Btn>
        )}
      </div>
    </div>
  )
}

function CondRow({ c, onChange, remove }: { c: Cond; onChange: (c: Cond) => void; remove: () => void }) {
  const f = FIELDS[c.field]
  return (
    <div className="grid grid-cols-[170px_170px_1fr_28px] items-center gap-2">
      <select aria-label="Field" className={inputCls} value={c.field} onChange={(e) => onChange(blank(e.target.value as FieldName))}>
        {Object.entries(FIELDS).map(([k, v]) => (
          <option key={k} value={k}>
            {v.label}
          </option>
        ))}
      </select>
      <select
        aria-label="Comparison"
        className={inputCls}
        value={c.op}
        onChange={(e) => {
          const op = e.target.value as Op
          const pair = op === 'between'
          onChange({ ...c, op, value: pair && !Array.isArray(c.value) ? [c.value, c.value] : !pair && Array.isArray(c.value) ? c.value[0] : op === 'day_of_month' ? 1 : c.value })
        }}
      >
        {f.ops.map((o) => (
          <option key={o} value={o}>
            {c.field === 'keywords' ? (o === 'contains' ? 'contains any of' : 'contains none of') : OP_LABEL[o]}
          </option>
        ))}
      </select>
      <Value c={c} set={(value) => onChange({ ...c, value })} />
      <IconBtn label="Remove condition" size="sm" onClick={remove}>
        <Trash2 className="size-3.5" />
      </IconBtn>
    </div>
  )
}

function MoneyInput({ cents, set, label }: { cents: number; set: (c: number) => void; label: string }) {
  const [text, setText] = useState(cents ? toDecimal(cents) : '')
  return (
    <input
      aria-label={label}
      inputMode="decimal"
      className={cx(inputCls, 'text-right tabular')}
      placeholder="0.00"
      value={text}
      onChange={(e) => {
        setText(e.target.value)
        const v = parseMoney(e.target.value)
        if (v !== null) set(Math.abs(v))
      }}
    />
  )
}

function Value({ c, set }: { c: Cond; set: (v: unknown) => void }) {
  const v = c.value
  switch (c.field) {
    case 'amount':
      return c.op === 'between' ? (
        <div className="grid grid-cols-2 gap-2">
          <MoneyInput label="From" cents={(v as number[])[0]} set={(x) => set([x, (v as number[])[1]])} />
          <MoneyInput label="To" cents={(v as number[])[1]} set={(x) => set([(v as number[])[0], x])} />
        </div>
      ) : (
        <MoneyInput label="Amount" cents={v as number} set={set} />
      )
    case 'direction':
      return (
        <select aria-label="Money" className={inputCls} value={v as string} onChange={(e) => set(e.target.value)}>
          <option value="out">goes out</option>
          <option value="in">comes in</option>
        </select>
      )
    case 'account':
      return <AccountSelect label="Account" none="Choose…" value={(v as string) || null} onChange={(a) => set(a ?? '')} />
    case 'kind':
      return <KindSelect label="Type" value={v as never} onChange={(k) => set(k)} />
    case 'category':
      return <CategorySelect label="Category" none={null} value={v as number | null} onChange={set} />
    case 'recurring':
      return (
        <select aria-label="Repeats" className={inputCls} value={v as string} onChange={(e) => set(e.target.value)}>
          {['weekly', 'biweekly', 'monthly', 'quarterly', 'annual'].map((x) => (
            <option key={x} value={x}>
              {x}
            </option>
          ))}
        </select>
      )
    case 'date':
      if (c.op === 'day_of_month') return <input aria-label="Day" type="number" min={1} max={31} className={inputCls} value={v as number} onChange={(e) => set(Number(e.target.value))} />
      return c.op === 'between' ? (
        <div className="grid grid-cols-2 gap-2">
          <input aria-label="From" type="date" className={inputCls} value={(v as string[])[0]} onChange={(e) => set([e.target.value, (v as string[])[1]])} />
          <input aria-label="To" type="date" className={inputCls} value={(v as string[])[1]} onChange={(e) => set([(v as string[])[0], e.target.value])} />
        </div>
      ) : (
        <input aria-label="Date" type="date" className={inputCls} value={v as string} onChange={(e) => set(e.target.value)} />
      )
    default:
      return <input aria-label="Value" className={cx(inputCls, c.op === 'matches' && 'font-mono')} placeholder={c.op === 'matches' ? 'e.g. ^(sq|tst)\\*' : c.field === 'keywords' ? 'gym, fitness, yoga' : ''} value={v as string} onChange={(e) => set(e.target.value)} />
  }
}
