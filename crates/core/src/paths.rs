//! Application directories with restrictive permissions (pattern from Simple Connect).
//!
//! | dir    | Linux default                  | holds                                        |
//! |--------|--------------------------------|----------------------------------------------|
//! | config | ~/.config/simple-budget        | app.json (theme, last profile; nothing secret) |
//! | data   | ~/.local/share/simple-budget   | one folder per profile: budget.db, keys.json, backups/ |
//!
//! On Unix every directory is 0700 and files written through [`write_private`] are 0600.
//! On Windows and macOS the per-user application folders are already private to the account;
//! the financial data inside is encrypted either way.

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

const APP: &str = "simple-budget";

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub config: PathBuf,
    pub data: PathBuf,
}

impl AppPaths {
    pub fn from_env() -> io::Result<Self> {
        if let Some(root) = std::env::var_os("SIMPLE_BUDGET_HOME") {
            let root = Path::new(&root);
            if !root.is_absolute() {
                return Err(io::Error::new(io::ErrorKind::InvalidInput, "SIMPLE_BUDGET_HOME must be absolute"));
            }
            return Ok(Self::under(root));
        }
        let need = |d: Option<PathBuf>, what: &str| {
            d.map(|d| d.join(APP)).ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, format!("cannot determine the {what} directory")))
        };
        Ok(Self { config: need(dirs::config_dir(), "config")?, data: need(dirs::data_dir(), "data")? })
    }

    /// All directories under one root, for tests.
    pub fn under(root: &Path) -> Self {
        Self { config: root.join("config"), data: root.join("data") }
    }

    pub fn ensure(&self) -> io::Result<()> {
        private_dir(&self.config)?;
        private_dir(&self.data)
    }

    pub fn profile_dir(&self, profile: crate::Profile) -> PathBuf {
        self.data.join(profile.as_str())
    }
}

/// Creates `dir` (and parents) and makes it 0700. Refuses a symlink or a directory owned by
/// another user, so a pre-planted path can't redirect our files.
pub fn private_dir(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let meta = fs::symlink_metadata(dir)?;
        if !meta.is_dir() {
            return Err(io::Error::other(format!("{} is not a directory", dir.display())));
        }
        if meta.uid() != rustix::process::getuid().as_raw() {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, format!("{} is owned by another user", dir.display())));
        }
        if meta.mode() & 0o777 != 0o700 {
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
        }
    }
    Ok(())
}

/// Creates (or truncates) a 0600 file.
pub fn create_private(path: &Path) -> io::Result<File> {
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    let f = opts.open(path)?;
    // `mode` only applies on creation; tighten a pre-existing file too.
    #[cfg(unix)]
    f.set_permissions(std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
    Ok(f)
}

/// Tightens an existing file (SQLite creates its own files) to 0600.
pub fn tighten(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    if path.exists() {
        fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

/// Atomically replaces `path` with `bytes` (0600 temp file in the same dir, fsync, rename).
/// A crash leaves either the old or the new contents, never a torn file.
pub fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let dir = path.parent().ok_or_else(|| io::Error::other("path has no parent"))?;
    let name = path.file_name().ok_or_else(|| io::Error::other("path has no file name"))?;
    let tmp = dir.join(format!(".{}.tmp-{}-{}", name.to_string_lossy(), std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed)));
    let result = (|| {
        let mut f = create_private(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[allow(clippy::unwrap_used)]
    fn mode(p: &Path) -> u32 {
        fs::metadata(p).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn dirs_and_files_are_private() {
        let root = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(root.path());
        paths.ensure().unwrap();
        assert_eq!(mode(&paths.data), 0o700);
        fs::set_permissions(&paths.config, fs::Permissions::from_mode(0o755)).unwrap();
        private_dir(&paths.config).unwrap();
        assert_eq!(mode(&paths.config), 0o700);
        let f = paths.data.join("x");
        write_private(&f, b"one").unwrap();
        write_private(&f, b"two").unwrap();
        assert_eq!(fs::read(&f).unwrap(), b"two");
        assert_eq!(mode(&f), 0o600);
    }
}
