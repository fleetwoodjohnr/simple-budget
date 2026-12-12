//! Simple Budget core: everything that touches money or secrets lives here, behind the Tauri IPC
//! boundary. The webview never sees a database key, a Plaid secret or an access token.

pub mod backup;
pub mod categorize;
pub mod db;
pub mod demo;
pub mod edit;
pub mod export;
pub mod import;
pub mod ingest;
pub mod keys;
pub mod money;
pub mod paths;
pub mod plaid;
pub mod quotes;
pub mod recurring;
pub mod session;
pub mod suite;
pub mod transfers;
pub mod views;
pub mod visual;
pub mod vizdash;

pub use chrono;
pub use rusqlite;
use serde::{Deserialize, Serialize};

/// Each profile is its own encrypted database with its own key, so demo, Plaid Sandbox and real
/// (Production) data can never mix.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Profile {
    Demo,
    Sandbox,
    Production,
}

impl Profile {
    pub const ALL: [Profile; 3] = [Profile::Demo, Profile::Sandbox, Profile::Production];
    pub fn as_str(self) -> &'static str {
        match self {
            Profile::Demo => "demo",
            Profile::Sandbox => "sandbox",
            Profile::Production => "production",
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Invalid(String),
    #[error("Not found.")]
    NotFound,
    #[error(transparent)]
    Key(#[from] keys::KeyError),
    #[error("Database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("{0}")]
    Io(#[from] std::io::Error),
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

/// Today's date in the user's local time zone, as `YYYY-MM-DD`.
pub fn today() -> chrono::NaiveDate {
    chrono::Local::now().date_naive()
}

pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// A stub HTTP server on 127.0.0.1 for tests: answers each request by its path (query ignored), one
/// request per connection, then returns the paths (with query) it saw.
#[cfg(test)]
#[allow(clippy::unwrap_used)]
pub(crate) fn stub_server(routes: &'static [(&'static str, u16, &'static str)]) -> (String, std::thread::JoinHandle<Vec<String>>) {
    use std::io::{BufRead, BufReader, Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let h = std::thread::spawn(move || {
        let (mut seen, mut used) = (Vec::new(), Vec::new());
        for _ in 0..routes.len() {
            let (stream, _) = listener.accept().unwrap();
            let mut r = BufReader::new(stream);
            let mut line = String::new();
            r.read_line(&mut line).unwrap();
            let target = line.split_whitespace().nth(1).unwrap_or_default().to_string();
            let path = target.split('?').next().unwrap_or_default().to_string();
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
            // Each route answers once, in order, so one path can answer differently each time.
            let (status, body) = match routes.iter().enumerate().find(|(i, (p, ..))| *p == path && !used.contains(i)) {
                Some((i, (_, s, b))) => {
                    used.push(i);
                    (*s, *b)
                }
                None => (404, "{}"),
            };
            let mut w = r.into_inner();
            write!(
                w,
                "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
            seen.push(target);
        }
        seen
    });
    (base, h)
}
