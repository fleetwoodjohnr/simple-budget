//! The Simple Suite link server (docs/SIMPLE_SUITE_LINK.md). Apps the user paired with this profile, such as
//! Simple Viz, connect over a socket only this user can open (a named pipe on Windows) and read what the window
//! computes for them: the same tables, figures and rules as the rest of the app. Nothing here reads the data
//! itself; this checks who is asking and for what, and passes requests to the window and answers back.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};
use simple_budget_core::rusqlite::Connection;
use simple_budget_core::suite::{self as link, Client};
use simple_budget_core::{Profile, now_iso, vizdash};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{broadcast, mpsc, oneshot};
use tokio::time::timeout;

use crate::state::AppState;

/// How long the person has to answer a pairing request, and the window a data request.
const PAIR_WAIT: Duration = Duration::from_secs(120);
const REPLY_WAIT: Duration = Duration::from_secs(30);
/// Three refused pairings block new ones this long.
const BLOCK: Duration = Duration::from_secs(600);

#[derive(Clone, Debug)]
enum Event {
    Changed(Map<String, Value>),
    Revoked(String),
}

/// A data request the window is working on: its op, and who's waiting for the answer.
type Waiting = (&'static str, oneshot::Sender<Result<Value, String>>);

#[derive(Default)]
struct Gate {
    asking: bool,
    refused: u32,
    blocked_until: Option<Instant>,
}

/// The server's state, shared by its connections and the window's commands.
pub struct Suite {
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, Waiting>>,
    /// Pairing requests on screen.
    asking: Mutex<HashMap<u64, oneshot::Sender<bool>>>,
    gate: Mutex<Gate>,
    events: broadcast::Sender<Event>,
    /// Connections past hello.
    live: AtomicUsize,
    /// The discovery file and the socket, removed on exit.
    files: Mutex<Vec<PathBuf>>,
}

impl Default for Suite {
    fn default() -> Self {
        Self {
            next: AtomicU64::new(1),
            waiting: Mutex::default(),
            asking: Mutex::default(),
            gate: Mutex::default(),
            events: broadcast::channel(64).0,
            live: AtomicUsize::new(0),
            files: Mutex::default(),
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

type Fail = (&'static str, String);
fn fail(code: &'static str, msg: impl Into<String>) -> Fail {
    (code, msg.into())
}

// ---------- the window's side (commands) ----------

impl Suite {
    /// The window's answer to a data request; `read` tables are checked before they leave.
    pub fn reply(&self, rid: u64, ok: bool, result: Value) -> Result<(), String> {
        let (op, tx) = lock(&self.waiting).remove(&rid).ok_or("No app is waiting for that answer.")?;
        let answer = if !ok {
            Err(result.as_str().unwrap_or("Simple Budget couldn't answer.").chars().take(300).collect())
        } else if op == "read" {
            link::check_table(&result).map(|()| result).map_err(|e| e.to_string())
        } else {
            Ok(result)
        };
        let _ = tx.send(answer);
        Ok(())
    }

    pub fn answer_pairing(&self, rid: u64, approve: bool) {
        if let Some(tx) = lock(&self.asking).remove(&rid) {
            let _ = tx.send(approve);
        }
    }

    /// Tells connected apps which tables changed; returns how many apps are connected.
    pub fn changed(&self, fingerprints: Map<String, Value>) -> usize {
        let _ = self.events.send(Event::Changed(fingerprints));
        self.live.load(Ordering::SeqCst)
    }

    pub fn revoked(&self, id: &str) {
        let _ = self.events.send(Event::Revoked(id.to_string()));
    }
}

// ---------- connections ----------

/// The open profile, or None while locked.
fn open_profile(app: &AppHandle) -> Option<Profile> {
    app.state::<AppState>().session().as_ref().map(|s| s.profile)
}

fn with_conn<T>(app: &AppHandle, f: impl FnOnce(&mut Connection) -> simple_budget_core::Result<T>) -> Result<T, Fail> {
    let state = app.state::<AppState>();
    let mut g = state.session();
    let s = g.as_mut().ok_or_else(|| fail("locked", "Simple Budget is locked. Unlock it to connect."))?;
    f(&mut s.conn).map_err(|e| match e {
        simple_budget_core::Error::Invalid(m) => fail("invalid", m),
        simple_budget_core::Error::NotFound => fail("not_found", "Simple Budget has no such dashboard."),
        e => fail("internal", e.to_string()),
    })
}

/// A saved dashboard as the link answers: its new revision, or the conflict that kept it from being saved.
fn saved(s: vizdash::Saved, problems: Value) -> Value {
    match s {
        vizdash::Saved::Saved(x) => json!({ "revision": x.revision, "dashboard": x, "problems": problems }),
        vizdash::Saved::Conflict { revision, updated_at, saved_by } => {
            json!({ "conflict": { "revision": revision, "updatedAt": updated_at, "savedBy": saved_by } })
        }
    }
}

fn log(app: &AppHandle, client: Option<&Client>, name: &str, op: &str, detail: Option<&str>, ok: bool) {
    let _ = with_conn(app, |c| link::log(c, client, name, op, detail, ok));
}

async fn read_frame<R: AsyncRead + Unpin>(r: &mut R) -> std::io::Result<Vec<u8>> {
    let mut prefix = [0u8; 4];
    r.read_exact(&mut prefix).await?;
    let n = link::frame_len(prefix).map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e.to_string()))?;
    let mut body = vec![0; n];
    r.read_exact(&mut body).await?;
    Ok(body)
}

async fn send<W: AsyncWrite + Unpin>(w: &mut W, v: &Value) -> std::io::Result<()> {
    let frame = link::encode(v).map_err(|e| std::io::Error::other(e.to_string()))?;
    w.write_all(&frame).await?;
    w.flush().await
}

fn error(id: u64, (code, message): Fail) -> Value {
    json!({ "id": id, "ok": false, "error": { "code": code, "message": message } })
}

/// One connected app, from hello until it leaves, is revoked, or Simple Budget locks.
async fn serve<S: AsyncRead + AsyncWrite + Send + 'static>(app: AppHandle, stream: S, exe: Option<String>) {
    let (mut r, mut w) = tokio::io::split(stream);
    // Frames are read in a task of their own, so waiting for one never loses part of it.
    let (tx, mut frames) = mpsc::channel::<Vec<u8>>(4);
    let reader = tauri::async_runtime::spawn(async move {
        while let Ok(body) = read_frame(&mut r).await {
            if tx.send(body).await.is_err() {
                break;
            }
        }
    });
    // However this returns, the reader stops too, so the connection closes.
    struct Stop(tauri::async_runtime::JoinHandle<()>);
    impl Drop for Stop {
        fn drop(&mut self) {
            self.0.abort();
        }
    }
    let _reader = Stop(reader);

    let Ok(Some(body)) = timeout(Duration::from_secs(10), frames.recv()).await else { return };
    let Ok(hello) = link::decode(&body) else { return };
    let (client, profile, reply) = match greet(&app, &hello, exe.as_deref()).await {
        Ok(x) => x,
        Err(e) => {
            log(&app, None, hello.args.get("client").and_then(Value::as_str).unwrap_or("Unknown app"), "hello", Some(&e.1), false);
            let _ = send(&mut w, &error(hello.id, e)).await;
            return;
        }
    };
    if send(&mut w, &json!({ "id": hello.id, "ok": true, "result": reply })).await.is_err() {
        return;
    }
    let suite = app.state::<Suite>();
    suite.live.fetch_add(1, Ordering::SeqCst);
    struct Live<'a>(&'a AtomicUsize);
    impl Drop for Live<'_> {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::SeqCst);
        }
    }
    let _live = Live(&suite.live);

    let mut events = suite.events.subscribe();
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    let mut subscribed = HashSet::<String>::new();
    // The fingerprint of each table as this app last saw it.
    let mut seen = HashMap::<String, String>::new();
    loop {
        tokio::select! {
            body = frames.recv() => {
                let Some(body) = body else { break };
                // Anything that isn't a request closes the connection.
                let Ok(req) = link::decode(&body) else { break };
                let reply = match handle(&app, &client, profile, &req, &mut subscribed, &mut seen).await {
                    Ok(result) => json!({ "id": req.id, "ok": true, "result": result }),
                    Err(e) => error(req.id, e),
                };
                if send(&mut w, &reply).await.is_err() {
                    break;
                }
            }
            event = events.recv() => match event {
                Ok(Event::Changed(fps)) => {
                    let mut changed = Map::new();
                    for (name, fp) in fps {
                        let Some(fp) = fp.as_str() else { continue };
                        if subscribed.contains(&name) && seen.get(&name).map(String::as_str) != Some(fp) {
                            seen.insert(name.clone(), fp.to_string());
                            changed.insert(name, Value::from(fp));
                        }
                    }
                    if !changed.is_empty() && send(&mut w, &json!({ "event": "changed", "datasets": changed })).await.is_err() {
                        break;
                    }
                }
                Ok(Event::Revoked(id)) if id == client.id => {
                    let _ = send(&mut w, &json!({ "event": "revoked" })).await;
                    break;
                }
                Err(broadcast::error::RecvError::Closed) => break,
                _ => {}
            },
            // ponytail: polls the session each second to notice a lock or another profile; a session-change
            // channel in AppState would be instant, if that ever matters.
            _ = tick.tick() => if open_profile(&app) != Some(profile) {
                let _ = send(&mut w, &json!({ "event": "locked" })).await;
                break;
            },
        }
    }
}

