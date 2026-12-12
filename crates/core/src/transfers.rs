//! Internal-transfer matching. Money moving between the user's own accounts is not income or spending:
//! a $100 card purchase paid off from checking is $100 of spending, not $200.
//!
//! Two transactions match when they are in different accounts, have exactly opposite amounts, are at
//! most [`WINDOW_DAYS`] apart, and at least one looks like a transfer (category, provider category or
//! description). Both legs look like one → `confirmed`; only one → `suggested` and queued for review.
//! The user can confirm, separate (`rejected`, never re-matched) or match two transactions by hand.

use std::collections::HashMap;

use chrono::NaiveDate;
use rusqlite::{Connection, params};

use crate::Result;

pub const WINDOW_DAYS: i64 = 3;

struct Leg {
    id: i64,
    date: NaiveDate,
    amount: i64,
    account: String,
    account_type: String,
    hint: bool,
}

fn looks_like_transfer(desc: &str, cat_kind: Option<&str>, pfc: Option<&str>) -> bool {
    if cat_kind == Some("transfer") || pfc.is_some_and(|p| p.starts_with("TRANSFER") || p.starts_with("LOAN_PAYMENTS")) {
        return true;
    }
    let d = desc.to_ascii_uppercase();
    ["TRANSFER", "XFER", "PAYMENT", "PMT", "AUTOPAY", "AUTO PAY", "ONLINE BANKING", "EPAY", "DIRECTPAY"].iter().any(|w| d.contains(w))
}

/// Kind for each leg of a matched pair: (outflow leg, inflow leg).
fn pair_kinds(out_type: &str, in_type: &str) -> (&'static str, &'static str) {
    match (out_type, in_type) {
        (_, "credit") | ("credit", _) => ("cc_payment", "cc_payment"),
        // Cash basis: the loan payment counts once, as it leaves the bank; the loan's own credit is ignored.
        (_, "loan") => ("expense", "transfer"),
        (_, "investment") => ("inv_contribution", "transfer"),
        ("investment", _) => ("transfer", "inv_withdrawal"),
        _ => ("transfer", "transfer"),
    }
}

/// Matches unmatched transactions among `ids` (all when `None`) against every unmatched transaction.
pub fn match_transfers(conn: &Connection, ids: Option<&[i64]>) -> Result<usize> {
    let mut st = conn.prepare(
        "SELECT t.id, t.date, t.amount, t.account_id, a.type, t.description, c.kind, r.provider_category
         FROM txn t JOIN account a ON a.id = t.account_id
         LEFT JOIN category c ON c.id = t.category_id LEFT JOIN txn_raw r ON r.id = t.raw_id
         WHERE t.deleted = 0 AND t.pending = 0 AND t.transfer_group IS NULL AND t.kind_source != 'manual' AND t.amount != 0",
    )?;
    let legs: Vec<Leg> = st
        .query_map([], |r| {
            let date: String = r.get(1)?;
            let desc: String = r.get(5)?;
            let cat_kind: Option<String> = r.get(6)?;
            let pfc: Option<String> = r.get(7)?;
            Ok((r.get::<_, i64>(0)?, date, r.get::<_, i64>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?, desc, cat_kind, pfc))
        })?
        .filter_map(|r| r.ok())
        .filter_map(|(id, date, amount, account, account_type, desc, cat_kind, pfc)| {
            Some(Leg {
                id,
                date: NaiveDate::parse_from_str(&date, "%Y-%m-%d").ok()?,
                amount,
                account,
                account_type,
                hint: looks_like_transfer(&desc, cat_kind.as_deref(), pfc.as_deref()),
            })
        })
        .collect();

    let wanted: Option<std::collections::HashSet<i64>> = ids.map(|v| v.iter().copied().collect());
    let mut by_amount: HashMap<i64, Vec<usize>> = HashMap::new();
    for (i, l) in legs.iter().enumerate() {
        by_amount.entry(l.amount).or_default().push(i);
    }
    let mut used = vec![false; legs.len()];
    let mut order: Vec<usize> = (0..legs.len()).filter(|&i| legs[i].amount < 0).collect();
    order.sort_by_key(|&i| (legs[i].date, legs[i].id));
    let mut matched = 0;
    for i in order {
        if used[i] {
            continue;
        }
        let out = &legs[i];
        let best = by_amount
            .get(&-out.amount)
            .into_iter()
            .flatten()
            .copied()
            .filter(|&j| !used[j] && legs[j].account != out.account && (out.hint || legs[j].hint))
            .filter(|&j| (legs[j].date - out.date).num_days().abs() <= WINDOW_DAYS)
            .filter(|&j| wanted.as_ref().is_none_or(|w| w.contains(&out.id) || w.contains(&legs[j].id)))
            .min_by_key(|&j| ((legs[j].date - out.date).num_days().abs(), !(out.hint && legs[j].hint), legs[j].id));
        let Some(j) = best else { continue };
        used[i] = true;
        used[j] = true;
        let inn = &legs[j];
        let status = if out.hint && inn.hint { "confirmed" } else { "suggested" };
        let group = uuid::Uuid::new_v4().to_string();
        let (k_out, k_in) = pair_kinds(&out.account_type, &inn.account_type);
        for (id, kind) in [(out.id, k_out), (inn.id, k_in)] {
            conn.execute(
                "UPDATE txn SET transfer_group = ?2, transfer_status = ?3, kind = ?4 WHERE id = ?1",
                params![id, group, status, kind],
            )?;
            if status == "suggested" {
                add_flag(conn, id, "transfer")?;
            }
        }
        matched += 1;
    }
    Ok(matched)
}

