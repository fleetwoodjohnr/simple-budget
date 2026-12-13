import { invoke } from '@tauri-apps/api/core'
import type * as T from './types'
import type { Visual } from './visual'

export function isCmdError(e: unknown): e is T.CmdError {
  return typeof e === 'object' && e !== null && 'code' in e && 'message' in e
}

export function errorMessage(e: unknown, fallback = 'Something went wrong.'): string {
  return isCmdError(e) ? e.message : e instanceof Error ? e.message : fallback
}

/** Run after a document (a budget, goal, calculated field…) is saved or deleted: they change no store data. */
export const docListeners = new Set<() => void>()
function docChanged<R>(r: R): R {
  for (const f of docListeners) f()
  return r
}

async function call<R>(cmd: string, args?: Record<string, unknown> | Uint8Array, headers?: Record<string, string>): Promise<R> {
  try {
    return await invoke<R>(cmd, args, headers ? { headers } : undefined)
  } catch (e) {
    throw isCmdError(e) ? e : ({ code: 'internal', message: 'Something went wrong.', details: String(e) } satisfies T.CmdError)
  }
}

type Ids = number[]

// Argument names are camelCase here; Tauri maps them to the Rust snake_case parameters.
export const api = {
  appInfo: () => call<T.AppInfo>('app_info'),
  setConfig: (config: T.AppConfig) => call<void>('set_config', { config }),
  createProfile: (profile: T.Profile, password: string | null) => call<string>('create_profile', { profile, password }),
  unlock: (profile: T.Profile, method: 'keyring' | 'password' | 'pin' | 'recovery' | 'biometric', secret: string | null = null) => call<void>('unlock', { profile, method, secret }),
  lock: () => call<void>('lock'),
  setPassword: (current: string | null, password: string | null) => call<void>('set_password', { current, password }),
  setPin: (pin: string | null) => call<void>('set_pin', { pin }),
  setBiometric: (on: boolean) => call<void>('set_biometric', { on }),
  newRecoveryCode: (current: string | null) => call<string>('new_recovery_code', { current }),
  deleteProfile: (profile: T.Profile, confirm: string) => call<void>('delete_profile', { profile, confirm }),
  resetDemo: (password: string | null) => call<string>('reset_demo', { password }),

  getSettings: () => call<Record<string, string>>('get_settings'),
  setSetting: (key: `pref.${string}`, value: string) => call<void>('set_setting', { key, value }),

  getAccounts: () => call<T.Account[]>('get_accounts'),
  getCategories: () => call<T.Category[]>('get_categories'),
  getMerchants: () => call<T.Merchant[]>('get_merchants'),
  getFacts: () => call<T.Facts>('get_facts'),
  getBalances: () => call<T.Balances>('get_balances'),
  getTransactions: (query: T.TxnQuery) => call<T.TxnPage>('get_transactions', { query }),
  getTags: () => call<T.Tag[]>('get_tags'),
  getRecurring: () => call<T.Recurring[]>('get_recurring'),
  getHoldings: () => call<T.Holding[]>('get_holdings'),
  getInvTxns: () => call<T.InvTxn[]>('get_inv_txns'),
  getDebtTerms: () => call<T.DebtTerms[]>('get_debt_terms'),
  getNotifications: () => call<T.Notification[]>('get_notifications'),
  getDocs: <B>(kind: T.DocKind) => call<T.Doc<B>[]>('get_docs', { kind }),
  getRules: () => call<T.Rule[]>('get_rules'),
  getSplits: (id: number) => call<[number, number | null, number, string | null][]>('get_splits', { id }),
  getAttachments: (txnId: number) => call<[number, string, string, number][]>('get_attachments', { txnId }),
  getAttachment: (id: number) => call<ArrayBuffer>('get_attachment', { id }),
  saveAttachment: (id: number) => call<boolean>('save_attachment', { id }),
  /** Hands the file last saved (an export or a receipt) to Simple Vault. */
  sendSavedToVault: () => call<void>('send_saved_to_vault'),
  exportTable: (name: string, format: 'csv' | 'xlsx' | 'json', table: T.ExportTable) => call<boolean>('export_table', { name, format, table }),
  exportTransactions: (name: string, format: 'csv' | 'xlsx' | 'json', query: T.TxnQuery) => call<boolean>('export_transactions', { name, format, query }),
  /** Saves bytes made here (PNG, PDF, a dashboard file). The name goes in a header, so it's kept to plain ASCII. */
  saveExport: (name: string, bytes: Uint8Array) => call<boolean>('save_export', bytes, { 'x-name': name.replace(/[^\w .()-]+/g, '-').slice(0, 180) }),
  backupCreate: (password: string, connections: boolean) => call<boolean>('backup_create', { password, connections }),
  backupPick: () => call<string | null>('backup_pick'),
  backupInspect: (password: string) => call<T.BackupInfo>('backup_inspect', { password }),
  backupRestore: (password: string) => call<T.BackupInfo>('backup_restore', { password }),
  backupSchedule: () => call<T.BackupSchedule>('backup_schedule'),
  setBackupSchedule: (schedule: T.BackupSchedule, password: string | null) => call<void>('set_backup_schedule', { schedule, password }),
  backupPickFolder: () => call<string | null>('backup_pick_folder'),
  backupRunDue: () => call<string | null>('backup_run_due'),
  updateCheck: () => call<T.UpdateInfo | null>('update_check'),
  updateInstall: () => call<void>('update_install'),

  saveDoc: <B>(doc: Omit<T.Doc<B>, 'updatedAt' | 'sort'> & { sort?: number }) => call<T.Doc<B>>('save_doc', { doc }).then(docChanged),
  deleteDoc: (id: string) => call<void>('delete_doc', { id }).then(docChanged),

  setCategory: (ids: Ids, category: number, scope: T.Scope) => call<number>('set_category', { ids, category, scope }),
  resetCategory: (ids: Ids) => call<void>('reset_category', { ids }),
  setKind: (ids: Ids, kind: T.TxnKind | null) => call<void>('set_kind', { ids, kind }),
  setMerchant: (ids: Ids, name: string | null) => call<void>('set_merchant', { ids, name }),
  setNotes: (id: number, notes: string) => call<void>('set_notes', { id, notes }),
  setExcluded: (ids: Ids, excluded: boolean) => call<void>('set_excluded', { ids, excluded }),
  setHoldExcluded: (ids: Ids, hold: boolean) => call<void>('set_hold_excluded', { ids, hold }),

  // Dashboards from Simple Viz (src/viz)
  vizList: () => call<T.VizSummary[]>('viz_list'),
  vizGet: (id: string) => call<T.VizDashboard>('viz_get', { id }),
  vizSave: (body: string, base: number | null) => call<T.VizSaved>('viz_save', { body, base }),
  vizDelete: (id: string) => call<void>('viz_delete', { id }),
  vizHistory: (id: string) => call<T.VizRevision[]>('viz_history', { id }),
  vizRevision: (id: string, revision: number) => call<string>('viz_revision', { id, revision }),
  vizRestore: (id: string, revision: number) => call<T.VizSaved>('viz_restore', { id, revision }),
  vizState: (id: string, state: T.VizUserState) => call<void>('viz_state', { id, state }),
  vizHome: (id: string | null) => call<void>('viz_home', { id }),
  vizEdit: (id: string) => call<void>('viz_edit', { id }),
  /** Adds one of this app's dashboards to the project open in Simple Viz. */
  vizAdd: (id: string) => call<void>('viz_add', { id }),
  /** The .simpleviz file the system opened the app with (once). */
  vizOpened: () => call<{ name: string; text: string } | null>('viz_opened'),
  openLink: (url: string) => call<void>('open_link', { url }),

  // The Simple Suite link (docs/SIMPLE_SUITE_LINK.md)
  suiteReply: (rid: number, ok: boolean, result: unknown) => call<void>('suite_reply', { rid, ok, result }),
  suitePairAnswer: (rid: number, approve: boolean) => call<void>('suite_pair_answer', { rid, approve }),
  suiteChanged: (fingerprints: Record<string, string>) => call<number>('suite_changed', { fingerprints }),
  suiteClients: () => call<T.SuiteClient[]>('suite_clients'),
  suiteRevoke: (id: string) => call<void>('suite_revoke', { id }),
  suiteLog: () => call<T.SuiteLogEntry[]>('suite_log'),
  setTags: (ids: Ids, add: Ids, remove: Ids) => call<void>('set_tags', { ids, add, remove }),
  createTag: (name: string, color: string | null = null) => call<number>('create_tag', { name, color }),
  deleteTag: (id: number) => call<void>('delete_tag', { id }),
  setSplits: (id: number, lines: T.SplitLine[]) => call<void>('set_splits', { id, lines }),
  createTxn: (txn: T.ManualTxn) => call<number>('create_txn', { txn }),
  editTxn: (id: number, txn: T.ManualTxn) => call<void>('edit_txn', { id, txn }),
  deleteTxn: (id: number) => call<void>('delete_txn', { id }),
  dismissReview: (ids: Ids, flag: string) => call<void>('dismiss_review', { ids, flag }),
  decideTransfer: (id: number, confirm: boolean) => call<void>('decide_transfer', { id, confirm }),
  linkTransfer: (a: number, b: number) => call<void>('link_transfer', { a, b }),
  addAttachment: (txnId: number) => call<number | null>('add_attachment', { txnId }),
  deleteAttachment: (id: number) => call<void>('delete_attachment', { id }),

  createAccount: (account: T.NewAccount) => call<string>('create_account', { account }),
  updateAccount: (id: string, patch: T.AccountPatch) => call<void>('update_account', { id, patch }),
  setBalance: (id: string, date: string, balance: number) => call<void>('set_balance', { id, date, balance }),
  deleteAccount: (id: string) => call<void>('delete_account', { id }),
  saveDebtTerms: (terms: T.DebtTerms) => call<void>('save_debt_terms', { terms }),

  createCategory: (name: string, parent: number | null, kind: T.Category['kind']) => call<number>('create_category', { name, parent, kind }),
  updateCategory: (id: number, patch: T.CategoryPatch) => call<void>('update_category', { id, patch }),
  deleteCategory: (id: number, moveTo: number) => call<void>('delete_category', { id, moveTo }),
  renameMerchant: (id: number, name: string) => call<void>('rename_merchant', { id, name }),
  mergeMerchants: (from: number, into: number) => call<void>('merge_merchants', { from, into }),
  setMerchantCategory: (id: number, category: number | null) => call<void>('set_merchant_category', { id, category }),

  saveRule: (rule: T.Rule) => call<number>('save_rule', { rule }),
  deleteRule: (id: number) => call<void>('delete_rule', { id }),
  previewRule: (conditions: unknown) => call<[number, [number, string, string, number][]]>('preview_rule', { conditions }),
  applyRules: () => call<void>('apply_rules'),

  saveRecurring: (item: T.RecurringEdit) => call<number>('save_recurring', { item }),
  deleteRecurring: (id: number) => call<void>('delete_recurring', { id }),
  detectRecurring: () => call<number>('detect_recurring'),
  markRead: (ids: Ids | null) => call<void>('mark_read', { ids }),
  notify: (kind: 'budget' | 'goal' | 'forecast' | 'backup', dedupe: string, title: string, body: string) => call<void>('notify', { kind, dedupe, title, body }),

  plaidStatus: () => call<T.PlaidStatus>('plaid_status'),
  plaidSaveKeys: (clientId: string, secret: string) => call<void>('plaid_save_keys', { clientId, secret }),
  plaidForgetKeys: () => call<void>('plaid_forget_keys'),
  plaidSearch: (query: string) => call<T.FoundInstitution[]>('plaid_search', { query }),
  plaidLinkStart: (optional: string[], itemId: string | null, confirmed: boolean) =>
    call<{ linkToken: string; expiration: string; url: string }>('plaid_link_start', { optional, itemId, confirmed }),
  plaidLinkReopen: (linkToken: string) => call<void>('plaid_link_reopen', { linkToken }),
  plaidLinkPoll: (linkToken: string, optional: string[], itemId: string | null) => call<T.LinkPoll>('plaid_link_poll', { linkToken, optional, itemId }),
  plaidSync: (itemId: string | null = null) => call<T.SyncOutcome[]>('plaid_sync', { itemId }),
  plaidResume: () => call<T.LinkPoll[]>('plaid_resume'),
  plaidRemoveItem: (itemId: string, force: boolean) => call<void>('plaid_remove_item', { itemId, force }),
  openHelp: (page: 'plaid_signup' | 'plaid_keys' | 'plaid_trial' | 'plaid_sandbox' | 'plaid_oauth' | 'finnhub_signup' | 'finnhub_keys' | 'project' | 'releases') => call<void>('open_help', { page }),

  // Live stock prices (Finnhub, the user's own key; the backend picks the symbols from the holdings)
  quotesStatus: () => call<{ configured: boolean; symbols: number }>('quotes_status'),
  quotesSaveKey: (key: string) => call<void>('quotes_save_key', { key }),
  quotesForgetKey: () => call<void>('quotes_forget_key'),
  getQuotes: () => call<T.Quotes | null>('get_quotes'),

  // Charts shared with Simple Viz (.svisual files). Paths stay in the backend; links go by id or key.
  /** Picks a file to show: a new link, or a new file for link `id`. */
  visualAdd: (id: string | null = null) => call<T.LinkedVisual | null>('visual_add', { id }),
  visualRead: (id: string) => call<T.LinkedVisual>('visual_read', { id }),
  /** Asks where to publish chart `key` (dashboard/tile); returns the file's name, or null if cancelled. */
  visualPublish: (key: string, name: string) => call<string | null>('visual_publish', { key, name }),
  visualWrite: (key: string, visual: Visual) => call<void>('visual_write', { key, visual }),
  visualUnpublish: (key: string) => call<void>('visual_unpublish', { key }),
  visualOutputs: () => call<{ key: string; fileName: string }[]>('visual_outputs'),
  importOpen: () => call<T.ImportFile | null>('import_open'),
  importPreview: (mapping: T.ImportMapping | null, targets: T.ImportTarget[]) => call<T.ImportPreview>('import_preview', { mapping, targets }),
  importCommit: (mapping: T.ImportMapping | null, targets: T.ImportTarget[], includeLikely: boolean) =>
    call<T.Imported>('import_commit', { mapping, targets, includeLikely }),
  importCancel: () => call<void>('import_cancel'),
}