/// `hello`: a paired app's token, or the person's approval for a new one.
async fn greet(app: &AppHandle, req: &link::Request, exe: Option<&str>) -> Result<(Client, Profile, Value), Fail> {
    if req.op != "hello" {
        return Err(fail("unauthorized", "Say hello first."));
    }
    let protocol = req.args.get("protocol").and_then(Value::as_u64).unwrap_or(0);
    if protocol != u64::from(link::PROTOCOL) {
        return Err(fail(
            "invalid",
            format!(
                "This app speaks version {protocol} of the Simple Suite link; Simple Budget speaks version {}. Update the older one.",
                link::PROTOCOL
            ),
        ));
    }
    let name = link::arg_str(&req.args, "client", 100).map_err(|e| fail("invalid", e.to_string()))?.to_string();
    let profile = open_profile(app).ok_or_else(|| fail("locked", "Simple Budget is locked. Unlock it to connect."))?;
    let profile_id = with_conn(app, |c| link::profile_id(c))?;
    // An app paired with another profile says which it expects, so it isn't told to pair again.
    if let Some(want) = req.args.get("profileId").and_then(Value::as_str)
        && want != profile_id
    {
        return Err(fail("other_profile", "Simple Budget has another profile open. Open the one this app was connected to."));
    }
    let token = req.args.get("token").and_then(Value::as_str).unwrap_or("");
    let found = with_conn(app, |c| link::client_for_token(c, token))?;
    let (client, new_token) = match found {
        Some(c) => (c, None),
        // A token Simple Budget doesn't know (revoked, or from another profile): the app asks to pair anew.
        None if !token.is_empty() => {
            return Err(fail("unauthorized", "Simple Budget no longer knows this app. Connect it again."));
        }
        None => {
            let scopes: Vec<String> = req
                .args
                .get("scopes")
                .and_then(Value::as_array)
                .map(|a| a.iter().take(8).filter_map(|s| s.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let (c, t) = pair(app, &name, exe, link::grantable(&scopes)).await?;
            (c, Some(t))
        }
    };
    let label = profile_label(profile);
    log(app, Some(&client), &name, "hello", new_token.as_ref().map(|_| "paired"), true);
    let mut reply = json!({
        "protocol": link::PROTOCOL,
        "appVersion": app.package_info().version.to_string(),
        "profileId": profile_id,
        "profileLabel": label,
        "scopes": client.scopes,
    });
    if let Some(t) = new_token {
        reply["token"] = Value::from(t);
    }
    Ok((client, profile, reply))
}

fn profile_label(p: Profile) -> &'static str {
    match p {
        Profile::Demo => "Demo data",
        Profile::Sandbox => "Plaid Sandbox",
        Profile::Production => "My accounts",
    }
}

/// Asks the person in the window; one request at a time, and none for a while after three refusals.
async fn pair(app: &AppHandle, name: &str, exe: Option<&str>, scopes: Vec<String>) -> Result<(Client, String), Fail> {
    let suite = app.state::<Suite>();
    {
        let mut g = lock(&suite.gate);
        if g.blocked_until.is_some_and(|t| Instant::now() < t) {
            return Err(fail("busy", "Simple Budget refused several connection requests. Try again in a few minutes."));
        }
        if g.asking {
            return Err(fail("busy", "Simple Budget is already asking about another app. Answer that first."));
        }
        g.asking = true;
    }
    let rid = suite.next.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = oneshot::channel();
    lock(&suite.asking).insert(rid, tx);
    let shown = app.emit_to("main", "suite:pair", json!({ "rid": rid, "client": name, "exe": exe, "scopes": scopes }));
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    let approved = shown.is_ok() && matches!(timeout(PAIR_WAIT, rx).await, Ok(Ok(true)));
    lock(&suite.asking).remove(&rid);
    let _ = app.emit_to("main", "suite:pair-done", rid);
    let mut g = lock(&suite.gate);
    g.asking = false;
    if !approved {
        g.refused += 1;
        if g.refused >= 3 {
            g.refused = 0;
            g.blocked_until = Some(Instant::now() + BLOCK);
        }
        return Err(fail("denied", "Simple Budget didn’t allow this app to connect."));
    }
    g.refused = 0;
    drop(g);
    with_conn(app, |c| link::pair(c, name, exe, &scopes))
}

async fn handle(
    app: &AppHandle,
    client: &Client,
    profile: Profile,
    req: &link::Request,
    subscribed: &mut HashSet<String>,
    seen: &mut HashMap<String, String>,
) -> Result<Value, Fail> {
    if !client.may(req.scope) {
        return Err(fail("forbidden", "This app wasn’t allowed to do that. Connect it again to allow it."));
    }
    if open_profile(app) != Some(profile) {
        return Err(fail("locked", "Simple Budget is locked."));
    }
    let bad = |e: simple_budget_core::Error| fail("invalid", e.to_string());
    let (result, detail) = match req.op {
        "describe" => (relay(app, "describe", json!({})).await, None),
        "read" => {
            let dataset = link::arg_str(&req.args, "dataset", 60).map_err(bad)?.to_string();
            let offset = link::arg_u64(&req.args, "offset", 0, 100_000_000).map_err(bad)?;
            let limit = link::arg_u64(&req.args, "limit", 10_000, link::MAX_ROWS as u64).map_err(bad)?;
            let r = relay(app, "read", json!({ "dataset": dataset, "offset": offset, "limit": limit })).await;
            if let Ok(fp) = r.as_ref().map(|v| v.get("fingerprint").and_then(Value::as_str).unwrap_or_default()) {
                seen.insert(dataset.clone(), fp.to_string());
            }
            (r, Some(if offset == 0 { dataset } else { format!("{dataset} from row {offset}") }))
        }
        "subscribe" => {
            let names: Vec<String> = req
                .args
                .get("datasets")
                .and_then(Value::as_array)
                .map(|a| a.iter().take(100).filter_map(|s| s.as_str().filter(|s| s.len() <= 60).map(String::from)).collect())
                .unwrap_or_default();
            let detail = names.join(", ");
            subscribed.extend(names);
            (Ok(json!({})), Some(detail))
        }
        "dashboards.list" => (with_conn(app, |c| vizdash::list(c)).map(|l| json!(l)), None),
        // Simple Budget's own dashboards: the window lists them, and converts one (or one of its charts, with the
        // filters the app chose) to a package the way "Open in Simple Viz" does.
        "dashboards.native" => (relay(app, "native", json!({})).await, None),
        "dashboards.convert" => {
            let id = link::arg_str(&req.args, "dashboard", 64).map_err(bad)?.to_string();
            let tile = match req.args.get("tile") {
                None | Some(Value::Null) => None,
                Some(_) => Some(link::arg_str(&req.args, "tile", 64).map_err(bad)?.to_string()),
            };
            let filters = req.args.get("filters").filter(|v| v.is_object()).cloned().unwrap_or(Value::Null);
            let detail = tile.as_ref().map_or_else(|| id.clone(), |t| format!("{id}, chart {t}"));
            (relay(app, "convert", json!({ "dashboard": id, "tile": tile, "filters": filters })).await, Some(detail))
        }
        "dashboards.get" | "dashboards.history" | "dashboards.delete" => {
            let id = link::arg_str(&req.args, "dashboard", 64).map_err(bad)?.to_string();
            let r = match req.op {
                "dashboards.get" => with_conn(app, |c| vizdash::get(c, &id)).map(|d| json!(d)),
                "dashboards.history" => with_conn(app, |c| vizdash::history(c, &id)).map(|h| json!(h)),
                _ => with_conn(app, |c| vizdash::delete(c, &id)).map(|()| json!({})),
            };
            if req.op == "dashboards.delete" && r.is_ok() {
                let _ = app.emit_to("main", "viz:changed", json!({ "id": id }));
            }
            (r, Some(id))
        }
        "dashboards.restore" => {
            let id = link::arg_str(&req.args, "dashboard", 64).map_err(bad)?.to_string();
            let rev = link::arg_u64(&req.args, "revision", 0, i64::MAX as u64).map_err(bad)? as i64;
            let r = with_conn(app, |c| vizdash::restore(c, &id, rev, &client.name)).map(|s| saved(s, json!([])));
            let _ = app.emit_to("main", "viz:changed", json!({ "id": id }));
            (r, Some(format!("{id} to revision {rev}")))
        }
        "dashboards.put" => {
            // The package as a JSON object; checked here for what needs nothing else, then by the window with the
            // core Simple Viz shares (every part, its SQL through the gate), and kept as the window normalized it.
            let body = req
                .args
                .get("package")
                .filter(|v| v.is_object())
                .map(Value::to_string)
                .ok_or_else(|| fail("invalid", "The request is missing a valid package."))?;
            let p = vizdash::check_body(&body).map_err(bad)?;
            let name = p.get("name").and_then(Value::as_str).unwrap_or_default().to_string();
            let base = match req.args.get("baseRevision") {
                None | Some(Value::Null) => None,
                Some(v) => Some(v.as_i64().filter(|&n| n > 0).ok_or_else(|| fail("invalid", "The request's baseRevision isn't valid."))?),
            };
            let reset = req.args.get("resetViewers").and_then(Value::as_bool).unwrap_or(false);
            let r = match relay(app, "validate", json!({ "package": body })).await {
                Ok(v) => match v.get("package").and_then(Value::as_str) {
                    Some(checked) => with_conn(app, |c| vizdash::put(c, checked, base, &client.name, reset))
                        .map(|s| saved(s, v.get("problems").cloned().unwrap_or(json!([])))),
                    None => Err(fail("internal", "Simple Budget couldn't check that dashboard.")),
                },
                Err(e) => Err(e),
            };
            if r.as_ref().is_ok_and(|v| v.get("revision").is_some()) {
                let _ = app.emit_to("main", "viz:changed", json!({ "id": p.get("id") }));
            }
            (r, Some(name))
        }
        _ => (Err(fail("invalid", "Simple Budget doesn’t know that request.")), None),
    };
    log(app, Some(client), &client.name, req.op, detail.as_deref(), result.is_ok());
    result
}

/// Asks the window, which computes every table from the same data as the app.
async fn relay(app: &AppHandle, op: &'static str, args: Value) -> Result<Value, Fail> {
    let suite = app.state::<Suite>();
    let rid = suite.next.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = oneshot::channel();
    lock(&suite.waiting).insert(rid, (op, tx));
    if app.emit_to("main", "suite:request", json!({ "rid": rid, "op": op, "args": args })).is_err() {
        lock(&suite.waiting).remove(&rid);
        return Err(fail("internal", "Simple Budget’s window isn’t open."));
    }
    match timeout(REPLY_WAIT, rx).await {
        Ok(Ok(Ok(v))) => Ok(v),
        Ok(Ok(Err(m))) => Err(fail("invalid", m)),
        _ => {
            lock(&suite.waiting).remove(&rid);
            Err(fail("timeout", "Simple Budget took too long to answer."))
        }
    }
}

// ---------- the endpoint and the discovery file ----------

/// Where the discovery file and (on Unix) the socket live: a folder only this user can open.
fn folder() -> Option<PathBuf> {
    if let Some(d) = std::env::var_os("SIMPLE_SUITE_DIR") {
        return Some(PathBuf::from(d));
    }
    #[cfg(windows)]
    return std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("Simple Suite"));
    // A socket path holds at most 104 bytes on macOS: $TMPDIR is short and this user's own.
    #[cfg(target_os = "macos")]
    return Some(std::env::temp_dir().join("simple-suite"));
    #[cfg(all(unix, not(target_os = "macos")))]
    return std::env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/state")))
        .map(|d| d.join("simple-suite"));
}

