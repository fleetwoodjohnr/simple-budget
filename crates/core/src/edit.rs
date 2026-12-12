//! User edits. Every function validates its input (the webview is untrusted) and writes atomically.

use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;

use crate::categorize::{self, KINDS};
use crate::views::{DOC_KINDS, Doc};
use crate::{Error, Result};

fn invalid<T>(msg: &str) -> Result<T> {
    Err(Error::Invalid(msg.into()))
}

fn check_date(d: &str) -> Result<()> {
    chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").map(|_| ()).map_err(|_| Error::Invalid("Dates must be YYYY-MM-DD.".into()))
}

fn check_text(s: &str, max: usize, what: &str) -> Result<()> {
    if s.chars().count() > max {
        return Err(Error::Invalid(format!("{what} is too long (at most {max} characters).")));
    }
    Ok(())
}

fn check_name(s: &str, what: &str) -> Result<String> {
    let s = s.trim();
    if s.is_empty() {
        return Err(Error::Invalid(format!("{what} can't be empty.")));
    }
    check_text(s, 120, what)?;
    Ok(s.to_string())
}

// ---------- documents ----------

pub fn save_doc(conn: &Connection, d: &Doc) -> Result<Doc> {
    if !DOC_KINDS.contains(&d.kind.as_str()) {
        return invalid("Unknown document type.");
    }
    let name = check_name(&d.name, "The name")?;
    let body = serde_json::to_string(&d.body).map_err(|e| Error::Invalid(e.to_string()))?;
    if body.len() > 2 * 1024 * 1024 {
        return invalid("This is too large to save (2 MB at most).");
    }
    let id = if d.id.is_empty() { uuid::Uuid::new_v4().to_string() } else { check_name(&d.id, "The id")? };
    let now = crate::now_iso();
    conn.execute(
        "INSERT INTO doc(id, kind, name, body, sort, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, body = excluded.body, sort = excluded.sort, updated_at = excluded.updated_at
         WHERE doc.kind = excluded.kind",
        params![id, d.kind, name, body, d.sort, now],
    )?;
    Ok(Doc { id, name, updated_at: now, ..d.clone() })
}

pub fn delete_doc(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("DELETE FROM doc WHERE id = ?1", [id])?;
    Ok(())
}

// ---------- transactions ----------

#[derive(Debug, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    /// Only these transactions.
    This,
    /// Every transaction of the same merchant, now.
    Matching,
    /// These, and the merchant's future transactions.
    Future,
    /// These, the merchant's future transactions, and its past automatically-categorized ones.
    Retroactive,
}

fn exists_category(conn: &Connection, id: i64) -> Result<()> {
    conn.query_row("SELECT 1 FROM category WHERE id = ?1", [id], |_| Ok(())).optional()?.ok_or(Error::NotFound)
}

/// Sets the category of `ids`. Repeated manual choices teach merchant memory: once two of a merchant's
/// transactions were set to the same category by hand, new ones of that merchant follow.
pub fn set_category(conn: &Connection, ids: &[i64], category: i64, scope: Scope) -> Result<usize> {
    exists_category(conn, category)?;
    let tx = conn.unchecked_transaction()?;
    let now = crate::now_iso();
    let mut st = tx.prepare_cached("UPDATE txn SET category_id = ?2, category_source = 'manual', updated_at = ?3 WHERE id = ?1")?;
    let mut changed = 0;
    for id in ids {
        changed += st.execute(params![id, category, now])?;
    }
    drop(st);
    let merchants: Vec<i64> = {
        let mut st = tx.prepare("SELECT DISTINCT merchant_id FROM txn WHERE id = ?1 AND merchant_id IS NOT NULL")?;
        let mut v = Vec::new();
        for id in ids {
            if let Some(m) = st.query_row([id], |r| r.get(0)).optional()?
                && !v.contains(&m)
            {
                v.push(m);
            }
        }
        v
    };
    for m in &merchants {
        match scope {
            Scope::This => {
                let n: i64 = tx.query_row(
                    "SELECT count(*) FROM txn WHERE merchant_id = ?1 AND category_id = ?2 AND category_source = 'manual' AND deleted = 0",
                    params![m, category],
                    |r| r.get(0),
                )?;
                if n >= 2 {
                    tx.execute("UPDATE merchant SET category_id = ?2 WHERE id = ?1 AND category_id IS NULL", params![m, category])?;
                }
            }
            Scope::Matching => {
                changed += tx.execute(
                    "UPDATE txn SET category_id = ?2, category_source = 'manual', updated_at = ?3 WHERE merchant_id = ?1 AND deleted = 0 AND category_id IS NOT ?2",
                    params![m, category, now],
                )?;
            }
            Scope::Future | Scope::Retroactive => {
                tx.execute("UPDATE merchant SET category_id = ?2 WHERE id = ?1", params![m, category])?;
            }
        }
        if scope == Scope::Retroactive {
            let ids: Vec<i64> = tx
                .prepare("SELECT id FROM txn WHERE merchant_id = ?1 AND category_source != 'manual' AND deleted = 0")?
                .query_map([m], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            categorize::classify(&tx, Some(&ids))?;
            changed += ids.len();
        }
    }
    // The kind follows the new category (unless the user set the kind by hand).
    categorize::classify(&tx, Some(ids))?;
    tx.commit()?;
    Ok(changed)
}

/// Puts transactions back on automatic categorization.
pub fn reset_category(conn: &Connection, ids: &[i64]) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for id in ids {
        tx.execute("UPDATE txn SET category_source = 'none' WHERE id = ?1", [id])?;
    }
    categorize::classify(&tx, Some(ids))?;
    tx.commit()?;
    Ok(())
}

