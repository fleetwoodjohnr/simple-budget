//! Database key hierarchy.
//!
//! Every profile database is encrypted by SQLCipher with a random 256-bit key. How that key is kept:
//!
//! | mode              | where the key is                                         | unlocks with           |
//! |-------------------|----------------------------------------------------------|------------------------|
//! | keyring (default) | OS keyring entry `dbkey:<profile>`                       | nothing (opens at start) |
//! | password          | `keys.json` → sealed with Argon2id(password); **not** in the keyring | the app password |
//!
//! These copies can be added on top of either mode:
//! * a recovery code (128 random bits, shown once) seals a second copy; it is always created, so
//!   losing the keyring or forgetting the password does not lose the data;
//! * a PIN seals a copy with Argon2id(PIN ‖ pepper), where the 256-bit pepper lives in the OS keyring.
//!   A stolen disk alone can't be brute-forced; someone holding disk *and* keyring could try every PIN,
//!   so the copy is deleted after [`PIN_ATTEMPTS`] wrong entries;
//! * biometrics keep a copy in the keyring (`dbkey-bio:<profile>`) that the app releases only after the
//!   OS confirms Touch ID / Windows Hello. That is a presence check over the keyring, weaker than a password.
//!
//! Sealing is Simple Connect's vault format: Argon2id (64 MiB, t=3, p=4) + XChaCha20-Poly1305 with the
//! header authenticated as associated data.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::Profile;

pub const PIN_ATTEMPTS: u32 = 5;
const MAGIC: &[u8; 8] = b"SBKEY001";
const HEADER_LEN: usize = 8 + 12 + 16 + 24;
const DEFAULT_PARAMS: (u32, u32, u32) = (64 * 1024, 3, 4);
const SERVICE: &str = "dev.simplebudget.desktop";

#[derive(Debug, thiserror::Error)]
pub enum KeyError {
    #[error("The password is incorrect.")]
    WrongPassword,
    #[error("The PIN is incorrect. {0} attempts left.")]
    WrongPin(u32),
    #[error("Too many wrong PINs. PIN unlock was turned off; use your password or recovery code.")]
    PinDisabled,
    #[error("The recovery code is incorrect.")]
    WrongRecovery,
    #[error("The system keyring is unavailable: {0}")]
    Keyring(String),
    #[error("The encryption key is missing from the system keyring. Unlock with your recovery code.")]
    KeyMissing,
    #[error("The key file is damaged: {0}")]
    Corrupt(String),
    #[error("{0}")]
    Io(#[from] std::io::Error),
}

/// A SQLCipher raw key. Zeroized on drop; never logged or sent to the frontend.
pub struct DbKey(Zeroizing<[u8; 32]>);

impl DbKey {
    pub fn random() -> Self {
        DbKey(Zeroizing::new(random::<32>()))
    }
    /// The `PRAGMA key` literal: `x'<hex>'`.
    pub fn pragma(&self) -> Zeroizing<String> {
        let mut s = Zeroizing::new(String::with_capacity(67));
        s.push_str("x'");
        for b in self.0.iter() {
            s.push_str(&format!("{b:02x}"));
        }
        s.push('\'');
        s
    }
    fn b64(&self) -> SecretString {
        SecretString::from(B64.encode(self.0.as_ref()))
    }
    fn from_bytes(b: &[u8]) -> Result<Self, KeyError> {
        let arr: [u8; 32] = b.try_into().map_err(|_| KeyError::Corrupt("wrong key length".into()))?;
        Ok(DbKey(Zeroizing::new(arr)))
    }
    fn from_b64(s: &SecretString) -> Result<Self, KeyError> {
        let bytes = Zeroizing::new(B64.decode(s.expose_secret()).map_err(|e| KeyError::Corrupt(e.to_string()))?);
        Self::from_bytes(&bytes)
    }
}

fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).expect("OS random number generator unavailable");
    b
}

