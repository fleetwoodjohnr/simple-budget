// Mirrors of the Rust IPC types (crates/core/src/views.rs, edit.rs; src-tauri/src/commands). Amounts are cents.

export type Profile = 'demo' | 'sandbox' | 'production'

export interface CmdError {
  code: string
  message: string
  details?: string | null
}

export interface LockInfo {
  exists: boolean
  hasPassword: boolean
  hasPin: boolean
  hasBiometric: boolean
  hasRecovery: boolean
}

export interface AppConfig {
  lastProfile: Profile | null
  autoLockMinutes: number
  lockOnSleep: boolean
  updateChannel: 'stable' | 'beta'
  updateCheckDays: number
  updateLastCheck: string | null
  updatePostponed: string | null
}

export interface UpdateInfo {
  version: string
  notes: string | null
}

export interface AppInfo {
  version: string
  os: string
  keyring: boolean
  keyringError: string | null
  biometric: boolean
  profiles: { profile: Profile; lock: LockInfo }[]
  open: Profile | null
  config: AppConfig
  updates: { configured: boolean; cannotInstall: string | null }
}

export type AccountType = 'depository' | 'credit' | 'loan' | 'investment' | 'property' | 'other'

export interface Account {
  id: string
  itemId: string | null
  source: string
  name: string
  officialName: string | null
  mask: string | null
  institution: string | null
  kind: AccountType
  subtype: string | null
  currency: string
  balanceCurrent: number | null
  balanceAvailable: number | null
  creditLimit: number | null
  balanceAsOf: string | null
  balanceSource: 'cached' | 'live' | 'manual'
  liquid: boolean
  hidden: boolean
  closed: boolean
  sort: number
}

export interface Category {
  id: number
  parentId: number | null
  name: string
  kind: 'expense' | 'income' | 'transfer'
  essential: boolean
  color: string | null
  hidden: boolean
  system: string | null
  sort: number
}

export interface Merchant {
  id: number
  name: string
  categoryId: number | null
  count: number
}

/** Parallel columns, one entry per split line. flags: 1 pending, 2 excluded, 4 pending and left out of
 *  budgets (finance.ts). tags: comma list of ids. */
export interface Facts {
  txn: number[]
  date: string[]
  account: string[]
  merchant: (number | null)[]
  category: (number | null)[]
  amount: number[]
  kind: TxnKind[]
  flags: number[]
  tags: string[]
}

export interface Balances {
  account: string[]
  date: string[]
  balance: number[]
}

export type TxnKind =
  | 'income'
  | 'expense'
  | 'refund'
  | 'reimbursement'
  | 'transfer'
  | 'cc_payment'
  | 'inv_contribution'
  | 'inv_withdrawal'
  | 'debt_principal'
  | 'interest'
  | 'asset_purchase'
  | 'adjustment'

export interface TxnQuery {
  search?: string
  accounts?: string[]
  categories?: number[]
  merchants?: number[]
  kinds?: string[]
  tags?: number[]
  from?: string
  to?: string
  minAmount?: number
  maxAmount?: number
  review?: string
  status?: 'pending' | 'posted' | 'canceled'
  includeDeleted?: boolean
  pendingFirst?: boolean
  sort?: 'date' | 'amount' | 'merchant' | 'description' | 'category' | 'account'
  desc?: boolean
  offset?: number
  limit?: number
}

export interface TxnRow {
  id: number
  date: string
  amount: number
  description: string
  merchantId: number | null
  merchant: string | null
  categoryId: number | null
  categorySource: string
  accountId: string
  kind: TxnKind
  kindSource: string
  pending: boolean
  /** Why the bank's record went away (rows no longer counted): canceled, replaced or removed. */
  endReason: 'canceled' | 'replaced' | 'removed' | null
  holdExcluded: boolean
  notes: string | null
  review: string | null
  transferStatus: string | null
  excluded: boolean
  manual: boolean
  tags: number[]
  splits: number
  attachments: number
  original: string | null
  providerCategory: string | null
}