pub fn set_kind(conn: &Connection, ids: &[i64], kind: Option<&str>) -> Result<()> {
    if let Some(k) = kind
        && !KINDS.contains(&k)
    {
        return invalid("Unknown transaction type.");
    }
    let tx = conn.unchecked_transaction()?;
    for id in ids {
        match kind {
            Some(k) => tx.execute(
                "UPDATE txn SET kind = ?2, kind_source = 'manual', updated_at = ?3 WHERE id = ?1",
                params![id, k, crate::now_iso()],
            )?,
            None => tx.execute("UPDATE txn SET kind_source = 'auto' WHERE id = ?1", [id])?,
        };
    }
    if kind.is_none() {
        categorize::classify(&tx, Some(ids))?;
    }
    tx.commit()?;
    Ok(())
}

/// Renames the merchant of these transactions (creating or reusing a merchant by that name).
pub fn set_merchant(conn: &Connection, ids: &[i64], name: Option<&str>) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    match name {
        Some(n) => {
            let n = check_name(n, "The merchant name")?;
            tx.execute("INSERT OR IGNORE INTO merchant(name) VALUES (?1)", [&n])?;
            let mid: i64 = tx.query_row("SELECT id FROM merchant WHERE name = ?1", [&n], |r| r.get(0))?;
            for id in ids {
                tx.execute("UPDATE txn SET merchant_id = ?2, merchant_source = 'manual' WHERE id = ?1", params![id, mid])?;
            }
        }
        None => {
            for id in ids {
                tx.execute("UPDATE txn SET merchant_source = 'auto' WHERE id = ?1", [id])?;
            }
        }
    }
    categorize::classify(&tx, Some(ids))?;
    tx.commit()?;
    Ok(())
}

pub fn set_notes(conn: &Connection, id: i64, notes: &str) -> Result<()> {
    check_text(notes, 4000, "The note")?;
    let v = if notes.trim().is_empty() { None } else { Some(notes) };
    conn.execute("UPDATE txn SET notes = ?2, updated_at = ?3 WHERE id = ?1", params![id, v, crate::now_iso()])?;
    Ok(())
}

pub fn set_excluded(conn: &Connection, ids: &[i64], excluded: bool) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for id in ids {
        tx.execute("UPDATE txn SET excluded = ?2 WHERE id = ?1", params![id, excluded])?;
    }
    tx.commit()?;
    Ok(())
}

/// "Leave out of budgets while pending": counts again once the bank posts it.
pub fn set_hold_excluded(conn: &Connection, ids: &[i64], hold: bool) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for id in ids {
        tx.execute("UPDATE txn SET hold_excluded = ?2 WHERE id = ?1", params![id, hold])?;
    }
    tx.commit()?;
    Ok(())
}

pub fn set_tags(conn: &Connection, ids: &[i64], add: &[i64], remove: &[i64]) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for id in ids {
        for t in add {
            tx.execute("INSERT OR IGNORE INTO txn_tag(txn_id, tag_id) SELECT ?1, id FROM tag WHERE id = ?2", params![id, t])?;
        }
        for t in remove {
            tx.execute("DELETE FROM txn_tag WHERE txn_id = ?1 AND tag_id = ?2", params![id, t])?;
        }
    }
    tx.commit()?;
    Ok(())
}

pub fn create_tag(conn: &Connection, name: &str, color: Option<&str>) -> Result<i64> {
    let name = check_name(name, "The tag name")?;
    conn.execute("INSERT INTO tag(name, color) VALUES (?1, ?2) ON CONFLICT(name) DO NOTHING", params![name, color])?;
    Ok(conn.query_row("SELECT id FROM tag WHERE name = ?1", [&name], |r| r.get(0))?)
}

