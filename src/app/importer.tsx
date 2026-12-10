// Import wizard: pick a file (native dialog, read by the backend), map its columns or match its
// statements to accounts, preview with duplicate checks, import.

import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react'
import { pref, reload, setPref, toast, useApp } from './store'
import { close } from './Dialogs'
import { api, errorMessage } from '../lib/ipc'
import { formatMoney } from '../lib/money'
import { dateLabel } from '../lib/finance'
import type { AccountType, ImportFile, ImportMapping, ImportPreview, ImportTarget, Imported } from '../lib/types'
import { Btn, Field, Modal, Segmented, cx, inputCls } from '../ui'

/** Same list as the backend's DATE_FORMATS (chrono patterns). */
const DATE_FORMATS = ['%Y-%m-%d', '%m/%d/%Y', '%d/%m/%Y', '%m/%d/%y', '%d/%m/%y', '%Y/%m/%d', '%d.%m.%Y', '%m-%d-%Y', '%d-%m-%Y', '%Y%m%d', '%d %b %Y', '%b %d, %Y', '%d-%b-%Y']
const example = (f: string) => f.replace('%Y', '2024').replace('%y', '24').replace('%m', '01').replace('%d', '31').replace('%b', 'Jan')

type Templates = Record<string, { mapping: ImportMapping; accountId: string | null }>
type Choice = { mode: 'existing'; accountId: string } | { mode: 'new'; name: string; kind: AccountType } | { mode: 'skip' }

const signature = (file: ImportFile, m: ImportMapping) => {
  const t = file.tables[m.table]
  return m.headerRow === null ? '' : `${t.name}|${t.sample[m.headerRow]?.join('|') ?? ''}`
}
const target = (c: Choice): ImportTarget =>
  c.mode === 'existing'
    ? { accountId: c.accountId, newAccount: null }
    : c.mode === 'new'
      ? { accountId: null, newAccount: { name: c.name.trim(), kind: c.kind, subtype: null, institution: null, balance: 0, liquid: c.kind === 'depository' } }
      : { accountId: null, newAccount: null }

