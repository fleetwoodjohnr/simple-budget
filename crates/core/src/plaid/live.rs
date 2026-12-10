//! Live tests against Plaid Sandbox with the developer's own keys. Not run by default or in CI:
//!
//! ```sh
//! set -a; . ~/.config/simple-budget-dev/sandbox.env; set +a
//! cargo test -p simple-budget-core plaid_sandbox -- --ignored --nocapture
//! ```

use secrecy::{ExposeSecret, SecretString};
use serde::Deserialize;
use serde_json::json;

use super::sync::{commit, fetch};
use super::{Client, Env, LinkResult, save_item};

fn client() -> Client {
    let id = std::env::var("PLAID_CLIENT_ID").expect("set PLAID_CLIENT_ID (see the module docs)");
    let secret = std::env::var("PLAID_SECRET").expect("set PLAID_SECRET (see the module docs)");
    Client::new(Env::Sandbox, &id, SecretString::from(secret)).unwrap()
}

/// A Sandbox Item without the Link UI.
async fn sandbox_item(c: &Client, products: &[&str]) -> (SecretString, String) {
    #[derive(Deserialize)]
    struct R {
        public_token: String,
    }
    let r: R = c
        .post(
            "/sandbox/public_token/create",
            json!({"institution_id": "ins_109508", "initial_products": products, "options": {"override_username": "user_transactions_dynamic", "override_password": "pass_good"}}),
        )
        .await
        .unwrap();
    c.exchange(&SecretString::from(r.public_token)).await.unwrap()
}

#[tokio::test]
#[ignore = "needs Plaid Sandbox keys"]
async fn plaid_sandbox_sync_reauth_and_hosted_link() {
    let c = client();
    c.test().await.expect("keys work");

    // Hosted Link: a link token with a hosted URL, and no session yet.
    let start = c.link_start("live-test-user", &["liabilities".into()], None).await.expect("hosted link token");
    assert!(start.hosted_link_url.starts_with("https://"), "{}", start.hosted_link_url);
    assert!(matches!(c.link_result(&start.link_token).await.unwrap(), LinkResult::Pending));
    println!("Hosted Link URL (open it to try the flow by hand): {}", start.hosted_link_url);

    let (token, item_id) = sandbox_item(&c, &["transactions", "liabilities"]).await;
    let (_d, mut conn) = crate::db::test_db();
    save_item(&conn, &item_id, &token, Some("ins_109508"), "First Platypus Bank", &["transactions".into(), "liabilities".into()]).unwrap();

    // Transactions take a moment to be ready in Sandbox; sync until they arrive.
    let mut added = 0;
    for attempt in 0..20 {
        let job = super::sync::prepare(&conn, &item_id).unwrap();
        let f = fetch(&c, &job).await.expect("sync");
        let r = commit(&mut conn, &item_id, &f).unwrap();
        added += r.added;
        println!("sync {attempt}: {r:?}");
        if added > 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
    }
    assert!(added > 0, "Sandbox returned no transactions");
    let accounts: i64 = conn.query_row("SELECT count(*) FROM account", [], |r| r.get(0)).unwrap();
    let debts: i64 = conn.query_row("SELECT count(*) FROM debt_terms", [], |r| r.get(0)).unwrap();
    println!("accounts {accounts}, debts {debts}");
    assert!(accounts > 0);

    // A second sync with the saved cursor brings nothing new (or only Sandbox's dynamic updates).
    let job = super::sync::prepare(&conn, &item_id).unwrap();
    assert!(job.cursor.is_some(), "cursor saved");
    commit(&mut conn, &item_id, &fetch(&c, &job).await.unwrap()).unwrap();

    // Force a re-login: the next sync must report ITEM_LOGIN_REQUIRED, and update mode must start.
    let _: serde_json::Value = c.post("/sandbox/item/reset_login", json!({"access_token": token.expose_secret()})).await.unwrap();
    let job = super::sync::prepare(&conn, &item_id).unwrap();
    let e = fetch(&c, &job).await.expect_err("login required");
    assert_eq!(e.code(), "ITEM_LOGIN_REQUIRED");
    super::sync::fail(&conn, &item_id, &e).unwrap();
    let status: String = conn.query_row("SELECT status FROM item", [], |r| r.get(0)).unwrap();
    assert_eq!(status, "login_required");
    let update = c.link_start("live-test-user", &[], Some(&token)).await.expect("update-mode link token");
    assert!(update.hosted_link_url.starts_with("https://"));

    c.remove_item(&token).await.unwrap();
}
