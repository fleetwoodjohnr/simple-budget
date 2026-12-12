import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { ArrowDown, ArrowUp, Copy, Eye, EyeOff, Search } from 'lucide-react'
import { useApp, set, get, navPrefs, setPref, toast, PAGES, type Dialog } from './store'
import { allCommands, formatShortcut, runCommand, shortcutFor, shortcutsFor } from './commands'
import { PAGE_META } from './pages'
import { Btn, IconBtn, Kbd, Modal, cx, inputCls } from '../ui'
import { api } from '../lib/ipc'
import { ConnectBankDialog, PlaidSetupDialog } from './bank'
import { ImportDialog } from './importer'
import { RulesDialog } from './rules'
import { CategoriesDialog, MerchantsDialog } from './organize'

export const close = () => flushSync(() => set({ dialog: null }))

export function Dialogs() {
  const d = useApp((s) => s.dialog)
  if (!d) return null
  switch (d.kind) {
    case 'palette':
      return <CommandPalette />
    case 'shortcuts':
      return <ShortcutsDialog />
    case 'recovery':
      return <RecoveryDialog d={d} />
    case 'nav':
      return <NavDialog />
    case 'plaid-setup':
      return <PlaidSetupDialog />
    case 'connect-bank':
      return <ConnectBankDialog key={d.itemId ?? 'new'} itemId={d.itemId} />
    case 'import':
      return <ImportDialog />
    case 'rules':
      return <RulesDialog />
    case 'categories':
      return <CategoriesDialog />
    case 'merchants':
      return <MerchantsDialog />
    case 'suite-pair':
      return <SuitePairDialog key={d.rid} d={d} />
    case 'message':
      return (
        <Modal open onOpenChange={(o) => !o && close()} title={d.title} width={480} footer={<Btn variant="primary" onClick={close}>OK</Btn>}>
          <p className="text-[13px] leading-relaxed text-text-2">{d.body}</p>
        </Modal>
      )
  }
}

/** Another app asks to read this profile's data (docs/SIMPLE_SUITE_LINK.md). Closing it refuses. */
function SuitePairDialog({ d }: { d: Extract<Dialog, { kind: 'suite-pair' }> }) {
  const answer = (approve: boolean) => {
    void api.suitePairAnswer(d.rid, approve).catch(() => {})
    close()
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && answer(false)}
      title={`Allow “${d.client}” to read your budget?`}
      description="It will see your transactions, accounts, balances, budgets and goals while Simple Budget is open and unlocked. It never gets your bank sign-ins or your password. You can disconnect it at any time in Settings → Connected apps."
      width={520}
      footer={
        <>
          <Btn onClick={() => answer(false)}>Don’t allow</Btn>
          <Btn variant="primary" onClick={() => answer(true)}>
            Allow
          </Btn>
        </>
      }
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
        <dt className="text-text-2">Program</dt>
        <dd className="select-text break-all font-mono text-[12px]">{d.exe ?? 'Unknown'}</dd>
        <dt className="text-text-2">Can</dt>
        <dd>{d.scopes.includes('dashboards') ? 'Read your data, and publish and change dashboards in Simple Budget' : 'Read your data'}</dd>
      </dl>
      <p className="mt-3 text-[12.5px] leading-relaxed text-text-2">Only allow it if you just asked Simple Viz (or another app you trust) to connect. Any program can call itself anything.</p>
    </Modal>
  )
}

/** Arrow keys (and Home/End on the list itself) move through n items; Enter chooses. */
export function listKeys(e: KeyboardEvent, n: number, i: number, move: (k: number) => void, enter: () => void, homeEnd: boolean) {
  const k = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : homeEnd && e.key === 'Home' ? 0 : homeEnd && e.key === 'End' ? n - 1 : null
  if (k !== null && n) {
    e.preventDefault()
    move(Math.max(0, Math.min(n - 1, k)))
  } else if (e.key === 'Enter') {
    e.preventDefault()
    enter()
  }
}

