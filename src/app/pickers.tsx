// Selects backed by the open profile's data, shared by the transaction grid, rules and budgets.

import { useMemo } from 'react'
import { useApp } from './store'
import { KIND_LABEL } from '../lib/names'
import type { TxnKind } from '../lib/types'
import { cx, inputCls } from '../ui'

export function CategorySelect({
  value,
  onChange,
  label,
  className,
  none = 'Uncategorized',
}: {
  value: number | null
  onChange: (id: number | null) => void
  label: string
  className?: string
  /** Text of the empty choice; null: no empty choice. */
  none?: string | null
}) {
  const cats = useApp((s) => s.data!.categories)
  const groups = useMemo(() => {
    const shown = cats.filter((c) => !c.hidden || c.id === value)
    return shown.filter((c) => c.parentId === null).map((t) => ({ top: t, kids: shown.filter((c) => c.parentId === t.id) }))
  }, [cats, value])
  return (
    <select aria-label={label} className={className ?? inputCls} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}>
      {(none !== null || value === null) && <option value="">{none ?? 'Choose…'}</option>}
      {groups.map(({ top, kids }) => (
        <optgroup key={top.id} label={top.name}>
          <option value={top.id}>{top.name}</option>
          {kids.map((k) => (
            <option key={k.id} value={k.id}>
              {k.name}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  )
}

export function KindSelect({ value, onChange, label, auto, className }: { value: TxnKind | null; onChange: (k: TxnKind | null) => void; label: string; auto?: string; className?: string }) {
  return (
    <select aria-label={label} className={cx(inputCls, className)} value={value ?? ''} onChange={(e) => onChange((e.target.value || null) as TxnKind | null)}>
      {auto !== undefined && <option value="">{auto}</option>}
      {Object.entries(KIND_LABEL).map(([k, l]) => (
        <option key={k} value={k}>
          {l}
        </option>
      ))}
    </select>
  )
}

export function AccountSelect({ value, onChange, label, none, className }: { value: string | null; onChange: (id: string | null) => void; label: string; none?: string; className?: string }) {
  const accounts = useApp((s) => s.data!.accounts)
  return (
    <select aria-label={label} className={cx(inputCls, className)} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      {none !== undefined && <option value="">{none}</option>}
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
          {a.mask ? ` ••${a.mask}` : ''}
          {a.closed ? ' (closed)' : ''}
        </option>
      ))}
    </select>
  )
}
