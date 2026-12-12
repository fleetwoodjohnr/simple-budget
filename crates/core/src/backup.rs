//! Encrypted backups. A backup is a SQLCipher database protected by its own password (SQLCipher's
//! PBKDF2-HMAC-SHA512 and per-page HMAC), written with `sqlcipher_export`. File paths and passwords are
//! always bound as parameters, never formatted into SQL.
//!
//! Bank connections (the Plaid secret and access tokens) are left out unless the user opts in. Restoring
//! one without them keeps this profile's current keys and tokens for the banks the backup knows, so a
//! restore doesn't mean connecting banks again. A backup restores only into the profile it came from
//! (a sandbox backup never lands in production). The Plaid Item counter lives outside the database
//! (`plaid-usage.json`), so a restore can't roll it back.

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension, params};
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};

use crate::session::Session;
use crate::{Error, Profile, Result, db};

pub const EXT: &str = "sbbackup";
const META: &str = "backup_meta.";

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub profile: String,
    pub created_at: String,
    pub app_version: String,
    pub schema: u32,
    pub connections: bool,
    pub transactions: i64,
}

fn check_password(pw: &SecretString) -> Result<()> {
    if pw.expose_secret().chars().count() < 8 {
        return Err(Error::Invalid("Use at least 8 characters for the backup password.".into()));
    }
    Ok(())
}

fn path_str(p: &Path) -> Result<&str> {
    p.to_str().ok_or_else(|| Error::Invalid("That folder's name can't be used. Pick another location.".into()))
}

fn sibling(p: &Path, suffix: &str) -> PathBuf {
    let mut s = p.as_os_str().to_owned();
    s.push(suffix);
    PathBuf::from(s)
}

/// Writes an encrypted copy of the open database to `dest` (atomically: a partial file is renamed into
/// place only when complete).
pub fn create(conn: &Connection, profile: Profile, dest: &Path, password: &SecretString, connections: bool) -> Result<()> {
    check_password(password)?;
    let tmp = sibling(dest, ".partial");
    let _ = std::fs::remove_file(&tmp);
    conn.execute("ATTACH DATABASE ?1 AS bk KEY ?2", params![path_str(&tmp)?, password.expose_secret()])?;
    let written = (|| -> Result<()> {
        conn.query_row("SELECT sqlcipher_export('bk')", [], |_| Ok(()))?;
        let version: u32 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        conn.execute_batch(&format!("PRAGMA bk.user_version = {version}; PRAGMA bk.secure_delete = ON;"))?;
        if !connections {
            conn.execute("DELETE FROM bk.secret", [])?;
        }
        // Files linked with Simple Viz were picked on this computer: a restore elsewhere must not write there.
        conn.execute("DELETE FROM bk.setting WHERE key LIKE 'visual.%'", [])?;
        for (k, v) in [
            ("profile", profile.as_str().to_string()),
            ("created_at", crate::now_iso()),
            ("app_version", env!("CARGO_PKG_VERSION").to_string()),
            ("connections", if connections { "1" } else { "0" }.to_string()),
        ] {
            conn.execute("INSERT OR REPLACE INTO bk.setting(key, value) VALUES (?1, ?2)", params![format!("{META}{k}"), v])?;
        }
        conn.execute_batch("VACUUM bk;")?;
        Ok(())
    })();
    let detached = conn.execute_batch("DETACH DATABASE bk;");
    if let Err(e) = written.and(detached.map_err(Error::from)) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    crate::paths::tighten(&tmp)?;
    std::fs::rename(&tmp, dest)?;
    Ok(())
}

fn not_a_backup() -> Error {
    Error::Invalid("That password doesn't open this backup, or the file isn't a Simple Budget backup.".into())
}