function CommandPalette() {
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const results = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const match = (s: string) => words.every((w) => s.toLowerCase().includes(w))
    const open = get().phase === 'open'
    return allCommands()
      .filter((c) => (!c.needsOpen || open) && match(`${c.label} ${c.keywords ?? ''}`))
      .slice(0, 50)
      .map((c) => ({ id: c.id, label: c.label, hint: formatShortcut(shortcutFor(c.id)) }))
  }, [q])
  const active = results.length ? `palette-opt-${i}` : undefined
  useEffect(() => {
    if (active) document.getElementById(active)?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const choose = (k: number) => {
    const r = results[k]
    if (!r) return
    close()
    setTimeout(() => void runCommand(r.id), 0)
  }
  return (
    <Modal open onOpenChange={(o) => !o && close()} title="Search commands and pages" width={560}>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-text-3" />
        <input
          autoFocus
          aria-label="Search commands and pages"
          className={cx(inputCls, 'h-10 pl-9 text-[14px]')}
          placeholder="Type a command or page name"
          value={q}
          onChange={(e) => {
            setQ(e.target.value)
            setI(0)
          }}
          role="combobox"
          aria-expanded={results.length > 0}
          aria-controls="palette-list"
          aria-activedescendant={active}
          onKeyDown={(e) => listKeys(e, results.length, i, setI, () => choose(i), false)}
        />
      </div>
      {results.length ? (
        <ul id="palette-list" role="listbox" aria-label="Results" className="mt-2 max-h-[50vh] overflow-y-auto">
          {results.map((r, k) => (
            <li
              key={r.id}
              id={`palette-opt-${k}`}
              role="option"
              aria-selected={k === i}
              onMouseEnter={() => setI(k)}
              onClick={() => choose(k)}
              className={cx('flex h-9 cursor-default items-center justify-between gap-4 rounded-lg px-3 text-[13px]', k === i && 'bg-accent-soft text-accent-ink')}
            >
              <span className="truncate">{r.label}</span>
              <span className={cx('shrink-0 text-[11.5px]', k === i ? 'text-accent-ink' : 'text-text-3')}>{r.hint}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 px-3 py-6 text-center text-[13px] text-text-3">Nothing matches</p>
      )}
    </Modal>
  )
}

function ShortcutsDialog() {
  const groups = new Map<string, { label: string; keys: string[] }[]>()
  for (const c of allCommands()) {
    const keys = shortcutsFor(c.id)
    if (!keys.length) continue
    const g = c.group === 'nav' ? 'Pages' : c.group === 'view' ? 'View' : 'General'
    groups.set(g, [...(groups.get(g) ?? []), { label: c.label, keys }])
  }
  return (
    <Modal open onOpenChange={(o) => !o && close()} title="Keyboard shortcuts" width={560} footer={<Btn variant="primary" onClick={close}>Done</Btn>}>
      {[...groups].map(([g, rows]) => (
        <section key={g} className="mb-4">
          <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-text-3">{g}</h3>
          <table className="w-full text-[12.5px]">
            <tbody>
              {rows.map((r) => (
                <tr key={r.label} className="border-t border-border">
                  <td className="py-1.5">{r.label}</td>
                  <td className="py-1.5 text-right">
                    <span className="inline-flex gap-1">
                      {r.keys.map((k) => (
                        <Kbd key={k}>{formatShortcut(k)}</Kbd>
                      ))}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </Modal>
  )
}

/** The recovery code is shown exactly once. Closing requires confirming it was saved. */
function RecoveryDialog({ d }: { d: Extract<Dialog, { kind: 'recovery' }> }) {
  const [saved, setSaved] = useState(false)
  const grouped = d.code.match(/.{1,4}/g)?.join('-') ?? d.code
  const copy = async () => {
    await navigator.clipboard.writeText(grouped)
    toast('Copied. Paste it somewhere safe, then clear your clipboard.', 'success')
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && saved && close()}
      title="Save your recovery code"
      description="If you forget your app password, or this computer’s keychain is reset, this code is the only way to open your data. Simple Budget can’t show it again."
      width={500}
      footer={
        <Btn variant="primary" disabled={!saved} onClick={close}>
          Done
        </Btn>
      }
    >
      <div className="flex items-center gap-2 rounded-xl border border-border bg-panel-2 p-4">
        <code className="select-text flex-1 text-center font-mono text-[17px] font-semibold tracking-wider">{grouped}</code>
        <IconBtn label="Copy" onClick={copy}>
          <Copy className="size-4" />
        </IconBtn>
      </div>
      <p className="mt-3 text-[12.5px] leading-relaxed text-text-2">Write it down or keep it in a password manager. Anyone with this code and this computer’s files can open your data.</p>
      <label className="mt-3 flex items-center gap-2 text-[13px]">
        <input type="checkbox" className="accent-[var(--accent)]" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        I saved the recovery code
      </label>
    </Modal>
  )
}

/** Reorder and hide sidebar pages. Overview and Settings can't be hidden. */
function NavDialog() {
  useApp((s) => s.data?.prefs)
  const nav = navPrefs()
  const move = (i: number, d: number) => {
    const order = [...nav.order]
    const [x] = order.splice(i, 1)
    order.splice(i + d, 0, x)
    void setPref('nav', { ...nav, order })
  }
  const toggle = (p: (typeof PAGES)[number]) => void setPref('nav', { ...nav, hidden: nav.hidden.includes(p) ? nav.hidden.filter((x) => x !== p) : [...nav.hidden, p] })
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title="Customize the sidebar"
      description="Reorder pages and hide the ones you don’t use. Hidden pages stay available from the command palette."
      width={460}
      footer={
        <>
          <Btn onClick={() => setPref('nav', { order: PAGES, hidden: [], collapsed: nav.collapsed })}>Reset</Btn>
          <Btn variant="primary" onClick={close}>
            Done
          </Btn>
        </>
      }
    >
      <ul className="flex flex-col gap-0.5">
        {nav.order.map((p, i) => {
          const m = PAGE_META[p]
          const hidden = nav.hidden.includes(p)
          const fixed = p === 'overview' || p === 'settings'
          return (
            <li key={p} className="flex h-9 items-center gap-2 rounded-lg px-2 hover:bg-hover">
              <m.icon className={cx('size-4', hidden ? 'text-text-3' : 'text-text-2')} />
              <span className={cx('flex-1 text-[13px]', hidden && 'text-text-3 line-through')}>{m.label}</span>
              <IconBtn label={`Move ${m.label} up`} size="sm" disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp className="size-3.5" />
              </IconBtn>
              <IconBtn label={`Move ${m.label} down`} size="sm" disabled={i === nav.order.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown className="size-3.5" />
              </IconBtn>
              <IconBtn label={hidden ? `Show ${m.label}` : `Hide ${m.label}`} size="sm" disabled={fixed} onClick={() => toggle(p)}>
                {hidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              </IconBtn>
            </li>
          )
        })}
      </ul>
    </Modal>
  )
}
