//! IPC adapters. The webview is untrusted: every argument is validated (by the core types or
//! here), nothing secret is ever returned, and errors cross as `{ code, message, details }`.

pub mod data;
pub mod import;
pub mod plaid;
pub mod quotes;
pub mod update;
pub mod visual;
pub mod viz;

use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};
use simple_budget_core::keys::{KeyError, KeyStore, LockInfo};
use simple_budget_core::session::{self, Unlock};
use simple_budget_core::{Error, Profile};
use tauri::State;

use crate::state::{AppConfig, AppState};

#[derive(Debug, Serialize)]
pub struct CmdError {
    code: &'static str,
    message: String,
    details: Option<String>,
}

impl CmdError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        CmdError { code, message: message.into(), details: None }
    }
    pub fn internal(details: impl Into<String>) -> Self {
        CmdError { details: Some(details.into()), ..Self::new("internal", "Something went wrong.") }
    }
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid_input", message)
    }
}

impl From<Error> for CmdError {
    fn from(e: Error) -> Self {
        match e {
            Error::Invalid(m) => CmdError::invalid(m),
            Error::NotFound => CmdError::new("not_found", "That item no longer exists."),
            Error::Key(k) => k.into(),
            Error::Db(d) => {
                CmdError { details: Some(d.to_string()), ..CmdError::new("storage", "The database couldn't be read or written.") }
            }
            Error::Io(e) => CmdError::new("io", e.to_string()),
        }
    }
}

impl From<KeyError> for CmdError {
    fn from(e: KeyError) -> Self {
        let code = match e {
            KeyError::WrongPassword | KeyError::WrongPin(_) | KeyError::WrongRecovery => "wrong_secret",
            KeyError::PinDisabled => "pin_disabled",
            KeyError::Keyring(_) | KeyError::KeyMissing => "keyring",
            KeyError::Corrupt(_) | KeyError::Io(_) => "key_file",
        };
        CmdError::new(code, e.to_string())
    }
}

impl From<std::io::Error> for CmdError {
    fn from(e: std::io::Error) -> Self {
        CmdError::new("io", e.to_string())
    }
}

impl From<simple_budget_core::rusqlite::Error> for CmdError {
    fn from(e: simple_budget_core::rusqlite::Error) -> Self {
        Error::Db(e).into()
    }
}

pub type CmdResult<T> = Result<T, CmdError>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileInfo {
    profile: Profile,
    lock: LockInfo,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: &'static str,
    os: &'static str,
    keyring: bool,
    keyring_error: Option<String>,
    biometric: bool,
    profiles: Vec<ProfileInfo>,
    open: Option<Profile>,
    config: AppConfig,
    updates: update::Updates,
}

#[tauri::command]
pub async fn app_info(state: State<'_, AppState>) -> CmdResult<AppInfo> {
    let profiles = Profile::ALL
        .iter()
        .map(|&p| Ok(ProfileInfo { profile: p, lock: session::info(&state.paths, state.keyring(), p)? }))
        .collect::<CmdResult<_>>()?;
    Ok(AppInfo {
        version: env!("CARGO_PKG_VERSION"),
        os: std::env::consts::OS,
        keyring: state.keyring.is_some(),
        keyring_error: state.keyring_error.clone(),
        biometric: simple_budget_presence::available(),
        profiles,
        open: state.session().as_ref().map(|s| s.profile),
        config: state.config(),
        updates: update::updates(&state),
    })
}

#[tauri::command]
pub async fn set_config(state: State<'_, AppState>, config: AppConfig) -> CmdResult<()> {
    if config.auto_lock_minutes > 24 * 60 {
        return Err(CmdError::invalid("Auto-lock can be at most 24 hours."));
    }
    state.save_config(config)
}

fn remember(state: &AppState, profile: Profile) -> CmdResult<()> {
    let mut c = state.config();
    if c.last_profile != Some(profile) {
        c.last_profile = Some(profile);
        state.save_config(c)?;
    }
    Ok(())
}

fn secret(s: Option<String>) -> Option<SecretString> {
    s.filter(|s| !s.is_empty()).map(SecretString::from)
}

fn check_password(pw: &SecretString) -> CmdResult<()> {
    if pw.expose_secret().chars().count() < 8 {
        return Err(CmdError::invalid("Use at least 8 characters for the app password."));
    }
    Ok(())
}

