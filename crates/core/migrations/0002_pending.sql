-- Pending transactions: what the bank said stays on record, and a hold can be left out of budgets.

-- A raw record the provider removed is kept as a tombstone, so a posted record that names it in a later
-- sync still finds the user's row (and the provider id can come back without breaking the unique key).
ALTER TABLE txn_raw ADD COLUMN removed_at TEXT;

-- Why a transaction left the totals: canceled (a pending one the bank dropped: an expired hold, a
-- reversed authorization) or removed (a posted one the bank withdrew). NULL while it counts.
ALTER TABLE txn ADD COLUMN end_reason TEXT;

-- "Leave this pending transaction out of budgets": only while it's pending, and only budgets.
ALTER TABLE txn ADD COLUMN hold_excluded INTEGER NOT NULL DEFAULT 0;

DROP VIEW fact;
CREATE VIEW fact AS
SELECT t.id AS txn_id, t.date, t.account_id, t.merchant_id,
       COALESCE(s.category_id, t.category_id) AS category_id,
       COALESCE(s.amount, t.amount) AS amount,
       t.kind, t.pending, t.excluded,
       (t.pending AND t.hold_excluded) AS hold
FROM txn t LEFT JOIN split s ON s.txn_id = t.id
WHERE t.deleted = 0;

-- Rows the bank removed before this version: hand-entered transactions are deleted outright, so every
-- deleted row here came from a provider.
UPDATE txn SET end_reason = CASE WHEN pending THEN 'canceled' ELSE 'removed' END WHERE deleted = 1;
