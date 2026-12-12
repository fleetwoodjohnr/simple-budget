//! Starts the other Simple Suite apps: Simple Vault with a saved file (it adds it to a vault), Simple Viz with a
//! dashboard to edit. A running copy takes the request over; otherwise one starts.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub struct App {
    name: &'static str,
    /// The program's name on Linux and the folder it's installed in elsewhere.
    exe: &'static str,
    win_exe: &'static str,
    mac_exe: &'static str,
    get_it: &'static str,
}

pub const VAULT: App = App {
    name: "Simple Vault",
    exe: "simple-vault",
    win_exe: "simple-vault.exe",
    mac_exe: "simple-vault",
    get_it: "github.com/fleetwoodjohnr/simple-vault/releases",
};
pub const VIZ: App = App {
    name: "Simple Viz",
    exe: "simple-viz",
    win_exe: "Simple Viz.exe",
    mac_exe: "Simple Viz",
    get_it: "github.com/fleetwoodjohnr/simple-viz/releases",
};

/// Where an app is installed: a folder on PATH first (so that one can be chosen), then the usual places.
fn find(app: &App) -> Option<PathBuf> {
    let exe = if cfg!(windows) { app.win_exe } else { app.exe };
    // Debug builds, for the e2e test: only this folder, so it never starts the apps installed on the computer.
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("SIMPLE_BUDGET_E2E_APPS") {
        return Some(PathBuf::from(dir).join(exe)).filter(|p| p.is_file());
    }
    let var = |k| std::env::var_os(k).map(PathBuf::from).unwrap_or_default();
    let usual: Vec<PathBuf> = if cfg!(windows) {
        let local = var("LOCALAPPDATA");
        vec![local.join(app.name).join(exe), local.join("Programs").join(app.name).join(exe), var("ProgramFiles").join(app.name).join(exe)]
    } else if cfg!(target_os = "macos") {
        vec![PathBuf::from(format!("/Applications/{}.app/Contents/MacOS/{}", app.name, app.mac_exe))]
    } else {
        vec![
            PathBuf::from("/usr/bin").join(exe),
            PathBuf::from("/usr/local/bin").join(exe),
            var("HOME").join(".local/bin").join(exe),
            PathBuf::from("/opt").join(app.name).join(exe),
        ]
    };
    let on_path: Vec<PathBuf> =
        std::env::var_os("PATH").map(|p| std::env::split_paths(&p).map(|d| d.join(exe)).collect()).unwrap_or_default();
    on_path.into_iter().chain(usual).find(|p| p.is_absolute() && p.is_file())
}

/// Starts `program` with `args` and `vars` (this app's environment) minus what belongs to this app's AppImage: the
/// other app would take the AppImage for its own, and its libraries could break it.
fn command(program: &Path, args: &[&OsStr], vars: impl IntoIterator<Item = (OsString, OsString)>) -> Command {
    let mut command = Command::new(program);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let vars: Vec<_> = vars.into_iter().collect();
    let appdir = vars.iter().find(|(k, v)| k == "APPDIR" && !v.is_empty()).map(|(_, v)| v.to_string_lossy().into_owned());
    for (key, value) in vars {
        let inside = appdir.as_deref().is_some_and(|dir| value.to_string_lossy().contains(dir));
        if inside || ["APPIMAGE", "APPDIR", "ARGV0", "OWD", "LD_LIBRARY_PATH", "LD_PRELOAD"].iter().any(|k| key == *k) {
            command.env_remove(key);
        }
    }
    command
}

pub fn launch(app: &App, args: &[&OsStr]) -> Result<(), String> {
    let program = find(app).ok_or_else(|| format!("{} is not installed. Get it from {}, or put it on your PATH.", app.name, app.get_it))?;
    let mut child = command(&program, args, std::env::vars_os()).spawn().map_err(|e| format!("{} did not start: {e}", app.name))?;
    // It hands the request to a running copy and exits at once; collected so that it leaves no zombie.
    std::thread::spawn(move || child.wait());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starts_it_with_its_arguments_and_without_this_apps_appimage() {
        let vars = [
            ("HOME", "/home/me"),
            ("APPDIR", "/tmp/.mount_x"),
            ("APPIMAGE", "/a.AppImage"),
            ("LD_LIBRARY_PATH", "/x"),
            ("GTK_PATH", "/tmp/.mount_x/lib"),
        ]
        .map(|(k, v)| (k.into(), v.into()));
        let c = command(Path::new("/usr/bin/simple-vault"), &["--to-vault".as_ref(), "/home/me/Spending.csv".as_ref()], vars);
        assert_eq!(c.get_args().collect::<Vec<_>>(), ["--to-vault", "/home/me/Spending.csv"]);
        let removed: Vec<_> = c.get_envs().filter(|(_, v)| v.is_none()).map(|(k, _)| k.to_string_lossy().into_owned()).collect();
        assert_eq!(removed, ["APPDIR", "APPIMAGE", "GTK_PATH", "LD_LIBRARY_PATH"], "HOME is kept");
    }
}
