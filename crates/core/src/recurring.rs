//! Recurring-payment detection. Transactions are grouped by merchant and direction; a group recurs when
//! most gaps between payments fit one frequency. Detected series are upserted into `recurring`, keeping
//! the user's decision (confirmed / dismissed) and raising notifications for new subscriptions, price
//! increases, missed payments and possible duplicates. Nothing here ever moves money or cancels anything.

use std::collections::HashMap;

use chrono::{Months, NaiveDate};
use rusqlite::{Connection, OptionalExtension, params};

use crate::Result;

/// (name, typical gap in days, tolerance in days)
const FREQS: &[(&str, i64, i64)] = &[
    ("weekly", 7, 1),
    ("biweekly", 14, 2),
    ("semimonthly", 15, 3),
    ("monthly", 30, 4),
    ("quarterly", 91, 8),
    ("semiannual", 182, 12),
    ("annual", 365, 15),
];

pub fn monthly_factor(freq: &str) -> f64 {
    match freq {
        "weekly" => 52.0 / 12.0,
        "biweekly" => 26.0 / 12.0,
        "semimonthly" => 2.0,
        "monthly" => 1.0,
        "quarterly" => 1.0 / 3.0,
        "semiannual" => 1.0 / 6.0,
        "annual" => 1.0 / 12.0,
        _ => 0.0,
    }
}

pub fn next_after(last: NaiveDate, freq: &str) -> NaiveDate {
    let months = |m: u32| last.checked_add_months(Months::new(m)).unwrap_or(last);
    match freq {
        "weekly" => last + chrono::Duration::days(7),
        "biweekly" => last + chrono::Duration::days(14),
        "semimonthly" => last + chrono::Duration::days(15),
        "monthly" => months(1),
        "quarterly" => months(3),
        "semiannual" => months(6),
        _ => months(12),
    }
}

fn median(v: &mut [i64]) -> i64 {
    v.sort_unstable();
    v[v.len() / 2]
}

/// Classifies a series of dates; `None` when the gaps don't agree on one frequency.
pub fn frequency(dates: &[NaiveDate]) -> Option<&'static str> {
    if dates.len() < 2 {
        return None;
    }
    let gaps: Vec<i64> = dates.windows(2).map(|w| (w[1] - w[0]).num_days()).filter(|g| *g > 0).collect();
    if gaps.is_empty() {
        return None;
    }
    let med = median(&mut gaps.clone());
    let (name, typical, tol) = FREQS.iter().copied().find(|(_, d, t)| (med - d).abs() <= *t)?;
    // Annual and semiannual can't be confirmed by many gaps; everything else needs 3+ payments.
    let min_payments = if typical >= 182 { 2 } else { 3 };
    if dates.len() < min_payments {
        return None;
    }
    let fits = gaps.iter().filter(|g| (**g - typical).abs() <= tol * 2).count();
    (fits * 10 >= gaps.len() * 7).then_some(name)
}

struct Hit {
    date: NaiveDate,
    amount: i64,
    account: String,
    category: Option<i64>,
}

pub fn notify(conn: &Connection, kind: &str, dedupe: &str, title: &str, body: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO notification(kind, dedupe, title, body, created_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(dedupe) DO NOTHING",
        params![kind, dedupe, title, body, crate::now_iso()],
    )?;
    Ok(())
}

fn money(minor: i64) -> String {
    let a = minor.abs();
    format!("${}.{:02}", a / 100, a % 100)
}