// ---------- sealing (Simple Connect vault format) ----------

fn derive(secret: &[u8], salt: &[u8; 16], (m, t, p): (u32, u32, u32)) -> Result<Zeroizing<[u8; 32]>, KeyError> {
    // Bound attacker-supplied parameters: a crafted file must not exhaust memory.
    if !(8 * 1024..=1024 * 1024).contains(&m) || !(1..=20).contains(&t) || !(1..=16).contains(&p) {
        return Err(KeyError::Corrupt("unsupported key-derivation parameters".into()));
    }
    let params = Params::new(m, t, p, Some(32)).map_err(|e| KeyError::Corrupt(e.to_string()))?;
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(secret, salt, key.as_mut())
        .map_err(|e| KeyError::Corrupt(e.to_string()))?;
    Ok(key)
}

/// Encrypts `plain` under a key derived from `secret` (fresh salt and nonce).
pub fn seal(secret: &[u8], plain: &[u8]) -> Result<Vec<u8>, KeyError> {
    let salt = random::<16>();
    let nonce = random::<24>();
    let key = derive(secret, &salt, DEFAULT_PARAMS)?;
    let mut out = Vec::with_capacity(HEADER_LEN + plain.len() + 16);
    out.extend_from_slice(MAGIC);
    for v in [DEFAULT_PARAMS.0, DEFAULT_PARAMS.1, DEFAULT_PARAMS.2] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out.extend_from_slice(&salt);
    out.extend_from_slice(&nonce);
    let ct = XChaCha20Poly1305::new(key.as_ref().into())
        .encrypt(XNonce::from_slice(&nonce), Payload { msg: plain, aad: &out })
        .map_err(|_| KeyError::Corrupt("encryption failed".into()))?;
    out.extend_from_slice(&ct);
    Ok(out)
}

/// Decrypts data produced by [`seal`]. `None` means the secret was wrong (or the data was altered).
pub fn open(secret: &[u8], data: &[u8]) -> Result<Option<Zeroizing<Vec<u8>>>, KeyError> {
    if data.len() < HEADER_LEN + 16 || &data[..8] != MAGIC {
        return Err(KeyError::Corrupt("unrecognised format".into()));
    }
    let u32_at = |i: usize| u32::from_le_bytes([data[i], data[i + 1], data[i + 2], data[i + 3]]);
    let params = (u32_at(8), u32_at(12), u32_at(16));
    let salt: [u8; 16] = data[20..36].try_into().map_err(|_| KeyError::Corrupt("corrupt header".into()))?;
    let key = derive(secret, &salt, params)?;
    Ok(XChaCha20Poly1305::new(key.as_ref().into())
        .decrypt(XNonce::from_slice(&data[36..HEADER_LEN]), Payload { msg: &data[HEADER_LEN..], aad: &data[..HEADER_LEN] })
        .ok()
        .map(Zeroizing::new))
}

// ---------- keyring ----------

/// The OS keyring, or an in-memory stand-in for tests.
pub trait Keyring: Send + Sync {
    fn get(&self, id: &str) -> Result<Option<SecretString>, KeyError>;
    fn set(&self, id: &str, secret: &SecretString) -> Result<(), KeyError>;
    fn delete(&self, id: &str) -> Result<(), KeyError>;
}

/// Secret Service on Linux, Credential Manager on Windows, Keychain on macOS.
pub struct OsKeyring;