export function ImportDialog() {
  const all = useApp((s) => s.data!.accounts)
  const accounts = useMemo(() => all.filter((a) => !a.closed), [all])
  const [file, setFile] = useState<ImportFile | null>(null)
  const [mapping, setMapping] = useState<ImportMapping | null>(null)
  const [choices, setChoices] = useState<Choice[]>([])
  const [step, setStep] = useState<'pick' | 'map' | 'preview' | 'done'>('pick')
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [includeLikely, setIncludeLikely] = useState(false)
  const [result, setResult] = useState<Imported | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [fromTemplate, setFromTemplate] = useState(false)
  const firstAccount: Choice = accounts[0] ? { mode: 'existing', accountId: accounts[0].id } : { mode: 'new', name: '', kind: 'depository' }

  // Open the native file dialog straight away.
  useEffect(() => {
    api
      .importOpen()
      .then((f) => {
        if (!f) return close()
        setFile(f)
        if (f.statements.length) {
          setChoices(f.statements.map((s) => ({ mode: 'new', name: `${s.acctType === 'CREDITCARD' ? 'Card' : s.acctType === 'SAVINGS' ? 'Savings' : 'Checking'} ••${s.account}`, kind: s.acctType === 'CREDITCARD' || s.acctType === 'CREDITLINE' ? 'credit' : 'depository' })))
        } else {
          const s = f.tables.find((t) => t.suggestion)?.suggestion
          const m: ImportMapping = s?.mapping ?? { table: 0, headerRow: 0, date: 0, dateFormat: DATE_FORMATS[0], amount: 1, debit: null, credit: null, invert: false, decimalComma: false, description: 2, merchant: null }
          const saved = pref<Templates>('importTemplates', {})[signature(f, m)]
          setMapping(saved?.mapping ?? m)
          setFromTemplate(!!saved)
          setChoices([saved?.accountId && accounts.some((a) => a.id === saved.accountId) ? { mode: 'existing', accountId: saved.accountId } : firstAccount])
        }
        setStep('map')
      })
      .catch((e) => {
        toast(errorMessage(e), 'error')
        close()
      })
    return () => void api.importCancel().catch(() => {})
  }, [])

  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      setPreview(await api.importPreview(mapping, choices.map(target)))
      setStep('preview')
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }

  const commit = async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await api.importCommit(mapping, choices.map(target), includeLikely)
      if (file && mapping) {
        const key = signature(file, mapping)
        if (key) setPref('importTemplates', { ...pref<Templates>('importTemplates', {}), [key]: { mapping, accountId: r.accounts[0] ?? null } })
      }
      setResult(r)
      setStep('done')
      await reload()
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }

  const flip = () => {
    if (!mapping) return
    setMapping({ ...mapping, invert: !mapping.invert })
    setStep('map')
  }

  if (step === 'pick')
    return (
      <Modal open onOpenChange={(o) => !o && close()} title="Import transactions" width={420}>
        <div className="flex items-center gap-3 text-[13px] text-text-2">
          <Loader2 className="size-4 animate-spin" /> Choose a CSV, Excel (.xlsx), OFX/QFX or JSON file…
        </div>
      </Modal>
    )

  if (step === 'done' && result)
    return (
      <Modal open onOpenChange={(o) => !o && close()} title="Import finished" width={460} footer={<Btn variant="primary" onClick={close}>Done</Btn>}>
        <div className="flex items-start gap-3 text-[13px] leading-relaxed text-text-2">
          <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-success" />
          <p>
            Added {result.report.added} transaction{result.report.added === 1 ? '' : 's'}.
            {result.report.duplicates > 0 && ` ${result.report.duplicates} were already here.`}
            {result.likelySkipped > 0 && ` ${result.likelySkipped} possible duplicate${result.likelySkipped === 1 ? ' was' : 's were'} left out.`}
            {result.invalid > 0 && ` ${result.invalid} row${result.invalid === 1 ? '' : 's'} couldn’t be read.`} They’re categorized like bank transactions; check the review queue for anything uncertain.
          </p>
        </div>
      </Modal>
    )

  const footer =
    step === 'map' ? (
      <>
        <Btn onClick={close}>Cancel</Btn>
        <Btn variant="primary" disabled={busy || !ready(choices)} onClick={run}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          Preview
        </Btn>
      </>
    ) : (
      <>
        <Btn onClick={() => setStep('map')}>Back</Btn>
        <Btn variant="primary" disabled={busy || !preview || preview.new + (includeLikely ? preview.likely : 0) === 0} onClick={commit}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          Import {preview ? preview.new + (includeLikely ? preview.likely : 0) : ''} transactions
        </Btn>
      </>
    )

  return (
    <Modal open onOpenChange={(o) => !o && !busy && close()} title={`Import ${file?.name ?? ''}`} width={step === 'preview' ? 820 : 760} footer={footer}>
      {step === 'map' && file && (file.statements.length ? <Statements file={file} choices={choices} setChoices={setChoices} /> : mapping && <Columns file={file} m={mapping} set={setMapping} choice={choices[0]} setChoice={(c) => setChoices([c])} fromTemplate={fromTemplate} />)}
      {step === 'preview' && preview && <PreviewView p={preview} includeLikely={includeLikely} setIncludeLikely={setIncludeLikely} flip={mapping ? flip : undefined} />}
      {!!error && (
        <p role="alert" className="mt-3 text-[12.5px] text-danger">
          {errorMessage(error)}
        </p>
      )}
    </Modal>
  )
}

const ready = (choices: Choice[]) => choices.some((c) => c.mode !== 'skip') && choices.every((c) => c.mode !== 'new' || c.name.trim())

