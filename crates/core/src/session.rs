//! Opening a profile: key → encrypted database. Locking is dropping the `Session` (the connection
//! closes and the key is zeroized).

use rusqlite::Connection;
use secrecy::SecretString;

use crate::keys::{DbKey, KeyStore, Keyring, LockInfo};
use crate::paths::{AppPaths, private_dir};
use crate::{Error, Profile, Result, db};

pub struct Session {
    pub profile: Profile,
    pub conn: Connection,
    pub key: DbKey,
    /// A file being imported: parsed, waiting for the user's column mapping. Gone on lock.
    pub import: Option<crate::import::Pending>,
    /// The last live stock prices. Gone on lock.
    pub quotes: Option<crate::quotes::Cached>,
}

pub enum Unlock {
    Keyring,
    Password(SecretString),
    Pin(SecretString),
    Recovery(String),
    /// Only after the OS confirmed the user's presence.
    Biometric,
}

pub fn info(paths: &AppPaths, keyring: Option<&dyn Keyring>, profile: Profile) -> Result<LockInfo> {
    Ok(KeyStore::new(&paths.profile_dir(profile), profile, keyring).info()?)
}

/// Creates a profile. Returns the open session and the recovery code (shown once).
pub fn create(
    paths: &AppPaths,
    keyring: Option<&dyn Keyring>,
    profile: Profile,
    password: Option<&SecretString>,
) -> Result<(Session, SecretString)> {
    let dir = paths.profile_dir(profile);
    let store = KeyStore::new(&dir, profile, keyring);
    if store.info()?.exists || db::db_path(&dir).exists() {
        return Err(Error::Invalid("This profile already exists.".into()));
    }
    if keyring.is_none() && password.is_none() {
        // Never fall back to storing the key in plaintext.
        return Err(Error::Invalid("No system keyring is available, so an app password is required.".into()));
    }
    private_dir(&dir)?;
    let (key, code) = store.create(password)?;
    let mut conn = db::open(&dir, &key)?;
    if profile == Profile::Demo {
        // A larger demo for performance checks (120 ≈ 100k transactions). It only sizes made-up data.
        let scale = std::env::var("SIMPLE_BUDGET_DEMO_SCALE").ok().and_then(|v| v.parse::<u32>().ok()).unwrap_or(1).clamp(1, 200);
        crate::demo::install(&mut conn, crate::today(), scale)?;
    }
    Ok((Session { profile, conn, key, import: None, quotes: None }, code))
}

pub fn unlock(paths: &AppPaths, keyring: Option<&dyn Keyring>, profile: Profile, how: Unlock) -> Result<Session> {
    let dir = paths.profile_dir(profile);
    let store = KeyStore::new(&dir, profile, keyring);
    let key = match how {
        Unlock::Keyring => store.unlock_keyring()?,
        Unlock::Password(p) => store.unlock_password(&p)?,
        Unlock::Pin(p) => store.unlock_pin(&p)?,
        Unlock::Recovery(c) => store.unlock_recovery(&c)?,
        Unlock::Biometric => store.unlock_biometric()?,
    };
    let conn = db::open(&dir, &key)?;
    Ok(Session { profile, conn, key, import: None, quotes: None })
}

/// Deletes a profile's database, backups and keys. The caller must have closed its session.
pub fn delete(paths: &AppPaths, keyring: Option<&dyn Keyring>, profile: Profile) -> Result<()> {
    let dir = paths.profile_dir(profile);
    KeyStore::new(&dir, profile, keyring).destroy()?;
    match std::fs::remove_dir_all(&dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::{KeyError, MemoryKeyring};

    #[test]
    fn create_lock_unlock_delete() {
        let root = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(root.path());
        paths.ensure().unwrap();
        let kr = MemoryKeyring::default();
        let pw = SecretString::from("correct horse");

        assert!(matches!(create(&paths, None, Profile::Sandbox, None), Err(Error::Invalid(_))), "no keyring, no password: refused");
        let (s, code) = create(&paths, Some(&kr), Profile::Sandbox, Some(&pw)).unwrap();
        s.conn.execute("INSERT INTO setting(key, value) VALUES ('x', 'kept')", []).unwrap();
        drop(s);
        assert!(create(&paths, Some(&kr), Profile::Sandbox, None).is_err(), "can't create twice");

        assert!(matches!(unlock(&paths, Some(&kr), Profile::Sandbox, Unlock::Keyring), Err(Error::Key(KeyError::WrongPassword))));
        assert!(matches!(
            unlock(&paths, Some(&kr), Profile::Sandbox, Unlock::Password(SecretString::from("nope"))),
            Err(Error::Key(KeyError::WrongPassword))
        ));
        let s = unlock(&paths, Some(&kr), Profile::Sandbox, Unlock::Recovery(secrecy::ExposeSecret::expose_secret(&code).to_lowercase()))
            .unwrap();
        assert_eq!(db::get_setting(&s.conn, "x").unwrap().as_deref(), Some("kept"));
        drop(s);

        delete(&paths, Some(&kr), Profile::Sandbox).unwrap();
        assert!(!info(&paths, Some(&kr), Profile::Sandbox).unwrap().exists);
        assert!(!paths.profile_dir(Profile::Sandbox).exists());
    }
}