impl OsKeyring {
    /// Connects to the platform keyring; fails if none is running (e.g. a Linux session without
    /// Secret Service). The caller must then require an app password, never fall back to plaintext.
    pub fn connect() -> Result<Self, KeyError> {
        #[cfg(target_os = "linux")]
        let store = zbus_secret_service_keyring_store::Store::new().map_err(|e| KeyError::Keyring(e.to_string()))?;
        #[cfg(target_os = "windows")]
        let store = windows_native_keyring_store::Store::new().map_err(|e| KeyError::Keyring(e.to_string()))?;
        #[cfg(target_os = "macos")]
        let store = apple_native_keyring_store::keychain::Store::new().map_err(|e| KeyError::Keyring(e.to_string()))?;
        #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
        return Err(KeyError::Keyring("no keyring backend for this platform".into()));
        #[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
        {
            keyring_core::set_default_store(store);
            // A cheap read proves the service is really there (Secret Service may be installed but not running).
            match keyring_core::Entry::new(SERVICE, "probe").and_then(|e| e.get_password()) {
                Ok(_) | Err(keyring_core::Error::NoEntry) => Ok(OsKeyring),
                Err(e) => Err(KeyError::Keyring(e.to_string())),
            }
        }
    }

    fn entry(id: &str) -> Result<keyring_core::Entry, KeyError> {
        // Keep Windows credentials on this computer instead of letting them roam.
        #[cfg(target_os = "windows")]
        let entry = keyring_core::Entry::new_with_modifiers(SERVICE, id, &std::collections::HashMap::from([("persistence", "Local")]));
        #[cfg(not(target_os = "windows"))]
        let entry = keyring_core::Entry::new(SERVICE, id);
        entry.map_err(|e| KeyError::Keyring(e.to_string()))
    }
}

impl Keyring for OsKeyring {
    fn get(&self, id: &str) -> Result<Option<SecretString>, KeyError> {
        match Self::entry(id)?.get_password() {
            Ok(p) => Ok(Some(SecretString::from(p))),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(e) => Err(KeyError::Keyring(e.to_string())),
        }
    }
    fn set(&self, id: &str, secret: &SecretString) -> Result<(), KeyError> {
        Self::entry(id)?.set_password(secret.expose_secret()).map_err(|e| KeyError::Keyring(e.to_string()))
    }
    fn delete(&self, id: &str) -> Result<(), KeyError> {
        match Self::entry(id)?.delete_credential() {
            Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
            Err(e) => Err(KeyError::Keyring(e.to_string())),
        }
    }
}

/// In-memory keyring for tests.
#[derive(Default)]
pub struct MemoryKeyring(Mutex<std::collections::HashMap<String, SecretString>>);

impl Keyring for MemoryKeyring {
    fn get(&self, id: &str) -> Result<Option<SecretString>, KeyError> {
        Ok(self.0.lock().map_err(|_| KeyError::Keyring("poisoned".into()))?.get(id).cloned())
    }
    fn set(&self, id: &str, secret: &SecretString) -> Result<(), KeyError> {
        self.0.lock().map_err(|_| KeyError::Keyring("poisoned".into()))?.insert(id.into(), secret.clone());
        Ok(())
    }
    fn delete(&self, id: &str) -> Result<(), KeyError> {
        self.0.lock().map_err(|_| KeyError::Keyring("poisoned".into()))?.remove(id);
        Ok(())
    }
}

// ---------- recovery codes ----------

/// Crockford base-32: no I, L, O or U, so a typed code is unambiguous.
const B32: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// 128 random bits as 26 base-32 characters in groups of 4 or 2: `ABCD-EFGH-…`.
fn new_recovery_code() -> SecretString {
    let bytes = random::<16>();
    let mut bits: u32 = 0;
    let mut n = 0;
    let mut out = Zeroizing::new(String::new());
    for b in bytes {
        bits = (bits << 8) | b as u32;
        n += 8;
        while n >= 5 {
            n -= 5;
            out.push(B32[((bits >> n) & 31) as usize] as char);
        }
    }
    if n > 0 {
        out.push(B32[((bits << (5 - n)) & 31) as usize] as char);
    }
    let grouped: String = out.as_bytes().chunks(4).map(|c| String::from_utf8_lossy(c).into_owned()).collect::<Vec<_>>().join("-");
    SecretString::from(grouped)
}

