import { create } from 'zustand'
import { type PendingPrefs, effectiveFacts, pendingPrefs } from '../lib/finance'
import { api, errorMessage } from '../lib/ipc'
import type * as T from '../lib/types'

export type Page =
  | 'overview'
  | 'transactions'
  | 'accounts'
  | 'budgets'
  | 'cashflow'
  | 'recurring'
  | 'subscriptions'
  | 'goals'
  | 'debt'
  | 'networth'
  | 'investments'
  | 'reports'
  | 'dashboards'
  | 'settings'

export const PAGES: Page[] = ['overview', 'transactions', 'accounts', 'budgets', 'cashflow', 'recurring', 'subscriptions', 'goals', 'debt', 'networth', 'investments', 'reports', 'dashboards', 'settings']

/** Everything read from the open profile. Cleared on lock so no financial data stays in memory or the DOM. */
export interface Data {
  accounts: T.Account[]
  categories: T.Category[]
  merchants: T.Merchant[]
  /** What totals read: the pending preference applied (finance.ts effectiveFacts). */
  facts: T.Facts
  /** Every fact as the backend sent it: pending sums and status filters. */
  rawFacts: T.Facts
  pending: PendingPrefs
  balances: T.Balances
  tags: T.Tag[]
  recurring: T.Recurring[]
  holdings: T.Holding[]
  invTxns: T.InvTxn[]
  debtTerms: T.DebtTerms[]
  notifications: T.Notification[]
  prefs: Record<string, string>
  /** Bumped on every reload, so memoized calculations know to recompute. */
  version: number
}

export interface NavPrefs {
  order: Page[]
  hidden: Page[]
  collapsed: boolean
}

export type Dialog =
  | { kind: 'palette' }
  | { kind: 'shortcuts' }
  | { kind: 'recovery'; code: string }
  | { kind: 'nav' }
  | { kind: 'plaid-setup' }
  | { kind: 'connect-bank'; itemId?: string }
  | { kind: 'import' }
  | { kind: 'rules' }
  | { kind: 'categories' }
  | { kind: 'merchants' }
  | { kind: 'suite-pair'; rid: number; client: string; exe: string | null; scopes: string[] }
  | { kind: 'message'; title: string; body: string }

export interface Toast {
  id: number
  kind: 'success' | 'error' | 'info'
  message: string
  /** A button on the toast. */
  action?: { label: string; run: () => void }
}

export interface AppStore {
  phase: 'loading' | 'welcome' | 'locked' | 'open'
  info: T.AppInfo | null
  profile: T.Profile | null
  page: Page
  dialog: Dialog | null
  toasts: Toast[]
  dark: boolean
  data: Data | null
  /** Bank connections of the open profile (null for the demo profile or before loading). */
  plaid: T.PlaidStatus | null
  syncing: boolean
  /** A .simpleviz file the system opened the app with, shown in New dashboard until it's added or cancelled. */
  opened: { name: string; text: string } | null
}

export const useApp = create<AppStore>(() => ({ phase: 'loading', info: null, profile: null, page: 'overview', dialog: null, toasts: [], dark: false, data: null, plaid: null, syncing: false, opened: null }))
export const get = useApp.getState
export const set = useApp.setState

let toastId = 0
export function toast(message: string, kind: Toast['kind'] = 'info', action?: Toast['action']) {
  const id = ++toastId
  set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, message, action }] }))
  setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'error' || action ? 6000 : 3500)
}

/** After an export or a receipt is saved: offers to put a copy in Simple Vault too. */
export const saved = (message: string) =>
  toast(message, 'success', {
    label: 'Save to Simple Vault',
    run: () => void api.sendSavedToVault().then(() => toast('Sent to Simple Vault', 'success'), (e) => toast(errorMessage(e), 'error')),
  })

export const go = (page: Page) => set({ page, dialog: null })

// ---------- session ----------

/** Startup: open the last profile without a prompt when its key is in the keyring, else show the lock or welcome screen. */
export async function boot() {
  const info = await api.appInfo()
  set({ info })
  if (info.open) return openData(info.open)
  const last = info.config.lastProfile && info.profiles.find((p) => p.profile === info.config.lastProfile && p.lock.exists)
  if (last && !last.lock.hasPassword && info.keyring) {
    try {
      await api.unlock(last.profile, 'keyring')
      return openData(last.profile)
    } catch {
      // Key missing from the keyring: fall through to the lock screen (recovery code).
    }
  }
  set({ phase: info.profiles.some((p) => p.lock.exists) ? 'locked' : 'welcome', profile: last ? last.profile : null })
}

