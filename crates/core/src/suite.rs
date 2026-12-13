//! The Simple Suite link (docs/SIMPLE_SUITE_LINK.md): how Simple Viz reads this profile's data and publishes
//! dashboards into it. This module holds what can be tested without a socket: frames, requests and their scopes,
//! pairing tokens, paired apps and their activity log. The socket itself is the app's (src-tauri/src/suite.rs).

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use crate::{Error, Result};

pub const PROTOCOL: u32 = 1;
/// The largest frame either side sends or accepts.
pub const MAX_FRAME: usize = 16 * 1024 * 1024;
/// The most rows one `read` returns.
pub const MAX_ROWS: usize = 50_000;
const LOG_KEEP: i64 = 1_000;

// ---------- frames and requests ----------

/// A frame: a 4-byte big-endian length, then that many bytes of JSON.
pub fn encode(v: &Value) -> Result<Vec<u8>> {
    let body = serde_json::to_vec(v).map_err(|e| Error::Invalid(e.to_string()))?;
    if body.len() > MAX_FRAME {
        return Err(Error::Invalid("This answer is too large to send.".into()));
    }
    let mut out = Vec::with_capacity(body.len() + 4);
    out.extend_from_slice(&(body.len() as u32).to_be_bytes());
    out.extend_from_slice(&body);
    Ok(out)
}

/// The length a frame's prefix announces, refused past [`MAX_FRAME`] before anything is read.
pub fn frame_len(prefix: [u8; 4]) -> Result<usize> {
    let n = u32::from_be_bytes(prefix) as usize;
    if n == 0 || n > MAX_FRAME {
        return Err(Error::Invalid("A message from the other app was empty or too large.".into()));
    }
    Ok(n)
}

/// What a request needs the client to have been granted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    /// `hello` only: before a client is known.
    None,
    Read,
    Dashboards,
}

pub const OPS: &[(&str, Scope)] = &[
    ("hello", Scope::None),
    ("describe", Scope::Read),
    ("read", Scope::Read),
    ("subscribe", Scope::Read),
    ("dashboards.list", Scope::Dashboards),
    ("dashboards.get", Scope::Dashboards),
    ("dashboards.put", Scope::Dashboards),
    ("dashboards.delete", Scope::Dashboards),
    ("dashboards.history", Scope::Dashboards),
    ("dashboards.restore", Scope::Dashboards),
    // Simple Budget's own dashboards (made in its chart builder), listed and converted to packages by the window.
    ("dashboards.native", Scope::Dashboards),
    ("dashboards.convert", Scope::Dashboards),
];

#[derive(Debug, Clone, PartialEq)]
pub struct Request {
    pub id: u64,
    pub op: &'static str,
    pub scope: Scope,
    /// Every other field of the message.
    pub args: Map<String, Value>,
}

/// Parses a frame's body into a request. Anything malformed is an error, and the connection is closed.
pub fn decode(body: &[u8]) -> Result<Request> {
    let bad = || Error::Invalid("The other app sent a message Simple Budget doesn't understand.".into());
    let Value::Object(mut m) = serde_json::from_slice::<Value>(body).map_err(|_| bad())? else { return Err(bad()) };
    let id = m.remove("id").and_then(|v| v.as_u64()).filter(|&i| i > 0).ok_or_else(bad)?;
    let op = m.remove("op").ok_or_else(bad)?;
    let &(op, scope) = OPS.iter().find(|(name, _)| Some(*name) == op.as_str()).ok_or_else(bad)?;
    Ok(Request { id, op, scope, args: m })
}

/// A request's string argument, checked: printable and at most `max` characters.
pub fn arg_str<'a>(args: &'a Map<String, Value>, key: &str, max: usize) -> Result<&'a str> {
    match args.get(key).and_then(Value::as_str) {
        Some(s) if !s.is_empty() && s.chars().count() <= max && !s.chars().any(char::is_control) => Ok(s),
        _ => Err(Error::Invalid(format!("The request is missing a valid {key}."))),
    }
}

pub fn arg_u64(args: &Map<String, Value>, key: &str, default: u64, max: u64) -> Result<u64> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(v) => v.as_u64().filter(|&n| n <= max).ok_or_else(|| Error::Invalid(format!("The request's {key} isn't valid."))),
    }
}

// ---------- paired apps ----------

