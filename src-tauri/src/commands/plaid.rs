//! Bank connections through Plaid. Network calls run without holding the database lock; results
//! are applied only if the same profile is still open.

use secrecy::SecretString;
use serde::Serialize;
use simple_budget_core::ingest::IngestReport;
use simple_budget_core::plaid::{self, Client, Env, Institution, ItemView, LinkResult, sync, usage};
use simple_budget_core::rusqlite::Connection;
use simple_budget_core::{Profile, db};
use tauri::State;
use tauri_plugin_opener::OpenerExt;

use super::{CmdError, CmdResult};
use crate::state::AppState;

fn client(state: &AppState) -> CmdResult<(Profile, Env, Client)> {
    state.with(|s| {
        let env = plaid::env_for(s.profile)?;
        Ok((s.profile, env, plaid::client(&s.conn, env)?))
    })
}

/// Runs `f` only if `profile` is still the open one (the user may have locked or switched meanwhile).
fn same<T>(state: &AppState, profile: Profile, f: impl FnOnce(&mut Connection) -> CmdResult<T>) -> CmdResult<T> {
    state.with(|s| {
        if s.profile != profile {
            return Err(CmdError::new("locked", "The profile changed while Plaid was working. Try again."));
        }
        f(&mut s.conn)
    })
}

fn plaid_err(e: plaid::PlaidError) -> CmdError {
    let hint = e.hint();
    CmdError { details: hint.map(str::to_string), ..CmdError::new("plaid", e.to_string()) }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaidStatus {
    env: Option<Env>,
    configured: bool,
    client_id_hint: Option<String>,
    items: Vec<ItemView>,
    usage: usage::Usage,
    trial_items: u32,
    warn_at: u32,
    /// Connections started in the browser whose result hasn't been handled yet.
    pending_links: usize,
}

#[tauri::command]
pub async fn plaid_status(state: State<'_, AppState>) -> CmdResult<PlaidStatus> {
    let usage = usage::load(&state.paths);
    state.with(|s| {
        let id = db::get_setting(&s.conn, "plaid.client_id")?;
        let configured = id.is_some() && db::get_secret(&s.conn, "plaid.secret")?.is_some();
        Ok(PlaidStatus {
            env: Env::for_profile(s.profile),
            configured,
            // Enough to recognize which keys are in use; the secret is never returned.
            client_id_hint: id.map(|i| format!("…{}", &i[i.len().saturating_sub(4)..])),
            items: plaid::items(&s.conn)?,
            usage,
            trial_items: usage::TRIAL_ITEMS,
            warn_at: usage::WARN_AT,
            pending_links: plaid::pending_links(&s.conn)?.len(),
        })
    })
}

/// Checks the keys with a free call, then stores them (the secret only inside the encrypted database).
#[tauri::command]
pub async fn plaid_save_keys(state: State<'_, AppState>, client_id: String, secret: String) -> CmdResult<()> {
    let client_id = client_id.trim().to_string();
    let secret = SecretString::from(secret.trim().to_string());
    if client_id.len() < 10 || client_id.len() > 64 || !client_id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(CmdError::invalid("That doesn’t look like a Plaid client ID (24 letters and digits)."));
    }
    let (profile, env) = state.with(|s| Ok((s.profile, plaid::env_for(s.profile)?)))?;
    Client::new(env, &client_id, secret.clone()).map_err(plaid_err)?.test().await.map_err(plaid_err)?;
    same(&state, profile, |c| Ok(plaid::save_credentials(c, &client_id, &secret)?))
}

#[tauri::command]
pub async fn plaid_forget_keys(state: State<'_, AppState>) -> CmdResult<()> {
    state.with(|s| Ok(plaid::forget_credentials(&s.conn)?))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    #[serde(flatten)]
    institution: Institution,
    /// Already connected in this profile: reconnect instead of creating another connection.
    connected_item: Option<String>,
}