/// Opens a backup on a scratch connection as `bk` and checks it end to end.
fn attach_checked(src: &Path, password: &SecretString) -> Result<(Connection, BackupInfo)> {
    let c = db::connect(None)?;
    // The first page opens only with the right password (SQLITE_NOTADB otherwise). Past it, a page that can't be read
    // (SQLite reads the schema's pages while attaching) is damage, not the password's fault.
    let damaged = || Error::Invalid("This backup is damaged and can't be restored.".into());
    c.execute("ATTACH DATABASE ?1 AS bk KEY ?2", params![path_str(src)?, password.expose_secret()]).map_err(|e| {
        match e.sqlite_error_code() {
            Some(rusqlite::ErrorCode::NotADatabase) => not_a_backup(),
            _ => damaged(),
        }
    })?;
    let tables: i64 = c
        .query_row("SELECT count(*) FROM bk.sqlite_master WHERE type = 'table' AND name = 'setting'", [], |r| r.get(0))
        .map_err(|_| damaged())?;
    if tables == 0 {
        return Err(not_a_backup());
    }
    let meta = |k: &str| -> Result<Option<String>> {
        c.query_row("SELECT value FROM bk.setting WHERE key = ?1", [format!("{META}{k}")], |r| r.get(0)).optional().map_err(|_| damaged())
    };
    let profile = meta("profile")?.ok_or_else(not_a_backup)?;
    // Every page's HMAC, then SQLite's own structure check. A page too damaged to read fails the same way.
    let whole = (|| -> rusqlite::Result<bool> {
        let mut st = c.prepare("PRAGMA bk.cipher_integrity_check")?;
        let problems = st.query_map([], |r| r.get::<_, String>(0))?.count();
        let ok: String = c.query_row("PRAGMA bk.integrity_check", [], |r| r.get(0))?;
        Ok(problems == 0 && ok == "ok")
    })();
    if !whole.unwrap_or(false) {
        return Err(damaged());
    }
    let info = BackupInfo {
        profile,
        created_at: meta("created_at")?.unwrap_or_default(),
        app_version: meta("app_version")?.unwrap_or_default(),
        schema: c.query_row("PRAGMA bk.user_version", [], |r| r.get(0))?,
        connections: meta("connections")?.as_deref() == Some("1"),
        transactions: c.query_row("SELECT count(*) FROM bk.txn", [], |r| r.get(0))?,
    };
    Ok((c, info))
}

/// What a backup holds, after checking its password and integrity.
pub fn inspect(src: &Path, password: &SecretString) -> Result<BackupInfo> {
    Ok(attach_checked(src, password)?.1)
}