/// Creates the folder (0700) or checks an existing one is a real folder, this user's, and private.
fn private_folder(dir: &std::path::Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, MetadataExt};
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
        let m = std::fs::symlink_metadata(dir)?;
        if !m.is_dir() || m.uid() != rustix::process::getuid().as_raw() || m.mode() & 0o077 != 0 {
            return Err(std::io::Error::other(format!("{} isn't a private folder of this user", dir.display())));
        }
        Ok(())
    }
    #[cfg(windows)]
    std::fs::create_dir_all(dir)
}

/// Starts the server, unless another Simple Budget is already serving. Failing leaves the app working.
pub fn start(app: AppHandle) {
    let Some(dir) = folder() else { return };
    if let Err(e) = private_folder(&dir) {
        eprintln!("simple-budget: the Simple Suite link is off: {e}");
        return;
    }
    let discovery = dir.join("simple-budget.json");
    #[cfg(unix)]
    let endpoint = {
        let path = dir.join("simple-budget.sock");
        if std::os::unix::net::UnixStream::connect(&path).is_ok() {
            eprintln!("simple-budget: another Simple Budget is serving the Simple Suite link");
            return;
        }
        let _ = std::fs::remove_file(&path);
        path.to_string_lossy().into_owned()
    };
    // A random name, kept in a file only this user can read, so no one else can take it first.
    #[cfg(windows)]
    let endpoint = match link::random_token() {
        Ok(t) => format!(r"\\.\pipe\simple-suite-budget-{t}"),
        Err(_) => return,
    };
    let info = json!({
        "protocol": link::PROTOCOL,
        "app": "Simple Budget",
        "appVersion": app.package_info().version.to_string(),
        "endpoint": endpoint,
        "pid": std::process::id(),
        "startedAt": now_iso(),
    });
    tauri::async_runtime::spawn(async move {
        #[cfg(unix)]
        let bound = unix::bind(&endpoint);
        #[cfg(windows)]
        let bound = windows::bind(&endpoint);
        let listener = match bound {
            Ok(l) => l,
            Err(e) => return eprintln!("simple-budget: the Simple Suite link is off: {e}"),
        };
        if let Err(e) = simple_budget_core::paths::write_private(&discovery, info.to_string().as_bytes()) {
            return eprintln!("simple-budget: the Simple Suite link is off: {e}");
        }
        {
            let suite = app.state::<Suite>();
            let mut files = lock(&suite.files);
            files.push(discovery);
            #[cfg(unix)]
            files.push(PathBuf::from(&endpoint));
        }
        #[cfg(unix)]
        unix::accept(app, listener).await;
        #[cfg(windows)]
        windows::accept(app, &endpoint, listener).await;
    });
}

