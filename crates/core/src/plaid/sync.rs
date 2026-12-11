//! `/transactions/sync` plus balances, liabilities and investments for one bank connection.
//!
//! The network part runs without the database: [`prepare`] reads what it needs, [`fetch`] talks to
//! Plaid, and [`commit`] applies everything in one transaction and only then saves the new cursor,
//! so an interrupted sync is simply repeated next time.

use std::future::Future;

use rusqlite::{Connection, OptionalExtension, params};
use secrecy::{ExposeSecret, SecretString};
use serde::Deserialize;
use serde_json::json;

use super::map::{self, SyncPage};
use super::{Client, PlaidError};
use crate::ingest::{IngestBatch, IngestReport};

/// Every page of one update, collected. `next_cursor` is the cursor to save after applying it.
#[derive(Debug, Default)]
pub struct Collected {
    pub added: Vec<map::Transaction>,
    pub modified: Vec<map::Transaction>,
    pub removed: Vec<String>,
    pub next_cursor: Option<String>,
}

/// Pages through an update. If Plaid's data changes mid-way
/// (TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION), the whole update restarts from `start`.
pub async fn collect<F, Fut>(start: Option<String>, mut page: F) -> Result<Collected, PlaidError>
where
    F: FnMut(Option<String>) -> Fut,
    Fut: Future<Output = Result<SyncPage, PlaidError>>,
{
    'restart: for _ in 0..5 {
        let mut out = Collected::default();
        let mut cursor = start.clone();
        for _ in 0..10_000 {
            match page(cursor.clone()).await {
                Err(e) if e.code() == "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION" => continue 'restart,
                Err(e) => return Err(e),
                Ok(p) => {
                    out.added.extend(p.added);
                    out.modified.extend(p.modified);
                    out.removed.extend(p.removed.into_iter().map(|r| r.transaction_id));
                    // An empty cursor means Plaid has nothing ready yet: keep the old one.
                    let next = Some(p.next_cursor).filter(|c| !c.is_empty()).or(cursor.clone());
                    if !p.has_more {
                        out.next_cursor = next;
                        return Ok(out);
                    }
                    cursor = next;
                }
            }
        }
        return Err(PlaidError::Refused("Plaid returned too many pages.".into()));
    }
    Err(PlaidError::Refused("Plaid’s data kept changing during the sync. Try again in a few minutes.".into()))
}

/// What a sync needs from the database, read up front.
pub struct Job {
    pub item_id: String,
    pub institution: String,
    pub token: SecretString,
    pub cursor: Option<String>,
    pub products: Vec<String>,
    /// Investment transactions are fetched from this date (two years back on the first sync).
    pub inv_from: String,
}