/// Re-detects every recurring series as of `today`.
pub fn detect(conn: &Connection, today: NaiveDate) -> Result<usize> {
    let since = (today - chrono::Duration::days(800)).to_string();
    let cats: HashMap<i64, Option<String>> = {
        let mut st = conn.prepare("SELECT id, system FROM category")?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut groups: HashMap<(i64, bool), Vec<Hit>> = HashMap::new();
    {
        let mut st = conn.prepare(
            "SELECT merchant_id, date, amount, account_id, category_id FROM txn
             WHERE deleted = 0 AND pending = 0 AND excluded = 0 AND merchant_id IS NOT NULL AND date >= ?1
               AND kind NOT IN ('cc_payment', 'adjustment') ORDER BY date",
        )?;
        let mut q = st.query([&since])?;
        while let Some(r) = q.next()? {
            let date: String = r.get(1)?;
            let Ok(date) = NaiveDate::parse_from_str(&date, "%Y-%m-%d") else { continue };
            let amount: i64 = r.get(2)?;
            groups.entry((r.get(0)?, amount > 0)).or_default().push(Hit { date, amount, account: r.get(3)?, category: r.get(4)? });
        }
    }

    let now = crate::now_iso();
    let mut found = 0;
    for ((merchant_id, inflow), hits) in groups {
        // Several charges on one day (e.g. two coffees) count once for timing.
        let mut dates: Vec<NaiveDate> = hits.iter().map(|h| h.date).collect();
        dates.dedup();
        let Some(freq) = frequency(&dates) else { continue };
        let last = *dates.last().expect("non-empty");
        let typical_gap = FREQS.iter().find(|f| f.0 == freq).map_or(30, |f| f.1);
        // A series that stopped more than three periods ago is history, not a recurring payment.
        if (today - last).num_days() > typical_gap * 3 + 10 {
            continue;
        }
        let mut recent: Vec<i64> = hits.iter().rev().take(3).map(|h| h.amount).collect();
        let med = median(&mut recent);
        let last_amount = hits.last().map_or(med, |h| h.amount);
        let amounts: Vec<i64> = hits.iter().map(|h| h.amount).collect();
        let spread = amounts.iter().max().unwrap_or(&0) - amounts.iter().min().unwrap_or(&0);
        let stable = spread.abs() * 10 <= med.abs().max(1) * 3; // within ±15%
        let category = hits.last().and_then(|h| h.category);
        let system = category.and_then(|c| cats.get(&c).cloned().flatten());
        let kind = match system.as_deref() {
            _ if inflow => "income",
            Some("subscriptions") => "subscription",
            Some("rent_mortgage") | Some("debt_payments") => "loan",
            Some("utilities") | Some("internet_phone") | Some("insurance") | Some("childcare") => "bill",
            Some("savings") | Some("investments") | Some("transfers") => "transfer",
            _ if stable && med.abs() < 30_000 && freq != "weekly" => "subscription",
            _ => "other",
        };
        // Fixed charges are tracked at their latest price (so an increase shows at once); variable bills by their median.
        let amount = if matches!(kind, "subscription" | "loan" | "income") { last_amount } else { med };
        // Price history: each change of more than 1% from the previous payment.
        let mut history: Vec<(String, i64)> = Vec::new();
        for h in &hits {
            if history.last().is_none_or(|(_, a)| (h.amount - a).abs() * 100 > a.abs()) {
                history.push((h.date.to_string(), h.amount));
            }
        }
        let next = next_after(last, freq);
        let name: String = conn.query_row("SELECT name FROM merchant WHERE id = ?1", [merchant_id], |r| r.get(0))?;
        let account = hits.last().map(|h| h.account.clone());

        let existing: Option<(i64, String, i64)> = conn
            .query_row(
                "SELECT id, status, amount FROM recurring WHERE merchant_id = ?1 AND frequency = ?2",
                params![merchant_id, freq],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let history_json = serde_json::to_string(&history).unwrap_or_else(|_| "[]".into());
        match existing {
            Some((id, status, old_amount)) => {
                conn.execute(
                    "UPDATE recurring SET amount = ?2, last_date = ?3, next_date = ?4, history = ?5, account_id = ?6, category_id = ?7, updated_at = ?8
                     WHERE id = ?1 AND source = 'auto'",
                    params![id, amount, last.to_string(), next.to_string(), history_json, account, category, now],
                )?;
                if status != "dismissed" && !inflow && amount.abs() * 100 > old_amount.abs() * 102 {
                    notify(
                        conn,
                        "price_increase",
                        &format!("price:{id}:{amount}"),
                        &format!("{name} went up"),
                        &format!("{name} now charges {} instead of {} ({freq}).", money(amount), money(old_amount)),
                    )?;
                }
            }
            None => {
                conn.execute(
                    "INSERT INTO recurring(merchant_id, name, account_id, category_id, frequency, amount, last_date, next_date, kind, status, source, history, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'detected', 'auto', ?10, ?11)",
                    params![merchant_id, name, account, category, freq, amount, last.to_string(), next.to_string(), kind, history_json, now],
                )?;
                if kind == "subscription" {
                    let id = conn.last_insert_rowid();
                    notify(
                        conn,
                        "new_subscription",
                        &format!("newsub:{id}"),
                        &format!("New subscription: {name}"),
                        &format!("{name} charges about {} {freq}. Confirm or dismiss it under Subscriptions.", money(amount)),
                    )?;
                }
            }
        }
        // The same merchant charged on two different accounts in its latest period: possibly paying twice.
        if kind == "subscription" {
            let window = last - chrono::Duration::days(typical_gap);
            let accounts: std::collections::HashSet<&str> = hits.iter().filter(|h| h.date > window).map(|h| h.account.as_str()).collect();
            if accounts.len() > 1 {
                notify(
                    conn,
                    "duplicate_subscription",
                    &format!("dupsub:{merchant_id}:{}", last.format("%Y-%m")),
                    &format!("Possible duplicate: {name}"),
                    &format!("{name} was charged on {} different accounts in the same period.", accounts.len()),
                )?;
            }
        }
        found += 1;
    }

    // Confirmed series whose payment is overdue by more than a week.
    let overdue: Vec<(i64, String, String)> = conn
        .prepare("SELECT id, name, next_date FROM recurring WHERE status = 'confirmed' AND next_date IS NOT NULL AND next_date < ?1")?
        .query_map([(today - chrono::Duration::days(7)).to_string()], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (id, name, due) in overdue {
        notify(
            conn,
            "missed_payment",
            &format!("missed:{id}:{due}"),
            &format!("{name} didn't arrive"),
            &format!("A payment for {name} was expected around {due}."),
        )?;
    }

    // Confirmed bills and subscriptions due in the next three days.
    for (id, name, due, amount) in upcoming(conn, today, today + chrono::Duration::days(3))? {
        let confirmed: bool = conn.query_row("SELECT status = 'confirmed' FROM recurring WHERE id = ?1", [id], |r| r.get(0))?;
        if confirmed && amount < 0 {
            notify(
                conn,
                "upcoming_payment",
                &format!("upcoming:{id}:{due}"),
                &format!("{name} is due {}", if due == today { "today".to_string() } else { format!("on {}", due.format("%b %-d")) }),
                &format!("About {} is expected to leave your account.", money(amount)),
            )?;
        }
    }
    Ok(found)
}

/// Upcoming expected payments in `[from, to]`, for bills/paycheck notifications and the calendar.
pub fn upcoming(conn: &Connection, from: NaiveDate, to: NaiveDate) -> Result<Vec<(i64, String, NaiveDate, i64)>> {
    let mut st =
        conn.prepare("SELECT id, name, next_date, frequency, amount FROM recurring WHERE status != 'dismissed' AND next_date IS NOT NULL")?;
    let rows: Vec<(i64, String, String, String, i64)> =
        st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?.collect::<rusqlite::Result<_>>()?;
    let mut out = Vec::new();
    for (id, name, next, freq, amount) in rows {
        let Ok(mut d) = NaiveDate::parse_from_str(&next, "%Y-%m-%d") else { continue };
        while d <= to {
            if d >= from {
                out.push((id, name.clone(), d, amount));
            }
            d = next_after(d, &freq);
        }
    }
    out.sort_by_key(|x| x.2);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ingest::tests::{acct, t};
    use crate::ingest::{IngestBatch, apply};

    fn d(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    #[test]
    fn frequencies() {
        let monthly: Vec<NaiveDate> = ["2026-01-15", "2026-02-15", "2026-03-16", "2026-04-15"].iter().map(|s| d(s)).collect();
        assert_eq!(frequency(&monthly), Some("monthly"));
        let biweekly: Vec<NaiveDate> = (0..6).map(|i| d("2026-01-02") + chrono::Duration::days(14 * i)).collect();
        assert_eq!(frequency(&biweekly), Some("biweekly"));
        assert_eq!(frequency(&[d("2025-03-01"), d("2026-03-02")]), Some("annual"));
        assert_eq!(frequency(&[d("2026-01-01"), d("2026-01-09"), d("2026-03-30"), d("2026-04-02")]), None);
    }

    #[test]
    fn detects_subscription_and_price_increase() {
        let (_d, mut conn) = crate::db::test_db();
        let mut added = Vec::new();
        for (i, m) in (1..=6).enumerate() {
            let amt = if m < 6 { -1549 } else { -1799 };
            added.push(t(&format!("n{i}"), "card", &format!("2026-0{m}-05"), amt, "NETFLIX.COM", None));
        }
        let b = IngestBatch {
            source: "plaid".into(),
            accounts: vec![acct("card", "credit", 0)],
            added: added[..5].to_vec(),
            ..Default::default()
        };
        apply(&mut conn, &b).unwrap();
        assert_eq!(detect(&conn, d("2026-05-20")).unwrap(), 1);
        let (kind, freq, amount, next): (String, String, i64, String) = conn
            .query_row("SELECT kind, frequency, amount, next_date FROM recurring", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap();
        assert_eq!((kind.as_str(), freq.as_str(), amount, next.as_str()), ("subscription", "monthly", -1549, "2026-06-05"));
        let recurring_cat: Option<String> =
            conn.query_row("SELECT c.system FROM recurring r JOIN category c ON c.id = r.category_id", [], |r| r.get(0)).unwrap();
        assert_eq!(recurring_cat.as_deref(), Some("subscriptions"));
        let b2 = IngestBatch { added: added[5..].to_vec(), ..b };
        apply(&mut conn, &b2).unwrap();
        detect(&conn, d("2026-06-20")).unwrap();
        let titles: Vec<String> = conn
            .prepare("SELECT title FROM notification ORDER BY id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert!(titles.iter().any(|t| t == "New subscription: Netflix"), "{titles:?}");
        assert!(titles.iter().any(|t| t == "Netflix went up"), "{titles:?}");
        let up = upcoming(&conn, d("2026-06-20"), d("2026-08-31")).unwrap();
        assert_eq!(up.iter().map(|u| u.2.to_string()).collect::<Vec<_>>(), vec!["2026-07-05", "2026-08-05"]);
        // Due soon: only once confirmed, and once per due date.
        detect(&conn, d("2026-07-03")).unwrap();
        let soon =
            || -> i64 { conn.query_row("SELECT count(*) FROM notification WHERE kind = 'upcoming_payment'", [], |r| r.get(0)).unwrap() };
        assert_eq!(soon(), 0);
        conn.execute("UPDATE recurring SET status = 'confirmed'", []).unwrap();
        detect(&conn, d("2026-07-03")).unwrap();
        detect(&conn, d("2026-07-04")).unwrap();
        assert_eq!(soon(), 1);
    }
}