/// Free institution search, used to spot a bank that's already connected before opening Link.
#[tauri::command]
pub async fn plaid_search(state: State<'_, AppState>, query: String) -> CmdResult<Vec<Found>> {
    let q = query.trim();
    if q.len() < 2 || q.len() > 100 {
        return Ok(vec![]);
    }
    let (_, _, c) = client(&state)?;
    let found = c.search_institutions(q).await.map_err(plaid_err)?;
    let items = state.with(|s| Ok(plaid::items(&s.conn)?))?;
    Ok(found
        .into_iter()
        .take(12)
        .map(|i| Found {
            connected_item: items.iter().find(|x| x.institution_id.as_deref() == Some(&i.institution_id)).map(|x| x.id.clone()),
            institution: i,
        })
        .collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkStarted {
    link_token: String,
    expiration: String,
    /// Shown so the user can copy it if the browser doesn't open. The window still can't open URLs.
    url: String,
}

/// Opens Plaid Hosted Link in the browser. A new Production connection uses one of the Trial plan's
/// 10 lifetime slots, so it needs `confirmed` (the UI asks first).
#[tauri::command]
pub async fn plaid_link_start(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    optional: Vec<String>,
    item_id: Option<String>,
    confirmed: bool,
) -> CmdResult<LinkStarted> {
    if optional.iter().any(|p| p != "liabilities" && p != "investments") {
        return Err(CmdError::invalid("Unknown Plaid product."));
    }
    let (_, env, c) = client(&state)?;
    let (user, token) = state.with(|s| {
        let token = item_id.as_deref().map(|i| plaid::access_token(&s.conn, i)).transpose()?;
        Ok((plaid::user_id(&s.conn)?, token))
    })?;
    if env == Env::Production && token.is_none() {
        usage::check(&state.paths)?;
        if !confirmed {
            return Err(CmdError::new("confirm", "Confirm using one of your Plaid Trial bank connections."));
        }
    }
    let start = c.link_start(&user, &optional, token.as_ref()).await.map_err(plaid_err)?;
    if item_id.is_none() {
        state.with(|s| Ok(plaid::add_pending(&s.conn, &start.link_token, &optional)?))?;
    }
    let url = plaid_link_url(&start.hosted_link_url)?;
    *state.link() = Some((start.link_token.clone(), url.to_string()));
    open_url(&app, url.as_str())?;
    Ok(LinkStarted { link_token: start.link_token, expiration: start.expiration, url: url.into() })
}

/// Opens the Plaid page from `plaid_link_start` again, for when the browser didn't show it.
/// Only the stored URL for this token: the window never chooses what to open.
#[tauri::command]
pub async fn plaid_link_reopen(app: tauri::AppHandle, state: State<'_, AppState>, link_token: String) -> CmdResult<()> {
    let url = match state.link().as_ref() {
        Some((t, u)) if *t == link_token => u.clone(),
        _ => return Err(CmdError::invalid("That Plaid page is no longer open here. Start again.")),
    };
    open_url(&app, &url)
}

/// Hosted Link URLs must be https on plaid.com: anything else isn't opened or shown.
fn plaid_link_url(url: &str) -> CmdResult<tauri::Url> {
    let u = tauri::Url::parse(url).map_err(|_| CmdError::invalid("Plaid returned an invalid address."))?;
    let host = u.host_str().unwrap_or_default();
    if u.scheme() != "https" || !(host == "plaid.com" || host.ends_with(".plaid.com")) {
        return Err(CmdError::invalid("Plaid returned an address outside plaid.com; not opening it."));
    }
    Ok(u)
}

fn open_url(app: &tauri::AppHandle, url: &str) -> CmdResult<()> {
    app.opener().open_url(url, None::<&str>).map_err(|e| CmdError::new("io", format!("Couldn’t open the browser: {e}")))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "state")]
pub enum LinkPoll {
    Pending,
    Exited { message: Option<String> },
    Connected { item_id: String, institution: String, duplicate: bool, report: Option<IngestReport>, sync_error: Option<String> },
    Updated,
}

/// Checks on a Hosted Link session. When a bank was added: exchanges the token, saves the
/// connection, counts it against the Trial allowance (Production) and runs the first sync.
#[tauri::command]
pub async fn plaid_link_poll(
    state: State<'_, AppState>,
    link_token: String,
    optional: Vec<String>,
    item_id: Option<String>,
) -> CmdResult<LinkPoll> {
    if !link_token.starts_with("link-") || link_token.len() > 200 {
        return Err(CmdError::invalid("Invalid link token."));
    }
    let (profile, env, c) = client(&state)?;
    poll(&state, profile, env, &c, &link_token, optional, item_id).await
}

/// Finishes connections whose browser session ended while no dialog was waiting for them
/// (closed early, app quit, locked). Called on open and every minute while any are pending.
#[tauri::command]
pub async fn plaid_resume(state: State<'_, AppState>) -> CmdResult<Vec<LinkPoll>> {
    let (profile, env, c) = client(&state)?;
    let pending = state.with(|s| Ok(plaid::pending_links(&s.conn)?))?;
    let mut out = Vec::new();
    for p in pending {
        match poll(&state, profile, env, &c, &p.link_token, p.optional, None).await {
            Ok(LinkPoll::Pending) => {}
            Ok(r) => out.push(r),
            // Network trouble: try again next time.
            Err(_) => {}
        }
    }
    Ok(out)
}

async fn poll(
    state: &AppState,
    profile: Profile,
    env: Env,
    c: &Client,
    link_token: &str,
    optional: Vec<String>,
    item_id: Option<String>,
) -> CmdResult<LinkPoll> {
    match c.link_result(link_token).await.map_err(plaid_err)? {
        LinkResult::Pending => Ok(LinkPoll::Pending),
        LinkResult::Exited(message) => {
            same(state, profile, |conn| Ok(plaid::claim_pending(conn, link_token)?))?;
            Ok(LinkPoll::Exited { message })
        }
        LinkResult::Updated => {
            same(state, profile, |conn| Ok(plaid::claim_pending(conn, link_token)?))?;
            if let Some(id) = item_id {
                let r = sync_one(state, profile, c, &id).await;
                if let Err(e) = r {
                    return Ok(LinkPoll::Exited { message: Some(e.message) });
                }
            }
            Ok(LinkPoll::Updated)
        }
        LinkResult::Added { public_token, institution_id, institution_name } => {
            // Only one poller (this dialog or a background resume) exchanges the token.
            let Some(claim) = same(state, profile, |conn| Ok(plaid::claim_pending(conn, link_token)?))? else {
                return Ok(LinkPoll::Exited { message: Some("This bank was already added.".into()) });
            };
            let (token, new_item) = match c.exchange(&public_token).await {
                Ok(r) => r,
                Err(e) => {
                    same(state, profile, |conn| Ok(plaid::restore_pending(conn, claim)?))?;
                    return Err(plaid_err(e));
                }
            };
            let name = institution_name.unwrap_or_else(|| "Bank".into());
            let mut products = vec!["transactions".to_string()];
            products.extend(optional.into_iter().filter(|p| p == "liabilities" || p == "investments"));
            let duplicate = same(state, profile, |conn| {
                let dup = plaid::items(conn)?.iter().any(|i| i.institution_id.is_some() && i.institution_id == institution_id);
                plaid::save_item(conn, &new_item, &token, institution_id.as_deref(), &name, &products)?;
                Ok(dup)
            })?;
            if env == Env::Production {
                usage::record(&state.paths)?;
            }
            let (report, sync_error) = match sync_one(state, profile, c, &new_item).await {
                Ok(r) => (Some(r), None),
                Err(e) => (None, Some(e.message)),
            };
            Ok(LinkPoll::Connected { item_id: new_item, institution: name, duplicate, report, sync_error })
        }
    }
}

async fn sync_one(state: &AppState, profile: Profile, c: &Client, item_id: &str) -> CmdResult<IngestReport> {
    let started = simple_budget_core::now_iso();
    let job = same(state, profile, |conn| Ok(sync::prepare(conn, item_id)?))?;
    let fetched = sync::fetch(c, &job).await;
    same(state, profile, |conn| {
        let result = match &fetched {
            Ok(f) => sync::commit(conn, item_id, f).map_err(CmdError::from),
            Err(e) => {
                sync::fail(conn, item_id, e)?;
                Err(CmdError { details: e.hint().map(str::to_string), ..CmdError::new("plaid", e.to_string()) })
            }
        };
        sync::log_run(conn, item_id, &started, &result.as_ref().map(Clone::clone).map_err(|e| e.message.clone()))?;
        result
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncOutcome {
    item_id: String,
    institution: String,
    report: Option<IngestReport>,
    error: Option<String>,
}

/// Syncs one connection, or all of them. One failing bank doesn't stop the others.
#[tauri::command]
pub async fn plaid_sync(state: State<'_, AppState>, item_id: Option<String>) -> CmdResult<Vec<SyncOutcome>> {
    let (profile, _, c) = client(&state)?;
    let items = state.with(|s| Ok(plaid::items(&s.conn)?))?;
    let mut out = Vec::new();
    for i in items.into_iter().filter(|i| item_id.as_ref().is_none_or(|x| *x == i.id)) {
        let r = sync_one(&state, profile, &c, &i.id).await;
        out.push(SyncOutcome {
            item_id: i.id,
            institution: i.institution_name,
            error: r.as_ref().err().map(|e| e.message.clone()),
            report: r.ok(),
        });
    }
    Ok(out)
}

/// Disconnects a bank at Plaid and deletes its access token. Its accounts and history stay.
/// `force` removes it here even if Plaid can't be reached.
#[tauri::command]
pub async fn plaid_remove_item(state: State<'_, AppState>, item_id: String, force: bool) -> CmdResult<()> {
    let (profile, _, c) = client(&state)?;
    let token = state.with(|s| Ok(plaid::access_token(&s.conn, &item_id)?))?;
    match c.remove_item(&token).await {
        Ok(()) => {}
        Err(e) if force || e.code() == "ITEM_NOT_FOUND" || e.code() == "INVALID_ACCESS_TOKEN" => {}
        Err(e) => return Err(plaid_err(e)),
    }
    same(&state, profile, |conn| Ok(plaid::delete_item(conn, &item_id)?))
}

/// Opens one of a fixed set of help pages. The webview can't open arbitrary URLs.
#[tauri::command]
pub async fn open_help(app: tauri::AppHandle, page: String) -> CmdResult<()> {
    let url = match page.as_str() {
        "plaid_signup" => "https://dashboard.plaid.com/signup",
        "plaid_keys" => "https://dashboard.plaid.com/developers/keys",
        "plaid_trial" => "https://plaid.com/docs/account/billing/",
        "plaid_sandbox" => "https://plaid.com/docs/sandbox/test-credentials/",
        "plaid_oauth" => "https://plaid.com/docs/link/oauth/",
        "finnhub_signup" => "https://finnhub.io/register",
        "finnhub_keys" => "https://finnhub.io/dashboard",
        "project" => "https://github.com/fleetwoodjohnr/simple-budget",
        "releases" => super::update::RELEASES,
        _ => return Err(CmdError::invalid("Unknown help page.")),
    };
    open_url(&app, url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_https_plaid_pages_are_opened() {
        for ok in ["https://secure.plaid.com/hl/lp123", "https://hosted.plaid.com/link/x?y=1", "https://plaid.com/"] {
            assert!(plaid_link_url(ok).is_ok(), "{ok}");
        }
        for bad in [
            "http://secure.plaid.com/hl/x",
            "https://evilplaid.com/",
            "https://plaid.com.evil.com/",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "not a url",
        ] {
            assert!(plaid_link_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn link_poll_matches_the_frontend_shape() {
        let v = serde_json::to_value(LinkPoll::Connected {
            item_id: "i".into(),
            institution: "Bank".into(),
            duplicate: false,
            report: None,
            sync_error: Some("x".into()),
        })
        .unwrap();
        assert_eq!(
            v,
            serde_json::json!({"state": "connected", "itemId": "i", "institution": "Bank", "duplicate": false, "report": null, "syncError": "x"})
        );
        assert_eq!(
            serde_json::to_value(LinkPoll::Exited { message: None }).unwrap(),
            serde_json::json!({"state": "exited", "message": null})
        );
    }
}