/// Replaces the open profile's data with a backup's. A copy of the current database is kept in
/// `backups/` first; nothing changes unless the backup is whole, matches this profile and this app
/// version can read it. `slot` is emptied only for the swap itself and refilled with the restored session.
pub fn restore(profile_dir: &Path, slot: &mut Option<Session>, src: &Path, password: &SecretString) -> Result<BackupInfo> {
    let s = slot.as_ref().ok_or_else(|| Error::Invalid("Unlock the profile first.".into()))?;
    let (c, info) = attach_checked(src, password)?;
    if info.profile != s.profile.as_str() {
        return Err(Error::Invalid(format!(
            "This backup is from the {} profile. Restore it there; profiles never mix (sandbox data and keys stay out of production).",
            info.profile
        )));
    }
    if info.schema > db::SCHEMA_VERSION {
        return Err(Error::Invalid("This backup was made by a newer version of Simple Budget. Update the app to restore it.".into()));
    }
    db::backup_copy(&s.conn, profile_dir, "pre-restore")?;
    let live = db::db_path(profile_dir);
    let fresh = sibling(&live, ".restoring");
    let _ = std::fs::remove_file(&fresh);
    let built = (|| -> Result<()> {
        // The restored database is keyed with this profile's own key, so the key hierarchy stays as it is.
        c.execute("ATTACH DATABASE ?1 AS fresh KEY ?2", params![path_str(&fresh)?, s.key.pragma().as_str()])?;
        c.query_row("SELECT sqlcipher_export('fresh', 'bk')", [], |_| Ok(()))?;
        c.execute_batch(&format!("PRAGMA fresh.user_version = {};", info.schema))?;
        c.execute("DELETE FROM fresh.setting WHERE key LIKE ?1", [format!("{META}%")])?;
        c.execute("ATTACH DATABASE ?1 AS cur KEY ?2", params![path_str(&live)?, s.key.pragma().as_str()])?;
        if !info.connections {
            c.execute(
                "INSERT OR REPLACE INTO fresh.secret(key, value) SELECT key, value FROM cur.secret
                 WHERE key NOT LIKE 'plaid.token.%' OR substr(key, 13) IN (SELECT id FROM fresh.item)",
                [],
            )?;
        }
        // Simple Viz links are this computer's: keep this profile's, never a backup's (older backups had them).
        c.execute("DELETE FROM fresh.setting WHERE key LIKE 'visual.%'", [])?;
        c.execute("INSERT INTO fresh.setting(key, value) SELECT key, value FROM cur.setting WHERE key LIKE 'visual.%'", [])?;
        c.execute_batch("DETACH DATABASE cur;")?;
        c.execute(
            "UPDATE fresh.item SET status = 'error', status_detail = 'Restored without this bank''s connection. Remove it and connect the bank again.'
             WHERE 'plaid.token.' || id NOT IN (SELECT key FROM fresh.secret)",
            [],
        )?;
        c.execute_batch("DETACH DATABASE fresh;")?;
        Ok(())
    })();
    drop(c);
    if let Err(e) = built {
        let _ = std::fs::remove_file(&fresh);
        return Err(e);
    }
    crate::paths::tighten(&fresh)?;

    // The swap: empty the WAL into the main file, close, drop the WAL files, move the new file in.
    let Session { profile, conn, key, .. } = slot.take().expect("checked above");
    conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
    drop(conn);
    for suffix in ["-wal", "-shm"] {
        match std::fs::remove_file(sibling(&live, suffix)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
            _ => {}
        }
    }
    std::fs::rename(&fresh, &live)?;
    // Opening runs any migrations a backup from an older version needs.
    let conn = db::open(profile_dir, &key)?;
    *slot = Some(Session { profile, conn, key, import: None, quotes: None });
    Ok(info)
}

// ---------- automatic backups ----------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Schedule {
    /// 0 = off.
    pub every_days: u32,
    pub dir: Option<String>,
    pub keep: u32,
    /// Read-only for the UI: whether a backup password is stored, and the last automatic backup.
    #[serde(default)]
    pub has_password: bool,
    #[serde(default)]
    pub last: Option<String>,
}

const SCHEDULE: &str = "backup.schedule";
const PASSWORD: &str = "backup.password";
const LAST: &str = "backup.last";

pub fn schedule(conn: &Connection) -> Result<Schedule> {
    let mut s: Schedule = db::get_setting(conn, SCHEDULE)?.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or(Schedule {
        every_days: 0,
        dir: None,
        keep: 10,
        has_password: false,
        last: None,
    });
    s.has_password = db::get_secret(conn, PASSWORD)?.is_some();
    s.last = db::get_setting(conn, LAST)?;
    Ok(s)
}

/// Saves the schedule; a new password replaces the stored one (kept in the encrypted database's secrets).
pub fn set_schedule(conn: &Connection, s: &Schedule, password: Option<&SecretString>) -> Result<()> {
    if ![0, 1, 7, 30].contains(&s.every_days) || !(1..=100).contains(&s.keep) {
        return Err(Error::Invalid("Choose daily, weekly or monthly, keeping 1 to 100 backups.".into()));
    }
    if s.every_days > 0 && s.dir.as_deref().is_none_or(|d| !Path::new(d).is_dir()) {
        return Err(Error::Invalid("Choose a folder for automatic backups.".into()));
    }
    if let Some(p) = password {
        check_password(p)?;
        db::set_secret(conn, PASSWORD, p)?;
    } else if s.every_days > 0 && db::get_secret(conn, PASSWORD)?.is_none() {
        return Err(Error::Invalid("Set a password for automatic backups.".into()));
    }
    let stored = Schedule { has_password: false, last: None, ..s.clone() };
    db::set_setting(conn, SCHEDULE, &serde_json::to_string(&stored).map_err(|e| Error::Invalid(e.to_string()))?)
}