pub fn prepare(conn: &Connection, item_id: &str) -> crate::Result<Job> {
    let (institution, cursor, products): (String, Option<String>, String) = conn
        .query_row("SELECT institution_name, cursor, products FROM item WHERE id = ?1", [item_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .optional()?
        .ok_or(crate::Error::NotFound)?;
    let today = crate::today();
    let since_last: Option<String> =
        conn.query_row("SELECT max(i.date) FROM inv_txn i JOIN account a ON a.id = i.account_id WHERE a.item_id = ?1", [item_id], |r| {
            r.get(0)
        })?;
    let inv_from = match since_last.and_then(|d| chrono::NaiveDate::parse_from_str(&d, "%Y-%m-%d").ok()) {
        Some(d) => (d - chrono::Duration::days(30)).to_string(),
        None => (today - chrono::Duration::days(730)).to_string(),
    };
    Ok(Job {
        item_id: item_id.into(),
        institution,
        token: super::access_token(conn, item_id)?,
        cursor,
        products: serde_json::from_str(&products).unwrap_or_default(),
        inv_from,
    })
}

#[derive(Debug)]
pub struct Fetched {
    pub batch: IngestBatch,
    pub cursor: Option<String>,
}

/// Talks to Plaid. Liabilities and investments are fetched when the connection has them.
pub async fn fetch(client: &Client, job: &Job) -> Result<Fetched, PlaidError> {
    let token = job.token.expose_secret();
    let data = collect(job.cursor.clone(), |cursor| async move {
        let mut body = json!({"access_token": token, "count": 500, "options": {"include_original_description": true, "personal_finance_category_version": "v2"}});
        if let Some(c) = cursor {
            body["cursor"] = json!(c);
        }
        client.post::<SyncPage>("/transactions/sync", body).await
    })
    .await?;

    let inst = Some(job.institution.as_str());
    let mut batch = IngestBatch { source: "plaid".into(), item_id: Some(job.item_id.clone()), ..Default::default() };
    // Balances of every account come from the free /accounts/get. The sync's own `accounts` lists only
    // accounts with transactions in that update and never investment accounts, so relying on it left
    // those balances as they were at the first sync.
    #[derive(Deserialize)]
    struct R {
        accounts: Vec<map::Account>,
    }
    let accounts = client.post::<R>("/accounts/get", json!({"access_token": token})).await?.accounts;
    batch.accounts = accounts.iter().map(|a| map::account(a, inst)).collect::<Result<_, _>>()?;
    batch.added = data.added.iter().map(map::transaction).collect::<Result<_, _>>()?;
    batch.modified = data.modified.iter().map(map::transaction).collect::<Result<_, _>>()?;
    batch.removed = data.removed;

    let has = |p: &str| job.products.iter().any(|x| x == p);
    if has("liabilities") {
        #[derive(Deserialize)]
        struct R {
            liabilities: map::Liabilities,
        }
        match client.post::<R>("/liabilities/get", json!({"access_token": token})).await {
            Ok(r) => batch.debts = map::debts(&r.liabilities)?,
            // A bank that doesn't support it shouldn't fail the whole sync.
            Err(e) if matches!(e.code(), "PRODUCTS_NOT_SUPPORTED" | "NO_LIABILITY_ACCOUNTS" | "PRODUCT_NOT_READY") => {}
            Err(e) => return Err(e),
        }
    }
    if has("investments") {
        #[derive(Deserialize)]
        struct H {
            holdings: Vec<map::Holding>,
            securities: Vec<map::Security>,
        }
        #[derive(Deserialize)]
        struct T {
            investment_transactions: Vec<map::InvTransaction>,
            securities: Vec<map::Security>,
            total_investment_transactions: usize,
        }
        let skip = |e: &PlaidError| matches!(e.code(), "PRODUCTS_NOT_SUPPORTED" | "NO_INVESTMENT_ACCOUNTS" | "PRODUCT_NOT_READY");
        match client.post::<H>("/investments/holdings/get", json!({"access_token": token})).await {
            Ok(h) => {
                batch.holdings = h.holdings.iter().map(map::holding).collect::<Result<_, _>>()?;
                batch.securities.extend(h.securities.iter().map(map::security));
            }
            Err(e) if skip(&e) => {}
            Err(e) => return Err(e),
        }
        let end = crate::today().to_string();
        let mut offset = 0;
        loop {
            let body =
                json!({"access_token": token, "start_date": job.inv_from, "end_date": end, "options": {"count": 500, "offset": offset}});
            match client.post::<T>("/investments/transactions/get", body).await {
                Ok(t) => {
                    offset += t.investment_transactions.len();
                    batch.inv_txns.extend(t.investment_transactions.iter().map(map::inv_txn).collect::<Result<Vec<_>, _>>()?);
                    batch.securities.extend(t.securities.iter().map(map::security));
                    if t.investment_transactions.is_empty() || offset >= t.total_investment_transactions {
                        break;
                    }
                }
                Err(e) if skip(&e) => break,
                Err(e) => return Err(e),
            }
        }
    }
    Ok(Fetched { batch, cursor: data.next_cursor })
}

/// Applies a fetched update, then saves the cursor and marks the connection healthy.
pub fn commit(conn: &mut Connection, item_id: &str, f: &Fetched) -> crate::Result<IngestReport> {
    if !super::item_exists(conn, item_id)? {
        return Err(crate::Error::NotFound);
    }
    let report = crate::ingest::apply(conn, &f.batch)?;
    conn.execute("UPDATE item SET cursor = ?2 WHERE id = ?1", params![item_id, f.cursor])?;
    super::set_status(conn, item_id, "ok", None)?;
    crate::recurring::detect(conn, crate::today())?;
    Ok(report)
}

/// Records a failed sync on the connection, so the UI can show it (and offer Reconnect).
pub fn fail(conn: &Connection, item_id: &str, e: &PlaidError) -> crate::Result<()> {
    let status = if matches!(e.code(), "ITEM_LOGIN_REQUIRED" | "PENDING_EXPIRATION" | "ACCESS_NOT_GRANTED" | "NO_ACCOUNTS") {
        "login_required"
    } else {
        "error"
    };
    super::set_status(conn, item_id, status, Some(&e.to_string()))
}

pub fn log_run(conn: &Connection, item_id: &str, started: &str, result: &Result<IngestReport, String>) -> crate::Result<()> {
    let (status, r, err) = match result {
        Ok(r) => ("ok", r.clone(), None),
        Err(e) => ("error", IngestReport::default(), Some(e.as_str())),
    };
    conn.execute(
        "INSERT INTO sync_run(item_id, started_at, finished_at, status, added, modified, removed, error) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![item_id, started, crate::now_iso(), status, r.added as i64, r.modified as i64, r.removed as i64, err],
    )?;
    // Keep a bounded history.
    conn.execute("DELETE FROM sync_run WHERE id NOT IN (SELECT id FROM sync_run ORDER BY id DESC LIMIT 500)", [])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn page(ids: &[&str], cursor: &str, more: bool) -> SyncPage {
        let added: Vec<String> = ids
            .iter()
            .map(|i| format!(r#"{{"transaction_id":"{i}","account_id":"a","amount":1.25,"iso_currency_code":"USD","date":"2026-11-01","name":"X","pending":false}}"#))
            .collect();
        serde_json::from_str(&format!(r#"{{"added":[{}],"next_cursor":"{cursor}","has_more":{more}}}"#, added.join(","))).unwrap()
    }

    fn mutation() -> PlaidError {
        PlaidError::Api {
            status: 400,
            error_type: "TRANSACTIONS_ERROR".into(),
            code: "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION".into(),
            message: "m".into(),
            request_id: None,
        }
    }

    #[tokio::test]
    async fn pages_until_done_and_restarts_on_mutation() {
        // First pass: page 1 ok, page 2 fails with a mutation. Second pass from the original cursor succeeds.
        let calls = RefCell::new(Vec::new());
        let fail_once = RefCell::new(true);
        let out = collect(Some("c0".into()), |c| {
            calls.borrow_mut().push(c.clone());
            let r = match c.as_deref() {
                Some("c0") => Ok(page(&["t1", "t2"], "c1", true)),
                Some("c1") if fail_once.replace(false) => Err(mutation()),
                Some("c1") => Ok(page(&["t3"], "c2", false)),
                _ => unreachable!(),
            };
            async move { r }
        })
        .await
        .unwrap();
        assert_eq!(*calls.borrow(), [Some("c0".into()), Some("c1".into()), Some("c0".into()), Some("c1".into())]);
        assert_eq!(
            out.added.iter().map(|t| t.transaction_id.as_str()).collect::<Vec<_>>(),
            ["t1", "t2", "t3"],
            "no duplicates from the abandoned pass"
        );
        assert_eq!(out.next_cursor.as_deref(), Some("c2"));
    }

    #[tokio::test]
    async fn empty_cursor_keeps_the_old_one() {
        let out = collect(Some("c0".into()), |_| async { Ok(page(&[], "", false)) }).await.unwrap();
        assert_eq!(out.next_cursor.as_deref(), Some("c0"));
    }

    #[tokio::test]
    async fn other_errors_stop() {
        let r = collect(None, |_| async {
            Err(PlaidError::Api {
                status: 400,
                error_type: "ITEM_ERROR".into(),
                code: "ITEM_LOGIN_REQUIRED".into(),
                message: "m".into(),
                request_id: None,
            })
        })
        .await;
        assert_eq!(r.unwrap_err().code(), "ITEM_LOGIN_REQUIRED");
    }

    /// A stub Plaid on 127.0.0.1: answers each request by path, one request per connection.
    fn stub(routes: &'static [(&'static str, &'static str)]) -> (String, std::thread::JoinHandle<Vec<String>>) {
        use std::io::{BufRead, BufReader, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let h = std::thread::spawn(move || {
            let mut seen = Vec::new();
            for _ in 0..routes.len() {
                let (stream, _) = listener.accept().unwrap();
                let mut r = BufReader::new(stream);
                let mut line = String::new();
                r.read_line(&mut line).unwrap();
                let path = line.split_whitespace().nth(1).unwrap_or_default().to_string();
                let mut len = 0;
                loop {
                    let mut h = String::new();
                    r.read_line(&mut h).unwrap();
                    if h == "\r\n" {
                        break;
                    }
                    if let Some(v) = h.to_ascii_lowercase().strip_prefix("content-length:") {
                        len = v.trim().parse().unwrap();
                    }
                }
                r.read_exact(&mut vec![0; len]).unwrap();
                let body = routes.iter().find(|(p, _)| *p == path).map_or("{}", |(_, b)| b);
                let mut w = r.into_inner();
                write!(
                    w,
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
                seen.push(path);
            }
            seen
        });
        (base, h)
    }

    #[tokio::test]
    async fn every_account_gets_its_balance_not_only_those_in_the_sync() {
        // The sync lists only the checking account (it had a transaction); the investment account, like a
        // trust or brokerage account, is never in it. Its new balance must still arrive.
        let (base, server) = stub(&[
            (
                "/transactions/sync",
                r#"{"added":[{"transaction_id":"t1","account_id":"chk","amount":5,"iso_currency_code":"USD","date":"2026-12-01","name":"X","pending":false}],
                    "modified":[],"removed":[],"next_cursor":"c1","has_more":false,
                    "accounts":[{"account_id":"chk","balances":{"current":100,"available":100,"iso_currency_code":"USD"},"name":"Checking","type":"depository"}]}"#,
            ),
            (
                "/accounts/get",
                r#"{"accounts":[{"account_id":"chk","balances":{"current":100,"available":100,"iso_currency_code":"USD"},"name":"Checking","type":"depository"},
                                {"account_id":"trust","balances":{"current":25000.5,"iso_currency_code":"USD"},"name":"Family Trust","type":"investment"}]}"#,
            ),
        ]);
        let client = Client::with_base(&base, "id", SecretString::from("s")).unwrap();
        let job = Job {
            item_id: "item".into(),
            institution: "Bank".into(),
            token: SecretString::from("tok"),
            cursor: None,
            products: vec!["transactions".into()],
            inv_from: "2026-01-01".into(),
        };
        let f = fetch(&client, &job).await.unwrap();
        assert_eq!(server.join().unwrap(), ["/transactions/sync", "/accounts/get"]);
        let bal: Vec<(&str, Option<i64>)> = f.batch.accounts.iter().map(|a| (a.provider_id.as_str(), a.balance_current)).collect();
        assert_eq!(bal, [("chk", Some(10_000)), ("trust", Some(2_500_050))]);
    }

    #[test]
    fn commit_saves_cursor_only_with_the_data() {
        let (_d, mut conn) = crate::db::test_db();
        super::super::save_item(&conn, "item", &SecretString::from("tok"), None, "Bank", &[]).unwrap();
        let mut batch = IngestBatch { source: "plaid".into(), item_id: Some("item".into()), ..Default::default() };
        batch.accounts = vec![crate::ingest::tests::acct("a", "depository", 100)];
        batch.added = vec![crate::ingest::tests::t("t1", "a", "2026-11-01", -125, "X", None)];
        let f = Fetched { batch, cursor: Some("c9".into()) };
        let r = commit(&mut conn, "item", &f).unwrap();
        assert_eq!(r.added, 1);
        let (cursor, status): (Option<String>, String) =
            conn.query_row("SELECT cursor, status FROM item", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((cursor.as_deref(), status.as_str()), (Some("c9"), "ok"));
        let acct_item: Option<String> = conn.query_row("SELECT item_id FROM account", [], |r| r.get(0)).unwrap();
        assert_eq!(acct_item.as_deref(), Some("item"));
    }
}
