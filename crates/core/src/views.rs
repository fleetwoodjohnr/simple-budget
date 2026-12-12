//! Read models for the UI. Nothing here returns a secret.

use rusqlite::{Connection, ToSql, params_from_iter};
use serde::{Deserialize, Serialize};

use crate::Result;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountView {
    pub id: String,
    pub item_id: Option<String>,
    pub source: String,
    pub name: String,
    pub official_name: Option<String>,
    pub mask: Option<String>,
    pub institution: Option<String>,
    pub kind: String,
    pub subtype: Option<String>,
    pub currency: String,
    pub balance_current: Option<i64>,
    pub balance_available: Option<i64>,
    pub credit_limit: Option<i64>,
    pub balance_as_of: Option<String>,
    pub balance_source: String,
    pub liquid: bool,
    pub hidden: bool,
    pub closed: bool,
    pub sort: i64,
}

pub fn accounts(conn: &Connection) -> Result<Vec<AccountView>> {
    let mut st = conn.prepare(
        "SELECT id, item_id, source, name, official_name, mask, institution, type, subtype, currency, balance_current, balance_available,
                credit_limit, balance_as_of, balance_source, liquid, hidden, closed, sort
         FROM account ORDER BY sort, CASE type WHEN 'depository' THEN 0 WHEN 'credit' THEN 1 WHEN 'investment' THEN 2 WHEN 'loan' THEN 3 ELSE 4 END, name",
    )?;
    let rows = st.query_map([], |r| {
        Ok(AccountView {
            id: r.get(0)?,
            item_id: r.get(1)?,
            source: r.get(2)?,
            name: r.get(3)?,
            official_name: r.get(4)?,
            mask: r.get(5)?,
            institution: r.get(6)?,
            kind: r.get(7)?,
            subtype: r.get(8)?,
            currency: r.get(9)?,
            balance_current: r.get(10)?,
            balance_available: r.get(11)?,
            credit_limit: r.get(12)?,
            balance_as_of: r.get(13)?,
            balance_source: r.get(14)?,
            liquid: r.get(15)?,
            hidden: r.get(16)?,
            closed: r.get(17)?,
            sort: r.get(18)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryView {
    pub id: i64,
    pub parent_id: Option<i64>,
    pub name: String,
    pub kind: String,
    pub essential: bool,
    pub color: Option<String>,
    pub hidden: bool,
    pub system: Option<String>,
    pub sort: i64,
}

pub fn categories(conn: &Connection) -> Result<Vec<CategoryView>> {
    let mut st =
        conn.prepare("SELECT id, parent_id, name, kind, essential, color, hidden, system, sort FROM category ORDER BY sort, name")?;
    let rows = st.query_map([], |r| {
        Ok(CategoryView {
            id: r.get(0)?,
            parent_id: r.get(1)?,
            name: r.get(2)?,
            kind: r.get(3)?,
            essential: r.get(4)?,
            color: r.get(5)?,
            hidden: r.get(6)?,
            system: r.get(7)?,
            sort: r.get(8)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MerchantView {
    pub id: i64,
    pub name: String,
    pub category_id: Option<i64>,
    pub count: i64,
}

pub fn merchants(conn: &Connection) -> Result<Vec<MerchantView>> {
    let mut st = conn.prepare(
        // One sequential pass over txn. Going through the merchant index instead looks up every row to
        // check `deleted`, decrypting pages over and over (~1 s at 100k transactions).
        "SELECT m.id, m.name, m.category_id, COALESCE(c.n, 0) FROM merchant m
         LEFT JOIN (SELECT merchant_id, count(*) AS n FROM txn NOT INDEXED WHERE deleted = 0 GROUP BY merchant_id) c ON c.merchant_id = m.id
         ORDER BY m.name",
    )?;
    let rows = st.query_map([], |r| Ok(MerchantView { id: r.get(0)?, name: r.get(1)?, category_id: r.get(2)?, count: r.get(3)? }))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Every split line as parallel columns (compact for 100k+ rows). Dates are `YYYY-MM-DD` strings,
/// `flags`: 1 = pending, 2 = excluded, 4 = left out of budgets while pending.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    pub txn: Vec<i64>,
    pub date: Vec<String>,
    pub account: Vec<String>,
    pub merchant: Vec<Option<i64>>,
    pub category: Vec<Option<i64>>,
    pub amount: Vec<i64>,
    pub kind: Vec<String>,
    pub flags: Vec<u8>,
    pub tags: Vec<String>,
}

pub fn facts(conn: &Connection) -> Result<Facts> {
    let mut st = conn.prepare(
        "SELECT f.txn_id, f.date, f.account_id, f.merchant_id, f.category_id, f.amount, f.kind, f.pending, f.excluded,
                COALESCE((SELECT group_concat(tag_id) FROM txn_tag WHERE txn_id = f.txn_id), ''), f.hold
         FROM fact f ORDER BY f.date",
    )?;
    let mut out = Facts::default();
    let mut q = st.query([])?;
    while let Some(r) = q.next()? {
        out.txn.push(r.get(0)?);
        out.date.push(r.get(1)?);
        out.account.push(r.get(2)?);
        out.merchant.push(r.get(3)?);
        out.category.push(r.get(4)?);
        out.amount.push(r.get(5)?);
        out.kind.push(r.get(6)?);
        out.flags.push(u8::from(r.get::<_, bool>(7)?) | (u8::from(r.get::<_, bool>(8)?) << 1) | (u8::from(r.get::<_, bool>(10)?) << 2));
        out.tags.push(r.get(9)?);
    }
    Ok(out)
}

#[derive(Debug, Default, Serialize)]
pub struct Balances {
    pub account: Vec<String>,
    pub date: Vec<String>,
    pub balance: Vec<i64>,
}

pub fn balances(conn: &Connection) -> Result<Balances> {
    let mut st = conn.prepare("SELECT account_id, date, balance FROM balance_snapshot ORDER BY account_id, date")?;
    let mut out = Balances::default();
    let mut q = st.query([])?;
    while let Some(r) = q.next()? {
        out.account.push(r.get(0)?);
        out.date.push(r.get(1)?);
        out.balance.push(r.get(2)?);
    }
    Ok(out)
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TxnQuery {
    pub search: Option<String>,
    pub accounts: Vec<String>,
    pub categories: Vec<i64>,
    pub merchants: Vec<i64>,
    pub kinds: Vec<String>,
    pub tags: Vec<i64>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub min_amount: Option<i64>,
    pub max_amount: Option<i64>,
    /// uncategorized | uncertain | duplicate | transfer | split | any
    pub review: Option<String>,
    /// pending | posted | canceled (pending ones the bank dropped, and posted ones it withdrew)
    pub status: Option<String>,
    pub include_deleted: bool,
    /// Pending transactions first, as a group of their own (Settings → Pending transactions).
    pub pending_first: bool,
    pub sort: Option<String>,
    pub desc: bool,
    pub offset: i64,
    pub limit: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TxnRow {
    pub id: i64,
    pub date: String,
    pub amount: i64,
    pub description: String,
    pub merchant_id: Option<i64>,
    pub merchant: Option<String>,
    pub category_id: Option<i64>,
    pub category_source: String,
    pub account_id: String,
    pub kind: String,
    pub kind_source: String,
    pub pending: bool,
    /// Why the bank's record went away: canceled | replaced | removed (only on rows no longer counted).
    pub end_reason: Option<String>,
    pub hold_excluded: bool,
    pub notes: Option<String>,
    pub review: Option<String>,
    pub transfer_status: Option<String>,
    pub excluded: bool,
    pub manual: bool,
    pub tags: Vec<i64>,
    pub splits: i64,
    pub attachments: i64,
    pub original: Option<String>,
    pub provider_category: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct TxnPage {
    pub total: i64,
    pub sum: i64,
    pub rows: Vec<TxnRow>,
}

/// Builds the WHERE clause for a transaction query. Every value is a bound parameter.
pub fn txn_where(q: &TxnQuery) -> (String, Vec<Box<dyn ToSql>>) {
    let canceled = q.status.as_deref() == Some("canceled");
    let mut w: Vec<String> = vec![if q.include_deleted || canceled { "1=1".into() } else { "t.deleted = 0".into() }];
    let mut p: Vec<Box<dyn ToSql>> = Vec::new();
    let mut list = |w: &mut Vec<String>, col: &str, vals: Vec<Box<dyn ToSql>>| {
        if !vals.is_empty() {
            w.push(format!("{col} IN ({})", vec!["?"; vals.len()].join(",")));
            p.extend(vals);
        }
    };
    list(&mut w, "t.account_id", q.accounts.iter().map(|v| Box::new(v.clone()) as Box<dyn ToSql>).collect());
    list(&mut w, "t.merchant_id", q.merchants.iter().map(|v| Box::new(*v) as Box<dyn ToSql>).collect());
    list(&mut w, "t.kind", q.kinds.iter().map(|v| Box::new(v.clone()) as Box<dyn ToSql>).collect());
    if !q.categories.is_empty() {
        // A category matches the transaction's own category or any of its split lines.
        let ph = vec!["?"; q.categories.len()].join(",");
        w.push(format!("(t.category_id IN ({ph}) OR EXISTS (SELECT 1 FROM split s WHERE s.txn_id = t.id AND s.category_id IN ({ph})))"));
        for _ in 0..2 {
            p.extend(q.categories.iter().map(|v| Box::new(*v) as Box<dyn ToSql>));
        }
    }
    if !q.tags.is_empty() {
        w.push(format!("EXISTS (SELECT 1 FROM txn_tag x WHERE x.txn_id = t.id AND x.tag_id IN ({}))", vec!["?"; q.tags.len()].join(",")));
        p.extend(q.tags.iter().map(|v| Box::new(*v) as Box<dyn ToSql>));
    }
    if let Some(s) = q.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let like = format!("%{}%", s.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
        w.push("(t.description LIKE ? ESCAPE '\\' OR m.name LIKE ? ESCAPE '\\' OR t.notes LIKE ? ESCAPE '\\')".into());
        for _ in 0..3 {
            p.push(Box::new(like.clone()));
        }
    }
    if let Some(v) = &q.from {
        w.push("t.date >= ?".into());
        p.push(Box::new(v.clone()));
    }
    if let Some(v) = &q.to {
        w.push("t.date <= ?".into());
        p.push(Box::new(v.clone()));
    }
    if let Some(v) = q.min_amount {
        w.push("abs(t.amount) >= ?".into());
        p.push(Box::new(v));
    }
    if let Some(v) = q.max_amount {
        w.push("abs(t.amount) <= ?".into());
        p.push(Box::new(v));
    }
    match q.status.as_deref() {
        Some("pending") => w.push("t.pending = 1".into()),
        Some("posted") => w.push("t.pending = 0".into()),
        Some("canceled") => w.push("t.deleted = 1 AND t.end_reason IS NOT NULL".into()),
        _ => {}
    }
    match q.review.as_deref() {
        Some("any") => w.push("t.review IS NOT NULL".into()),
        Some(flag) if ["uncategorized", "uncertain", "duplicate", "transfer", "split"].contains(&flag) => {
            w.push("(',' || t.review || ',') LIKE ?".into());
            p.push(Box::new(format!("%,{flag},%")));
        }
        _ => {}
    }
    (w.join(" AND "), p)
}

pub fn transactions(conn: &Connection, q: &TxnQuery) -> Result<TxnPage> {
    let (where_sql, params) = txn_where(q);
    let from = "FROM txn t LEFT JOIN merchant m ON m.id = t.merchant_id LEFT JOIN txn_raw r ON r.id = t.raw_id";
    let (total, sum): (i64, i64) = conn.query_row(
        &format!("SELECT count(*), COALESCE(SUM(t.amount), 0) {from} WHERE {where_sql}"),
        params_from_iter(params.iter().map(|b| b.as_ref())),
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    // Sort columns come from a fixed list, never from the caller's text.
    let order = match q.sort.as_deref() {
        Some("amount") => "t.amount",
        Some("merchant") => "m.name COLLATE NOCASE",
        Some("description") => "t.description COLLATE NOCASE",
        Some("category") => "t.category_id",
        Some("account") => "t.account_id",
        _ => "t.date",
    };
    let dir = if q.desc { "DESC" } else { "ASC" };
    let limit = q.limit.clamp(1, 5000);
    let sql = format!(
        "SELECT t.id, t.date, t.amount, t.description, t.merchant_id, m.name, t.category_id, t.category_source, t.account_id, t.kind, t.kind_source,
                t.pending, t.notes, t.review, t.transfer_status, t.excluded, t.manual,
                COALESCE((SELECT group_concat(tag_id) FROM txn_tag WHERE txn_id = t.id), ''),
                (SELECT count(*) FROM split WHERE txn_id = t.id), (SELECT count(*) FROM attachment WHERE txn_id = t.id),
                r.description, r.provider_category, t.end_reason, t.hold_excluded
         {from} WHERE {where_sql} ORDER BY {}{order} {dir}, t.id {dir} LIMIT {limit} OFFSET {}",
        if q.pending_first { "t.pending DESC, " } else { "" },
        q.offset.max(0)
    );
    let mut st = conn.prepare(&sql)?;
    let rows = st.query_map(params_from_iter(params.iter().map(|b| b.as_ref())), |r| {
        let tags: String = r.get(17)?;
        Ok(TxnRow {
            id: r.get(0)?,
            date: r.get(1)?,
            amount: r.get(2)?,
            description: r.get(3)?,
            merchant_id: r.get(4)?,
            merchant: r.get(5)?,
            category_id: r.get(6)?,
            category_source: r.get(7)?,
            account_id: r.get(8)?,
            kind: r.get(9)?,
            kind_source: r.get(10)?,
            pending: r.get(11)?,
            notes: r.get(12)?,
            review: r.get(13)?,
            transfer_status: r.get(14)?,
            excluded: r.get(15)?,
            manual: r.get(16)?,
            tags: tags.split(',').filter_map(|s| s.parse().ok()).collect(),
            splits: r.get(18)?,
            attachments: r.get(19)?,
            original: r.get(20)?,
            provider_category: r.get(21)?,
            end_reason: r.get(22)?,
            hold_excluded: r.get(23)?,
        })
    })?;
    Ok(TxnPage { total, sum, rows: rows.collect::<rusqlite::Result<_>>()? })
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TagView {
    pub id: i64,
    pub name: String,
    pub color: Option<String>,
}

pub fn tags(conn: &Connection) -> Result<Vec<TagView>> {
    let mut st = conn.prepare("SELECT id, name, color FROM tag ORDER BY name COLLATE NOCASE")?;
    let rows = st.query_map([], |r| Ok(TagView { id: r.get(0)?, name: r.get(1)?, color: r.get(2)? }))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurringView {
    pub id: i64,
    pub merchant_id: Option<i64>,
    pub name: String,
    pub account_id: Option<String>,
    pub category_id: Option<i64>,
    pub frequency: String,
    pub amount: i64,
    pub last_date: Option<String>,
    pub next_date: Option<String>,
    pub kind: String,
    pub status: String,
    pub source: String,
    pub history: serde_json::Value,
}

pub fn recurring(conn: &Connection) -> Result<Vec<RecurringView>> {
    let mut st = conn.prepare(
        "SELECT id, merchant_id, name, account_id, category_id, frequency, amount, last_date, next_date, kind, status, source, history
         FROM recurring ORDER BY status = 'dismissed', next_date",
    )?;
    let rows = st.query_map([], |r| {
        let h: String = r.get(12)?;
        Ok(RecurringView {
            id: r.get(0)?,
            merchant_id: r.get(1)?,
            name: r.get(2)?,
            account_id: r.get(3)?,
            category_id: r.get(4)?,
            frequency: r.get(5)?,
            amount: r.get(6)?,
            last_date: r.get(7)?,
            next_date: r.get(8)?,
            kind: r.get(9)?,
            status: r.get(10)?,
            source: r.get(11)?,
            history: serde_json::from_str(&h).unwrap_or(serde_json::Value::Array(vec![])),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HoldingView {
    pub account_id: String,
    pub security_id: String,
    pub name: Option<String>,
    pub ticker: Option<String>,
    pub kind: Option<String>,
    pub quantity: String,
    pub price: Option<String>,
    pub value: Option<i64>,
    pub cost_basis: Option<i64>,
    pub as_of: String,
}

pub fn holdings(conn: &Connection) -> Result<Vec<HoldingView>> {
    let mut st = conn.prepare(
        "SELECT h.account_id, h.security_id, s.name, s.ticker, s.type, h.quantity, h.price, h.value, h.cost_basis, h.as_of
         FROM holding h LEFT JOIN security s ON s.id = h.security_id ORDER BY h.value DESC",
    )?;
    let rows = st.query_map([], |r| {
        Ok(HoldingView {
            account_id: r.get(0)?,
            security_id: r.get(1)?,
            name: r.get(2)?,
            ticker: r.get(3)?,
            kind: r.get(4)?,
            quantity: r.get(5)?,
            price: r.get(6)?,
            value: r.get(7)?,
            cost_basis: r.get(8)?,
            as_of: r.get(9)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvTxnView {
    pub id: String,
    pub account_id: String,
    pub security_id: Option<String>,
    pub date: String,
    pub name: String,
    pub kind: String,
    pub subtype: Option<String>,
    pub quantity: Option<String>,
    pub price: Option<String>,
    pub amount: i64,
    pub fees: Option<i64>,
}

pub fn inv_txns(conn: &Connection) -> Result<Vec<InvTxnView>> {
    let mut st = conn.prepare(
        "SELECT id, account_id, security_id, date, name, type, subtype, quantity, price, amount, fees FROM inv_txn ORDER BY date DESC",
    )?;
    let rows = st.query_map([], |r| {
        Ok(InvTxnView {
            id: r.get(0)?,
            account_id: r.get(1)?,
            security_id: r.get(2)?,
            date: r.get(3)?,
            name: r.get(4)?,
            kind: r.get(5)?,
            subtype: r.get(6)?,
            quantity: r.get(7)?,
            price: r.get(8)?,
            amount: r.get(9)?,
            fees: r.get(10)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DebtTermsView {
    pub account_id: String,
    pub apr_bp: Option<i64>,
    pub min_payment: Option<i64>,
    pub due_day: Option<i64>,
    pub next_due: Option<String>,
    pub last_payment: Option<i64>,
    pub last_payment_date: Option<String>,
    pub original_principal: Option<i64>,
    pub maturity_date: Option<String>,
    pub source: String,
}

pub fn debt_terms(conn: &Connection) -> Result<Vec<DebtTermsView>> {
    let mut st = conn.prepare(
        "SELECT account_id, apr_bp, min_payment, due_day, next_due, last_payment, last_payment_date, original_principal, maturity_date, source FROM debt_terms",
    )?;
    let rows = st.query_map([], |r| {
        Ok(DebtTermsView {
            account_id: r.get(0)?,
            apr_bp: r.get(1)?,
            min_payment: r.get(2)?,
            due_day: r.get(3)?,
            next_due: r.get(4)?,
            last_payment: r.get(5)?,
            last_payment_date: r.get(6)?,
            original_principal: r.get(7)?,
            maturity_date: r.get(8)?,
            source: r.get(9)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationView {
    pub id: i64,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub created_at: String,
    pub read: bool,
}

pub fn notifications(conn: &Connection) -> Result<Vec<NotificationView>> {
    let mut st = conn.prepare("SELECT id, kind, title, body, created_at, read FROM notification ORDER BY id DESC LIMIT 200")?;
    let rows = st.query_map([], |r| {
        Ok(NotificationView { id: r.get(0)?, kind: r.get(1)?, title: r.get(2)?, body: r.get(3)?, created_at: r.get(4)?, read: r.get(5)? })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Doc {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub body: serde_json::Value,
    #[serde(default)]
    pub sort: i64,
    #[serde(default)]
    pub updated_at: String,
}

pub const DOC_KINDS: &[&str] = &[
    "budget",
    "budget_template",
    "goal",
    "scenario",
    "dashboard",
    "dashboard_template",
    "calc_field",
    "import_template",
    "planned",
    "report",
];

pub fn docs(conn: &Connection, kind: &str) -> Result<Vec<Doc>> {
    let mut st = conn.prepare("SELECT id, kind, name, body, sort, updated_at FROM doc WHERE kind = ?1 ORDER BY sort, name")?;
    let rows = st.query_map([kind], |r| {
        let body: String = r.get(3)?;
        Ok(Doc {
            id: r.get(0)?,
            kind: r.get(1)?,
            name: r.get(2)?,
            body: serde_json::from_str(&body).unwrap_or_default(),
            sort: r.get(4)?,
            updated_at: r.get(5)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ingest::{
        IngestBatch, apply,
        tests::{acct, t},
    };

    #[test]
    fn pending_and_posted_filters() {
        let (_d, mut conn) = crate::db::test_db();
        let mut p = t("p1", "chk", "2026-12-10", -1200, "COFFEE", None);
        p.pending = true;
        let batch = IngestBatch {
            source: "plaid".into(),
            accounts: vec![acct("chk", "depository", 100_000)],
            added: vec![p, t("t1", "chk", "2026-12-01", -5000, "RENT", None)],
            ..Default::default()
        };
        apply(&mut conn, &batch).unwrap();
        let q = |conn: &Connection, status: Option<&str>| {
            let r = transactions(conn, &TxnQuery { status: status.map(Into::into), limit: 50, ..Default::default() }).unwrap();
            r.rows.iter().map(|r| (r.description.clone(), r.pending)).collect::<Vec<_>>()
        };
        assert_eq!(q(&conn, Some("pending")), [("COFFEE".to_string(), true)]);
        assert_eq!(q(&conn, Some("posted")), [("RENT".to_string(), false)]);
        assert_eq!(q(&conn, None).len(), 2);
        assert!(q(&conn, Some("canceled")).is_empty());

        // A hold left out of budgets is flagged in the facts (bit 4) only while pending.
        conn.execute("UPDATE txn SET hold_excluded = 1", []).unwrap();
        let f = facts(&conn).unwrap();
        let flag = |d: &str| f.flags[f.date.iter().position(|x| x == d).unwrap()];
        assert_eq!((flag("2026-12-10"), flag("2026-12-01")), (1 | 4, 0));

        // The bank drops the pending one: it leaves the list and the facts, and shows under "canceled".
        apply(&mut conn, &IngestBatch { source: "plaid".into(), removed: vec!["p1".into()], ..Default::default() }).unwrap();
        assert_eq!(q(&conn, None), [("RENT".to_string(), false)]);
        assert_eq!(q(&conn, Some("canceled")), [("COFFEE".to_string(), true)]);
        assert_eq!(facts(&conn).unwrap().txn.len(), 1);
        let r = transactions(&conn, &TxnQuery { status: Some("canceled".into()), limit: 5, ..Default::default() }).unwrap();
        assert_eq!(r.rows[0].end_reason.as_deref(), Some("canceled"));
    }
}