fn auto_name(profile: Profile, stamp: &str) -> String {
    format!("simple-budget-{}-{stamp}.{EXT}", profile.as_str())
}

/// Whether `name` is one of this profile's automatic backups (the only files retention ever deletes).
fn is_auto(profile: Profile, name: &str) -> bool {
    let Some(stamp) = name.strip_prefix(&format!("simple-budget-{}-", profile.as_str())).and_then(|r| r.strip_suffix(&format!(".{EXT}")))
    else {
        return false;
    };
    stamp.len() == 16
        && stamp.char_indices().all(|(i, c)| match i {
            8 => c == 'T',
            15 => c == 'Z',
            _ => c.is_ascii_digit(),
        })
}

/// Makes an automatic backup if one is due, then keeps only the newest `keep` of them.
pub fn run_due(conn: &Connection, profile: Profile, now: chrono::DateTime<chrono::Utc>) -> Result<Option<PathBuf>> {
    let s = schedule(conn)?;
    let (Some(dir), Some(pw)) = (s.dir.as_deref().filter(|_| s.every_days > 0), db::get_secret(conn, PASSWORD)?) else {
        return Ok(None);
    };
    if let Some(last) = s.last.as_deref().and_then(|l| chrono::DateTime::parse_from_rfc3339(l).ok())
        && now.signed_duration_since(last) < chrono::Duration::days(s.every_days as i64) - chrono::Duration::hours(1)
    {
        return Ok(None);
    }
    let dir = Path::new(dir);
    let dest = dir.join(auto_name(profile, &now.format("%Y%m%dT%H%M%SZ").to_string()));
    create(conn, profile, &dest, &pw, false)?;
    db::set_setting(conn, LAST, &now.to_rfc3339())?;
    let mut ours: Vec<String> =
        std::fs::read_dir(dir)?.filter_map(|e| e.ok()?.file_name().into_string().ok()).filter(|n| is_auto(profile, n)).collect();
    ours.sort();
    for old in ours.iter().rev().skip(s.keep as usize) {
        std::fs::remove_file(dir.join(old))?;
    }
    Ok(Some(dest))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::MemoryKeyring;
    use crate::paths::AppPaths;
    use crate::session;

    fn setup(profile: Profile) -> (tempfile::TempDir, AppPaths, MemoryKeyring, Option<Session>) {
        let root = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(root.path());
        paths.ensure().unwrap();
        let kr = MemoryKeyring::default();
        let (s, _) = session::create(&paths, Some(&kr), profile, None).unwrap();
        s.conn.execute("INSERT INTO item(id, institution_name, created_at) VALUES ('item-1', 'Bank', '2026-01-01T00:00:00Z')", []).unwrap();
        db::set_secret(&s.conn, "plaid.token.item-1", &SecretString::from("access-sandbox-1")).unwrap();
        db::set_secret(&s.conn, "plaid.secret", &SecretString::from("client-secret")).unwrap();
        db::set_setting(&s.conn, "note", "original").unwrap();
        (root, paths, kr, Some(s))
    }
    const PW: &str = "backup password";
    fn pw() -> SecretString {
        SecretString::from(PW)
    }
    fn secrets(path: &Path, pw: &str) -> i64 {
        let c = db::connect(None).unwrap();
        c.execute("ATTACH DATABASE ?1 AS bk KEY ?2", params![path.to_str().unwrap(), pw]).unwrap();
        c.query_row("SELECT count(*) FROM bk.secret", [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn round_trip_without_connections_keeps_current_tokens() {
        let (root, paths, _kr, mut slot) = setup(Profile::Sandbox);
        let dir = paths.profile_dir(Profile::Sandbox);
        let file = root.path().join(format!("b.{EXT}"));
        let s = slot.as_ref().unwrap();
        db::set_setting(&s.conn, "visual.out.dash/t1", "/here/a.svisual").unwrap();
        create(&s.conn, Profile::Sandbox, &file, &pw(), false).unwrap();
        assert_eq!(secrets(&file, PW), 0, "no tokens or Plaid secret in the backup by default");
        let c = db::connect(None).unwrap();
        c.execute("ATTACH DATABASE ?1 AS bk KEY ?2", params![file.to_str().unwrap(), PW]).unwrap();
        let links: i64 = c.query_row("SELECT count(*) FROM bk.setting WHERE key LIKE 'visual.%'", [], |r| r.get(0)).unwrap();
        assert_eq!(links, 0, "no paths picked on this computer");
        drop(c);
        db::set_setting(&s.conn, "visual.in.v1", "/here/b.svisual").unwrap();
        let raw = std::fs::read(&file).unwrap();
        assert!(!raw.windows(8).any(|w| w == b"original"), "encrypted on disk");

        db::set_setting(&s.conn, "note", "changed later").unwrap();
        let usage = paths.data.join("plaid-usage.json");
        std::fs::write(&usage, br#"{"production_items":3}"#).unwrap();

        let info = restore(&dir, &mut slot, &file, &pw()).unwrap();
        assert_eq!((info.profile.as_str(), info.connections, info.schema), ("sandbox", false, db::SCHEMA_VERSION));
        let s = slot.as_ref().unwrap();
        assert_eq!(db::get_setting(&s.conn, "note").unwrap().as_deref(), Some("original"));
        assert!(db::get_setting(&s.conn, "backup_meta.profile").unwrap().is_none());
        assert_eq!(db::get_setting(&s.conn, "visual.in.v1").unwrap().as_deref(), Some("/here/b.svisual"), "this computer's links are kept");
        assert_eq!(db::get_setting(&s.conn, "visual.out.dash/t1").unwrap().as_deref(), Some("/here/a.svisual"));
        // The bank in the backup keeps this profile's token, so it doesn't need connecting again.
        assert_eq!(
            db::get_secret(&s.conn, "plaid.token.item-1").unwrap().map(|t| t.expose_secret().to_string()).as_deref(),
            Some("access-sandbox-1")
        );
        let status: String = s.conn.query_row("SELECT status FROM item WHERE id = 'item-1'", [], |r| r.get(0)).unwrap();
        assert_eq!(status, "ok");
        assert_eq!(std::fs::read(&usage).unwrap(), br#"{"production_items":3}"#, "the Item counter can't go back");
        assert!(
            std::fs::read_dir(dir.join("backups")).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().starts_with("pre-restore"))
        );
        assert!(!dir.join("budget.db.restoring").exists());
    }

    #[test]
    fn with_connections_and_into_an_empty_profile() {
        let (root, _paths, _kr, slot) = setup(Profile::Sandbox);
        let file = root.path().join(format!("b.{EXT}"));
        create(&slot.as_ref().unwrap().conn, Profile::Sandbox, &file, &pw(), true).unwrap();
        assert_eq!(secrets(&file, PW), 2);
        // A fresh install of the same profile: tokens come from the backup.
        let (_r2, paths2, _kr2, mut slot2) = setup(Profile::Sandbox);
        let s2 = slot2.as_ref().unwrap();
        s2.conn.execute("DELETE FROM secret", []).unwrap();
        s2.conn.execute("DELETE FROM item", []).unwrap();
        restore(&paths2.profile_dir(Profile::Sandbox), &mut slot2, &file, &pw()).unwrap();
        assert!(db::get_secret(&slot2.as_ref().unwrap().conn, "plaid.token.item-1").unwrap().is_some());

        // Without connections into a profile that doesn't have the bank: marked for reconnecting.
        let plain = root.path().join(format!("p.{EXT}"));
        create(&slot.as_ref().unwrap().conn, Profile::Sandbox, &plain, &pw(), false).unwrap();
        let (_r3, paths3, _kr3, mut slot3) = setup(Profile::Sandbox);
        slot3.as_ref().unwrap().conn.execute("DELETE FROM secret WHERE key LIKE 'plaid.token.%'", []).unwrap();
        restore(&paths3.profile_dir(Profile::Sandbox), &mut slot3, &plain, &pw()).unwrap();
        let status: String = slot3.as_ref().unwrap().conn.query_row("SELECT status FROM item", [], |r| r.get(0)).unwrap();
        assert_eq!(status, "error");
    }

    #[test]
    fn refuses_wrong_password_damage_and_other_profiles_leaving_data_alone() {
        let (root, paths, _kr, mut slot) = setup(Profile::Sandbox);
        let dir = paths.profile_dir(Profile::Sandbox);
        let file = root.path().join(format!("b.{EXT}"));
        create(&slot.as_ref().unwrap().conn, Profile::Sandbox, &file, &pw(), false).unwrap();
        assert!(create(&slot.as_ref().unwrap().conn, Profile::Sandbox, &file, &SecretString::from("short"), false).is_err());

        assert!(matches!(restore(&dir, &mut slot, &file, &SecretString::from("wrong password")), Err(Error::Invalid(_))));

        let mut bytes = std::fs::read(&file).unwrap();
        let mid = bytes.len() / 2;
        bytes[mid] ^= 0xff;
        let damaged = root.path().join(format!("d.{EXT}"));
        std::fs::write(&damaged, &bytes).unwrap();
        let err = restore(&dir, &mut slot, &damaged, &pw()).unwrap_err();
        assert!(err.to_string().contains("damaged"), "{err}");

        let (_r2, paths2, _kr2, mut prod) = setup(Profile::Production);
        let err = restore(&paths2.profile_dir(Profile::Production), &mut prod, &file, &pw()).unwrap_err();
        assert!(err.to_string().contains("sandbox"), "{err}");

        db::set_setting(&slot.as_ref().unwrap().conn, "note", "still here").unwrap();
        assert_eq!(db::get_setting(&slot.as_ref().unwrap().conn, "note").unwrap().as_deref(), Some("still here"));
        assert_eq!(db::get_setting(&prod.as_ref().unwrap().conn, "note").unwrap().as_deref(), Some("original"));
    }

    #[test]
    fn automatic_backups_run_when_due_and_keep_only_their_own_newest() {
        let (root, _paths, _kr, slot) = setup(Profile::Sandbox);
        let conn = &slot.as_ref().unwrap().conn;
        let dir = root.path().join("auto");
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("my-notes.sbbackup"), b"keep me").unwrap();
        std::fs::write(dir.join(auto_name(Profile::Production, "20200101T000000Z")), b"other profile").unwrap();
        let sched = Schedule { every_days: 1, dir: Some(dir.to_str().unwrap().into()), keep: 2, has_password: false, last: None };
        assert!(set_schedule(conn, &sched, None).is_err(), "needs a password");
        set_schedule(conn, &sched, Some(&pw())).unwrap();
        let t0 = chrono::DateTime::parse_from_rfc3339("2026-12-01T09:00:00Z").unwrap().to_utc();
        for day in 0..4 {
            assert!(run_due(conn, Profile::Sandbox, t0 + chrono::Duration::days(day)).unwrap().is_some());
            assert!(
                run_due(conn, Profile::Sandbox, t0 + chrono::Duration::days(day) + chrono::Duration::hours(2)).unwrap().is_none(),
                "not due again yet"
            );
        }
        let mut names: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        assert_eq!(
            names,
            [
                "my-notes.sbbackup",
                "simple-budget-production-20200101T000000Z.sbbackup",
                "simple-budget-sandbox-20261203T090000Z.sbbackup",
                "simple-budget-sandbox-20261204T090000Z.sbbackup"
            ]
        );
        assert!(inspect(&dir.join(&names[3]), &pw()).is_ok());
        assert!(schedule(conn).unwrap().has_password);
    }
}