/// Removes the discovery file and the socket, so apps see at once that Simple Budget is gone.
pub fn stop(app: &AppHandle) {
    for f in lock(&app.state::<Suite>().files).drain(..) {
        let _ = std::fs::remove_file(f);
    }
}

#[cfg(unix)]
mod unix {
    use std::os::unix::fs::PermissionsExt;

    use tauri::AppHandle;
    use tokio::net::UnixListener;

    pub fn bind(path: &str) -> std::io::Result<UnixListener> {
        let listener = UnixListener::bind(path)?;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        Ok(listener)
    }

    pub async fn accept(app: AppHandle, listener: UnixListener) {
        let me = rustix::process::getuid().as_raw();
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                continue;
            };
            // Only this user's programs; the folder and the socket's mode already keep others out.
            let Ok(cred) = stream.peer_cred() else { continue };
            if cred.uid() != me {
                continue;
            }
            let exe = cred.pid().and_then(|p| exe_of(p as u32));
            tauri::async_runtime::spawn(super::serve(app.clone(), stream, exe));
        }
    }

    /// The program that connected, shown when pairing (never trusted: anyone can name a program anything).
    #[cfg(target_os = "linux")]
    fn exe_of(pid: u32) -> Option<String> {
        std::fs::read_link(format!("/proc/{pid}/exe")).ok().map(|p| p.to_string_lossy().into_owned())
    }

    #[cfg(target_os = "macos")]
    #[allow(unsafe_code)] // One libc call into a buffer of the size it's told.
    fn exe_of(pid: u32) -> Option<String> {
        let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        // SAFETY: the buffer is as long as the length passed.
        let n = unsafe { libc::proc_pidpath(pid as i32, buf.as_mut_ptr().cast(), buf.len() as u32) };
        (n > 0).then(|| String::from_utf8_lossy(&buf[..n as usize]).into_owned())
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    fn exe_of(_pid: u32) -> Option<String> {
        None
    }
}