/// Creates a profile and opens it. Returns the recovery code; it is shown once and never stored in clear.
#[tauri::command]
pub async fn create_profile(state: State<'_, AppState>, profile: Profile, password: Option<String>) -> CmdResult<String> {
    let password = secret(password);
    if let Some(p) = &password {
        check_password(p)?;
    }
    let mut g = state.session();
    *g = None;
    let (s, code) = session::create(&state.paths, state.keyring(), profile, password.as_ref())?;
    *g = Some(s);
    drop(g);
    remember(&state, profile)?;
    Ok(code.expose_secret().to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Method {
    Keyring,
    Password,
    Pin,
    Recovery,
    Biometric,
}

/// Touch ID or Windows Hello; fails unless the person confirmed.
fn confirm_presence(reason: &str) -> CmdResult<()> {
    match simple_budget_presence::confirm(reason) {
        Ok(true) => Ok(()),
        Ok(false) => Err(CmdError::new("cancelled", format!("{} didn’t confirm it’s you.", simple_budget_presence::name()))),
        Err(e) => Err(CmdError::new("unavailable", e)),
    }
}

#[tauri::command]
pub async fn unlock(state: State<'_, AppState>, profile: Profile, method: Method, secret: Option<String>) -> CmdResult<()> {
    let need = || self::secret(secret.clone()).ok_or_else(|| CmdError::invalid("Enter it to unlock."));
    let how = match method {
        Method::Keyring => Unlock::Keyring,
        Method::Password => Unlock::Password(need()?),
        Method::Pin => Unlock::Pin(need()?),
        Method::Recovery => Unlock::Recovery(need()?.expose_secret().to_string()),
        Method::Biometric => {
            confirm_presence("unlock your budget")?;
            Unlock::Biometric
        }
    };
    let mut g = state.session();
    *g = None;
    *g = Some(session::unlock(&state.paths, state.keyring(), profile, how)?);
    drop(g);
    remember(&state, profile)
}

#[tauri::command]
pub async fn lock(state: State<'_, AppState>) -> CmdResult<()> {
    *state.session() = None;
    Ok(())
}

/// Sets, changes or removes the app password. Changing or removing one needs the current password.
#[tauri::command]
pub async fn set_password(state: State<'_, AppState>, current: Option<String>, password: Option<String>) -> CmdResult<()> {
    let password = secret(password);
    if let Some(p) = &password {
        check_password(p)?;
    }
    state.with(|s| {
        let store = KeyStore::new(&state.paths.profile_dir(s.profile), s.profile, state.keyring());
        if store.info()?.has_password {
            let cur = secret(current).ok_or_else(|| CmdError::invalid("Enter your current password."))?;
            store.unlock_password(&cur)?;
        } else if password.is_none() {
            return Ok(());
        }
        Ok(store.set_password(&s.key, password.as_ref())?)
    })
}

#[tauri::command]
pub async fn set_pin(state: State<'_, AppState>, pin: Option<String>) -> CmdResult<()> {
    state
        .with(|s| Ok(KeyStore::new(&state.paths.profile_dir(s.profile), s.profile, state.keyring()).set_pin(&s.key, secret(pin).as_ref())?))
}

/// Turns fingerprint or face unlock on (after the OS confirms it's you) or off. On, a copy of the
/// database key sits in the system keychain: anyone who can use this signed-in account and its
/// keychain could open the data without the app password. The Security card says so.
#[tauri::command]
pub async fn set_biometric(state: State<'_, AppState>, on: bool) -> CmdResult<()> {
    if on {
        confirm_presence("turn on fingerprint or face unlock")?;
    }
    state.with(|s| Ok(KeyStore::new(&state.paths.profile_dir(s.profile), s.profile, state.keyring()).set_biometric(&s.key, on)?))
}

/// Replaces the recovery code. With an app password set, it must be entered: the code is a permanent unlock credential.
#[tauri::command]
pub async fn new_recovery_code(state: State<'_, AppState>, current: Option<String>) -> CmdResult<String> {
    state.with(|s| {
        let store = KeyStore::new(&state.paths.profile_dir(s.profile), s.profile, state.keyring());
        if store.info()?.has_password {
            store.unlock_password(&secret(current).ok_or_else(|| CmdError::invalid("Enter your current password."))?)?;
        }
        Ok(store.new_recovery(&s.key)?.expose_secret().to_string())
    })
}

/// Permanently deletes a profile. `confirm` must repeat the profile's name.
#[tauri::command]
pub async fn delete_profile(state: State<'_, AppState>, profile: Profile, confirm: String) -> CmdResult<()> {
    if confirm.trim().to_lowercase() != profile.as_str() {
        return Err(CmdError::invalid(format!("Type \"{}\" to confirm.", profile.as_str())));
    }
    let mut g = state.session();
    if g.as_ref().is_some_and(|s| s.profile == profile) {
        *g = None;
    }
    Ok(session::delete(&state.paths, state.keyring(), profile)?)
}

/// Replaces the demo data with a fresh copy (keeping the same unlock method is not needed: demo
/// data is fake, so it uses the keyring, or the given password when there is no keyring).
#[tauri::command]
pub async fn reset_demo(state: State<'_, AppState>, password: Option<String>) -> CmdResult<String> {
    let password = secret(password);
    if state.keyring.is_none() && password.is_none() {
        return Err(CmdError::invalid("No system keyring is available, so an app password is required."));
    }
    let mut g = state.session();
    *g = None;
    session::delete(&state.paths, state.keyring(), Profile::Demo)?;
    let (s, code) = session::create(&state.paths, state.keyring(), Profile::Demo, password.as_ref())?;
    *g = Some(s);
    Ok(code.expose_secret().to_string())
}
