// Categories (two levels) and merchants: rename, regroup, hide, merge, delete.

import { useMemo, useState } from 'react'
import { EyeOff, Merge, Pencil, Plus, Trash2 } from 'lucide-react'
import { close } from './Dialogs'
import { CategorySelect } from './pickers'
import { mutate, useApp } from './store'
import { api } from '../lib/ipc'
import type { Category, Merchant } from '../lib/types'
import { Btn, Field, IconBtn, Modal, Segmented, cx, inputCls } from '../ui'

export function CategoriesDialog() {
  const cats = useApp((s) => s.data!.categories)
  const [edit, setEdit] = useState<{ kind: 'new'; parent: number | null } | { kind: 'rename' | 'delete'; c: Category } | null>(null)
  const tops = cats.filter((c) => c.parentId === null)
  const row = (c: Category, child: boolean) => (
    <li key={c.id} className={cx('group flex items-center gap-2 rounded-md px-2 py-1 hover:bg-hover', child && 'ml-6')}>
      <span className={cx('min-w-0 flex-1 truncate text-[13px]', !child && 'font-medium', c.hidden && 'text-text-3')}>
        {c.name}
        {c.essential && <span className="ml-2 text-[11px] text-text-3">essential</span>}
        {c.hidden && <span className="ml-2 text-[11px] text-text-3">hidden</span>}
      </span>
      <span className="flex gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
        {!child && (
          <IconBtn label={`Add a subcategory to ${c.name}`} size="sm" onClick={() => setEdit({ kind: 'new', parent: c.id })}>
            <Plus className="size-3.5" />
          </IconBtn>
        )}
        <IconBtn label={`Rename ${c.name}`} size="sm" onClick={() => setEdit({ kind: 'rename', c })}>
          <Pencil className="size-3.5" />
        </IconBtn>
        <IconBtn label={c.hidden ? `Show ${c.name}` : `Hide ${c.name}`} size="sm" onClick={() => mutate(() => api.updateCategory(c.id, { hidden: !c.hidden }))}>
          <EyeOff className="size-3.5" />
        </IconBtn>
        {!c.system && (
          <IconBtn label={`Delete ${c.name}`} size="sm" onClick={() => setEdit({ kind: 'delete', c })}>
            <Trash2 className="size-3.5" />
          </IconBtn>
        )}
      </span>
    </li>
  )
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title="Categories"
      description="Hidden categories stay on past transactions but aren’t offered for new ones. Built-in categories can be renamed or hidden, not deleted."
      width={560}
      footer={<Btn onClick={() => setEdit({ kind: 'new', parent: null })}>New category</Btn>}
    >
      <ul className="max-h-[60vh] overflow-y-auto">
        {tops.map((t) => [row(t, false), ...cats.filter((c) => c.parentId === t.id).map((c) => row(c, true))])}
      </ul>
      {edit?.kind === 'new' && <NewCategory parent={edit.parent} close={() => setEdit(null)} />}
      {edit?.kind === 'rename' && <RenameCategory c={edit.c} close={() => setEdit(null)} />}
      {edit?.kind === 'delete' && <DeleteCategory c={edit.c} close={() => setEdit(null)} />}
    </Modal>
  )
}

function NewCategory({ parent, close }: { parent: number | null; close: () => void }) {
  const cats = useApp((s) => s.data!.categories)
  const p = cats.find((c) => c.id === parent)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<Category['kind']>(p?.kind ?? 'expense')
  const save = () => name.trim() && mutate(() => api.createCategory(name.trim(), parent, kind), 'Category added').then(close)
  return (
    <Modal open onOpenChange={(o) => !o && close()} title={p ? `New subcategory of ${p.name}` : 'New category'} width={400} footer={<Btn variant="primary" disabled={!name.trim()} onClick={save}>Add</Btn>}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <Field label="Name">
          <input className={inputCls} autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {!p && (
          <Segmented
            label="Kind"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'expense', label: 'Spending' },
              { value: 'income', label: 'Income' },
              { value: 'transfer', label: 'Transfer' },
            ]}
          />
        )}
      </form>
    </Modal>
  )
}

function RenameCategory({ c, close }: { c: Category; close: () => void }) {
  const [name, setName] = useState(c.name)
  const [essential, setEssential] = useState(c.essential)
  const save = () => name.trim() && mutate(() => api.updateCategory(c.id, { name: name.trim(), essential })).then(close)
  return (
    <Modal open onOpenChange={(o) => !o && close()} title={`Edit ${c.name}`} width={400} footer={<Btn variant="primary" disabled={!name.trim()} onClick={save}>Save</Btn>}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <Field label="Name">
          <input className={inputCls} autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {c.kind === 'expense' && (
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" className="accent-[var(--accent)]" checked={essential} onChange={(e) => setEssential(e.target.checked)} />
            Essential spending (bills and needs, used by budgets and the forecast)
          </label>
        )}
      </form>
    </Modal>
  )
}

