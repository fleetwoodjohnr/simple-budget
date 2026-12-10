//! Updates are checked, verified and installed here: the window has no updater or process
//! permission. Only release builds have the updater (release.yml adds `plugins.updater` with the
//! public key); the plugin verifies every download against that key, and the signed version must
//! match the announced one (`requireSignedVersion`). It never installs an older version.

use std::time::Duration;

use serde::Serialize;
use simple_budget_core::db;
use tauri::utils::config::BundleType;
use tauri::{AppHandle, State};
use tauri_plugin_updater::UpdaterExt;

use super::{CmdError, CmdResult};
use crate::state::{AppState, Channel};

pub const RELEASES: &str = "https://github.com/fleetwoodjohnr/simple-budget/releases";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Updates {
    configured: bool,
    /// Why this copy can check but not install by itself.
    cannot_install: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    notes: Option<String>,
}

pub fn updates(state: &AppState) -> Updates {
    Updates { configured: state.updater, cannot_install: cannot_install() }
}

/// Only installers the updater can replace in place, without asking for an admin password through
/// a helper: AppImage, the Windows installers and the macOS app.
fn cannot_install() -> Option<&'static str> {
    if std::env::var_os("FLATPAK_ID").is_some() {
        return Some("Flatpak keeps this app up to date. Use your software center’s updates.");
    }
    match tauri::utils::platform::bundle_type() {
        Some(BundleType::AppImage | BundleType::Nsis | BundleType::Msi | BundleType::App) => None,
        Some(BundleType::Deb | BundleType::Rpm) => {
            Some("Installed as a system package: update it with your package manager, or get the new package from the releases page.")
        }
        _ => Some(
            "This copy wasn’t installed with a Simple Budget installer, so it can’t replace itself. Get the new version from the releases page.",
        ),
    }
}

fn failed(what: &'static str) -> impl Fn(tauri_plugin_updater::Error) -> CmdError {
    move |e| CmdError { details: Some(e.to_string()), ..CmdError::new("update", what) }
}

#[tauri::command]
pub async fn update_check(app: AppHandle, state: State<'_, AppState>) -> CmdResult<Option<UpdateInfo>> {
    if !state.updater {
        return Err(CmdError::new("unavailable", "Updates aren’t set up in this build."));
    }
    let mut config = state.config();
    let url = match config.update_channel {
        Channel::Stable => format!("{RELEASES}/latest/download/latest.json"),
        Channel::Beta => format!("{RELEASES}/download/channel-beta/beta.json"),
    };
    let offline = "Couldn’t check for updates. Check your internet connection and try again.";
    let found = app
        .updater_builder()
        .endpoints(vec![url.parse().map_err(|_| CmdError::internal("bad update URL"))?])
        .map_err(failed(offline))?
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(failed(offline))?
        .check()
        .await
        .map_err(failed(offline))?;
    config.update_last_check = Some(simple_budget_core::now_iso());
    state.save_config(config)?;
    let info = found.as_ref().map(|u| UpdateInfo { version: u.version.clone(), notes: u.body.clone() });
    *state.update() = found;
    Ok(info)
}

#[tauri::command]
pub async fn update_install(app: AppHandle, state: State<'_, AppState>) -> CmdResult<()> {
    if let Some(why) = cannot_install() {
        return Err(CmdError::invalid(why));
    }
    let update = state.update().clone().ok_or_else(|| CmdError::invalid("Check for updates first."))?;
    // Nothing is returned (or installed) unless the signature checks out against the built-in key.
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(failed("The update couldn’t be downloaded, or it isn’t signed by Simple Budget. Nothing was changed."))?;
    {
        let mut g = state.session();
        if let Some(s) = g.as_ref() {
            // A copy of the open profile in case the new version misbehaves. Other profiles get one
            // from the new version before it changes their database layout (see db::open).
            db::backup_copy(&s.conn, &state.paths.profile_dir(s.profile), "pre-update")?;
        }
        // Close the database before files are replaced; the Windows installer ends this process.
        *g = None;
    }
    update.install(bytes).map_err(failed("The update couldn’t be installed. Nothing was changed; unlock to carry on."))?;
    app.restart()
}
