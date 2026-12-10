use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use simple_budget_core::Profile;
use simple_budget_core::keys::{Keyring, OsKeyring};
use simple_budget_core::paths::{AppPaths, write_private};
use simple_budget_core::session::Session;

use crate::commands::{CmdError, CmdResult};

/// Settings needed before any profile is unlocked (`config/app.json`). Nothing secret.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    pub last_profile: Option<Profile>,
    /// 0 = never.
    pub auto_lock_minutes: u32,
    pub lock_on_sleep: bool,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self { last_profile: None, auto_lock_minutes: 15, lock_on_sleep: true }
    }
}

pub struct AppState {
    pub paths: AppPaths,
    pub keyring: Option<OsKeyring>,
    pub keyring_error: Option<String>,
    pub config: Mutex<AppConfig>,
    pub session: Mutex<Option<Session>>,
    /// A backup file the user picked to restore; the path never goes to the window.
    pub pending_restore: Mutex<Option<std::path::PathBuf>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl AppState {
    pub fn new(paths: AppPaths) -> Self {
        let (keyring, keyring_error) = match OsKeyring::connect() {
            Ok(k) => (Some(k), None),
            Err(e) => (None, Some(e.to_string())),
        };
        let config = std::fs::read(paths.config.join("app.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Self { paths, keyring, keyring_error, config: Mutex::new(config), session: Mutex::new(None), pending_restore: Mutex::new(None) }
    }

    pub fn keyring(&self) -> Option<&dyn Keyring> {
        self.keyring.as_ref().map(|k| k as &dyn Keyring)
    }

    pub fn config(&self) -> AppConfig {
        lock(&self.config).clone()
    }

    pub fn save_config(&self, c: AppConfig) -> CmdResult<()> {
        let bytes = serde_json::to_vec_pretty(&c).map_err(|e| CmdError::internal(e.to_string()))?;
        write_private(&self.paths.config.join("app.json"), &bytes)?;
        *lock(&self.config) = c;
        Ok(())
    }

    pub fn pending_restore(&self) -> MutexGuard<'_, Option<std::path::PathBuf>> {
        lock(&self.pending_restore)
    }

    pub fn session(&self) -> MutexGuard<'_, Option<Session>> {
        lock(&self.session)
    }

    /// Runs `f` with the open profile, or fails with `locked`.
    pub fn with<T>(&self, f: impl FnOnce(&mut Session) -> CmdResult<T>) -> CmdResult<T> {
        let mut g = self.session();
        let s = g.as_mut().ok_or_else(|| CmdError::new("locked", "Simple Budget is locked."))?;
        f(s)
    }
}