function DeleteCategory({ c, close }: { c: Category; close: () => void }) {
  const [to, setTo] = useState<number | null>(null)
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={`Delete ${c.name}?`}
      description="Its transactions, rules and subcategories move to the category you choose."
      width={420}
      footer={
        <>
          <Btn onClick={close}>Cancel</Btn>
          <Btn variant="danger" disabled={to === null || to === c.id} onClick={() => mutate(() => api.deleteCategory(c.id, to!), 'Category deleted').then(close)}>
            Delete
          </Btn>
        </>
      }
    >
      <Field label="Move everything to">
        <CategorySelect label="Move to" none={null} value={to} onChange={setTo} />
      </Field>
    </Modal>
  )
}

export function MerchantsDialog() {
  const merchants = useApp((s) => s.data!.merchants)
  const [q, setQ] = useState('')
  const [edit, setEdit] = useState<{ kind: 'rename' | 'merge'; m: Merchant } | null>(null)
  const list = useMemo(() => {
    const s = q.trim().toLowerCase()
    return merchants.filter((m) => !s || m.name.toLowerCase().includes(s)).sort((a, b) => b.count - a.count)
  }, [merchants, q])
  return (
    <Modal open onOpenChange={(o) => !o && close()} title="Merchants" description="Rename or merge the names cleaned up from your bank’s descriptions. The bank’s original text is always kept." width={680}>
      <input className={cx(inputCls, 'mb-3')} placeholder="Search merchants" aria-label="Search merchants" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="max-h-[55vh] overflow-y-auto rounded-lg border border-border">
        {list.slice(0, 300).map((m) => (
          <div key={m.id} className="grid grid-cols-[1fr_200px_56px_64px] items-center gap-2 border-b border-border px-3 py-1 text-[13px] last:border-0">
            <span className="truncate">{m.name}</span>
            <CategorySelect label={`Category for ${m.name}`} none="Decide each time" value={m.categoryId} onChange={(c) => mutate(() => api.setMerchantCategory(m.id, c))} />
            <span className="text-right text-[12px] text-text-3 tabular">{m.count}</span>
            <span className="flex justify-end gap-0.5">
              <IconBtn label={`Rename ${m.name}`} size="sm" onClick={() => setEdit({ kind: 'rename', m })}>
                <Pencil className="size-3.5" />
              </IconBtn>
              <IconBtn label={`Merge ${m.name} into another merchant`} size="sm" onClick={() => setEdit({ kind: 'merge', m })}>
                <Merge className="size-3.5" />
              </IconBtn>
            </span>
          </div>
        ))}
        {list.length > 300 && <p className="px-3 py-2 text-[12px] text-text-3">Showing 300 of {list.length}. Search to narrow the list.</p>}
      </div>
      <p className="mt-2 text-[11.5px] text-text-3">The category here is the default for new transactions from that merchant.</p>
      {edit?.kind === 'rename' && <RenameMerchant m={edit.m} close={() => setEdit(null)} />}
      {edit?.kind === 'merge' && <MergeMerchant m={edit.m} close={() => setEdit(null)} />}
    </Modal>
  )
}

function RenameMerchant({ m, close }: { m: Merchant; close: () => void }) {
  const [name, setName] = useState(m.name)
  const save = () => name.trim() && mutate(() => api.renameMerchant(m.id, name.trim()), 'Merchant renamed').then(close)
  return (
    <Modal open onOpenChange={(o) => !o && close()} title={`Rename ${m.name}`} description="If another merchant already has this name, the two are merged." width={400} footer={<Btn variant="primary" disabled={!name.trim()} onClick={save}>Rename</Btn>}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <input className={inputCls} autoFocus aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
      </form>
    </Modal>
  )
}

function MergeMerchant({ m, close }: { m: Merchant; close: () => void }) {
  const merchants = useApp((s) => s.data!.merchants)
  const [into, setInto] = useState<number | null>(null)
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={`Merge ${m.name}`}
      description={`Its ${m.count} transactions move to the merchant you choose, and future ones are recognized as that merchant.`}
      width={420}
      footer={
        <Btn variant="primary" disabled={into === null} onClick={() => mutate(() => api.mergeMerchants(m.id, into!), 'Merchants merged').then(close)}>
          Merge
        </Btn>
      }
    >
      <select className={inputCls} aria-label="Merge into" value={into ?? ''} onChange={(e) => setInto(e.target.value ? Number(e.target.value) : null)}>
        <option value="">Choose a merchant…</option>
        {merchants
          .filter((x) => x.id !== m.id)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
      </select>
    </Modal>
  )
}
