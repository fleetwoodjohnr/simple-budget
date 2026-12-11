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
    pub update_channel: Channel,
    /// 0 = never check by itself.
    pub update_check_days: u32,
    pub update_last_check: Option<String>,
    /// A version the user said "not now" to: background checks don't mention it again.
    pub update_postponed: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Channel {
    Stable,
    Beta,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            last_profile: None,
            auto_lock_minutes: 15,
            lock_on_sleep: true,
            update_channel: Channel::Stable,
            update_check_days: 1,
            update_last_check: None,
            update_postponed: None,
        }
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
    /// The folder last picked for automatic backups: the only new folder a schedule may name.
    pub backup_folder: Mutex<Option<std::path::PathBuf>>,
    /// The file last saved (an export or a receipt), for "Save to Simple Vault"; never sent to the window.
    pub last_saved: Mutex<Option<std::path::PathBuf>>,
    /// Whether this build has the updater (a release build with a signing key).
    pub updater: bool,
    /// The last update found; installed only after the user asks.
    pub update: Mutex<Option<tauri_plugin_updater::Update>>,
    /// The last Plaid page opened (link token, URL), so "Open again" never takes a URL from the window.
    pub link: Mutex<Option<(String, String)>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl AppState {
    pub fn new(paths: AppPaths, updater: bool) -> Self {
        let (keyring, keyring_error) = match OsKeyring::connect() {
            Ok(k) => (Some(k), None),
            Err(e) => (None, Some(e.to_string())),
        };
        let config = std::fs::read(paths.config.join("app.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Self {
            paths,
            keyring,
            keyring_error,
            config: Mutex::new(config),
            session: Mutex::new(None),
            pending_restore: Mutex::new(None),
            backup_folder: Mutex::new(None),
            last_saved: Mutex::new(None),
            updater,
            update: Mutex::new(None),
            link: Mutex::new(None),
        }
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

    pub fn backup_folder(&self) -> MutexGuard<'_, Option<std::path::PathBuf>> {
        lock(&self.backup_folder)
    }

    pub fn last_saved(&self) -> MutexGuard<'_, Option<std::path::PathBuf>> {
        lock(&self.last_saved)
    }

    pub fn update(&self) -> MutexGuard<'_, Option<tauri_plugin_updater::Update>> {
        lock(&self.update)
    }

    pub fn link(&self) -> MutexGuard<'_, Option<(String, String)>> {
        lock(&self.link)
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