function AccountPicker({ choice, set, allowSkip }: { choice: Choice; set: (c: Choice) => void; allowSkip?: boolean }) {
  const all = useApp((s) => s.data!.accounts)
  const accounts = useMemo(() => all.filter((a) => !a.closed), [all])
  const value = choice.mode === 'existing' ? choice.accountId : choice.mode
  return (
    <div className="flex flex-col gap-2">
      <select
        className={inputCls}
        value={value}
        onChange={(e) => {
          const v = e.target.value
          set(v === 'new' ? { mode: 'new', name: choice.mode === 'new' ? choice.name : '', kind: choice.mode === 'new' ? choice.kind : 'depository' } : v === 'skip' ? { mode: 'skip' } : { mode: 'existing', accountId: v })
        }}
      >
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
            {a.mask ? ` ••${a.mask}` : ''}
            {a.source === 'plaid' ? ' (bank connection)' : ''}
          </option>
        ))}
        <option value="new">New account…</option>
        {allowSkip && <option value="skip">Don’t import</option>}
      </select>
      {choice.mode === 'new' && (
        <div className="grid grid-cols-[1fr_150px] gap-2">
          <input className={inputCls} placeholder="Account name" aria-label="New account name" value={choice.name} onChange={(e) => set({ ...choice, name: e.target.value })} />
          <select className={inputCls} aria-label="New account type" value={choice.kind} onChange={(e) => set({ ...choice, kind: e.target.value as AccountType })}>
            <option value="depository">Bank account</option>
            <option value="credit">Credit card</option>
            <option value="loan">Loan</option>
            <option value="investment">Investment</option>
            <option value="other">Other</option>
          </select>
        </div>
      )}
    </div>
  )
}

function Statements({ file, choices, setChoices }: { file: ImportFile; choices: Choice[]; setChoices: (c: Choice[]) => void }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13px] text-text-2">Choose where each account in this file goes. Transactions are matched by the bank’s own IDs, so importing the same file again adds nothing.</p>
      {file.statements.map((s, i) => (
        <Field
          key={i}
          label={`${s.acctType === 'CREDITCARD' ? 'Card' : (s.acctType || 'Account').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())} ••${s.account} · ${s.count} transactions${s.from ? ` · ${dateLabel(s.from, true)} – ${dateLabel(s.to!, true)}` : ''}`}
          hint={s.balance !== null ? `Closing balance ${formatMoney(s.balance, { currency: s.currency })}: it updates accounts you keep by hand, never one a bank connection keeps.` : undefined}
        >
          <AccountPicker choice={choices[i]} set={(c) => setChoices(choices.map((x, j) => (j === i ? c : x)))} allowSkip={file.statements.length > 1} />
        </Field>
      ))}
    </div>
  )
}

