//! Updates are checked, verified and installed here: the window has no updater or process
//! permission. Only release builds have the updater (release.yml adds `plugins.updater` with the
//! public key); the plugin verifies every download against that key, and the signed version must
//! match the announced one (`requireSignedVersion`). It never installs an older version.

use std::path::{Path, PathBuf};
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

const SYSTEM_PACKAGE: &str =
    "Installed as a system package: update it with your package manager, or get the new package from the releases page.";

/// deb and rpm installs are replaced by the system's package manager, which asks for the password
/// through polkit, as electron-updater does for Simple Docs. Not the plugin's own `pkexec rpm -U`:
/// rpm refuses unsigned packages where `%_pkgverify_level` demands signatures (Fedora), and the
/// download's own signature has been checked by then. Programs are looked for only in system
/// folders, never on the user's PATH, since they run as root.
fn package_command(kind: &BundleType, find: impl Fn(&str) -> Option<PathBuf>) -> Option<(PathBuf, PathBuf, &'static [&'static str])> {
    let commands: &[(&str, &'static [&'static str])] = match kind {
        BundleType::Rpm => &[
            ("dnf", &["install", "--nogpgcheck", "-y"]),
            ("zypper", &["--non-interactive", "install", "--allow-unsigned-rpm", "-f"]),
            ("yum", &["install", "--nogpgcheck", "-y"]),
        ],
        BundleType::Deb => &[("apt-get", &["install", "-y"])],
        _ => return None,
    };
    let pkexec = find("pkexec")?;
    commands.iter().find_map(|(program, args)| Some((pkexec.clone(), find(program)?, *args)))
}

fn system_program(name: &str) -> Option<PathBuf> {
    ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].iter().map(|dir| Path::new(dir).join(name)).find(|p| p.is_file())
}

fn install_package(kind: &BundleType, file: &Path) -> CmdResult<()> {
    let (pkexec, program, args) = package_command(kind, system_program).ok_or_else(|| CmdError::invalid(SYSTEM_PACKAGE))?;
    let failed = |what: String| CmdError::new("update", format!("{what} Nothing was changed; unlock to carry on."));
    let status = std::process::Command::new(pkexec)
        .arg(program)
        .args(args)
        .arg(file)
        .status()
        .map_err(|e| failed(format!("The update couldn’t be installed ({e}).")))?;
    match status.code() {
        Some(0) => Ok(()),
        // pkexec: the password dialog was closed, or the password was wrong.
        Some(126 | 127) => Err(failed("The update wasn’t installed: your password wasn’t given.".into())),
        _ => Err(failed(format!("The package manager couldn’t install the update ({status})."))),
    }
}

/// Only installers the updater can replace in place: AppImage, the Windows installers, the macOS
/// app, and deb and rpm packages where the package manager can be asked to install one.
fn cannot_install() -> Option<&'static str> {
    match tauri::utils::platform::bundle_type() {
        Some(BundleType::AppImage | BundleType::Nsis | BundleType::Msi | BundleType::App) => None,
        Some(ref kind @ (BundleType::Deb | BundleType::Rpm)) if package_command(kind, system_program).is_some() => None,
        Some(BundleType::Deb | BundleType::Rpm) => Some(SYSTEM_PACKAGE),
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
    match tauri::utils::platform::bundle_type() {
        Some(kind @ (BundleType::Deb | BundleType::Rpm)) => {
            let folder = state.paths.data.join("update");
            simple_budget_core::paths::private_dir(&folder)?;
            let file = folder.join(if matches!(kind, BundleType::Rpm) { "update.rpm" } else { "update.deb" });
            std::fs::write(&file, &bytes)?;
            // The password dialog can stay open for a while: not on the async runtime's threads.
            let installed = tauri::async_runtime::spawn_blocking({
                let file = file.clone();
                move || install_package(&kind, &file)
            })
            .await
            .map_err(|e| CmdError::internal(e.to_string()))?;
            let _ = std::fs::remove_file(&file);
            installed?;
        }
        _ => update.install(bytes).map_err(failed("The update couldn’t be installed. Nothing was changed; unlock to carry on."))?,
    }
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packages_are_installed_by_the_package_manager_found_in_system_folders() {
        let only = |names: &'static [&'static str]| move |name: &str| names.contains(&name).then(|| PathBuf::from("/usr/bin").join(name));
        let (pkexec, program, args) = package_command(&BundleType::Rpm, only(&["pkexec", "zypper", "dnf"])).unwrap();
        assert_eq!((pkexec, program, args), ("/usr/bin/pkexec".into(), "/usr/bin/dnf".into(), &["install", "--nogpgcheck", "-y"][..]));
        assert_eq!(package_command(&BundleType::Rpm, only(&["pkexec", "zypper"])).unwrap().1, PathBuf::from("/usr/bin/zypper"));
        assert_eq!(package_command(&BundleType::Deb, only(&["pkexec", "apt-get"])).unwrap().2, ["install", "-y"]);
        // An Arch package made from the deb has no apt-get; without pkexec nothing can ask for the password.
        assert!(package_command(&BundleType::Deb, only(&["pkexec", "pacman"])).is_none());
        assert!(package_command(&BundleType::Rpm, only(&["dnf"])).is_none());
        assert!(package_command(&BundleType::AppImage, only(&["pkexec", "dnf"])).is_none());
    }
}
