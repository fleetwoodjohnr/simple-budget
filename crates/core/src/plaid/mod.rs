//! Plaid, on the user's own keys. Polling only (no webhooks, no listening socket), Hosted Link in
//! the system browser, and a guard so endpoints Plaid bills per call never run silently.
//!
//! Secrets (client secret, access tokens) live in the encrypted database's `secret` table, are held
//! as `SecretString`, and never cross the IPC boundary or reach a log.

#[cfg(test)]
mod live;
pub mod map;
pub mod sync;
pub mod usage;

use std::time::Duration;

use rusqlite::{Connection, OptionalExtension, params};
use secrecy::{ExposeSecret, SecretString};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{Profile, db};

/// Endpoints Plaid charges for on every call. Nothing in Simple Budget calls them unless the user
/// confirmed that specific call (`post_paid`).
pub const PAID: &[&str] = &["/accounts/balance/get", "/transactions/refresh", "/investments/refresh"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Env {
    Sandbox,
    Production,
}

impl Env {
    /// Each profile talks to exactly one Plaid environment; the demo profile to none.
    pub fn for_profile(p: Profile) -> Option<Env> {
        match p {
            Profile::Demo => None,
            Profile::Sandbox => Some(Env::Sandbox),
            Profile::Production => Some(Env::Production),
        }
    }
    fn base(self) -> &'static str {
        match self {
            Env::Sandbox => "https://sandbox.plaid.com",
            Env::Production => "https://production.plaid.com",
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum PlaidError {
    #[error("{message}")]
    Api { status: u16, error_type: String, code: String, message: String, request_id: Option<String> },
    #[error("Couldn’t reach Plaid. Check your internet connection and try again. ({0})")]
    Network(String),
    #[error("{0}")]
    Refused(String),
}

impl PlaidError {
    pub fn code(&self) -> &str {
        match self {
            PlaidError::Api { code, .. } => code,
            PlaidError::Network(_) => "NETWORK",
            PlaidError::Refused(_) => "REFUSED",
        }
    }

    /// A short hint for the most common problems, shown under the error.
    pub fn hint(&self) -> Option<&'static str> {
        Some(match self.code() {
            "INVALID_API_KEYS" => "Check the client ID and the secret for this environment on dashboard.plaid.com → Developers → Keys.",
            "INVALID_PRODUCT" | "PRODUCTS_NOT_SUPPORTED" => "This product isn’t enabled for your Plaid team or this bank.",
            "ITEM_LOGIN_REQUIRED" => "The bank needs you to sign in again. Use Reconnect.",
            "INSTITUTION_DOWN" | "INSTITUTION_NOT_RESPONDING" => "The bank isn’t responding right now. Try again later.",
            "RATE_LIMIT_EXCEEDED" => "Plaid is limiting requests. Wait a few minutes.",
            "OAUTH_INSTITUTION_REDIRECT_URI_REQUIRED" | "INVALID_LINK_CUSTOMIZATION" => {
                "This bank needs an OAuth redirect setting on your Plaid team. See docs/PLAID_SETUP.md."
            }
            "ADDITION_LIMIT" | "PRODUCTION_ITEM_LIMIT_REACHED" => "Your Plaid plan’s limit on connected banks has been reached.",
            _ => return None,
        })
    }
}

impl From<PlaidError> for crate::Error {
    fn from(e: PlaidError) -> Self {
        let hint = e.hint().map(|h| format!(" {h}")).unwrap_or_default();
        crate::Error::Invalid(format!("Plaid: {e}{hint}"))
    }
}

#[derive(Deserialize, Default)]
struct ApiError {
    #[serde(default)]
    error_type: String,
    #[serde(default)]
    error_code: String,
    #[serde(default)]
    error_message: String,
    display_message: Option<String>,
    request_id: Option<String>,
}

pub struct Client {
    http: reqwest::Client,
    base: String,
    client_id: String,
    secret: SecretString,
}

fn backoff(attempt: u32) -> Duration {
    let mut b = [0u8; 2];
    let jitter = getrandom::fill(&mut b).map(|_| u64::from(u16::from_le_bytes(b)) % 500).unwrap_or(0);
    Duration::from_millis(500 * 2u64.pow(attempt) + jitter)
}

impl Client {
    pub fn new(env: Env, client_id: &str, secret: SecretString) -> Result<Self, PlaidError> {
        Self::with_base(env.base(), client_id, secret)
    }

    pub fn with_base(base: &str, client_id: &str, secret: SecretString) -> Result<Self, PlaidError> {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(90))
            .user_agent(concat!("SimpleBudget/", env!("CARGO_PKG_VERSION")))
            .https_only(!base.starts_with("http://127.0.0.1"))
            .build()
            .map_err(|e| PlaidError::Network(e.to_string()))?;
        Ok(Self { http, base: base.trim_end_matches('/').to_string(), client_id: client_id.to_string(), secret })
    }

    /// A free endpoint. Refuses the per-call-billed ones.
    pub async fn post<T: DeserializeOwned>(&self, path: &str, body: serde_json::Value) -> Result<T, PlaidError> {
        if PAID.contains(&path) {
            return Err(PlaidError::Refused(format!("{path} is billed per call and needs your confirmation.")));
        }
        self.send(path, body).await
    }

    /// A billed endpoint, only after the user confirmed this call.
    pub async fn post_paid<T: DeserializeOwned>(&self, path: &str, body: serde_json::Value, confirmed: bool) -> Result<T, PlaidError> {
        if !confirmed {
            return Err(PlaidError::Refused(format!("{path} is billed per call and needs your confirmation.")));
        }
        self.send(path, body).await
    }

    async fn send<T: DeserializeOwned>(&self, path: &str, mut body: serde_json::Value) -> Result<T, PlaidError> {
        body["client_id"] = json!(self.client_id);
        body["secret"] = json!(self.secret.expose_secret());
        let url = format!("{}{path}", self.base);
        let mut attempt = 0;
        loop {
            let resp = self.http.post(&url).json(&body).send().await;
            let retry = attempt < 3;
            match resp {
                Err(e) => {
                    if retry && (e.is_timeout() || e.is_connect()) {
                        tokio::time::sleep(backoff(attempt)).await;
                        attempt += 1;
                        continue;
                    }
                    return Err(PlaidError::Network(e.without_url().to_string()));
                }
                Ok(r) => {
                    let status = r.status();
                    let bytes = r.bytes().await.map_err(|e| PlaidError::Network(e.without_url().to_string()))?;
                    if status.is_success() {
                        return serde_json::from_slice(&bytes)
                            .map_err(|e| PlaidError::Refused(format!("Plaid sent an unexpected response to {path}: {e}")));
                    }
                    let err: ApiError = serde_json::from_slice(&bytes).unwrap_or_default();
                    let transient = status.as_u16() == 429
                        || status.is_server_error()
                        || err.error_code == "RATE_LIMIT_EXCEEDED"
                        || err.error_type == "API_ERROR";
                    if retry && transient {
                        tokio::time::sleep(backoff(attempt)).await;
                        attempt += 1;
                        continue;
                    }
                    let message = err.display_message.filter(|m| !m.is_empty()).unwrap_or(if err.error_message.is_empty() {
                        format!("Plaid returned HTTP {status}.")
                    } else {
                        err.error_message
                    });
                    return Err(PlaidError::Api {
                        status: status.as_u16(),
                        error_type: err.error_type,
                        code: err.error_code,
                        message,
                        request_id: err.request_id,
                    });
                }
            }
        }
    }

    /// Checks the keys with a free call.
    pub async fn test(&self) -> Result<(), PlaidError> {
        let _: serde_json::Value = self.post("/institutions/get", json!({"count": 1, "offset": 0, "country_codes": ["US"]})).await?;
        Ok(())
    }

    pub async fn search_institutions(&self, query: &str) -> Result<Vec<Institution>, PlaidError> {
        #[derive(Deserialize)]
        struct R {
            institutions: Vec<Institution>,
        }
        let r: R = self
            .post("/institutions/search", json!({"query": query, "products": ["transactions"], "country_codes": ["US"], "options": {"include_optional_metadata": false}}))
            .await?;
        Ok(r.institutions)
    }

    /// Starts Hosted Link. New connection: `products` and `optional`; reconnect (update mode): `access_token`.
    pub async fn link_start(
        &self,
        user_id: &str,
        optional: &[String],
        access_token: Option<&SecretString>,
    ) -> Result<LinkStart, PlaidError> {
        let mut body = json!({
            "client_name": "Simple Budget",
            "language": "en",
            "country_codes": ["US"],
            "user": {"client_user_id": user_id},
            "hosted_link": {},
        });
        match access_token {
            Some(t) => body["access_token"] = json!(t.expose_secret()),
            None => {
                body["products"] = json!(["transactions"]);
                body["transactions"] = json!({"days_requested": 730});
                if !optional.is_empty() {
                    body["optional_products"] = json!(optional);
                }
            }
        }
        let r: LinkStart = self.post("/link/token/create", body).await?;
        if !r.hosted_link_url.starts_with("https://") {
            return Err(PlaidError::Refused("Plaid didn’t return a secure Link address.".into()));
        }
        Ok(r)
    }

    /// Where a Hosted Link session stands. Plaid keeps the results for six hours.
    pub async fn link_result(&self, link_token: &str) -> Result<LinkResult, PlaidError> {
        let r: map::LinkTokenGet = self.post("/link/token/get", json!({"link_token": link_token})).await?;
        Ok(map::link_result(r))
    }

    pub async fn exchange(&self, public_token: &SecretString) -> Result<(SecretString, String), PlaidError> {
        #[derive(Deserialize)]
        struct R {
            access_token: String,
            item_id: String,
        }
        let r: R = self.post("/item/public_token/exchange", json!({"public_token": public_token.expose_secret()})).await?;
        Ok((SecretString::from(r.access_token), r.item_id))
    }

    pub async fn remove_item(&self, access_token: &SecretString) -> Result<(), PlaidError> {
        let _: serde_json::Value = self.post("/item/remove", json!({"access_token": access_token.expose_secret()})).await?;
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Institution {
    #[serde(alias = "institution_id")]
    pub institution_id: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct LinkStart {
    pub link_token: String,
    pub hosted_link_url: String,
    pub expiration: String,
}

#[derive(Debug)]
pub enum LinkResult {
    /// The user hasn't finished in the browser yet.
    Pending,
    /// The user left Link, or it failed.
    Exited(Option<String>),
    /// A new bank connection.
    Added { public_token: SecretString, institution_id: Option<String>, institution_name: Option<String> },
    /// Update mode finished: the existing connection works again.
    Updated,
}

// ---------- stored state ----------

/// A Hosted Link session for a new connection, kept until its result is handled. Plaid keeps link
/// results for 6 hours; a bank finished in the browser after the app's dialog closed (or after the
/// app quit) is still exchanged and counted then, instead of becoming an uncounted Trial connection.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingLink {
    pub link_token: String,
    pub optional: Vec<String>,
    /// Unix seconds.
    pub until: u64,
}

const PENDING_LINKS: &str = "plaid.pending_links";
const PENDING_FOR: u64 = 6 * 3600;

fn unix_now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

pub fn pending_links(conn: &Connection) -> crate::Result<Vec<PendingLink>> {
    let all: Vec<PendingLink> = db::get_setting(conn, PENDING_LINKS)?.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
    let now = unix_now();
    Ok(all.into_iter().filter(|p| p.until > now).collect())
}

fn save_pending(conn: &Connection, list: &[PendingLink]) -> crate::Result<()> {
    db::set_setting(conn, PENDING_LINKS, &serde_json::to_string(list).unwrap_or_else(|_| "[]".into()))
}

pub fn add_pending(conn: &Connection, link_token: &str, optional: &[String]) -> crate::Result<()> {
    let mut list = pending_links(conn)?;
    list.push(PendingLink { link_token: link_token.into(), optional: optional.to_vec(), until: unix_now() + PENDING_FOR });
    save_pending(conn, &list)
}

/// Takes the session out of the list, so only one caller exchanges its token. None: someone else did.
pub fn claim_pending(conn: &Connection, link_token: &str) -> crate::Result<Option<PendingLink>> {
    let mut list = pending_links(conn)?;
    let Some(i) = list.iter().position(|p| p.link_token == link_token) else { return Ok(None) };
    let p = list.remove(i);
    save_pending(conn, &list)?;
    Ok(Some(p))
}

/// Puts a claimed session back after a failed exchange, to try again later.
pub fn restore_pending(conn: &Connection, p: PendingLink) -> crate::Result<()> {
    let mut list = pending_links(conn)?;
    list.push(p);
    save_pending(conn, &list)
}

pub fn env_for(profile: Profile) -> crate::Result<Env> {
    Env::for_profile(profile)
        .ok_or_else(|| crate::Error::Invalid("The demo profile can’t connect banks. Open the Sandbox or My accounts profile.".into()))
}

pub fn client(conn: &Connection, env: Env) -> crate::Result<Client> {
    let id = db::get_setting(conn, "plaid.client_id")?;
    let secret = db::get_secret(conn, "plaid.secret")?;
    match (id, secret) {
        (Some(id), Some(secret)) => Ok(Client::new(env, &id, secret)?),
        _ => Err(crate::Error::Invalid("Add your Plaid keys first (Settings → Connections).".into())),
    }
}

pub fn save_credentials(conn: &Connection, client_id: &str, secret: &SecretString) -> crate::Result<()> {
    db::set_setting(conn, "plaid.client_id", client_id)?;
    db::set_secret(conn, "plaid.secret", secret)
}

/// Forgets the keys. Bank connections stay (their access tokens are useless without the keys).
pub fn forget_credentials(conn: &Connection) -> crate::Result<()> {
    conn.execute("DELETE FROM setting WHERE key = 'plaid.client_id'", [])?;
    db::delete_secret(conn, "plaid.secret")
}

/// A stable, random Link user id for this profile (Plaid needs one; it identifies nobody).
pub fn user_id(conn: &Connection) -> crate::Result<String> {
    if let Some(u) = db::get_setting(conn, "plaid.user_id")? {
        return Ok(u);
    }
    let u = uuid::Uuid::new_v4().to_string();
    db::set_setting(conn, "plaid.user_id", &u)?;
    Ok(u)
}

fn token_key(item_id: &str) -> String {
    format!("plaid.token.{item_id}")
}

pub fn access_token(conn: &Connection, item_id: &str) -> crate::Result<SecretString> {
    db::get_secret(conn, &token_key(item_id))?.ok_or(crate::Error::NotFound)
}

pub fn save_item(
    conn: &Connection,
    item_id: &str,
    token: &SecretString,
    institution_id: Option<&str>,
    institution_name: &str,
    products: &[String],
) -> crate::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO item(id, institution_id, institution_name, products, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET institution_id = excluded.institution_id, institution_name = excluded.institution_name, products = excluded.products",
        params![item_id, institution_id, institution_name, serde_json::to_string(products).unwrap_or_default(), crate::now_iso()],
    )?;
    db::set_secret(&tx, &token_key(item_id), token)?;
    tx.commit()?;
    Ok(())
}

/// Deletes the connection and its token. Its accounts and history stay, as disconnected accounts.
pub fn delete_item(conn: &Connection, item_id: &str) -> crate::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("UPDATE account SET item_id = NULL WHERE item_id = ?1", [item_id])?;
    tx.execute("DELETE FROM item WHERE id = ?1", [item_id])?;
    db::delete_secret(&tx, &token_key(item_id))?;
    tx.commit()?;
    Ok(())
}

pub fn set_status(conn: &Connection, item_id: &str, status: &str, detail: Option<&str>) -> crate::Result<()> {
    conn.execute(
        "UPDATE item SET status = ?2, status_detail = ?3, last_sync_at = ?4,
           last_success_at = CASE WHEN ?2 = 'ok' THEN ?4 ELSE last_success_at END WHERE id = ?1",
        params![item_id, status, detail, crate::now_iso()],
    )?;
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemView {
    pub id: String,
    pub institution_id: Option<String>,
    pub institution_name: String,
    pub products: Vec<String>,
    pub status: String,
    pub status_detail: Option<String>,
    pub last_sync_at: Option<String>,
    pub last_success_at: Option<String>,
    pub created_at: String,
    pub accounts: i64,
}

pub fn items(conn: &Connection) -> crate::Result<Vec<ItemView>> {
    let mut st = conn.prepare(
        "SELECT id, institution_id, institution_name, products, status, status_detail, last_sync_at, last_success_at, created_at,
                (SELECT count(*) FROM account a WHERE a.item_id = item.id)
         FROM item ORDER BY institution_name",
    )?;
    let rows = st.query_map([], |r| {
        let p: String = r.get(3)?;
        Ok(ItemView {
            id: r.get(0)?,
            institution_id: r.get(1)?,
            institution_name: r.get(2)?,
            products: serde_json::from_str(&p).unwrap_or_default(),
            status: r.get(4)?,
            status_detail: r.get(5)?,
            last_sync_at: r.get(6)?,
            last_success_at: r.get(7)?,
            created_at: r.get(8)?,
            accounts: r.get(9)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn item_exists(conn: &Connection, item_id: &str) -> crate::Result<bool> {
    Ok(conn.query_row("SELECT 1 FROM item WHERE id = ?1", [item_id], |_| Ok(())).optional()?.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn billed_endpoints_need_confirmation() {
        let c = Client::with_base("http://127.0.0.1:9", "id", SecretString::from("s")).unwrap();
        for p in PAID {
            let r: Result<serde_json::Value, _> = c.post(p, json!({})).await;
            assert!(matches!(r, Err(PlaidError::Refused(_))), "{p} ran without confirmation");
            let r: Result<serde_json::Value, _> = c.post_paid(p, json!({}), false).await;
            assert!(matches!(r, Err(PlaidError::Refused(_))));
        }
    }

    #[test]
    fn profiles_map_to_one_environment() {
        assert_eq!(Env::for_profile(Profile::Demo), None);
        assert_eq!(Env::for_profile(Profile::Sandbox), Some(Env::Sandbox));
        assert_eq!(Env::for_profile(Profile::Production), Some(Env::Production));
    }

    #[test]
    fn pending_links_are_claimed_once_and_expire() {
        let (_d, conn) = crate::db::test_db();
        add_pending(&conn, "link-a", &["liabilities".into()]).unwrap();
        add_pending(&conn, "link-b", &[]).unwrap();
        let a = claim_pending(&conn, "link-a").unwrap().unwrap();
        assert_eq!(a.optional, ["liabilities"]);
        assert_eq!(claim_pending(&conn, "link-a").unwrap(), None, "a second poller gets nothing");
        restore_pending(&conn, a).unwrap();
        assert_eq!(pending_links(&conn).unwrap().len(), 2);
        let old = PendingLink { link_token: "link-old".into(), optional: vec![], until: 1 };
        save_pending(&conn, &[old]).unwrap();
        assert!(pending_links(&conn).unwrap().is_empty(), "expired sessions are dropped");
    }

    #[test]
    fn items_and_tokens() {
        let (_d, conn) = crate::db::test_db();
        save_item(&conn, "item-1", &SecretString::from("access-sandbox-x"), Some("ins_1"), "First Platypus Bank", &["transactions".into()])
            .unwrap();
        assert_eq!(access_token(&conn, "item-1").unwrap().expose_secret(), "access-sandbox-x");
        assert_eq!(items(&conn).unwrap()[0].institution_name, "First Platypus Bank");
        delete_item(&conn, "item-1").unwrap();
        assert!(access_token(&conn, "item-1").is_err());
        assert!(items(&conn).unwrap().is_empty());
    }
}