export interface TxnPage {
  total: number
  sum: number
  rows: TxnRow[]
}

export interface Tag {
  id: number
  name: string
  color: string | null
}

export type Frequency = 'weekly' | 'biweekly' | 'semimonthly' | 'monthly' | 'quarterly' | 'semiannual' | 'annual'

export interface Recurring {
  id: number
  merchantId: number | null
  name: string
  accountId: string | null
  categoryId: number | null
  frequency: Frequency
  amount: number
  lastDate: string | null
  nextDate: string | null
  kind: 'subscription' | 'bill' | 'income' | 'loan' | 'transfer' | 'other'
  status: 'detected' | 'confirmed' | 'dismissed'
  source: 'auto' | 'manual'
  history: [string, number][]
}

export interface Holding {
  accountId: string
  securityId: string
  name: string | null
  ticker: string | null
  kind: string | null
  quantity: string
  price: string | null
  value: number | null
  costBasis: number | null
  asOf: string
}

export interface InvTxn {
  id: string
  accountId: string
  securityId: string | null
  date: string
  name: string
  kind: string
  subtype: string | null
  quantity: string | null
  price: string | null
  amount: number
  fees: number | null
}

export interface DebtTerms {
  accountId: string
  aprBp: number | null
  minPayment: number | null
  dueDay: number | null
  nextDue: string | null
  lastPayment: number | null
  lastPaymentDate: string | null
  originalPrincipal: number | null
  maturityDate: string | null
  source: 'plaid' | 'manual'
}

export interface Notification {
  id: number
  kind: string
  title: string
  body: string
  createdAt: string
  read: boolean
}

export type DocKind = 'budget' | 'budget_template' | 'goal' | 'scenario' | 'dashboard' | 'dashboard_template' | 'calc_field' | 'import_template' | 'planned' | 'report'

export interface Doc<T = unknown> {
  id: string
  kind: DocKind
  name: string
  body: T
  sort: number
  updatedAt: string
}

export interface Rule {
  id: number
  name: string
  priority: number
  enabled: boolean
  conditions: unknown
  actions: unknown
}

export type Scope = 'this' | 'matching' | 'future' | 'retroactive'

export interface SplitLine {
  categoryId: number | null
  amount: number
  memo: string | null
}

export interface ManualTxn {
  accountId: string
  date: string
  amount: number
  description: string
  categoryId: number | null
  notes: string | null
}

export interface NewAccount {
  name: string
  kind: AccountType
  subtype: string | null
  institution: string | null
  balance: number
  liquid: boolean
}

export interface AccountPatch {
  name?: string
  hidden?: boolean
  liquid?: boolean
  closed?: boolean
  sort?: number
}

export interface CategoryPatch {
  name?: string
  parentId?: number | null
  essential?: boolean
  hidden?: boolean
  color?: string | null
  sort?: number
}

export interface RecurringEdit {
  id: number
  name: string
  frequency: Frequency
  amount: number
  nextDate: string | null
  kind: Recurring['kind']
  status: Recurring['status']
  accountId: string | null
  categoryId: number | null
}

// ---------- Plaid ----------

export interface PlaidItem {
  id: string
  institutionId: string | null
  institutionName: string
  products: string[]
  status: 'ok' | 'login_required' | 'error'
  statusDetail: string | null
  lastSyncAt: string | null
  lastSuccessAt: string | null
  createdAt: string
  accounts: number
}

export interface PlaidStatus {
  env: 'sandbox' | 'production' | null
  configured: boolean
  clientIdHint: string | null
  items: PlaidItem[]
  usage: { productionItems: number }
  trialItems: number
  warnAt: number
  /** Connections started in the browser whose result hasn’t been handled yet. */
  pendingLinks: number
}

export interface IngestReport {
  added: number
  modified: number
  removed: number
  duplicates: number
  accounts: number
}

export interface FoundInstitution {
  institutionId: string
  name: string
  connectedItem: string | null
}

