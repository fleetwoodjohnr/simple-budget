//! The one entry point for data from any provider (Plaid, file imports, demo data, a future provider).
//! A provider produces an [`IngestBatch`]; [`apply`] writes it in a single SQLite transaction, so an
//! interrupted sync or import leaves the database exactly as it was.
//!
//! * Provider fields (date, amount, description, pending) live in `txn_raw` and are copied to `txn`.
//! * User fields in `txn` (category, merchant, kind, notes, tags, splits, receipts) survive every sync.
//! * Pending → posted: when a posted transaction names its `pending_provider_id`, the existing user
//!   row is re-pointed to the posted record, carrying every override across.
//! * Removed: the raw record is deleted; a user row still pointing at it is marked `deleted`.

use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::Result;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct IngestAccount {
    pub provider_id: String,
    pub name: String,
    pub official_name: Option<String>,
    pub mask: Option<String>,
    pub institution: Option<String>,
    /// depository | credit | loan | investment | property | other
    pub kind: String,
    pub subtype: Option<String>,
    pub currency: String,
    pub balance_current: Option<i64>,
    pub balance_available: Option<i64>,
    pub credit_limit: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct IngestTxn {
    pub provider_id: String,
    pub account_provider_id: String,
    pub date: String,
    pub authorized_date: Option<String>,
    /// Minor units, positive = money into the account.
    pub amount: i64,
    pub currency: String,
    pub description: String,
    pub merchant_name: Option<String>,
    pub provider_category: Option<String>,
    pub provider_confidence: Option<String>,
    pub payment_channel: Option<String>,
    pub pending: bool,
    pub pending_provider_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct IngestSecurity {
    pub id: String,
    pub name: Option<String>,
    pub ticker: Option<String>,
    pub kind: Option<String>,
    /// Decimal text, never a float.
    pub close_price: Option<String>,
    pub close_price_as_of: Option<String>,
    pub currency: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct IngestHolding {
    pub account_provider_id: String,
    pub security_id: String,
    pub quantity: String,
    pub price: Option<String>,
    pub value: Option<i64>,
    pub cost_basis: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct IngestInvTxn {
    pub provider_id: String,
    pub account_provider_id: String,
    pub security_id: Option<String>,
    pub date: String,
    pub name: String,
    /// buy | sell | cash | fee | transfer | cancel
    pub kind: String,
    pub subtype: Option<String>,
    pub quantity: Option<String>,
    pub price: Option<String>,
    /// Positive = cash into the account.
    pub amount: i64,
    pub fees: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct IngestDebt {
    pub account_provider_id: String,
    pub apr_bp: Option<i64>,
    pub min_payment: Option<i64>,
    pub next_due: Option<String>,
    pub last_payment: Option<i64>,
    pub last_payment_date: Option<String>,
    pub original_principal: Option<i64>,
    pub maturity_date: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct IngestBatch {
    /// plaid | csv | xlsx | ofx | json | demo
    pub source: String,
    pub item_id: Option<String>,
    pub accounts: Vec<IngestAccount>,
    pub added: Vec<IngestTxn>,
    pub modified: Vec<IngestTxn>,
    pub removed: Vec<String>,
    /// For imports: a transaction whose provider id is already present is a duplicate, not a modification.
    pub skip_existing: bool,
    /// Date of the balances in `accounts` (for the daily snapshot). Defaults to today.
    pub balance_date: Option<String>,
    /// Where an imported file's transactions go when `account_provider_id` is an internal account id.
    pub accounts_are_internal: bool,
    pub securities: Vec<IngestSecurity>,
    /// When present, replaces the holdings of every account it mentions.
    pub holdings: Vec<IngestHolding>,
    pub inv_txns: Vec<IngestInvTxn>,
    pub debts: Vec<IngestDebt>,
}

#[derive(Debug, Default, Clone, Serialize, PartialEq)]
pub struct IngestReport {
    pub added: usize,
    pub modified: usize,
    pub removed: usize,
    pub duplicates: usize,
    pub accounts: usize,
}

/// Writes `batch` atomically and re-runs categorization and transfer matching for what changed.
pub fn apply(conn: &mut Connection, batch: &IngestBatch) -> Result<IngestReport> {
    let tx = conn.transaction()?;
    let report = apply_in(&tx, batch)?;
    tx.commit()?;
    Ok(report)
}

/// [`apply`] inside a transaction the caller owns (an import also creates accounts in it).
pub fn apply_in(tx: &Connection, batch: &IngestBatch) -> Result<IngestReport> {
    let mut report = IngestReport::default();
    let now = crate::now_iso();
    let balance_date = batch.balance_date.clone().unwrap_or_else(|| crate::today().to_string());

    for a in &batch.accounts {
        let existing: Option<String> =
            tx.query_row("SELECT id FROM account WHERE provider_id = ?1", [&a.provider_id], |r| r.get(0)).optional()?;
        let id = match existing {
            Some(id) => {
                tx.execute(
                    "UPDATE account SET item_id = COALESCE(?2, item_id), official_name = ?3, mask = ?4, institution = COALESCE(?5, institution),
                     subtype = ?6, balance_current = ?7, balance_available = ?8, credit_limit = ?9, balance_as_of = ?10,
                     balance_source = 'cached' WHERE id = ?1",
                    params![id, batch.item_id, a.official_name, a.mask, a.institution, a.subtype, a.balance_current, a.balance_available, a.credit_limit, now],
                )?;
                id
            }
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                let liquid = a.kind == "depository";
                tx.execute(
                    "INSERT INTO account(id, item_id, provider_id, source, name, official_name, mask, institution, type, subtype, currency,
                       balance_current, balance_available, credit_limit, balance_as_of, balance_source, liquid, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 'cached', ?16, ?15)",
                    params![
                        id,
                        batch.item_id,
                        a.provider_id,
                        batch.source,
                        a.name,
                        a.official_name,
                        a.mask,
                        a.institution,
                        a.kind,
                        a.subtype,
                        a.currency,
                        a.balance_current,
                        a.balance_available,
                        a.credit_limit,
                        now,
                        liquid
                    ],
                )?;
                id
            }
        };
        if let Some(b) = a.balance_current {
            tx.execute(
                "INSERT INTO balance_snapshot(account_id, date, balance) VALUES (?1, ?2, ?3)
                 ON CONFLICT(account_id, date) DO UPDATE SET balance = excluded.balance",
                params![id, balance_date, b],
            )?;
        }
        report.accounts += 1;
    }

    let account_id = |tx: &Connection, pid: &str| -> Result<Option<String>> {
        if batch.accounts_are_internal {
            return Ok(tx.query_row("SELECT id FROM account WHERE id = ?1", [pid], |r| r.get(0)).optional()?);
        }
        Ok(tx.query_row("SELECT id FROM account WHERE provider_id = ?1", [pid], |r| r.get(0)).optional()?)
    };

    let mut touched: HashSet<i64> = HashSet::new();
    for (t, is_modified) in batch.added.iter().map(|t| (t, false)).chain(batch.modified.iter().map(|t| (t, true))) {
        let Some(acc) = account_id(tx, &t.account_provider_id)? else {
            tracing::warn!("skipping a transaction for an unknown account");
            continue;
        };
        let raw: Option<i64> = tx
            .query_row("SELECT id FROM txn_raw WHERE source = ?1 AND provider_id = ?2", params![batch.source, t.provider_id], |r| r.get(0))
            .optional()?;
        if raw.is_some() && batch.skip_existing {
            report.duplicates += 1;
            continue;
        }
        let raw_id = match raw {
            Some(raw_id) => {
                tx.execute(
                    "UPDATE txn_raw SET account_id = ?2, date = ?3, authorized_date = ?4, amount = ?5, currency = ?6, description = ?7,
                     merchant_name = ?8, provider_category = ?9, provider_confidence = ?10, payment_channel = ?11, pending = ?12,
                     pending_provider_id = ?13 WHERE id = ?1",
                    params![
                        raw_id,
                        acc,
                        t.date,
                        t.authorized_date,
                        t.amount,
                        t.currency,
                        t.description,
                        t.merchant_name,
                        t.provider_category,
                        t.provider_confidence,
                        t.payment_channel,
                        t.pending,
                        t.pending_provider_id
                    ],
                )?;
                report.modified += 1;
                raw_id
            }
            None => {
                tx.execute(
                    "INSERT INTO txn_raw(source, provider_id, account_id, date, authorized_date, amount, currency, description, merchant_name,
                       provider_category, provider_confidence, payment_channel, pending, pending_provider_id, imported_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                    params![
                        batch.source,
                        t.provider_id,
                        acc,
                        t.date,
                        t.authorized_date,
                        t.amount,
                        t.currency,
                        t.description,
                        t.merchant_name,
                        t.provider_category,
                        t.provider_confidence,
                        t.payment_channel,
                        t.pending,
                        t.pending_provider_id,
                        now
                    ],
                )?;
                if is_modified {
                    report.modified += 1;
                } else {
                    report.added += 1;
                }
                tx.last_insert_rowid()
            }
        };

        // The user row: already linked, or the pending row this posted transaction replaces, or new.
        let mut txn_id: Option<i64> = tx.query_row("SELECT id FROM txn WHERE raw_id = ?1", [raw_id], |r| r.get(0)).optional()?;
        if txn_id.is_none()
            && let Some(pending) = &t.pending_provider_id
        {
            txn_id = tx
                .query_row(
                    "SELECT t.id FROM txn t JOIN txn_raw r ON r.id = t.raw_id WHERE r.source = ?1 AND r.provider_id = ?2",
                    params![batch.source, pending],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(id) = txn_id {
                tx.execute("UPDATE txn SET raw_id = ?2 WHERE id = ?1", params![id, raw_id])?;
            }
        }
        let id = match txn_id {
            Some(id) => {
                let old_amount: i64 = tx.query_row("SELECT amount FROM txn WHERE id = ?1", [id], |r| r.get(0))?;
                tx.execute(
                    "UPDATE txn SET account_id = ?2, date = ?3, amount = ?4, description = ?5, pending = ?6, deleted = 0, updated_at = ?7 WHERE id = ?1",
                    params![id, acc, t.date, t.amount, t.description, t.pending, now],
                )?;
                if old_amount != t.amount {
                    flag_split_mismatch(tx, id)?;
                }
                id
            }
            None => {
                tx.execute(
                    "INSERT INTO txn(raw_id, account_id, date, amount, description, kind, pending, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, 'expense', ?6, ?7, ?7)",
                    params![raw_id, acc, t.date, t.amount, t.description, t.pending, now],
                )?;
                tx.last_insert_rowid()
            }
        };
        touched.insert(id);
    }

    for pid in &batch.removed {
        let raw: Option<i64> = tx
            .query_row("SELECT id FROM txn_raw WHERE source = ?1 AND provider_id = ?2", params![batch.source, pid], |r| r.get(0))
            .optional()?;
        let Some(raw_id) = raw else { continue };
        // A pending row already re-pointed to its posted record no longer references this raw id.
        tx.execute("UPDATE txn SET deleted = 1, raw_id = NULL, updated_at = ?2 WHERE raw_id = ?1", params![raw_id, now])?;
        tx.execute("DELETE FROM txn_raw WHERE id = ?1", [raw_id])?;
        report.removed += 1;
    }

    for s in &batch.securities {
        tx.execute(
            "INSERT INTO security(id, name, ticker, type, close_price, close_price_as_of, currency) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, ticker = excluded.ticker, type = excluded.type,
               close_price = excluded.close_price, close_price_as_of = excluded.close_price_as_of, currency = excluded.currency",
            params![s.id, s.name, s.ticker, s.kind, s.close_price, s.close_price_as_of, s.currency],
        )?;
    }
    let mut cleared: HashSet<String> = HashSet::new();
    for h in &batch.holdings {
        let Some(acc) = account_id(tx, &h.account_provider_id)? else { continue };
        if cleared.insert(acc.clone()) {
            tx.execute("DELETE FROM holding WHERE account_id = ?1", [&acc])?;
        }
        tx.execute(
            "INSERT OR REPLACE INTO holding(account_id, security_id, quantity, price, value, cost_basis, as_of) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![acc, h.security_id, h.quantity, h.price, h.value, h.cost_basis, balance_date],
        )?;
    }
    for i in &batch.inv_txns {
        let Some(acc) = account_id(tx, &i.account_provider_id)? else { continue };
        tx.execute(
            "INSERT INTO inv_txn(id, account_id, security_id, date, name, type, subtype, quantity, price, amount, fees)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET date = excluded.date, name = excluded.name, type = excluded.type, subtype = excluded.subtype,
               quantity = excluded.quantity, price = excluded.price, amount = excluded.amount, fees = excluded.fees",
            params![i.provider_id, acc, i.security_id, i.date, i.name, i.kind, i.subtype, i.quantity, i.price, i.amount, i.fees],
        )?;
    }
    for d in &batch.debts {
        let Some(acc) = account_id(tx, &d.account_provider_id)? else { continue };
        // Terms the user typed in by hand are not overwritten by the provider.
        tx.execute(
            "INSERT INTO debt_terms(account_id, apr_bp, min_payment, next_due, last_payment, last_payment_date, original_principal, maturity_date, source)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'plaid')
             ON CONFLICT(account_id) DO UPDATE SET apr_bp = excluded.apr_bp, min_payment = excluded.min_payment, next_due = excluded.next_due,
               last_payment = excluded.last_payment, last_payment_date = excluded.last_payment_date,
               original_principal = excluded.original_principal, maturity_date = excluded.maturity_date
             WHERE debt_terms.source != 'manual'",
            params![acc, d.apr_bp, d.min_payment, d.next_due, d.last_payment, d.last_payment_date, d.original_principal, d.maturity_date],
        )?;
    }

    let ids: Vec<i64> = touched.into_iter().collect();
    crate::categorize::classify(tx, Some(&ids))?;
    crate::transfers::match_transfers(tx, Some(&ids))?;
    Ok(report)
}

/// Marks a split transaction whose parts no longer add up to its amount (e.g. a tip posted later).
pub fn flag_split_mismatch(conn: &Connection, txn_id: i64) -> Result<()> {
    let (amount, parts, n): (i64, i64, i64) = conn.query_row(
        "SELECT t.amount, COALESCE(SUM(s.amount), 0), COUNT(s.id) FROM txn t LEFT JOIN split s ON s.txn_id = t.id WHERE t.id = ?1",
        [txn_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let review: Option<String> = conn.query_row("SELECT review FROM txn WHERE id = ?1", [txn_id], |r| r.get(0))?;
    let mut flags: Vec<&str> = review.as_deref().unwrap_or_default().split(',').filter(|f| !f.is_empty() && *f != "split").collect();
    if n > 0 && parts != amount {
        flags.push("split");
    }
    let review = if flags.is_empty() { None } else { Some(flags.join(",")) };
    conn.execute("UPDATE txn SET review = ?2 WHERE id = ?1", params![txn_id, review])?;
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub fn acct(pid: &str, kind: &str, bal: i64) -> IngestAccount {
        IngestAccount {
            provider_id: pid.into(),
            name: pid.into(),
            kind: kind.into(),
            currency: "USD".into(),
            balance_current: Some(bal),
            ..Default::default()
        }
    }

    pub fn t(pid: &str, acc: &str, date: &str, amount: i64, desc: &str, pfc: Option<&str>) -> IngestTxn {
        IngestTxn {
            provider_id: pid.into(),
            account_provider_id: acc.into(),
            date: date.into(),
            amount,
            currency: "USD".into(),
            description: desc.into(),
            provider_category: pfc.map(Into::into),
            ..Default::default()
        }
    }

    fn batch(added: Vec<IngestTxn>, modified: Vec<IngestTxn>, removed: Vec<&str>) -> IngestBatch {
        IngestBatch {
            source: "plaid".into(),
            accounts: vec![acct("chk", "depository", 100_000), acct("card", "credit", 5_000)],
            added,
            modified,
            removed: removed.into_iter().map(Into::into).collect(),
            ..Default::default()
        }
    }

    #[test]
    fn pending_to_posted_keeps_overrides() {
        let (_d, mut conn) = crate::db::test_db();
        let mut p = t("p1", "card", "2026-03-01", -4200, "STARBUCKS 123", Some("FOOD_AND_DRINK_COFFEE"));
        p.pending = true;
        apply(&mut conn, &batch(vec![p], vec![], vec![])).unwrap();
        let id: i64 = conn.query_row("SELECT id FROM txn", [], |r| r.get(0)).unwrap();
        conn.execute("UPDATE txn SET notes = 'team coffee', category_id = (SELECT id FROM category WHERE system='restaurants'), category_source='manual' WHERE id = ?1", [id]).unwrap();

        // Posted with a tip, in the same update as the pending removal.
        let mut posted = t("t1", "card", "2026-03-02", -5000, "STARBUCKS 123", Some("FOOD_AND_DRINK_COFFEE"));
        posted.pending_provider_id = Some("p1".into());
        let r = apply(&mut conn, &batch(vec![posted], vec![], vec!["p1"])).unwrap();
        assert_eq!((r.added, r.removed), (1, 1));
        let (n, nid, amount, notes, pending, cat_src): (i64, i64, i64, String, bool, String) = conn
            .query_row("SELECT count(*) OVER (), id, amount, notes, pending, category_source FROM txn WHERE deleted = 0", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
            })
            .unwrap();
        assert_eq!((n, nid, amount, notes.as_str(), pending, cat_src.as_str()), (1, id, -5000, "team coffee", false, "manual"));
    }

    #[test]
    fn modified_and_removed_and_atomicity() {
        let (_d, mut conn) = crate::db::test_db();
        apply(
            &mut conn,
            &batch(
                vec![t("a", "chk", "2026-03-01", -1000, "SHELL OIL 1", None), t("b", "chk", "2026-03-01", -2000, "X", None)],
                vec![],
                vec![],
            ),
        )
        .unwrap();
        apply(&mut conn, &batch(vec![], vec![t("a", "chk", "2026-03-01", -1100, "SHELL OIL 1", None)], vec!["b"])).unwrap();
        let live: Vec<i64> = conn
            .prepare("SELECT amount FROM txn WHERE deleted = 0")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(live, vec![-1100]);
        // A batch that fails midway (here: a trigger aborts the second insert) writes nothing at all.
        let before: i64 = conn.query_row("SELECT count(*) FROM txn_raw", [], |r| r.get(0)).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER boom BEFORE INSERT ON txn_raw WHEN NEW.provider_id = 'd' BEGIN SELECT RAISE(ABORT, 'boom'); END;",
        )
        .unwrap();
        let mut bad = batch(vec![t("c", "chk", "2026-03-02", -1, "Y", None), t("d", "chk", "2026-03-02", -1, "Z", None)], vec![], vec![]);
        bad.accounts.push(acct("new-acct", "depository", 1));
        assert!(apply(&mut conn, &bad).is_err());
        let after: i64 = conn.query_row("SELECT count(*) FROM txn_raw", [], |r| r.get(0)).unwrap();
        let accounts: i64 = conn.query_row("SELECT count(*) FROM account", [], |r| r.get(0)).unwrap();
        assert_eq!(accounts, 2);
        assert_eq!(before, after, "nothing from the failed batch was written");
    }

    #[test]
    fn reimport_is_a_duplicate_not_a_copy() {
        let (_d, mut conn) = crate::db::test_db();
        let mut b = batch(vec![t("f1", "chk", "2026-03-01", -1000, "COFFEE", None)], vec![], vec![]);
        b.source = "csv".into();
        b.skip_existing = true;
        assert_eq!(apply(&mut conn, &b).unwrap().added, 1);
        let r = apply(&mut conn, &b).unwrap();
        assert_eq!((r.added, r.duplicates), (0, 1));
    }
}