pub fn delete_tag(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM tag WHERE id = ?1", [id])?;
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitLine {
    pub category_id: Option<i64>,
    pub amount: i64,
    pub memo: Option<String>,
}

/// Replaces a transaction's split lines. They must add up exactly to the transaction amount (or be empty).
pub fn set_splits(conn: &Connection, id: i64, lines: &[SplitLine]) -> Result<()> {
    let amount: i64 = conn.query_row("SELECT amount FROM txn WHERE id = ?1", [id], |r| r.get(0)).optional()?.ok_or(Error::NotFound)?;
    if !lines.is_empty() {
        if lines.len() < 2 || lines.len() > 50 {
            return invalid("A split needs between 2 and 50 lines.");
        }
        let total: i64 = lines.iter().map(|l| l.amount).sum();
        if total != amount {
            return Err(Error::Invalid(format!(
                "The split lines add up to {}, but the transaction is {}.",
                crate::money::to_decimal(total, 2),
                crate::money::to_decimal(amount, 2)
            )));
        }
        if lines.iter().any(|l| l.amount == 0 || l.amount.signum() != amount.signum()) {
            return invalid("Every split line needs an amount with the same sign as the transaction.");
        }
        for l in lines {
            if let Some(c) = l.category_id {
                exists_category(conn, c)?;
            }
            check_text(l.memo.as_deref().unwrap_or_default(), 200, "A split memo")?;
        }
    }
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM split WHERE txn_id = ?1", [id])?;
    for l in lines {
        tx.execute(
            "INSERT INTO split(txn_id, category_id, amount, memo) VALUES (?1, ?2, ?3, ?4)",
            params![id, l.category_id, l.amount, l.memo],
        )?;
    }
    crate::ingest::flag_split_mismatch(&tx, id)?;
    tx.commit()?;
    Ok(())
}

/// (id, category, amount, memo)
pub type SplitRow = (i64, Option<i64>, i64, Option<String>);

pub fn splits(conn: &Connection, id: i64) -> Result<Vec<SplitRow>> {
    let mut st = conn.prepare("SELECT id, category_id, amount, memo FROM split WHERE txn_id = ?1 ORDER BY id")?;
    let rows = st.query_map([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualTxn {
    pub account_id: String,
    pub date: String,
    pub amount: i64,
    pub description: String,
    pub category_id: Option<i64>,
    pub notes: Option<String>,
}

/// A hand-entered transaction (cash, or an account without a connection).
pub fn create_txn(conn: &Connection, m: &ManualTxn) -> Result<i64> {
    check_date(&m.date)?;
    let desc = check_name(&m.description, "The description")?;
    if m.amount == 0 || m.amount.abs() > 100_000_000_000 {
        return invalid("Enter a non-zero amount.");
    }
    conn.query_row("SELECT 1 FROM account WHERE id = ?1", [&m.account_id], |_| Ok(())).optional()?.ok_or(Error::NotFound)?;
    let now = crate::now_iso();
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO txn(account_id, date, amount, description, kind, manual, notes, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'expense', 1, ?5, ?6, ?6)",
        params![m.account_id, m.date, m.amount, desc, m.notes, now],
    )?;
    let id = tx.last_insert_rowid();
    if let Some(c) = m.category_id {
        exists_category(&tx, c)?;
        tx.execute("UPDATE txn SET category_id = ?2, category_source = 'manual' WHERE id = ?1", params![id, c])?;
    }
    categorize::classify(&tx, Some(&[id]))?;
    crate::transfers::match_transfers(&tx, Some(&[id]))?;
    tx.commit()?;
    Ok(id)
}

/// Edits the provider fields of a hand-entered transaction (imported and synced ones keep the bank's values).
pub fn edit_manual(conn: &Connection, id: i64, m: &ManualTxn) -> Result<()> {
    check_date(&m.date)?;
    let desc = check_name(&m.description, "The description")?;
    let manual: bool = conn.query_row("SELECT manual FROM txn WHERE id = ?1", [id], |r| r.get(0)).optional()?.ok_or(Error::NotFound)?;
    if !manual {
        return invalid("Only transactions you entered by hand can have their date, amount or description changed.");
    }
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "UPDATE txn SET account_id = ?2, date = ?3, amount = ?4, description = ?5, updated_at = ?6 WHERE id = ?1",
        params![id, m.account_id, m.date, m.amount, desc, crate::now_iso()],
    )?;
    crate::ingest::flag_split_mismatch(&tx, id)?;
    categorize::classify(&tx, Some(&[id]))?;
    tx.commit()?;
    Ok(())
}

pub fn delete_manual(conn: &Connection, id: i64) -> Result<()> {
    let n = conn.execute("DELETE FROM txn WHERE id = ?1 AND manual = 1", [id])?;
    if n == 0 {
        return invalid("Only transactions you entered by hand can be deleted. Exclude a bank transaction instead.");
    }
    Ok(())
}

/// Clears a review flag the user has looked at (e.g. "not a duplicate").
pub fn dismiss_review(conn: &Connection, ids: &[i64], flag: &str) -> Result<()> {
    for id in ids {
        crate::transfers::remove_flag(conn, *id, flag)?;
    }
    Ok(())
}

// ---------- attachments ----------

const MAX_ATTACHMENT: usize = 15 * 1024 * 1024;

fn sniff(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [0xFF, 0xD8, 0xFF, ..] => Some("image/jpeg"),
        [b'%', b'P', b'D', b'F', ..] => Some("application/pdf"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        _ => None,
    }
}

/// Stores a receipt inside the encrypted database. The type is decided by the file's bytes, not its name.
pub fn add_attachment(conn: &Connection, txn_id: i64, name: &str, bytes: &[u8]) -> Result<i64> {
    if bytes.len() > MAX_ATTACHMENT {
        return invalid("Receipts can be at most 15 MB.");
    }
    let mime = sniff(bytes).ok_or_else(|| Error::Invalid("Receipts must be PNG, JPEG, WebP, GIF or PDF files.".into()))?;
    let name: String = name.chars().filter(|c| !c.is_control() && *c != '/' && *c != '\\').take(120).collect();
    conn.query_row("SELECT 1 FROM txn WHERE id = ?1", [txn_id], |_| Ok(())).optional()?.ok_or(Error::NotFound)?;
    conn.execute(
        "INSERT INTO attachment(txn_id, name, mime, size, data, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![txn_id, if name.is_empty() { "receipt" } else { &name }, mime, bytes.len() as i64, bytes, crate::now_iso()],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn attachments(conn: &Connection, txn_id: i64) -> Result<Vec<(i64, String, String, i64)>> {
    let mut st = conn.prepare("SELECT id, name, mime, size FROM attachment WHERE txn_id = ?1 ORDER BY id")?;
    let rows = st.query_map([txn_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn attachment(conn: &Connection, id: i64) -> Result<(String, String, Vec<u8>)> {
    conn.query_row("SELECT name, mime, data FROM attachment WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?
        .ok_or(Error::NotFound)
}

pub fn delete_attachment(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM attachment WHERE id = ?1", [id])?;
    Ok(())
}

// ---------- accounts ----------

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewAccount {
    pub name: String,
    /// depository | credit | loan | investment | property | other
    pub kind: String,
    pub subtype: Option<String>,
    pub institution: Option<String>,
    pub balance: i64,
    pub liquid: bool,
}

const ACCOUNT_KINDS: &[&str] = &["depository", "credit", "loan", "investment", "property", "other"];

pub fn create_account(conn: &Connection, a: &NewAccount) -> Result<String> {
    let name = check_name(&a.name, "The account name")?;
    if !ACCOUNT_KINDS.contains(&a.kind.as_str()) {
        return invalid("Unknown account type.");
    }
    let id = uuid::Uuid::new_v4().to_string();
    let now = crate::now_iso();
    conn.execute(
        "INSERT INTO account(id, source, name, institution, type, subtype, balance_current, balance_as_of, balance_source, liquid, created_at)
         VALUES (?1, 'manual', ?2, ?3, ?4, ?5, ?6, ?7, 'manual', ?8, ?7)",
        params![id, name, a.institution, a.kind, a.subtype, a.balance, now, a.liquid],
    )?;
    set_balance(conn, &id, &crate::today().to_string(), a.balance)?;
    Ok(id)
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AccountPatch {
    pub name: Option<String>,
    pub hidden: Option<bool>,
    pub liquid: Option<bool>,
    pub closed: Option<bool>,
    pub sort: Option<i64>,
}

pub fn update_account(conn: &Connection, id: &str, p: &AccountPatch) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    if let Some(n) = &p.name {
        tx.execute("UPDATE account SET name = ?2 WHERE id = ?1", params![id, check_name(n, "The account name")?])?;
    }
    for (col, v) in [("hidden", p.hidden), ("liquid", p.liquid), ("closed", p.closed)] {
        if let Some(v) = v {
            tx.execute(&format!("UPDATE account SET {col} = ?2 WHERE id = ?1"), params![id, v])?;
        }
    }
    if let Some(s) = p.sort {
        tx.execute("UPDATE account SET sort = ?2 WHERE id = ?1", params![id, s])?;
    }
    tx.commit()?;
    Ok(())
}

/// Records a manually entered balance (manual accounts, property values, loan balances).
pub fn set_balance(conn: &Connection, id: &str, date: &str, balance: i64) -> Result<()> {
    check_date(date)?;
    let source: String =
        conn.query_row("SELECT source FROM account WHERE id = ?1", [id], |r| r.get(0)).optional()?.ok_or(Error::NotFound)?;
    conn.execute(
        "INSERT INTO balance_snapshot(account_id, date, balance) VALUES (?1, ?2, ?3) ON CONFLICT(account_id, date) DO UPDATE SET balance = excluded.balance",
        params![id, date, balance],
    )?;
    if source != "plaid" {
        // The latest snapshot is the current balance.
        conn.execute(
            "UPDATE account SET balance_current = (SELECT balance FROM balance_snapshot WHERE account_id = ?1 ORDER BY date DESC LIMIT 1),
             balance_as_of = ?2, balance_source = 'manual' WHERE id = ?1",
            params![id, crate::now_iso()],
        )?;
    }
    Ok(())
}

/// Deletes an account and all its transactions. Accounts of a live bank connection are removed with the connection.
pub fn delete_account(conn: &Connection, id: &str) -> Result<()> {
    let item: Option<String> =
        conn.query_row("SELECT item_id FROM account WHERE id = ?1", [id], |r| r.get(0)).optional()?.ok_or(Error::NotFound)?;
    if item.is_some_and(|i| conn.query_row("SELECT 1 FROM item WHERE id = ?1", [i], |_| Ok(())).optional().ok().flatten().is_some()) {
        return invalid(
            "This account belongs to a bank connection. Remove the connection under Settings → Connections, or hide the account.",
        );
    }
    conn.execute("DELETE FROM account WHERE id = ?1", [id])?;
    Ok(())
}

pub fn save_debt_terms(conn: &Connection, t: &crate::views::DebtTermsView) -> Result<()> {
    if t.apr_bp.is_some_and(|a| !(0..=10_000).contains(&a)) {
        return invalid("The APR must be between 0% and 100%.");
    }
    if let Some(d) = &t.next_due {
        check_date(d)?;
    }
    conn.execute(
        "INSERT INTO debt_terms(account_id, apr_bp, min_payment, due_day, next_due, original_principal, maturity_date, source)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'manual')
         ON CONFLICT(account_id) DO UPDATE SET apr_bp = excluded.apr_bp, min_payment = excluded.min_payment, due_day = excluded.due_day,
           next_due = excluded.next_due, original_principal = excluded.original_principal, maturity_date = excluded.maturity_date, source = 'manual'",
        params![t.account_id, t.apr_bp, t.min_payment, t.due_day, t.next_due, t.original_principal, t.maturity_date],
    )?;
    Ok(())
}

// ---------- categories & merchants ----------

pub fn create_category(conn: &Connection, name: &str, parent: Option<i64>, kind: &str) -> Result<i64> {
    let name = check_name(name, "The category name")?;
    if !["expense", "income", "transfer"].contains(&kind) {
        return invalid("Unknown category type.");
    }
    if let Some(p) = parent {
        exists_category(conn, p)?;
    }
    let sort: i64 = conn.query_row("SELECT COALESCE(MAX(sort), 0) + 1 FROM category", [], |r| r.get(0))?;
    conn.execute("INSERT INTO category(parent_id, name, kind, sort) VALUES (?1, ?2, ?3, ?4)", params![parent, name, kind, sort])?;
    Ok(conn.last_insert_rowid())
}

/// Lets a patch tell "absent" (unchanged) from `null` (clear it).
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(d: D) -> std::result::Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CategoryPatch {
    pub name: Option<String>,
    #[serde(deserialize_with = "present")]
    pub parent_id: Option<Option<i64>>,
    pub essential: Option<bool>,
    pub hidden: Option<bool>,
    #[serde(deserialize_with = "present")]
    pub color: Option<Option<String>>,
    pub sort: Option<i64>,
}

pub fn update_category(conn: &Connection, id: i64, p: &CategoryPatch) -> Result<()> {
    exists_category(conn, id)?;
    let tx = conn.unchecked_transaction()?;
    if let Some(n) = &p.name {
        tx.execute("UPDATE category SET name = ?2 WHERE id = ?1", params![id, check_name(n, "The category name")?])?;
    }
    if let Some(parent) = p.parent_id {
        // No cycles: the new parent may not be the category or one of its descendants.
        if let Some(pid) = parent {
            let mut cur = Some(pid);
            while let Some(c) = cur {
                if c == id {
                    return invalid("A category can't be inside itself.");
                }
                cur = tx.query_row("SELECT parent_id FROM category WHERE id = ?1", [c], |r| r.get(0)).optional()?.flatten();
            }
        }
        tx.execute("UPDATE category SET parent_id = ?2 WHERE id = ?1", params![id, parent])?;
    }
    if let Some(v) = p.essential {
        tx.execute("UPDATE category SET essential = ?2 WHERE id = ?1", params![id, v])?;
    }
    if let Some(v) = p.hidden {
        tx.execute("UPDATE category SET hidden = ?2 WHERE id = ?1", params![id, v])?;
    }
    if let Some(c) = &p.color {
        if c.as_deref().is_some_and(|c| !(c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit()))) {
            return invalid("Colors are #rrggbb.");
        }
        tx.execute("UPDATE category SET color = ?2 WHERE id = ?1", params![id, c])?;
    }
    if let Some(s) = p.sort {
        tx.execute("UPDATE category SET sort = ?2 WHERE id = ?1", params![id, s])?;
    }
    tx.commit()?;
    Ok(())
}

/// Deletes a custom category; its transactions (and child categories) move to `move_to`.
pub fn delete_category(conn: &Connection, id: i64, move_to: i64) -> Result<()> {
    let system: Option<String> =
        conn.query_row("SELECT system FROM category WHERE id = ?1", [id], |r| r.get(0)).optional()?.ok_or(Error::NotFound)?;
    if system.is_some() {
        return invalid("Built-in categories can be renamed or hidden, not deleted.");
    }
    exists_category(conn, move_to)?;
    if move_to == id {
        return invalid("Choose a different category to move transactions to.");
    }
    let tx = conn.unchecked_transaction()?;
    tx.execute("UPDATE txn SET category_id = ?2 WHERE category_id = ?1", params![id, move_to])?;
    tx.execute("UPDATE split SET category_id = ?2 WHERE category_id = ?1", params![id, move_to])?;
    tx.execute("UPDATE merchant SET category_id = ?2 WHERE category_id = ?1", params![id, move_to])?;
    tx.execute("UPDATE category SET parent_id = (SELECT parent_id FROM category WHERE id = ?1) WHERE parent_id = ?1", [id])?;
    tx.execute("DELETE FROM category WHERE id = ?1", [id])?;
    tx.commit()?;
    Ok(())
}

pub fn rename_merchant(conn: &Connection, id: i64, name: &str) -> Result<()> {
    let name = check_name(name, "The merchant name")?;
    // Renaming onto an existing name merges the two.
    if let Some(other) =
        conn.query_row("SELECT id FROM merchant WHERE name = ?1 AND id != ?2", params![name, id], |r| r.get::<_, i64>(0)).optional()?
    {
        return categorize::merchant::merge(conn, id, other);
    }
    conn.execute("UPDATE merchant SET name = ?2 WHERE id = ?1", params![id, name])?;
    Ok(())
}

pub fn set_merchant_category(conn: &Connection, id: i64, category: Option<i64>) -> Result<()> {
    if let Some(c) = category {
        exists_category(conn, c)?;
    }
    conn.execute("UPDATE merchant SET category_id = ?2 WHERE id = ?1", params![id, category])?;
    Ok(())
}

// ---------- rules ----------

#[derive(Debug, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleView {
    pub id: i64,
    pub name: String,
    pub priority: i64,
    pub enabled: bool,
    pub conditions: serde_json::Value,
    pub actions: serde_json::Value,
}

pub fn rules(conn: &Connection) -> Result<Vec<RuleView>> {
    let mut st = conn.prepare("SELECT id, name, priority, enabled, conditions, actions FROM rule ORDER BY priority DESC, id")?;
    let rows = st.query_map([], |r| {
        let c: String = r.get(4)?;
        let a: String = r.get(5)?;
        Ok(RuleView {
            id: r.get(0)?,
            name: r.get(1)?,
            priority: r.get(2)?,
            enabled: r.get(3)?,
            conditions: serde_json::from_str(&c).unwrap_or_default(),
            actions: serde_json::from_str(&a).unwrap_or_default(),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn save_rule(conn: &Connection, r: &RuleView) -> Result<i64> {
    let name = check_name(&r.name, "The rule name")?;
    let c = r.conditions.to_string();
    let a = r.actions.to_string();
    categorize::rules::compile(r.id, &c, &a)?;
    if r.id > 0 {
        conn.execute(
            "UPDATE rule SET name = ?2, priority = ?3, enabled = ?4, conditions = ?5, actions = ?6 WHERE id = ?1",
            params![r.id, name, r.priority, r.enabled, c, a],
        )?;
        Ok(r.id)
    } else {
        conn.execute(
            "INSERT INTO rule(name, priority, enabled, conditions, actions, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![name, r.priority, r.enabled, c, a, crate::now_iso()],
        )?;
        Ok(conn.last_insert_rowid())
    }
}

pub fn delete_rule(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM rule WHERE id = ?1", [id])?;
    Ok(())
}

/// Transactions a draft rule would match (up to `limit`), without changing anything.
/// (id, date, merchant or description, amount)
pub type Sample = (i64, String, String, i64);

/// How many transactions a rule's conditions match, with the most recent `limit` of them as
/// (id, date, merchant or description, amount).
pub fn preview_rule(conn: &Connection, conditions: &serde_json::Value, limit: usize) -> Result<(usize, Vec<Sample>)> {
    let rule = categorize::rules::compile(0, &conditions.to_string(), "{}")?;
    let mut st = conn.prepare(
        "SELECT t.id, t.description, m.name, t.amount, t.account_id, a.institution, t.kind, t.date, t.category_id,
                (SELECT frequency FROM recurring WHERE merchant_id = t.merchant_id AND status != 'dismissed' LIMIT 1)
         FROM txn t JOIN account a ON a.id = t.account_id LEFT JOIN merchant m ON m.id = t.merchant_id WHERE t.deleted = 0 ORDER BY t.date DESC",
    )?;
    let mut q = st.query([])?;
    let (mut n, mut ids) = (0, Vec::new());
    while let Some(r) = q.next()? {
        let (desc, merchant, account, inst, kind, date): (String, Option<String>, String, Option<String>, String, String) =
            (r.get(1)?, r.get(2)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?);
        let recurring: Option<String> = r.get(9)?;
        let ctx = categorize::rules::Ctx {
            description: &desc,
            merchant: merchant.as_deref(),
            amount: r.get(3)?,
            account_id: &account,
            institution: inst.as_deref(),
            kind: &kind,
            date: &date,
            category_id: r.get(8)?,
            recurring: recurring.as_deref(),
        };
        if rule.matches(&ctx) {
            n += 1;
            if ids.len() < limit {
                ids.push((r.get(0)?, date.clone(), merchant.clone().unwrap_or_else(|| desc.clone()), r.get(3)?));
            }
        }
    }
    Ok((n, ids))
}

/// Re-runs categorization (rules, memory, provider) over every automatically-categorized transaction.
pub fn apply_rules_to_history(conn: &Connection) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    categorize::classify(&tx, None)?;
    tx.commit()?;
    Ok(())
}

// ---------- recurring ----------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurringEdit {
    pub id: i64,
    pub name: String,
    pub frequency: String,
    pub amount: i64,
    pub next_date: Option<String>,
    pub kind: String,
    pub status: String,
    pub account_id: Option<String>,
    pub category_id: Option<i64>,
}

pub fn save_recurring(conn: &Connection, r: &RecurringEdit) -> Result<i64> {
    let name = check_name(&r.name, "The name")?;
    if !["weekly", "biweekly", "semimonthly", "monthly", "quarterly", "semiannual", "annual"].contains(&r.frequency.as_str()) {
        return invalid("Unknown frequency.");
    }
    if !["subscription", "bill", "income", "loan", "transfer", "other"].contains(&r.kind.as_str())
        || !["detected", "confirmed", "dismissed"].contains(&r.status.as_str())
    {
        return invalid("Unknown type or status.");
    }
    if let Some(d) = &r.next_date {
        check_date(d)?;
    }
    let now = crate::now_iso();
    if r.id > 0 {
        // Editing a detected series makes it the user's: detection no longer overwrites it.
        conn.execute(
            "UPDATE recurring SET name = ?2, frequency = ?3, amount = ?4, next_date = ?5, kind = ?6, status = ?7, account_id = ?8, category_id = ?9,
             source = CASE WHEN status = ?7 AND (name != ?2 OR frequency != ?3 OR amount != ?4 OR next_date IS NOT ?5 OR kind != ?6) THEN 'manual' ELSE source END,
             updated_at = ?10 WHERE id = ?1",
            params![r.id, name, r.frequency, r.amount, r.next_date, r.kind, r.status, r.account_id, r.category_id, now],
        )?;
        Ok(r.id)
    } else {
        conn.execute(
            "INSERT INTO recurring(name, frequency, amount, next_date, kind, status, source, account_id, category_id, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'confirmed', 'manual', ?6, ?7, ?8)",
            params![name, r.frequency, r.amount, r.next_date, r.kind, r.account_id, r.category_id, now],
        )?;
        Ok(conn.last_insert_rowid())
    }
}

pub fn delete_recurring(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM recurring WHERE id = ?1", [id])?;
    Ok(())
}

pub fn mark_notifications_read(conn: &Connection, ids: Option<&[i64]>) -> Result<()> {
    match ids {
        None => conn.execute("UPDATE notification SET read = 1", [])?,
        Some(ids) => {
            ids.iter().map(|id| conn.execute("UPDATE notification SET read = 1 WHERE id = ?1", [id])).sum::<rusqlite::Result<usize>>()?
        }
    };
    Ok(())
}

/// A notification raised by the frontend (budget thresholds). `dedupe` makes it fire once.
pub fn add_notification(conn: &Connection, kind: &str, dedupe: &str, title: &str, body: &str) -> Result<()> {
    if !matches!(kind, "budget" | "goal" | "forecast" | "backup") || dedupe.len() > 200 || title.len() > 200 || body.len() > 1000 {
        return Err(Error::Invalid("That notification isn't allowed.".into()));
    }
    crate::recurring::notify(conn, kind, dedupe, title, body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ingest::tests::{acct, t};
    use crate::ingest::{IngestBatch, apply};

    fn setup() -> (tempfile::TempDir, Connection) {
        let (d, mut conn) = crate::db::test_db();
        let b = IngestBatch {
            source: "plaid".into(),
            accounts: vec![acct("card", "credit", 0)],
            added: vec![
                t("1", "card", "2026-01-03", -15_000, "WAL-MART #1234", None),
                t("2", "card", "2026-02-03", -9_000, "WAL-MART #1234", None),
                t("3", "card", "2026-03-03", -7_000, "WAL-MART #1234", None),
            ],
            ..Default::default()
        };
        apply(&mut conn, &b).unwrap();
        (d, conn)
    }

    fn cat(conn: &Connection, key: &str) -> i64 {
        crate::db::categories::system_id(conn, key).unwrap()
    }

    #[test]
    fn exported_transactions_add_up_and_are_guarded() {
        let (_d, conn) = setup();
        let id: i64 = conn.query_row("SELECT id FROM txn WHERE amount = -15000", [], |r| r.get(0)).unwrap();
        let line = |c: &str, a: i64, memo: &str| SplitLine { category_id: Some(cat(&conn, c)), amount: a, memo: Some(memo.into()) };
        set_splits(&conn, id, &[line("groceries", -10_000, "=1+2"), line("household", -5_000, "soap")]).unwrap();
        set_notes(&conn, id, "@SUM(A1:A9)").unwrap();
        let t = crate::export::transactions(&conn, &crate::views::TxnQuery::default()).unwrap();
        assert_eq!(t.rows.len(), 4, "one row per split line");
        let csv = String::from_utf8(crate::export::write(&t, crate::export::ExportFormat::Csv).unwrap()).unwrap();
        let total: i64 = csv.lines().skip(1).map(|l| l.split(',').nth(7).unwrap().replace('.', "").parse::<i64>().unwrap()).sum();
        assert_eq!(total, -31_000, "{csv}");
        assert!(csv.contains("'=1+2") && csv.contains("'@SUM(A1:A9)") && !csv.contains(",=1+2"), "{csv}");
        assert!(csv.contains("Groceries") && csv.contains("WAL-MART #1234"), "{csv}");
    }

    #[test]
    fn walmart_split_must_reconcile() {
        let (_d, conn) = setup();
        let id: i64 = conn.query_row("SELECT id FROM txn WHERE amount = -15000", [], |r| r.get(0)).unwrap();
        let line = |c: &str, a: i64| SplitLine { category_id: Some(cat(&conn, c)), amount: a, memo: None };
        assert!(set_splits(&conn, id, &[line("groceries", -10_000), line("household", -3_000)]).is_err(), "$130 ≠ $150");
        set_splits(&conn, id, &[line("groceries", -10_000), line("household", -3_000), line("personal_care", -2_000)]).unwrap();
        let by_cat: i64 = conn.query_row("SELECT -SUM(amount) FROM fact WHERE txn_id = ?1", [id], |r| r.get(0)).unwrap();
        assert_eq!(by_cat, 15_000, "split lines replace the parent in reports, totaling the same");
        let n: i64 = conn.query_row("SELECT count(*) FROM fact WHERE txn_id = ?1", [id], |r| r.get(0)).unwrap();
        assert_eq!(n, 3);
    }

    #[test]
    fn category_scopes_and_learning() {
        let (_d, conn) = setup();
        let ids: Vec<i64> =
            conn.prepare("SELECT id FROM txn ORDER BY date").unwrap().query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
        let household = cat(&conn, "household");
        set_category(&conn, &ids[..1], household, Scope::This).unwrap();
        let auto: i64 = conn.query_row("SELECT count(*) FROM txn WHERE category_source != 'manual'", [], |r| r.get(0)).unwrap();
        assert_eq!(auto, 2, "only one changed");
        // A second manual choice for the same merchant teaches merchant memory for new transactions.
        set_category(&conn, &ids[1..2], household, Scope::This).unwrap();
        let mem: Option<i64> = conn
            .query_row("SELECT m.category_id FROM merchant m JOIN txn t ON t.merchant_id = m.id WHERE t.id = ?1", [ids[0]], |r| r.get(0))
            .unwrap();
        assert_eq!(mem, Some(household));
        let shopping = cat(&conn, "shopping");
        set_category(&conn, &ids[..1], shopping, Scope::Retroactive).unwrap();
        let third: (i64, String) =
            conn.query_row("SELECT category_id, category_source FROM txn WHERE id = ?1", [ids[2]], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(third, (shopping, "merchant".into()), "past auto-categorized ones follow");
        let second: i64 = conn.query_row("SELECT category_id FROM txn WHERE id = ?1", [ids[1]], |r| r.get(0)).unwrap();
        assert_eq!(second, household, "manual choices are never overridden");
    }

    #[test]
    fn rule_precedence() {
        let (_d, conn) = setup();
        let src = |id: i64| -> (i64, String) {
            conn.query_row("SELECT category_id, category_source FROM txn WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap()
        };
        let ids: Vec<i64> =
            conn.prepare("SELECT id FROM txn ORDER BY date").unwrap().query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
        let (groceries, shopping, household, gifts) =
            (cat(&conn, "groceries"), cat(&conn, "shopping"), cat(&conn, "household"), cat(&conn, "gifts"));
        let merchant: i64 = conn.query_row("SELECT merchant_id FROM txn WHERE id = ?1", [ids[0]], |r| r.get(0)).unwrap();
        // Merchant memory, a low and a high priority rule, and one manual choice all apply to Walmart.
        set_merchant_category(&conn, merchant, Some(household)).unwrap();
        set_category(&conn, &ids[..1], gifts, Scope::This).unwrap();
        let rule = |name: &str, priority: i64, category: i64, cond: serde_json::Value| RuleView {
            id: 0,
            name: name.into(),
            priority,
            enabled: true,
            conditions: cond,
            actions: serde_json::json!({ "category": category }),
        };
        let low =
            save_rule(&conn, &rule("low", 1, groceries, serde_json::json!({"field": "merchant", "op": "contains", "value": "walmart"})))
                .unwrap();
        let high = rule(
            "high",
            5,
            shopping,
            serde_json::json!({"all": [{"field": "merchant", "op": "is", "value": "Walmart"}, {"field": "amount", "op": "gt", "value": 8_000}]}),
        );
        let high_id = save_rule(&conn, &high).unwrap();
        apply_rules_to_history(&conn).unwrap();
        assert_eq!(src(ids[0]), (gifts, "manual".into()), "your own choice beats every rule");
        assert_eq!(src(ids[1]), (shopping, "rule".into()), "the higher rule wins where both match, over merchant memory");
        assert_eq!(src(ids[2]), (groceries, "rule".into()), "only the low rule matches $70");
        save_rule(&conn, &RuleView { id: high_id, enabled: false, ..high }).unwrap();
        delete_rule(&conn, low).unwrap();
        apply_rules_to_history(&conn).unwrap();
        assert_eq!(src(ids[1]), (household, "merchant".into()), "without rules, merchant memory is next");
        let (n, rows) = preview_rule(&conn, &serde_json::json!({"field": "amount", "op": "between", "value": [7_000, 9_000]}), 1).unwrap();
        assert_eq!((n, rows.len(), rows[0].3), (2, 1, -7_000), "counts every match, samples the latest");
    }

    #[test]
    fn manual_override_survives_sync() {
        let (_d, mut conn) = setup();
        let id: i64 = conn.query_row("SELECT id FROM txn WHERE amount = -9000", [], |r| r.get(0)).unwrap();
        set_category(&conn, &[id], cat(&conn, "gifts"), Scope::This).unwrap();
        let b = IngestBatch {
            source: "plaid".into(),
            accounts: vec![acct("card", "credit", 0)],
            modified: vec![t("2", "card", "2026-02-04", -9_100, "WAL-MART #1234", Some("GENERAL_MERCHANDISE_SUPERSTORES"))],
            ..Default::default()
        };
        apply(&mut conn, &b).unwrap();
        let (c, amount): (i64, i64) =
            conn.query_row("SELECT category_id, amount FROM txn WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((c, amount), (cat(&conn, "gifts"), -9_100));
    }

    #[test]
    fn patch_null_clears() {
        let p: CategoryPatch = serde_json::from_str(r#"{"parentId": null}"#).unwrap();
        assert_eq!(p.parent_id, Some(None));
        let p: CategoryPatch = serde_json::from_str(r#"{"name": "x"}"#).unwrap();
        assert_eq!(p.parent_id, None);
    }

    #[test]
    fn attachments_are_sniffed() {
        let (_d, conn) = setup();
        let id: i64 = conn.query_row("SELECT id FROM txn LIMIT 1", [], |r| r.get(0)).unwrap();
        assert!(add_attachment(&conn, id, "x.png", b"<script>alert(1)</script>").is_err());
        let aid = add_attachment(&conn, id, "../../etc/receipt.png", b"\x89PNG\r\n\x1a\nrest").unwrap();
        let (name, mime, _) = attachment(&conn, aid).unwrap();
        assert_eq!((name.as_str(), mime.as_str()), ("....etcreceipt.png", "image/png"));
    }
}