export type LinkPoll =
  | { state: 'pending' }
  | { state: 'exited'; message: string | null }
  | { state: 'connected'; itemId: string; institution: string; duplicate: boolean; report: IngestReport | null; syncError: string | null }
  | { state: 'updated' }

export interface SyncOutcome {
  itemId: string
  institution: string
  report: IngestReport | null
  error: string | null
}

// ---------- file import ----------

export interface ImportMapping {
  table: number
  /** Row holding the column names; rows above it are skipped. null: no header. */
  headerRow: number | null
  date: number
  dateFormat: string
  amount: number | null
  debit: number | null
  credit: number | null
  invert: boolean
  decimalComma: boolean
  description: number
  merchant: number | null
}

export interface ImportSuggestion {
  mapping: ImportMapping
  dateFormats: string[]
  mostlyPositive: boolean
}

export interface ImportTable {
  name: string
  rows: number
  sample: string[][]
  suggestion: ImportSuggestion | null
}

export interface ImportStatement {
  account: string
  acctType: string
  currency: string
  count: number
  from: string | null
  to: string | null
  balance: number | null
}

export interface ImportFile {
  name: string
  tables: ImportTable[]
  statements: ImportStatement[]
}

/** Neither set: skip this table or statement. */
export interface ImportTarget {
  accountId: string | null
  newAccount: NewAccount | null
}

export interface ImportPreviewRow {
  line: number
  date: string | null
  amount: number | null
  description: string
  status: 'new' | 'duplicate' | 'likely' | 'invalid'
  reason: string | null
}

export interface ImportPreview {
  total: number
  new: number
  duplicates: number
  likely: number
  invalid: number
  moneyIn: number
  moneyOut: number
  from: string | null
  to: string | null
  rows: ImportPreviewRow[]
}

export interface Imported {
  report: IngestReport
  likelySkipped: number
  invalid: number
  accounts: string[]
}

export interface BackupInfo {
  profile: Profile
  createdAt: string
  appVersion: string
  schema: number
  connections: boolean
  transactions: number
}

export interface BackupSchedule {
  /** 0 = off. */
  everyDays: 0 | 1 | 7 | 30
  dir: string | null
  keep: number
  hasPassword: boolean
  last: string | null
}

export interface ExportTable {
  columns: { label: string; type: 'text' | 'date' | 'money' | 'number' | 'percent' }[]
  rows: (string | number | boolean | null)[][]
}

export interface Quote {
  price: number
  change: number | null
  changePct: number | null
  prevClose: number | null
  /** Unix seconds of the last trade. */
  time: number | null
}

export interface Quotes {
  quotes: Record<string, Quote>
  skipped: number
  fetchedAt: string
  /** Ticker → [date, price] recorded over the last year, oldest first. */
  history: Record<string, [string, number][]>
}

export interface LinkedVisual {
  id: string
  fileName: string
  visual: import('./visual').Visual
}

// ---------- the Simple Suite link ----------

/** An app the user paired with this profile (docs/SIMPLE_SUITE_LINK.md). */
export interface SuiteClient {
  id: string
  name: string
  exe: string | null
  scopes: string[]
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
}

export interface SuiteLogEntry {
  at: string
  client: string
  op: string
  detail: string | null
  ok: boolean
}

/** A dashboard published from Simple Viz (crates/core/src/vizdash.rs). */
export interface VizSummary {
  id: string
  name: string
  revision: number
  updatedAt: string
  savedBy: string
  section: string | null
  home: boolean
}
export interface VizDashboard extends VizSummary {
  /** The .simpleviz package, as JSON text. */
  body: string
  userState: VizUserState | null
}
/** What the viewer chose, kept across republishing: filters per dashboard, parameter values, the page shown. */
export interface VizUserState {
  active?: string
  selections?: Record<string, unknown>
  params?: Record<string, unknown>
}
export type VizSaved = { saved: VizSummary } | { conflict: { revision: number; updatedAt: string; savedBy: string } }
export interface VizRevision {
  revision: number
  name: string
  savedAt: string
  savedBy: string
}