function Columns({ file, m, set, choice, setChoice, fromTemplate }: { file: ImportFile; m: ImportMapping; set: (m: ImportMapping) => void; choice: Choice; setChoice: (c: Choice) => void; fromTemplate: boolean }) {
  const t = file.tables[m.table]
  const s = t.suggestion
  const width = Math.max(...t.sample.map((r) => r.length))
  const names = Array.from({ length: width }, (_, i) => (m.headerRow !== null && t.sample[m.headerRow]?.[i]) || `Column ${i + 1}`)
  const data = t.sample.slice(m.headerRow === null ? 0 : m.headerRow + 1, (m.headerRow === null ? 0 : m.headerRow + 1) + 6)
  const split = m.amount === null
  const ambiguous = (s?.dateFormats.length ?? 0) > 1
  const used = useMemo(() => new Set([m.date, m.description, m.amount, m.debit, m.credit, m.merchant].filter((x): x is number => x !== null)), [m])

  const col = (label: string, value: number | null, onChange: (v: number | null) => void, optional = false) => (
    <Field label={label}>
      <select className={inputCls} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}>
        {optional && <option value="">None</option>}
        {names.map((n, i) => (
          <option key={i} value={i}>
            {n}
          </option>
        ))}
      </select>
    </Field>
  )

  return (
    <div className="flex flex-col gap-4">
      {fromTemplate && <p className="rounded-lg bg-accent-soft px-3 py-2 text-[12.5px] text-accent-ink">Using the settings from the last time you imported a file like this one.</p>}
      <div className="grid grid-cols-2 gap-3">
        {file.tables.length > 1 && (
          <Field label="Sheet">
            <select className={inputCls} value={m.table} onChange={(e) => set(file.tables[Number(e.target.value)].suggestion?.mapping ?? { ...m, table: Number(e.target.value) })}>
              {file.tables.map((t, i) => (
                <option key={i} value={i}>
                  {t.name} ({t.rows} rows)
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Column names are in">
          <select className={inputCls} value={m.headerRow ?? ''} onChange={(e) => set({ ...m, headerRow: e.target.value === '' ? null : Number(e.target.value) })}>
            <option value="">No header row</option>
            {t.sample.slice(0, 15).map((r, i) => (
              <option key={i} value={i}>
                Row {i + 1}: {r.filter(Boolean).slice(0, 4).join(', ').slice(0, 60)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Import into">
          <AccountPicker choice={choice} set={setChoice} />
        </Field>
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-[12px]">
          <thead>
            <tr className="bg-panel-2 text-left text-text-2">
              {names.map((n, i) => (
                <th key={i} className={cx('whitespace-nowrap px-2 py-1.5 font-medium', used.has(i) && 'text-accent-ink')}>
                  {n}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((r, j) => (
              <tr key={j} className="border-t border-border">
                {names.map((_, i) => (
                  <td key={i} className={cx('max-w-[220px] truncate px-2 py-1', !used.has(i) && 'text-text-3')}>
                    {r[i] ?? ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid grid-cols-3 gap-3">
        {col('Date', m.date, (v) => set({ ...m, date: v ?? 0 }))}
        <Field label="Date format" hint={ambiguous ? 'Several formats fit these dates. Check day and month.' : undefined}>
          <select className={cx(inputCls, ambiguous && 'border-warn')} value={m.dateFormat} onChange={(e) => set({ ...m, dateFormat: e.target.value })}>
            {DATE_FORMATS.map((f) => (
              <option key={f} value={f}>
                {example(f)}
                {s?.dateFormats.includes(f) ? ' ✓' : ''}
              </option>
            ))}
          </select>
        </Field>
        {col('Description', m.description, (v) => set({ ...m, description: v ?? 0 }))}
      </div>

      <div>
        <Segmented
          label="Amount columns"
          value={split ? 'split' : 'one'}
          onChange={(v) => set(v === 'one' ? { ...m, amount: m.debit ?? 0, debit: null, credit: null } : { ...m, amount: null, debit: m.amount ?? 0, credit: m.amount ?? 0 })}
          options={[
            { value: 'one', label: 'One amount column' },
            { value: 'split', label: 'Money out / money in columns' },
          ]}
        />
        <div className="mt-3 grid grid-cols-3 gap-3">
          {split ? (
            <>
              {col('Money out (debit)', m.debit, (v) => set({ ...m, debit: v }))}
              {col('Money in (credit)', m.credit, (v) => set({ ...m, credit: v }))}
            </>
          ) : (
            col('Amount', m.amount, (v) => set({ ...m, amount: v ?? 0 }))
          )}
          {col('Merchant (optional)', m.merchant, (v) => set({ ...m, merchant: v }), true)}
        </div>
        <div className="mt-3 flex flex-col gap-1.5 text-[13px]">
          {!split && (
            <label className="flex items-center gap-2">
              <input type="checkbox" className="accent-[var(--accent)]" checked={m.invert} onChange={(e) => set({ ...m, invert: e.target.checked })} />
              Money out is written as a positive number
            </label>
          )}
          {!split && s?.mostlyPositive && !m.invert && <p className="text-[12px] text-warn">Most amounts in this file are positive. Card exports often list purchases as positive: if so, tick the box above.</p>}
          <label className="flex items-center gap-2">
            <input type="checkbox" className="accent-[var(--accent)]" checked={m.decimalComma} onChange={(e) => set({ ...m, decimalComma: e.target.checked })} />
            Amounts use a decimal comma (1.234,56)
          </label>
        </div>
      </div>
    </div>
  )
}

const STATUS: Record<string, { label: string; cls: string }> = {
  new: { label: 'New', cls: 'bg-accent-soft text-accent-ink' },
  duplicate: { label: 'Already here', cls: 'bg-hover text-text-3' },
  likely: { label: 'Possible duplicate', cls: 'bg-[color-mix(in_oklab,var(--warn)_15%,transparent)] text-warn' },
  invalid: { label: 'Can’t read', cls: 'bg-[color-mix(in_oklab,var(--danger)_12%,transparent)] text-danger' },
}

function PreviewView({ p, includeLikely, setIncludeLikely, flip }: { p: ImportPreview; includeLikely: boolean; setIncludeLikely: (v: boolean) => void; flip?: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-[13px]">
        <span>
          <b>{p.new}</b> new{p.from && p.to && ` (${dateLabel(p.from, true)} – ${dateLabel(p.to, true)})`}
        </span>
        <span className="text-success">{formatMoney(p.moneyIn)} in</span>
        <span>{formatMoney(p.moneyOut)} out</span>
        {p.duplicates > 0 && <span className="text-text-3">{p.duplicates} already here</span>}
        {p.invalid > 0 && <span className="text-danger">{p.invalid} can’t be read</span>}
      </div>
      {flip && (
        <p className="text-[12.5px] text-text-2">
          Purchases should show as money out.{' '}
          <button type="button" className="text-accent-ink hover:underline" onClick={flip}>
            They don’t: flip the signs
          </button>
        </p>
      )}
      {p.likely > 0 && (
        <label className="flex items-start gap-2 rounded-lg border border-[color-mix(in_oklab,var(--warn)_45%,transparent)] p-3 text-[13px]">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" />
          <span className="flex-1">
            {p.likely} row{p.likely === 1 ? ' has' : 's have'} the same amount as a transaction already in this account, within 2 days. They’re probably the same purchases and are left out unless you include them.
          </span>
          <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" checked={includeLikely} onChange={(e) => setIncludeLikely(e.target.checked)} aria-label="Include possible duplicates" />
        </label>
      )}
      <div className="max-h-[360px] overflow-y-auto rounded-lg border border-border">
        <table className="w-full table-fixed text-[12.5px]">
          <colgroup>
            <col className="w-[56px]" />
            <col className="w-[96px]" />
            <col />
            <col className="w-[110px]" />
            <col className="w-[140px]" />
          </colgroup>
          <thead className="sticky top-0 bg-panel-2 text-left text-text-2">
            <tr>
              <th className="px-2 py-1.5 font-medium">Line</th>
              <th className="px-2 py-1.5 font-medium">Date</th>
              <th className="px-2 py-1.5 font-medium">Description</th>
              <th className="px-2 py-1.5 text-right font-medium">Amount</th>
              <th className="px-2 py-1.5 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {p.rows.map((r, i) => (
              <tr key={i} className="border-t border-border" title={r.reason ?? undefined}>
                <td className="px-2 py-1 text-text-3 tabular">{r.line}</td>
                <td className="px-2 py-1 tabular">{r.date ? dateLabel(r.date, true) : '—'}</td>
                <td className="truncate px-2 py-1">{r.description || <span className="text-text-3">(none)</span>}</td>
                <td className={cx('px-2 py-1 text-right tabular', (r.amount ?? 0) > 0 && 'text-success')}>{r.amount === null ? '—' : formatMoney(r.amount)}</td>
                <td className="px-2 py-1">
                  <span className={cx('rounded px-1.5 py-0.5 text-[11.5px]', STATUS[r.status].cls)}>{STATUS[r.status].label}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {p.total > p.rows.length && <p className="text-[12px] text-text-3">Showing the first rows and every row with a problem.</p>}
    </div>
  )
}