// Win32 calls: the pipe's access list, and the connecting program's path. Each is commented.
#[cfg(windows)]
#[allow(unsafe_code)]
mod windows {
    use std::os::windows::io::AsRawHandle;

    use tauri::AppHandle;
    use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, HLOCAL, LocalFree};
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows_sys::Win32::Security::{
        GetTokenInformation, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER, TokenUser,
    };
    use windows_sys::Win32::System::Pipes::GetNamedPipeClientProcessId;
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    };

    /// A security descriptor that lets only this user open the pipe. Made once and kept for the app's life.
    pub struct Private(SECURITY_ATTRIBUTES);
    // SAFETY: the descriptor is never freed or changed after it's made.
    unsafe impl Send for Private {}
    unsafe impl Sync for Private {}

    fn private() -> std::io::Result<Private> {
        let err = std::io::Error::last_os_error;
        // SAFETY: Win32 calls with buffers sized as they ask; every handle and allocation is released.
        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return Err(err());
            }
            let mut len = 0u32;
            GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut len);
            // u64s, so the TOKEN_USER read from it is aligned.
            let mut buf = vec![0u64; (len as usize).div_ceil(8)];
            let ok = GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), len, &mut len);
            CloseHandle(token);
            if ok == 0 {
                return Err(err());
            }
            let user = &*(buf.as_ptr() as *const TOKEN_USER);
            let mut sid: *mut u16 = std::ptr::null_mut();
            if ConvertSidToStringSidW(user.User.Sid, &mut sid) == 0 {
                return Err(err());
            }
            let sid_text = String::from_utf16_lossy(std::slice::from_raw_parts(sid, (0..).take_while(|&i| *sid.add(i) != 0).count()));
            LocalFree(sid as HLOCAL);
            // Protected DACL: full access for this user, nothing for anyone else.
            let sddl: Vec<u16> = format!("D:P(A;;GA;;;{sid_text})").encode_utf16().chain([0]).collect();
            let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut sd, std::ptr::null_mut()) == 0 {
                return Err(err());
            }
            Ok(Private(SECURITY_ATTRIBUTES {
                nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: sd,
                bInheritHandle: 0,
            }))
        }
    }

    fn create(name: &str, sa: &Private, first: bool) -> std::io::Result<NamedPipeServer> {
        let mut o = ServerOptions::new();
        o.first_pipe_instance(first).reject_remote_clients(true);
        // SAFETY: the attributes outlive the call (they live as long as the app).
        unsafe { o.create_with_security_attributes_raw(name, &sa.0 as *const SECURITY_ATTRIBUTES as *mut _) }
    }

    pub fn bind(name: &str) -> std::io::Result<(NamedPipeServer, &'static Private)> {
        let sa: &'static Private = Box::leak(Box::new(private()?));
        Ok((create(name, sa, true)?, sa))
    }

    pub async fn accept(app: AppHandle, name: &str, (mut server, sa): (NamedPipeServer, &'static Private)) {
        loop {
            let connected = server.connect().await;
            // The next instance is made before this one is handed over, so the pipe always exists.
            let next = match create(name, sa, false) {
                Ok(s) => s,
                Err(e) => return eprintln!("simple-budget: the Simple Suite link stopped: {e}"),
            };
            let pipe = std::mem::replace(&mut server, next);
            if connected.is_ok() {
                let exe = exe_of(&pipe);
                tauri::async_runtime::spawn(super::serve(app.clone(), pipe, exe));
            }
        }
    }

    /// The program that connected, shown when pairing (never trusted).
    fn exe_of(pipe: &NamedPipeServer) -> Option<String> {
        // SAFETY: Win32 calls on a live pipe handle and a process handle closed before returning.
        unsafe {
            let mut pid = 0u32;
            if GetNamedPipeClientProcessId(pipe.as_raw_handle() as HANDLE, &mut pid) == 0 {
                return None;
            }
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return None;
            }
            let mut buf = [0u16; 1024];
            let mut n = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut n);
            CloseHandle(h);
            (ok != 0).then(|| String::from_utf16_lossy(&buf[..n as usize]))
        }
    }
}

