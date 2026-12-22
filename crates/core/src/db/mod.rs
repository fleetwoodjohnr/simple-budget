//! The encrypted profile database (SQLCipher 4, raw 256-bit key, WAL, secure_delete).

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags, OptionalExtension, params};

use crate::keys::DbKey;
use crate::{Error, Result};

pub mod categories;

/// Forward-only migrations; `PRAGMA user_version` is the number applied.
const MIGRATIONS: &[&str] = &[
    include_str!("../../migrations/0001_init.sql"),
    include_str!("../../migrations/0002_pending.sql"),
    include_str!("../../migrations/0003_suite.sql"),
    include_str!("../../migrations/0004_viz_dashboards.sql"),
    include_str!("../../migrations/0005_price_history.sql"),
];

pub const SCHEMA_VERSION: u32 = MIGRATIONS.len() as u32;

pub fn db_path(profile_dir: &Path) -> PathBuf {
    profile_dir.join("budget.db")
}

/// Opens a database file (or an in-memory one with `None`). Every connection is opened here.
pub fn connect(path: Option<&Path>) -> Result<Connection> {
    // The first open runs SQLite's start-up, and SQLCipher registers `sqlcipher_export` at its very
    // end, after SQLite already lets other threads open connections; one opened in that gap can't
    // make backups. So later opens wait until a first one has finished.
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| drop(Connection::open_in_memory()));
    Ok(match path {
        Some(p) => Connection::open_with_flags(p, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE)?,
        None => Connection::open_in_memory()?,
    })
}

/// Opens (or creates) the database with `key`. A wrong key fails with [`crate::keys::KeyError::WrongPassword`]
/// before anything is written. Before migrating an existing database, a copy of it is kept in
/// `<profile dir>/backups/pre-migration-v<N>-<time>.db` (still encrypted with the same key).
pub fn open(profile_dir: &Path, key: &DbKey) -> Result<Connection> {
    crate::paths::private_dir(profile_dir)?;
    let path = db_path(profile_dir);
    let conn = connect(Some(&path))?;
    conn.execute_batch(&format!("PRAGMA cipher_log_level = NONE; PRAGMA key = \"{}\";", key.pragma().as_str()))?;
    // The first read decrypts page 1: a wrong key shows up here as "file is not a database".
    if let Err(e) = conn.query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get::<_, i64>(0)) {
        return Err(match e {
            rusqlite::Error::SqliteFailure(f, _) if f.code == rusqlite::ErrorCode::NotADatabase => {
                Error::Key(crate::keys::KeyError::WrongPassword)
            }
            e => e.into(),
        });
    }
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = FULL;
         PRAGMA foreign_keys = ON;
         PRAGMA secure_delete = ON;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -32000; -- 32 MB of decrypted pages: fewer re-decrypts on full scans
         PRAGMA busy_timeout = 5000;",
    )?;
    for suffix in ["", "-wal", "-shm"] {
        crate::paths::tighten(&PathBuf::from(format!("{}{suffix}", path.display())))?;
    }
    migrate(&conn, profile_dir)?;
    Ok(conn)
}

fn migrate(conn: &Connection, profile_dir: &Path) -> Result<()> {
    migrate_with(conn, profile_dir, MIGRATIONS)
}

fn migrate_with(conn: &Connection, profile_dir: &Path, migrations: &[&str]) -> Result<()> {
    let target = migrations.len() as u32;
    let version: u32 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if version > target {
        return Err(Error::Invalid(format!(
            "This data was saved by a newer version of Simple Budget (schema {version}). Update the app to open it."
        )));
    }
    if version == target {
        return Ok(());
    }
    if version > 0 {
        backup_copy(conn, profile_dir, &format!("pre-migration-v{version}"))?;
    }
    for (i, sql) in migrations.iter().enumerate().skip(version as usize) {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", i as u32 + 1)?;
        tx.commit()?;
    }
    if version == 0 {
        categories::seed(conn)?;
    }
    Ok(())
}

/// Checkpoints the WAL into the main file and copies it (still encrypted) into `backups/`.
/// Used before migrations and before installing an update.
pub fn backup_copy(conn: &Connection, profile_dir: &Path, label: &str) -> Result<PathBuf> {
    conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
    let dir = profile_dir.join("backups");
    crate::paths::private_dir(&dir)?;
    let stamp = chrono::Utc::now().format("%Y%m%dT%H%M%SZ");
    let dest = dir.join(format!("{label}-{stamp}.db"));
    let bytes = std::fs::read(db_path(profile_dir))?;
    crate::paths::write_private(&dest, &bytes)?;
    Ok(dest)
}