/// The id Simple Viz files a token under: one per profile, made the first time it's asked for. Not under
/// `pref.*`, so the window can't change it.
pub fn profile_id(conn: &Connection) -> Result<String> {
    if let Some(id) = crate::db::get_setting(conn, "suite.profile_id")? {
        return Ok(id);
    }
    let id = uuid::Uuid::new_v4().to_string();
    crate::db::set_setting(conn, "suite.profile_id", &id)?;
    Ok(id)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Client {
    pub id: String,
    pub name: String,
    pub exe: Option<String>,
    pub scopes: Vec<String>,
    pub created_at: String,
    pub last_used_at: Option<String>,
    pub revoked_at: Option<String>,
}

impl Client {
    pub fn may(&self, scope: Scope) -> bool {
        match scope {
            Scope::None => true,
            Scope::Read => self.scopes.iter().any(|s| s == "read"),
            Scope::Dashboards => self.scopes.iter().any(|s| s == "dashboards"),
        }
    }
}

/// The scopes a client may ask for: `read` always, `dashboards` if requested. Unknown ones are dropped.
pub fn grantable(requested: &[String]) -> Vec<String> {
    let mut out = vec!["read".to_string()];
    if requested.iter().any(|s| s == "dashboards") {
        out.push("dashboards".into());
    }
    out
}

fn hash(token: &str) -> String {
    Sha256::digest(token.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// 32 random bytes, base64url: a pairing token, or a name no one can guess.
pub fn random_token() -> Result<String> {
    use base64::Engine;
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| Error::Invalid(format!("No random numbers: {e}")))?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes))
}

const CLIENT_COLS: &str = "id, name, exe, scopes, created_at, last_used_at, revoked_at";

fn client_row(r: &rusqlite::Row) -> rusqlite::Result<Client> {
    let scopes: String = r.get(3)?;
    Ok(Client {
        id: r.get(0)?,
        name: r.get(1)?,
        exe: r.get(2)?,
        scopes: scopes.split(',').filter(|s| !s.is_empty()).map(Into::into).collect(),
        created_at: r.get(4)?,
        last_used_at: r.get(5)?,
        revoked_at: r.get(6)?,
    })
}

/// Records an approved app and returns it with its token. The token is shown to nobody but the app, once.
pub fn pair(conn: &Connection, name: &str, exe: Option<&str>, scopes: &[String]) -> Result<(Client, String)> {
    let token = random_token()?;
    let id = uuid::Uuid::new_v4().to_string();
    let name: String = name.chars().filter(|c| !c.is_control()).take(100).collect();
    let exe: Option<String> = exe.map(|e| e.chars().filter(|c| !c.is_control()).take(500).collect());
    conn.execute(
        "INSERT INTO suite_client(id, name, exe, scopes, token_hash, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, name, exe, grantable(scopes).join(","), hash(&token), crate::now_iso()],
    )?;
    let c = conn.query_row(&format!("SELECT {CLIENT_COLS} FROM suite_client WHERE id = ?1"), [&id], client_row)?;
    Ok((c, token))
}

/// The paired, unrevoked app a token belongs to (and notes when it was last used).
pub fn client_for_token(conn: &Connection, token: &str) -> Result<Option<Client>> {
    if token.is_empty() || token.len() > 200 {
        return Ok(None);
    }
    let c = conn
        .query_row(
            &format!("SELECT {CLIENT_COLS} FROM suite_client WHERE token_hash = ?1 AND revoked_at IS NULL"),
            [hash(token)],
            client_row,
        )
        .optional()?;
    Ok(match c {
        Some(mut c) => {
            let now = crate::now_iso();
            conn.execute("UPDATE suite_client SET last_used_at = ?2 WHERE id = ?1", params![c.id, now])?;
            c.last_used_at = Some(now);
            Some(c)
        }
        None => None,
    })
}

pub fn client(conn: &Connection, id: &str) -> Result<Option<Client>> {
    Ok(conn.query_row(&format!("SELECT {CLIENT_COLS} FROM suite_client WHERE id = ?1"), [id], client_row).optional()?)
}