// ---------- commands (the window) ----------

pub mod commands {
    use serde_json::{Map, Value};
    use simple_budget_core::suite::{self as link, Client, LogEntry};
    use tauri::State;

    use super::Suite;
    use crate::commands::{CmdError, CmdResult};
    use crate::state::AppState;

    #[tauri::command]
    pub async fn suite_reply(suite: State<'_, Suite>, rid: u64, ok: bool, result: Value) -> CmdResult<()> {
        suite.reply(rid, ok, result).map_err(CmdError::invalid)
    }

    #[tauri::command]
    pub async fn suite_pair_answer(suite: State<'_, Suite>, rid: u64, approve: bool) -> CmdResult<()> {
        suite.answer_pairing(rid, approve);
        Ok(())
    }

    #[tauri::command]
    pub async fn suite_changed(suite: State<'_, Suite>, fingerprints: Map<String, Value>) -> CmdResult<usize> {
        Ok(suite.changed(fingerprints))
    }

    #[tauri::command]
    pub async fn suite_clients(state: State<'_, AppState>) -> CmdResult<Vec<Client>> {
        state.with(|s| Ok(link::clients(&s.conn)?))
    }

    /// Forgets an app's token and closes its connections at once.
    #[tauri::command]
    pub async fn suite_revoke(state: State<'_, AppState>, suite: State<'_, Suite>, id: String) -> CmdResult<()> {
        state.with(|s| Ok(link::revoke(&s.conn, &id)?))?;
        suite.revoked(&id);
        Ok(())
    }

    #[tauri::command]
    pub async fn suite_log(state: State<'_, AppState>) -> CmdResult<Vec<LogEntry>> {
        state.with(|s| Ok(link::log_entries(&s.conn, 200)?))
    }
}