pub fn get_setting(conn: &Connection, key: &str) -> Result<Option<String>> {
    Ok(conn.query_row("SELECT value FROM setting WHERE key = ?1", [key], |r| r.get(0)).optional()?)
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO setting(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

pub fn get_secret(conn: &Connection, key: &str) -> Result<Option<secrecy::SecretString>> {
    Ok(conn.query_row("SELECT value FROM secret WHERE key = ?1", [key], |r| r.get::<_, String>(0)).optional()?.map(Into::into))
}

pub fn set_secret(conn: &Connection, key: &str, value: &secrecy::SecretString) -> Result<()> {
    use secrecy::ExposeSecret;
    conn.execute(
        "INSERT INTO secret(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value.expose_secret()],
    )?;
    Ok(())
}

pub fn delete_secret(conn: &Connection, key: &str) -> Result<()> {
    conn.execute("DELETE FROM secret WHERE key = ?1", [key])?;
    Ok(())
}

#[cfg(test)]
pub(crate) fn test_db() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().expect("tempdir");
    let conn = open(dir.path(), &DbKey::random()).expect("open");
    (dir, conn)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypted_at_rest_and_wrong_key_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let key = DbKey::random();
        {
            let conn = open(dir.path(), &key).unwrap();
            set_setting(&conn, "marker", "plain-text-marker-1234").unwrap();
            conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())).unwrap();
        }
        let raw = std::fs::read(db_path(dir.path())).unwrap();
        assert!(!raw.starts_with(b"SQLite format 3"), "the header is encrypted");
        assert!(!raw.windows(22).any(|w| w == b"plain-text-marker-1234"), "contents are encrypted");
        assert!(matches!(open(dir.path(), &DbKey::random()), Err(Error::Key(_))));
        let conn = open(dir.path(), &key).unwrap();
        assert_eq!(get_setting(&conn, "marker").unwrap().as_deref(), Some("plain-text-marker-1234"));
    }

    #[test]
    fn migrations_seed_back_up_first_and_roll_back() {
        let (dir, conn) = test_db();
        let n: i64 = conn.query_row("SELECT count(*) FROM category WHERE system = 'groceries'", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        let version = |c: &Connection| c.pragma_query_value(None, "user_version", |r| r.get::<_, u32>(0)).unwrap();
        // A failing migration leaves the schema version and data as they were, with a backup taken.
        let bad: Vec<&str> = MIGRATIONS.iter().copied().chain(["CREATE TABLE extra(x); THIS IS NOT SQL;"]).collect();
        assert!(migrate_with(&conn, dir.path(), &bad).is_err());
        assert_eq!(version(&conn), SCHEMA_VERSION);
        assert!(conn.prepare("SELECT * FROM extra").is_err(), "the partial migration rolled back");
        let backups: Vec<_> = std::fs::read_dir(dir.path().join("backups")).unwrap().collect();
        assert_eq!(backups.len(), 1);
        let good: Vec<&str> = MIGRATIONS.iter().copied().chain(["CREATE TABLE extra(x);"]).collect();
        migrate_with(&conn, dir.path(), &good).unwrap();
        assert_eq!(version(&conn), SCHEMA_VERSION + 1);
    }

    #[test]
    fn pending_migration_keeps_data_and_records_why_rows_left() {
        let dir = tempfile::tempdir().unwrap();
        let conn = connect(Some(&db_path(dir.path()))).unwrap();
        conn.execute_batch(&format!("PRAGMA key = \"{}\";", DbKey::random().pragma().as_str())).unwrap();
        migrate_with(&conn, dir.path(), &MIGRATIONS[..1]).unwrap();
        conn.execute_batch(
            "INSERT INTO account(id, source, name, type, created_at) VALUES ('a', 'plaid', 'A', 'depository', 'x');
             INSERT INTO txn(account_id, date, amount, description, kind, pending, deleted, created_at, updated_at) VALUES
               ('a', '2026-01-01', -100, 'HOLD', 'expense', 1, 1, 'x', 'x'),
               ('a', '2026-01-02', -200, 'GONE', 'expense', 0, 1, 'x', 'x'),
               ('a', '2026-01-03', -300, 'LIVE', 'expense', 1, 0, 'x', 'x');",
        )
        .unwrap();
        migrate_with(&conn, dir.path(), MIGRATIONS).unwrap();
        let rows: Vec<(String, Option<String>)> = conn
            .prepare("SELECT description, end_reason FROM txn ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        let reasons: Vec<(&str, Option<&str>)> = rows.iter().map(|(d, r)| (d.as_str(), r.as_deref())).collect();
        assert_eq!(reasons, [("HOLD", Some("canceled")), ("GONE", Some("removed")), ("LIVE", None)]);
        let (n, hold): (i64, bool) = conn.query_row("SELECT count(*), max(hold) FROM fact", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((n, hold), (1, false));
    }

    #[test]
    fn newer_schema_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let key = DbKey::random();
        let conn = open(dir.path(), &key).unwrap();
        conn.pragma_update(None, "user_version", SCHEMA_VERSION + 1).unwrap();
        drop(conn);
        assert!(matches!(open(dir.path(), &key), Err(Error::Invalid(m)) if m.contains("newer version")));
    }
}