/// Every app ever paired, newest first (revoked ones too, marked).
pub fn clients(conn: &Connection) -> Result<Vec<Client>> {
    let mut st = conn.prepare(&format!("SELECT {CLIENT_COLS} FROM suite_client ORDER BY created_at DESC"))?;
    let rows = st.query_map([], client_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn revoke(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("UPDATE suite_client SET revoked_at = COALESCE(revoked_at, ?2) WHERE id = ?1", params![id, crate::now_iso()])?;
    Ok(())
}

// ---------- activity log ----------

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub at: String,
    pub client: String,
    pub op: String,
    pub detail: Option<String>,
    pub ok: bool,
}

pub fn log(conn: &Connection, client: Option<&Client>, name: &str, op: &str, detail: Option<&str>, ok: bool) -> Result<()> {
    let detail: Option<String> = detail.map(|d| d.chars().take(300).collect());
    conn.execute(
        "INSERT INTO suite_log(at, client_id, client, op, detail, ok) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![crate::now_iso(), client.map(|c| c.id.as_str()), client.map_or(name, |c| c.name.as_str()), op, detail, ok],
    )?;
    conn.execute("DELETE FROM suite_log WHERE id <= (SELECT max(id) FROM suite_log) - ?1", [LOG_KEEP])?;
    Ok(())
}

pub fn log_entries(conn: &Connection, limit: i64) -> Result<Vec<LogEntry>> {
    let mut st = conn.prepare("SELECT at, client, op, detail, ok FROM suite_log ORDER BY id DESC LIMIT ?1")?;
    let rows = st.query_map([limit.clamp(1, LOG_KEEP)], |r| {
        Ok(LogEntry { at: r.get(0)?, client: r.get(1)?, op: r.get(2)?, detail: r.get(3)?, ok: r.get(4)? })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

// ---------- the reply the window gives for a data request ----------

/// Checks what the window computed for `read` before it goes to another app: a table of at most
/// [`MAX_ROWS`] rows, one value per column, every value a JSON scalar.
pub fn check_table(v: &Value) -> Result<()> {
    let bad = |m: &str| Error::Invalid(format!("Simple Budget made an invalid table: {m}."));
    let cols = v.get("columns").and_then(Value::as_array).ok_or_else(|| bad("no columns"))?;
    let rows = v.get("rows").and_then(Value::as_array).ok_or_else(|| bad("no rows"))?;
    if cols.is_empty() || cols.len() > 200 || rows.len() > MAX_ROWS {
        return Err(bad("the wrong size"));
    }
    // The contract in docs/SIMPLE_SUITE_LINK.md, which Simple Viz checks again: identifier names, whole cents.
    let mut types = Vec::with_capacity(cols.len());
    for c in cols {
        let name = c.get("name").and_then(Value::as_str).unwrap_or("");
        let named = (1..=64).contains(&name.len())
            && !name.starts_with(|ch: char| ch.is_ascii_digit())
            && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
        let ty = c.get("type").and_then(Value::as_str).unwrap_or("");
        if !named || !["VARCHAR", "DATE", "BIGINT", "DOUBLE", "BOOLEAN", "DECIMAL(18,2)"].contains(&ty) {
            return Err(bad("a column has an invalid name or an unknown type"));
        }
        types.push(ty);
    }
    for r in rows {
        let r = r.as_array().filter(|r| r.len() == cols.len()).ok_or_else(|| bad("a row doesn't fit the columns"))?;
        for (x, ty) in r.iter().zip(&types) {
            let ok = x.is_null()
                || match *ty {
                    "BIGINT" | "DECIMAL(18,2)" => x.is_i64(),
                    "DOUBLE" => x.is_number(),
                    "BOOLEAN" => x.is_boolean(),
                    "DATE" => x.as_str().is_some_and(is_date),
                    _ => x.is_string(),
                };
            if !ok {
                return Err(bad(&format!("a {ty} value is of the wrong kind")));
            }
        }
    }
    Ok(())
}

/// `YYYY-MM-DD`.
fn is_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10 && b[4] == b'-' && b[7] == b'-' && b.iter().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn frames_round_trip_and_refuse_garbage() {
        let f = encode(&json!({"id": 1, "op": "describe"})).unwrap();
        let n = frame_len(f[..4].try_into().unwrap()).unwrap();
        assert_eq!(n, f.len() - 4);
        let r = decode(&f[4..]).unwrap();
        assert_eq!((r.id, r.op, r.scope), (1, "describe", Scope::Read));
        for op in ["dashboards.native", "dashboards.convert"] {
            let r = decode(format!(r#"{{"id":5,"op":"{op}"}}"#).as_bytes()).unwrap();
            assert_eq!((r.op, r.scope), (op, Scope::Dashboards));
        }
        assert!(frame_len(0u32.to_be_bytes()).is_err());
        assert!(frame_len(((MAX_FRAME + 1) as u32).to_be_bytes()).is_err());
        for body in [
            &b"not json"[..],
            b"[]",
            br#"{"op":"read"}"#,
            br#"{"id":0,"op":"read"}"#,
            br#"{"id":1,"op":"drop_tables"}"#,
            br#"{"id":1,"op":7}"#,
        ] {
            assert!(decode(body).is_err(), "{}", String::from_utf8_lossy(body));
        }
    }

    #[test]
    fn arguments_are_checked() {
        let r = decode(br#"{"id":2,"op":"read","dataset":"transactions","offset":10}"#).unwrap();
        assert_eq!(arg_str(&r.args, "dataset", 60).unwrap(), "transactions");
        assert_eq!(arg_u64(&r.args, "offset", 0, 1_000_000).unwrap(), 10);
        assert_eq!(arg_u64(&r.args, "limit", 500, MAX_ROWS as u64).unwrap(), 500);
        let r = decode(br#"{"id":3,"op":"read","dataset":"a\u0000b","limit":-1}"#).unwrap();
        assert!(arg_str(&r.args, "dataset", 60).is_err());
        assert!(arg_u64(&r.args, "limit", 0, 10).is_err());
    }

    #[test]
    fn pairing_tokens_scopes_and_revocation() {
        let (_d, conn) = crate::db::test_db();
        let (c, token) =
            pair(&conn, "Simple Viz\u{7}", Some("/usr/bin/simple-viz"), &["read".into(), "dashboards".into(), "admin".into()]).unwrap();
        assert_eq!((c.name.as_str(), c.scopes.clone()), ("Simple Viz", vec!["read".to_string(), "dashboards".to_string()]));
        assert!(token.len() >= 43);
        // Only the hash is stored.
        let stored: String = conn.query_row("SELECT token_hash FROM suite_client", [], |r| r.get(0)).unwrap();
        assert_ne!(stored, token);
        let found = client_for_token(&conn, &token).unwrap().unwrap();
        assert!(found.may(Scope::Read) && found.may(Scope::Dashboards) && found.last_used_at.is_some());
        assert!(client_for_token(&conn, "guess").unwrap().is_none());
        assert!(client_for_token(&conn, "").unwrap().is_none());

        let (ro, ro_token) = pair(&conn, "Reader", None, &[]).unwrap();
        assert!(ro.may(Scope::Read) && !ro.may(Scope::Dashboards));
        revoke(&conn, &ro.id).unwrap();
        assert!(client_for_token(&conn, &ro_token).unwrap().is_none(), "a revoked token opens nothing");
        assert_eq!(clients(&conn).unwrap().len(), 2);
        assert_eq!(profile_id(&conn).unwrap(), profile_id(&conn).unwrap());
    }

    #[test]
    fn the_log_keeps_the_newest_entries() {
        let (_d, conn) = crate::db::test_db();
        for i in 0..(LOG_KEEP + 5) {
            log(&conn, None, "Simple Viz", "read", Some(&format!("{i}")), true).unwrap();
        }
        let n: i64 = conn.query_row("SELECT count(*) FROM suite_log", [], |r| r.get(0)).unwrap();
        assert_eq!(n, LOG_KEEP);
        assert_eq!(log_entries(&conn, 1).unwrap()[0].detail.as_deref(), Some(&*format!("{}", LOG_KEEP + 4)));
    }

    #[test]
    fn tables_from_the_window_are_checked() {
        assert!(check_table(&json!({"columns":[{"name":"a","type":"BIGINT"}],"rows":[[1],[null]]})).is_ok());
        assert!(check_table(&json!({"columns":[{"name":"a","type":"BLOB"}],"rows":[]})).is_err());
        assert!(check_table(&json!({"columns":[{"name":"a","type":"BIGINT"}],"rows":[[1, 2]]})).is_err());
        assert!(check_table(&json!({"columns":[{"name":"a","type":"VARCHAR"}],"rows":[[{"x":1}]]})).is_err());
        // The value contract: whole cents, real booleans, ISO dates, identifier names.
        assert!(check_table(&json!({"columns":[{"name":"a","type":"DECIMAL(18,2)"}],"rows":[[1.5]]})).is_err());
        assert!(check_table(&json!({"columns":[{"name":"a","type":"BOOLEAN"}],"rows":[[1]]})).is_err());
        assert!(check_table(&json!({"columns":[{"name":"a","type":"DATE"}],"rows":[["2026-12"]]})).is_err());
        assert!(check_table(&json!({"columns":[{"name":"a b","type":"VARCHAR"}],"rows":[]})).is_err());
        assert!(check_table(&json!({"columns":[{"name":"d","type":"DATE"},{"name":"ok","type":"BOOLEAN"},{"name":"x","type":"DOUBLE"}],"rows":[["2026-12-01",true,0.5]]})).is_ok());
    }
}