fn normalize_code(code: &str) -> Zeroizing<String> {
    Zeroizing::new(
        code.chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .map(|c| match c.to_ascii_uppercase() {
                'O' => '0',
                'I' | 'L' => '1',
                c => c,
            })
            .collect(),
    )
}

// ---------- key file ----------

#[derive(Serialize, Deserialize, Default, Clone)]
struct PinBlob {
    sealed: String,
    failures: u32,
}

#[derive(Serialize, Deserialize, Default, Clone)]
struct KeyFile {
    version: u32,
    /// The DB key sealed under the app password. `None`: the key lives in the OS keyring.
    password: Option<String>,
    recovery: Option<String>,
    pin: Option<PinBlob>,
    biometric: bool,
}

/// What the lock screen should offer.
#[derive(Debug, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LockInfo {
    pub exists: bool,
    pub has_password: bool,
    pub has_pin: bool,
    pub has_biometric: bool,
    pub has_recovery: bool,
}

/// The keys of one profile: `<profile dir>/keys.json` plus keyring entries.
pub struct KeyStore<'a> {
    path: PathBuf,
    profile: Profile,
    keyring: Option<&'a dyn Keyring>,
}

fn sealed_b64(secret: &[u8], key: &DbKey) -> Result<String, KeyError> {
    Ok(B64.encode(seal(secret, key.0.as_ref())?))
}

fn unseal_b64(secret: &[u8], blob: &str) -> Result<Option<DbKey>, KeyError> {
    let data = B64.decode(blob).map_err(|e| KeyError::Corrupt(e.to_string()))?;
    open(secret, &data)?.map(|p| DbKey::from_bytes(&p)).transpose()
}

impl<'a> KeyStore<'a> {
    pub fn new(profile_dir: &Path, profile: Profile, keyring: Option<&'a dyn Keyring>) -> Self {
        Self { path: profile_dir.join("keys.json"), profile, keyring }
    }

    fn id(&self, what: &str) -> String {
        format!("{what}:{}", self.profile.as_str())
    }

