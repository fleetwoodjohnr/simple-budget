-- Simple Budget schema v1. Amounts are INTEGER minor units (cents); dates are TEXT 'YYYY-MM-DD';
-- timestamps are TEXT RFC 3339 UTC. Transaction amounts are signed from the account owner's view:
-- positive = money in, negative = money out. Account balances keep the provider's meaning: for
-- credit and loan accounts a positive balance is the amount owed.

CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Plaid client secret, access tokens, unattended-backup password. Never exported, never sent to the UI,
-- stripped from backups unless the user opts in.
CREATE TABLE secret (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE item (
  id TEXT PRIMARY KEY,                       -- Plaid item_id
  institution_id TEXT,
  institution_name TEXT NOT NULL,
  products TEXT NOT NULL DEFAULT '[]',       -- JSON array of products granted
  cursor TEXT,                               -- /transactions/sync cursor, saved only after a complete loop
  status TEXT NOT NULL DEFAULT 'ok',         -- ok | login_required | error
  status_detail TEXT,
  last_sync_at TEXT,
  last_success_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE account (
  id TEXT PRIMARY KEY,
  item_id TEXT REFERENCES item(id) ON DELETE SET NULL,
  provider_id TEXT UNIQUE,                   -- Plaid account_id
  source TEXT NOT NULL,                      -- plaid | manual | import
  name TEXT NOT NULL,
  official_name TEXT,
  mask TEXT,
  institution TEXT,
  type TEXT NOT NULL,                        -- depository | credit | loan | investment | property | other
  subtype TEXT,
  currency TEXT NOT NULL DEFAULT 'USD',
  balance_current INTEGER,
  balance_available INTEGER,
  credit_limit INTEGER,
  balance_as_of TEXT,
  balance_source TEXT NOT NULL DEFAULT 'manual', -- cached | live | manual
  liquid INTEGER NOT NULL DEFAULT 1,
  hidden INTEGER NOT NULL DEFAULT 0,
  closed INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- One balance per account per day; manual property/vehicle values are kept here too.
CREATE TABLE balance_snapshot (
  account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  balance INTEGER NOT NULL,
  PRIMARY KEY (account_id, date)
) WITHOUT ROWID;

CREATE TABLE category (
  id INTEGER PRIMARY KEY,
  parent_id INTEGER REFERENCES category(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,                        -- expense | income | transfer
  essential INTEGER NOT NULL DEFAULT 0,
  color TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  system TEXT UNIQUE,                        -- stable key of a built-in category
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE merchant (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  category_id INTEGER REFERENCES category(id) ON DELETE SET NULL,      -- "merchant memory": the user's choice for future transactions
  hint_category_id INTEGER REFERENCES category(id) ON DELETE SET NULL  -- built-in alias default, weaker than the provider's category
);

-- Normalized description keys that resolve to a merchant (built-in aliases and user merges).
CREATE TABLE merchant_alias (
  pattern TEXT PRIMARY KEY COLLATE NOCASE,
  merchant_id INTEGER NOT NULL REFERENCES merchant(id) ON DELETE CASCADE
) WITHOUT ROWID;

-- Provider-owned records exactly as received (updated only by the provider's own modifications).
CREATE TABLE txn_raw (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,                      -- plaid | csv | xlsx | ofx | json
  provider_id TEXT NOT NULL,                 -- Plaid transaction_id, or the import fingerprint
  account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  authorized_date TEXT,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  description TEXT NOT NULL,
  merchant_name TEXT,
  provider_category TEXT,                    -- e.g. FOOD_AND_DRINK_GROCERIES (Plaid PFC detailed)
  provider_confidence TEXT,
  payment_channel TEXT,
  pending INTEGER NOT NULL DEFAULT 0,
  pending_provider_id TEXT,                  -- Plaid pending_transaction_id
  imported_at TEXT NOT NULL,
  UNIQUE (source, provider_id)
);
CREATE INDEX txn_raw_pending ON txn_raw(pending_provider_id) WHERE pending_provider_id IS NOT NULL;

-- The user's layer. Provider transactions take date/amount/description/pending from txn_raw;
-- everything else here is assigned automatically until the user overrides it (*_source = 'manual').
CREATE TABLE txn (
  id INTEGER PRIMARY KEY,
  raw_id INTEGER UNIQUE REFERENCES txn_raw(id) ON DELETE SET NULL,
  account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  amount INTEGER NOT NULL,
  description TEXT NOT NULL,
  merchant_id INTEGER REFERENCES merchant(id) ON DELETE SET NULL,
  merchant_source TEXT NOT NULL DEFAULT 'auto',   -- auto | manual
  category_id INTEGER REFERENCES category(id) ON DELETE SET NULL,
  category_source TEXT NOT NULL DEFAULT 'none',   -- manual | rule | merchant | provider | none
  kind TEXT NOT NULL,
  kind_source TEXT NOT NULL DEFAULT 'auto',       -- auto | manual
  pending INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  transfer_group TEXT,                       -- shared by the legs of a matched transfer
  transfer_status TEXT,                      -- suggested | confirmed | rejected
  review TEXT,                               -- comma list: uncategorized,uncertain,duplicate,transfer,split
  excluded INTEGER NOT NULL DEFAULT 0,       -- user hid it from reports and budgets
  deleted INTEGER NOT NULL DEFAULT 0,        -- removed by the provider
  manual INTEGER NOT NULL DEFAULT 0,         -- entered by hand (no raw record)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX txn_date ON txn(date);
CREATE INDEX txn_account_date ON txn(account_id, date);
CREATE INDEX txn_category ON txn(category_id);
CREATE INDEX txn_merchant ON txn(merchant_id);
CREATE INDEX txn_transfer ON txn(transfer_group) WHERE transfer_group IS NOT NULL;
CREATE INDEX txn_review ON txn(review) WHERE review IS NOT NULL;

CREATE TABLE split (
  id INTEGER PRIMARY KEY,
  txn_id INTEGER NOT NULL REFERENCES txn(id) ON DELETE CASCADE,
  category_id INTEGER REFERENCES category(id) ON DELETE SET NULL,
  amount INTEGER NOT NULL,
  memo TEXT
);
CREATE INDEX split_txn ON split(txn_id);

CREATE TABLE tag (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, color TEXT);
CREATE TABLE txn_tag (
  txn_id INTEGER NOT NULL REFERENCES txn(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
  PRIMARY KEY (txn_id, tag_id)
) WITHOUT ROWID;

-- Receipts live inside the encrypted database: no plaintext files, no temp files.
CREATE TABLE attachment (
  id INTEGER PRIMARY KEY,
  txn_id INTEGER NOT NULL REFERENCES txn(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX attachment_txn ON attachment(txn_id);

CREATE TABLE rule (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,       -- higher runs first
  enabled INTEGER NOT NULL DEFAULT 1,
  conditions TEXT NOT NULL,                  -- JSON condition tree
  actions TEXT NOT NULL,                     -- JSON
  created_at TEXT NOT NULL
);

CREATE TABLE security (
  id TEXT PRIMARY KEY,                       -- Plaid security_id
  name TEXT,
  ticker TEXT,
  type TEXT,
  close_price TEXT,                          -- decimal text
  close_price_as_of TEXT,
  currency TEXT
);
CREATE TABLE holding (
  account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  security_id TEXT NOT NULL REFERENCES security(id),
  quantity TEXT NOT NULL,                    -- decimal text
  price TEXT,
  value INTEGER,
  cost_basis INTEGER,
  as_of TEXT NOT NULL,
  PRIMARY KEY (account_id, security_id)
) WITHOUT ROWID;
CREATE TABLE inv_txn (
  id TEXT PRIMARY KEY,                       -- Plaid investment_transaction_id
  account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  security_id TEXT,
  date TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,                        -- buy | sell | cash | fee | transfer | cancel
  subtype TEXT,
  quantity TEXT,
  price TEXT,
  amount INTEGER NOT NULL,                   -- signed like txn: positive = cash into the account
  fees INTEGER
);
CREATE INDEX inv_txn_account_date ON inv_txn(account_id, date);

-- Loan / card terms from Plaid Liabilities or typed by the user.
CREATE TABLE debt_terms (
  account_id TEXT PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
  apr_bp INTEGER,                            -- APR in basis points (24.99% = 2499)
  min_payment INTEGER,
  due_day INTEGER,
  next_due TEXT,
  last_payment INTEGER,
  last_payment_date TEXT,
  original_principal INTEGER,
  maturity_date TEXT,
  source TEXT NOT NULL                       -- plaid | manual
);

CREATE TABLE recurring (
  id INTEGER PRIMARY KEY,
  merchant_id INTEGER REFERENCES merchant(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
  category_id INTEGER REFERENCES category(id) ON DELETE SET NULL,
  frequency TEXT NOT NULL,                   -- weekly | biweekly | semimonthly | monthly | quarterly | semiannual | annual
  amount INTEGER NOT NULL,                   -- typical amount, signed
  last_date TEXT,
  next_date TEXT,
  kind TEXT NOT NULL,                        -- subscription | bill | income | loan | transfer | other
  status TEXT NOT NULL,                      -- detected | confirmed | dismissed
  source TEXT NOT NULL,                      -- auto | manual
  history TEXT NOT NULL DEFAULT '[]',        -- JSON [[date, amount], ...] for price-change tracking
  updated_at TEXT NOT NULL,
  UNIQUE (merchant_id, frequency)
);

-- Plans and layouts owned by the UI (budgets, goals, scenarios, dashboards, calculated fields,
-- import templates, planned transactions). Typed and validated by the frontend; size-limited here.
CREATE TABLE doc (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  body TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE INDEX doc_kind ON doc(kind, sort);

CREATE TABLE notification (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  dedupe TEXT UNIQUE,                        -- so the same alert is raised once
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE sync_run (
  id INTEGER PRIMARY KEY,
  item_id TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,                      -- running | ok | error
  added INTEGER NOT NULL DEFAULT 0,
  modified INTEGER NOT NULL DEFAULT 0,
  removed INTEGER NOT NULL DEFAULT 0,
  error TEXT
);

-- One row per split line (or per transaction without splits): what reports and budgets add up.
CREATE VIEW fact AS
SELECT t.id AS txn_id, t.date, t.account_id, t.merchant_id,
       COALESCE(s.category_id, t.category_id) AS category_id,
       COALESCE(s.amount, t.amount) AS amount,
       t.kind, t.pending, t.excluded
FROM txn t LEFT JOIN split s ON s.txn_id = t.id
WHERE t.deleted = 0;
