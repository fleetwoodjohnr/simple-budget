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
pub mod recurring;
pub mod session;
pub mod transfers;
pub mod views;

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
