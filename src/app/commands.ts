// Central command registry (Simple Viz's): buttons, the command palette and keyboard shortcuts all dispatch here.

import { get, go, lock, reload, set, setPref, navPrefs, toast, visiblePages, type Page } from './store'
import { applyTheme } from './theme'
import { PAGE_META } from './pages'
import { errorMessage } from '../lib/ipc'

export interface Command {
  id: string
  label: string
  /** Category shown in the command palette and shortcut list. */
  group: string
  /** Runs even while focus is in a text field or a dialog. */
  global?: boolean
  /** Needs an unlocked profile. */
  needsOpen?: boolean
  run: () => unknown
  keywords?: string
}

export const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform)

const commands = new Map<string, Command>()
export const def = (c: Omit<Command, 'group'> & { group?: string }) => commands.set(c.id, { group: c.id.split('.')[0], ...c })

export const getCommand = (id: string) => commands.get(id)
export const allCommands = () => [...commands.values()]
const available = (c: Command) => !c.needsOpen || get().phase === 'open'

export async function runCommand(id: string) {
  const cmd = commands.get(id)
  if (!cmd || !available(cmd)) return
  try {
    await cmd.run()
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

// ---------- shortcuts ----------

/** Default shortcuts. Key format: Mod = Ctrl (Windows/Linux) or ⌘ (macOS); parts joined with "-". */
const FIXED: { command: string; win: string[]; mac?: string[] }[] = [
  { command: 'tools.palette', win: ['Mod-k', 'Mod-Shift-p'] },
  { command: 'tools.settings', win: ['Mod-,'] },
  { command: 'tools.shortcuts', win: ['Mod-/'] },
  { command: 'view.theme', win: ['Mod-Shift-l'] },
  { command: 'view.navCollapse', win: ['Mod-b'] },
  { command: 'app.lock', win: ['Mod-l'] },
  { command: 'data.reload', win: ['F5'], mac: ['Mod-r'] },
]

export function shortcutsFor(id: string): string[] {
  // Pages get Alt-1…9 (⌘1…9 on macOS) in their current sidebar order.
  if (id.startsWith('nav.')) {
    const i = visiblePages().indexOf(id.slice(4) as Page)
    return i >= 0 && i < 9 ? [`${isMac ? 'Mod' : 'Alt'}-${i + 1}`] : []
  }
  const d = FIXED.find((s) => s.command === id)
  return d ? (isMac ? (d.mac ?? d.win) : d.win) : []
}

export const shortcutFor = (id: string): string | undefined => shortcutsFor(id)[0]

export function formatShortcut(s: string | undefined): string {
  if (!s) return ''
  return s
    .split('-')
    .map((k) => {
      if (k === 'Mod') return isMac ? '⌘' : 'Ctrl'
      if (k === 'Shift') return isMac ? '⇧' : 'Shift'
      if (k === 'Alt') return isMac ? '⌥' : 'Alt'
      if (k === 'Ctrl') return isMac ? '⌃' : 'Ctrl'
      return k.length === 1 ? k.toUpperCase() : k
    })
    .join(isMac ? '' : '+')
}

/** Normalizes a keyboard event to the registry's key format (Mod-Shift-l, Alt-1, F5). */
export function eventToShortcut(e: KeyboardEvent): string {
  const parts: string[] = []
  const mod = isMac ? e.metaKey : e.ctrlKey
  if (mod) parts.push('Mod')
  if (isMac && e.ctrlKey) parts.push('Ctrl')
  if (e.altKey) parts.push('Alt')
  let key = e.key
  const PUNCT: Record<string, string> = { Comma: ',', Period: '.', Slash: '/', Semicolon: ';' }
  if ((mod || e.altKey) && /^(Key[A-Z]|Digit\d)$/.test(e.code)) key = e.code.replace(/^(Key|Digit)/, '').toLowerCase()
  else if ((mod || e.altKey) && PUNCT[e.code]) key = PUNCT[e.code]
  else if (key.length === 1) key = key.toLowerCase()
  if (e.shiftKey) parts.push('Shift')
  parts.push(key)
  return parts.join('-')
}

/** Window-level keydown handler (capture), so registry shortcuts win. */
export function handleKeydown(e: KeyboardEvent) {
  if (e.isComposing) return
  const combo = eventToShortcut(e)
  const target = e.target as HTMLElement | null
  const inField = !!target?.closest('input, textarea, select, [role=dialog], [role=menu], [contenteditable=true]')
  for (const c of commands.values()) {
    if (!shortcutsFor(c.id).includes(combo)) continue
    if ((inField && !c.global) || !available(c)) return
    e.preventDefault()
    e.stopPropagation()
    void runCommand(c.id)
    return
  }
}

// ---------- definitions ----------

for (const [page, m] of Object.entries(PAGE_META)) {
  def({ id: `nav.${page}`, label: `Go to ${m.label}`, group: 'go', global: true, needsOpen: true, keywords: m.hint, run: () => go(page as Page) })
}

def({ id: 'app.lock', label: 'Lock Simple Budget', global: true, needsOpen: true, keywords: 'secure close', run: () => lock() })
def({ id: 'data.reload', label: 'Reload data', needsOpen: true, keywords: 'refresh', run: () => reload() })
def({ id: 'data.rules', label: 'Rules…', needsOpen: true, keywords: 'categorize automatic auto category', run: () => set({ dialog: { kind: 'rules' } }) })
def({ id: 'data.categories', label: 'Categories…', needsOpen: true, keywords: 'rename subcategory', run: () => set({ dialog: { kind: 'categories' } }) })
def({ id: 'data.merchants', label: 'Merchants…', needsOpen: true, keywords: 'rename merge payee', run: () => set({ dialog: { kind: 'merchants' } }) })
def({ id: 'data.import', label: 'Import transactions from a file…', needsOpen: true, keywords: 'csv excel xlsx ofx qfx json bank statement', run: () => set({ dialog: { kind: 'import' } }) })
def({ id: 'view.theme', label: 'Toggle dark mode', global: true, keywords: 'light theme', run: () => applyTheme(get().dark ? 'light' : 'dark') })
def({
  id: 'view.navCollapse',
  label: 'Collapse or expand the sidebar',
  needsOpen: true,
  keywords: 'navigation',
  run: () => setPref('nav', { ...navPrefs(), collapsed: !navPrefs().collapsed }),
})
def({ id: 'view.navCustomize', label: 'Customize the sidebar…', needsOpen: true, keywords: 'reorder hide pages navigation', run: () => set({ dialog: { kind: 'nav' } }) })
def({ id: 'tools.palette', label: 'Command palette', global: true, run: () => set({ dialog: { kind: 'palette' } }) })
def({ id: 'tools.settings', label: 'Settings', global: true, needsOpen: true, run: () => go('settings') })
def({ id: 'tools.shortcuts', label: 'Keyboard shortcuts', global: true, run: () => set({ dialog: { kind: 'shortcuts' } }) })