export async function refreshInfo() {
  set({ info: await api.appInfo() })
}

export async function openData(profile: T.Profile) {
  set({ profile, plaid: null })
  await reload()
  await refreshInfo()
  set({ phase: 'open' })
  if (profile !== 'demo') await refreshPlaid().catch(() => {})
}

export async function refreshPlaid() {
  set({ plaid: await api.plaidStatus() })
}

/** Syncs every bank connection (or one), then reloads. Failures are reported per bank. */
export async function syncNow(itemId: string | null = null, quiet = false) {
  if (get().syncing) return
  set({ syncing: true })
  try {
    const out = await api.plaidSync(itemId)
    if (get().phase !== 'open') return // locked meanwhile: say nothing on the lock screen
    const added = out.reduce((s, o) => s + (o.report?.added ?? 0), 0)
    const failed = out.filter((o) => o.error)
    for (const f of failed) toast(`${f.institution}: ${f.error}`, 'error')
    if (!quiet && !failed.length) toast(added ? `Synced: ${added} new transaction${added === 1 ? '' : 's'}` : 'Up to date', 'success')
    await reload()
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    set({ syncing: false })
    await refreshPlaid().catch(() => {})
  }
}

export async function lock() {
  try {
    await api.lock()
  } finally {
    set({ phase: 'locked', data: null, plaid: null, dialog: null, page: 'overview', opened: null })
    await refreshInfo().catch(() => {})
  }
}

// ---------- data ----------

/** Re-reads the open profile. Every edit calls this afterwards. */
export async function reload() {
  try {
    const [accounts, categories, merchants, facts, balances, tags, recurring, holdings, invTxns, debtTerms, notifications, prefs] = await Promise.all([
      api.getAccounts(),
      api.getCategories(),
      api.getMerchants(),
      api.getFacts(),
      api.getBalances(),
      api.getTags(),
      api.getRecurring(),
      api.getHoldings(),
      api.getInvTxns(),
      api.getDebtTerms(),
      api.getNotifications(),
      api.getSettings(),
    ])
    const pending = pendingPrefs(prefs['pref.pending'])
    set((s) => ({
      data: {
        accounts, categories, merchants, facts: effectiveFacts(facts, pending), rawFacts: facts, pending, balances, tags, recurring, holdings, invTxns, debtTerms,
        notifications, prefs, version: (s.data?.version ?? 0) + 1,
      },
    }))
  } catch (e) {
    if ((e as T.CmdError).code === 'locked') {
      set({ phase: 'locked', data: null })
      return
    }
    throw e
  }
}

/** Runs an edit, reloads, and reports failure as a toast. Returns the edit's result (undefined on failure). */
export async function mutate<R>(fn: () => Promise<R>, done?: string): Promise<R | undefined> {
  try {
    const r = await fn()
    await reload()
    if (done) toast(done, 'success')
    return r
  } catch (e) {
    toast(errorMessage(e), 'error')
    return undefined
  }
}

// ---------- preferences ----------

export function pref<V>(key: string, fallback: V): V {
  const raw = get().data?.prefs[`pref.${key}`]
  if (raw === undefined) return fallback
  try {
    return { ...(fallback as object), ...JSON.parse(raw) } as V
  } catch {
    return fallback
  }
}

export async function setPref(key: string, value: unknown) {
  const text = JSON.stringify(value)
  set((s) => (s.data ? { data: { ...s.data, prefs: { ...s.data.prefs, [`pref.${key}`]: text } } } : {}))
  await api.setSetting(`pref.${key}`, text).catch((e) => toast(errorMessage(e), 'error'))
}

export function navPrefs(): NavPrefs {
  const p = pref<NavPrefs>('nav', { order: PAGES, hidden: [], collapsed: false })
  // Pages added in a later version join the end of a saved order.
  const order = [...p.order.filter((x) => PAGES.includes(x)), ...PAGES.filter((x) => !p.order.includes(x))]
  return { ...p, order, hidden: p.hidden.filter((x) => x !== 'settings' && x !== 'overview') }
}

export const visiblePages = () => {
  const n = navPrefs()
  return n.order.filter((p) => !n.hidden.includes(p))
}