pub fn add_flag(conn: &Connection, id: i64, flag: &str) -> Result<()> {
    let review: Option<String> = conn.query_row("SELECT review FROM txn WHERE id = ?1", [id], |r| r.get(0))?;
    let mut flags: Vec<&str> = review.as_deref().unwrap_or_default().split(',').filter(|f| !f.is_empty() && *f != flag).collect();
    flags.push(flag);
    conn.execute("UPDATE txn SET review = ?2 WHERE id = ?1", params![id, flags.join(",")])?;
    Ok(())
}

/// Removes one review flag, or every flag with `"all"`.
pub fn remove_flag(conn: &Connection, id: i64, flag: &str) -> Result<()> {
    let review: Option<String> = conn.query_row("SELECT review FROM txn WHERE id = ?1", [id], |r| r.get(0))?;
    let flags: Vec<&str> =
        review.as_deref().unwrap_or_default().split(',').filter(|f| !f.is_empty() && *f != flag && flag != "all").collect();
    let v = if flags.is_empty() { None } else { Some(flags.join(",")) };
    conn.execute("UPDATE txn SET review = ?2 WHERE id = ?1", params![id, v])?;
    Ok(())
}

/// The user's decision on a matched pair: confirm it, or separate it (it is then never re-matched).
pub fn decide(conn: &Connection, txn_id: i64, confirm: bool) -> Result<()> {
    let group: Option<String> = conn.query_row("SELECT transfer_group FROM txn WHERE id = ?1", [txn_id], |r| r.get(0))?;
    let Some(group) = group else { return Ok(()) };
    let ids: Vec<i64> = conn
        .prepare("SELECT id FROM txn WHERE transfer_group = ?1")?
        .query_map([&group], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    conn.execute(
        "UPDATE txn SET transfer_status = ?2 WHERE transfer_group = ?1",
        params![group, if confirm { "confirmed" } else { "rejected" }],
    )?;
    for id in &ids {
        remove_flag(conn, *id, "transfer")?;
    }
    if !confirm {
        // Kinds go back to what categorization says now that they are not a transfer.
        crate::categorize::classify(conn, Some(&ids))?;
    }
    Ok(())
}

/// Matches two transactions by hand (opposite amounts in different accounts).
pub fn link(conn: &Connection, a: i64, b: i64) -> Result<()> {
    let get = |id: i64| -> Result<(i64, String, String)> {
        Ok(conn.query_row(
            "SELECT t.amount, t.account_id, a.type FROM txn t JOIN account a ON a.id = t.account_id WHERE t.id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?)
    };
    let (am_a, acc_a, ty_a) = get(a)?;
    let (am_b, acc_b, ty_b) = get(b)?;
    if am_a != -am_b || acc_a == acc_b {
        return Err(crate::Error::Invalid("A transfer needs two transactions with opposite amounts in different accounts.".into()));
    }
    let ((out, out_ty), (inn, in_ty)) = if am_a < 0 { ((a, ty_a), (b, ty_b)) } else { ((b, ty_b), (a, ty_a)) };
    let (k_out, k_in) = pair_kinds(&out_ty, &in_ty);
    let group = uuid::Uuid::new_v4().to_string();
    for (id, kind) in [(out, k_out), (inn, k_in)] {
        conn.execute(
            "UPDATE txn SET transfer_group = ?2, transfer_status = 'confirmed', kind = ?3 WHERE id = ?1",
            params![id, group, kind],
        )?;
        remove_flag(conn, id, "transfer")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::ingest::tests::{acct, t};
    use crate::ingest::{IngestBatch, apply};

    fn spending(conn: &rusqlite::Connection) -> i64 {
        conn.query_row(
            "SELECT -COALESCE(SUM(amount), 0) FROM fact WHERE kind IN ('expense','interest','refund','reimbursement') AND excluded = 0",
            [],
            |r| r.get(0),
        )
        .unwrap()
    }

    #[test]
    fn pending_transfers_are_never_spending() {
        // Pending legs aren't matched (banks often post them days apart); the bank's transfer category
        // keeps them out of spending meanwhile, and they're matched once posted.
        let (_d, mut conn) = crate::db::test_db();
        let leg = |pid: &str, acc: &str, amount: i64, pending: bool| crate::ingest::IngestTxn {
            pending,
            ..t(pid, acc, "2026-03-02", amount, "ONLINE TRANSFER", Some("TRANSFER_OUT_ACCOUNT_TRANSFER"))
        };
        let b = |added| IngestBatch {
            source: "plaid".into(),
            accounts: vec![acct("chk", "depository", 0), acct("sav", "depository", 0)],
            added,
            ..Default::default()
        };
        apply(&mut conn, &b(vec![leg("out-p", "chk", -50_000, true)])).unwrap();
        assert_eq!(spending(&conn), 0);
        let mut posted = leg("out", "chk", -50_000, false);
        posted.pending_provider_id = Some("out-p".into());
        let mut into = leg("in", "sav", 50_000, false);
        into.provider_category = Some("TRANSFER_IN_ACCOUNT_TRANSFER".into());
        apply(&mut conn, &IngestBatch { removed: vec!["out-p".into()], ..b(vec![posted, into]) }).unwrap();
        assert_eq!(spending(&conn), 0);
        let groups: i64 = conn.query_row("SELECT count(DISTINCT transfer_group) FROM txn WHERE deleted = 0", [], |r| r.get(0)).unwrap();
        assert_eq!(groups, 1, "matched once posted");
    }

    #[test]
    fn card_purchase_plus_payment_is_spent_once() {
        let (_d, mut conn) = crate::db::test_db();
        let b = IngestBatch {
            source: "plaid".into(),
            accounts: vec![acct("chk", "depository", 0), acct("card", "credit", 0)],
            added: vec![
                t("buy", "card", "2026-03-01", -10_000, "BEST BUY 123", Some("GENERAL_MERCHANDISE_ELECTRONICS")),
                t("pay-out", "chk", "2026-03-20", -10_000, "CHASE CARD AUTOPAY", Some("LOAN_PAYMENTS_CREDIT_CARD_PAYMENT")),
                t("pay-in", "card", "2026-03-21", 10_000, "PAYMENT THANK YOU", Some("LOAN_PAYMENTS_CREDIT_CARD_PAYMENT")),
            ],
            ..Default::default()
        };
        apply(&mut conn, &b).unwrap();
        assert_eq!(spending(&conn), 10_000, "$100, not $200");
        let kinds: Vec<(String, Option<String>)> = conn
            .prepare("SELECT kind, transfer_status FROM txn ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(kinds[1], ("cc_payment".into(), Some("confirmed".into())));
        assert_eq!(kinds[2], ("cc_payment".into(), Some("confirmed".into())));
    }

    #[test]
    fn refund_reduces_spending_and_savings_transfer_is_neutral() {
        let (_d, mut conn) = crate::db::test_db();
        let b = IngestBatch {
            source: "plaid".into(),
            accounts: vec![acct("chk", "depository", 0), acct("sav", "depository", 0)],
            added: vec![
                t("buy", "chk", "2026-03-01", -8_000, "TARGET 0001", None),
                t("ret", "chk", "2026-03-05", 3_000, "TARGET 0001", None),
                t("x1", "chk", "2026-03-10", -50_000, "ONLINE TRANSFER TO SAV", None),
                t("x2", "sav", "2026-03-11", 50_000, "TRANSFER FROM CHK", None),
                t("coincidence", "sav", "2026-03-02", 8_000, "INTEREST", None),
            ],
            ..Default::default()
        };
        apply(&mut conn, &b).unwrap();
        assert_eq!(spending(&conn), 5_000);
        let refund: String = conn
            .query_row("SELECT kind FROM txn t JOIN txn_raw r ON r.id = t.raw_id WHERE r.provider_id = 'ret'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(refund, "refund");
        let unmatched: Option<String> = conn
            .query_row("SELECT transfer_group FROM txn t JOIN txn_raw r ON r.id = t.raw_id WHERE r.provider_id = 'buy'", [], |r| r.get(0))
            .unwrap();
        assert!(unmatched.is_none(), "a purchase isn't matched with an unrelated deposit of the same size");
    }

    #[test]
    fn separate_is_remembered() {
        let (_d, mut conn) = crate::db::test_db();
        let b = IngestBatch {
            source: "plaid".into(),
            accounts: vec![acct("chk", "depository", 0), acct("sav", "depository", 0)],
            added: vec![
                t("x1", "chk", "2026-03-10", -2_500, "ZELLE PAYMENT TO MOM", None),
                t("x2", "sav", "2026-03-10", 2_500, "DEPOSIT", None),
            ],
            ..Default::default()
        };
        apply(&mut conn, &b).unwrap();
        let id: i64 = conn.query_row("SELECT id FROM txn WHERE amount = -2500", [], |r| r.get(0)).unwrap();
        let st: String = conn.query_row("SELECT transfer_status FROM txn WHERE id = ?1", [id], |r| r.get(0)).unwrap();
        assert_eq!(st, "suggested");
        super::decide(&conn, id, false).unwrap();
        assert_eq!(super::match_transfers(&conn, None).unwrap(), 0, "rejected pairs are not re-matched");
        let kind: String = conn.query_row("SELECT kind FROM txn WHERE id = ?1", [id], |r| r.get(0)).unwrap();
        assert_eq!(kind, "expense");
    }
}