    fn keyring(&self) -> Result<&'a dyn Keyring, KeyError> {
        self.keyring.ok_or_else(|| KeyError::Keyring("no system keyring is running".into()))
    }

    fn load(&self) -> Result<Option<KeyFile>, KeyError> {
        match std::fs::read(&self.path) {
            Ok(b) => serde_json::from_slice(&b).map(Some).map_err(|e| KeyError::Corrupt(e.to_string())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    fn save(&self, f: &KeyFile) -> Result<(), KeyError> {
        let bytes = serde_json::to_vec_pretty(f).map_err(|e| KeyError::Corrupt(e.to_string()))?;
        Ok(crate::paths::write_private(&self.path, &bytes)?)
    }

    fn file(&self) -> Result<KeyFile, KeyError> {
        self.load()?.ok_or_else(|| KeyError::Corrupt("this profile has not been set up".into()))
    }

    pub fn info(&self) -> Result<LockInfo, KeyError> {
        Ok(match self.load()? {
            None => LockInfo { exists: false, has_password: false, has_pin: false, has_biometric: false, has_recovery: false },
            Some(f) => LockInfo {
                exists: true,
                has_password: f.password.is_some(),
                has_pin: f.pin.is_some(),
                has_biometric: f.biometric,
                has_recovery: f.recovery.is_some(),
            },
        })
    }

    /// Creates a new key. Without a password the key goes to the keyring, which must be available.
    /// Returns the key and the recovery code to show the user once.
    pub fn create(&self, password: Option<&SecretString>) -> Result<(DbKey, SecretString), KeyError> {
        let key = DbKey::random();
        let mut f = KeyFile { version: 1, ..Default::default() };
        match password {
            Some(pw) => f.password = Some(sealed_b64(pw.expose_secret().as_bytes(), &key)?),
            None => self.keyring()?.set(&self.id("dbkey"), &key.b64())?,
        }
        let code = new_recovery_code();
        f.recovery = Some(sealed_b64(normalize_code(code.expose_secret()).as_bytes(), &key)?);
        self.save(&f)?;
        Ok((key, code))
    }

    /// Opens without user input when the key is in the keyring.
    pub fn unlock_keyring(&self) -> Result<DbKey, KeyError> {
        let f = self.file()?;
        if f.password.is_some() {
            return Err(KeyError::WrongPassword);
        }
        let k = self.keyring()?.get(&self.id("dbkey"))?.ok_or(KeyError::KeyMissing)?;
        DbKey::from_b64(&k)
    }

    pub fn unlock_password(&self, pw: &SecretString) -> Result<DbKey, KeyError> {
        let blob = self.file()?.password.ok_or(KeyError::WrongPassword)?;
        unseal_b64(pw.expose_secret().as_bytes(), &blob)?.ok_or(KeyError::WrongPassword)
    }

    pub fn unlock_recovery(&self, code: &str) -> Result<DbKey, KeyError> {
        let blob = self.file()?.recovery.ok_or(KeyError::WrongRecovery)?;
        unseal_b64(normalize_code(code).as_bytes(), &blob)?.ok_or(KeyError::WrongRecovery)
    }

    fn pin_secret(&self, pin: &SecretString) -> Result<Zeroizing<Vec<u8>>, KeyError> {
        let pepper = self.keyring()?.get(&self.id("pin-pepper"))?.ok_or(KeyError::PinDisabled)?;
        let mut s = Zeroizing::new(pin.expose_secret().as_bytes().to_vec());
        s.push(0);
        s.extend_from_slice(pepper.expose_secret().as_bytes());
        Ok(s)
    }

    pub fn unlock_pin(&self, pin: &SecretString) -> Result<DbKey, KeyError> {
        let mut f = self.file()?;
        let blob = f.pin.clone().ok_or(KeyError::PinDisabled)?;
        if let Some(key) = unseal_b64(&self.pin_secret(pin)?, &blob.sealed)? {
            if blob.failures > 0 {
                f.pin = Some(PinBlob { failures: 0, ..blob });
                self.save(&f)?;
            }
            return Ok(key);
        }
        let failures = blob.failures + 1;
        if failures >= PIN_ATTEMPTS {
            f.pin = None;
            self.save(&f)?;
            self.keyring()?.delete(&self.id("pin-pepper"))?;
            return Err(KeyError::PinDisabled);
        }
        f.pin = Some(PinBlob { failures, ..blob });
        self.save(&f)?;
        Err(KeyError::WrongPin(PIN_ATTEMPTS - failures))
    }

    /// Releases the biometric copy. Call only after the OS confirmed the user's presence.
    pub fn unlock_biometric(&self) -> Result<DbKey, KeyError> {
        if !self.file()?.biometric {
            return Err(KeyError::KeyMissing);
        }
        let k = self.keyring()?.get(&self.id("dbkey-bio"))?.ok_or(KeyError::KeyMissing)?;
        DbKey::from_b64(&k)
    }

    /// Sets, changes or removes (`None`) the app password. Removing it moves the key to the keyring.
    pub fn set_password(&self, key: &DbKey, pw: Option<&SecretString>) -> Result<(), KeyError> {
        let mut f = self.file()?;
        match pw {
            Some(pw) => {
                f.password = Some(sealed_b64(pw.expose_secret().as_bytes(), key)?);
                self.save(&f)?;
                // The password must protect the data: no plain copy may stay in the keyring.
                if let Some(kr) = self.keyring {
                    kr.delete(&self.id("dbkey"))?;
                }
            }
            None => {
                self.keyring()?.set(&self.id("dbkey"), &key.b64())?;
                f.password = None;
                self.save(&f)?;
            }
        }
        Ok(())
    }

    pub fn set_pin(&self, key: &DbKey, pin: Option<&SecretString>) -> Result<(), KeyError> {
        let mut f = self.file()?;
        match pin {
            Some(pin) => {
                let p = pin.expose_secret();
                if p.len() < 4 || p.len() > 12 || !p.chars().all(|c| c.is_ascii_digit()) {
                    return Err(KeyError::Corrupt("a PIN is 4 to 12 digits".into()));
                }
                let pepper = SecretString::from(B64.encode(random::<32>()));
                self.keyring()?.set(&self.id("pin-pepper"), &pepper)?;
                f.pin = Some(PinBlob { sealed: sealed_b64(&self.pin_secret(pin)?, key)?, failures: 0 });
            }
            None => {
                f.pin = None;
                if let Some(kr) = self.keyring {
                    kr.delete(&self.id("pin-pepper"))?;
                }
            }
        }
        self.save(&f)
    }

    pub fn set_biometric(&self, key: &DbKey, on: bool) -> Result<(), KeyError> {
        let mut f = self.file()?;
        if on {
            self.keyring()?.set(&self.id("dbkey-bio"), &key.b64())?;
        } else if let Some(kr) = self.keyring {
            kr.delete(&self.id("dbkey-bio"))?;
        }
        f.biometric = on;
        self.save(&f)
    }

    pub fn new_recovery(&self, key: &DbKey) -> Result<SecretString, KeyError> {
        let mut f = self.file()?;
        let code = new_recovery_code();
        f.recovery = Some(sealed_b64(normalize_code(code.expose_secret()).as_bytes(), key)?);
        self.save(&f)?;
        Ok(code)
    }

    /// Removes the key file and every keyring entry of this profile (used when deleting a profile).
    pub fn destroy(&self) -> Result<(), KeyError> {
        if let Some(kr) = self.keyring {
            for what in ["dbkey", "dbkey-bio", "pin-pepper"] {
                kr.delete(&self.id(what))?;
            }
        }
        match std::fs::remove_file(&self.path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pw(s: &str) -> SecretString {
        SecretString::from(s)
    }

    #[test]
    fn keyring_mode_roundtrip_and_recovery() {
        let dir = tempfile::tempdir().unwrap();
        let kr = MemoryKeyring::default();
        let ks = KeyStore::new(dir.path(), Profile::Demo, Some(&kr));
        let (key, code) = ks.create(None).unwrap();
        assert_eq!(ks.unlock_keyring().unwrap().pragma().as_str(), key.pragma().as_str());
        assert_eq!(code.expose_secret().len(), 26 + 6, "26 characters in 7 groups");
        // Lost keyring: the recovery code still opens it, with any spacing or case.
        kr.delete("dbkey:demo").unwrap();
        assert!(matches!(ks.unlock_keyring(), Err(KeyError::KeyMissing)));
        let typed = code.expose_secret().to_lowercase().replace('-', " ");
        assert_eq!(ks.unlock_recovery(&typed).unwrap().pragma().as_str(), key.pragma().as_str());
        assert!(matches!(ks.unlock_recovery("AAAA-BBBB"), Err(KeyError::WrongRecovery)));
        let raw = std::fs::read_to_string(dir.path().join("keys.json")).unwrap();
        assert!(!raw.contains(&key.pragma()[2..66]), "the key is not stored in clear");
    }

    #[test]
    fn password_mode_removes_keyring_copy() {
        let dir = tempfile::tempdir().unwrap();
        let kr = MemoryKeyring::default();
        let ks = KeyStore::new(dir.path(), Profile::Production, Some(&kr));
        let (key, _) = ks.create(None).unwrap();
        ks.set_password(&key, Some(&pw("correct horse"))).unwrap();
        assert!(kr.get("dbkey:production").unwrap().is_none(), "password mode keeps no plain copy");
        assert!(ks.unlock_keyring().is_err());
        assert!(matches!(ks.unlock_password(&pw("wrong")), Err(KeyError::WrongPassword)));
        assert_eq!(ks.unlock_password(&pw("correct horse")).unwrap().pragma().as_str(), key.pragma().as_str());
        assert!(ks.info().unwrap().has_password);
        ks.set_password(&key, None).unwrap();
        assert!(ks.unlock_keyring().is_ok());
    }

    #[test]
    fn biometric_copy_is_separate_and_removable() {
        let dir = tempfile::tempdir().unwrap();
        let kr = MemoryKeyring::default();
        let ks = KeyStore::new(dir.path(), Profile::Production, Some(&kr));
        let (key, _) = ks.create(Some(&pw("correct horse"))).unwrap();
        assert!(matches!(ks.unlock_biometric(), Err(KeyError::KeyMissing)), "off until turned on");
        ks.set_biometric(&key, true).unwrap();
        assert!(ks.info().unwrap().has_biometric);
        assert!(kr.get("dbkey-bio:production").unwrap().is_some());
        assert_eq!(ks.unlock_biometric().unwrap().pragma().as_str(), key.pragma().as_str());
        assert!(ks.unlock_keyring().is_err(), "the password still guards the main copy");
        ks.set_biometric(&key, false).unwrap();
        assert!(kr.get("dbkey-bio:production").unwrap().is_none(), "turning it off deletes the copy");
        assert!(matches!(ks.unlock_biometric(), Err(KeyError::KeyMissing)));
    }

    #[test]
    fn no_keyring_requires_password() {
        let dir = tempfile::tempdir().unwrap();
        let ks = KeyStore::new(dir.path(), Profile::Sandbox, None);
        assert!(matches!(ks.create(None), Err(KeyError::Keyring(_))), "never falls back to plaintext");
        let (key, _) = ks.create(Some(&pw("pw"))).unwrap();
        assert_eq!(ks.unlock_password(&pw("pw")).unwrap().pragma().as_str(), key.pragma().as_str());
        assert!(ks.set_pin(&key, Some(&pw("1234"))).is_err(), "a PIN needs the keyring pepper");
    }

    #[test]
    fn pin_locks_out_after_attempts() {
        let dir = tempfile::tempdir().unwrap();
        let kr = MemoryKeyring::default();
        let ks = KeyStore::new(dir.path(), Profile::Demo, Some(&kr));
        let (key, _) = ks.create(Some(&pw("pw"))).unwrap();
        assert!(ks.set_pin(&key, Some(&pw("12a4"))).is_err());
        ks.set_pin(&key, Some(&pw("2468"))).unwrap();
        assert!(matches!(ks.unlock_pin(&pw("0000")), Err(KeyError::WrongPin(4))));
        assert!(ks.unlock_pin(&pw("2468")).is_ok(), "success resets the counter");
        for left in (1..PIN_ATTEMPTS).rev() {
            assert!(matches!(ks.unlock_pin(&pw("1111")), Err(KeyError::WrongPin(n)) if n == left));
        }
        assert!(matches!(ks.unlock_pin(&pw("1111")), Err(KeyError::PinDisabled)));
        assert!(matches!(ks.unlock_pin(&pw("2468")), Err(KeyError::PinDisabled)), "the copy is gone");
        assert!(kr.get("pin-pepper:demo").unwrap().is_none());
        assert!(ks.unlock_password(&pw("pw")).is_ok());
    }

    #[test]
    fn tampering_and_bad_params_are_rejected() {
        let sealed = seal(b"s", b"payload").unwrap();
        assert_eq!(open(b"s", &sealed).unwrap().unwrap().as_slice(), b"payload");
        for i in [20, 40, HEADER_LEN + 3, sealed.len() - 1] {
            let mut bad = sealed.clone();
            bad[i] ^= 1;
            assert!(open(b"s", &bad).unwrap().is_none(), "flip at {i} must be detected");
        }
        let mut bad = sealed.clone();
        bad[8..12].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(matches!(open(b"s", &bad), Err(KeyError::Corrupt(_))));
    }
}
