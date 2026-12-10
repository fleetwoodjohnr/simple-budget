//! A presence check: the OS asks for a fingerprint or face (Touch ID on macOS, Windows Hello on
//! Windows) and says whether it matched. It proves someone is at the computer; it doesn't unlock
//! anything by itself. Linux has no standard equivalent, so it is never offered there.
//! Built and type-checked for Windows and macOS, but not yet tried on real hardware.

use std::sync::OnceLock;

/// Whether this computer can do the check now (hardware present and enrolled). Asked once per run.
pub fn available() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(imp::available)
}

/// Shows the system prompt and waits. `Ok(false)` means the person cancelled or didn't match.
/// `reason` completes "Simple Budget is trying to …" on macOS. Call off the main thread.
pub fn confirm(reason: &str) -> Result<bool, String> {
    if !available() {
        return Err("Fingerprint or face unlock isn't available on this computer.".into());
    }
    imp::confirm(reason)
}

/// The name people know it by here.
pub fn name() -> &'static str {
    if cfg!(target_os = "macos") { "Touch ID" } else { "Windows Hello" }
}

#[cfg(windows)]
mod imp {
    use windows::Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability};
    use windows::core::HSTRING;

    pub fn available() -> bool {
        UserConsentVerifier::CheckAvailabilityAsync()
            .and_then(|op| op.join())
            .is_ok_and(|a| a == UserConsentVerifierAvailability::Available)
    }

    // ponytail: the prompt isn't parented to our window (that needs IUserConsentVerifierInterop and
    // unsafe code), so Windows may show it behind the app; add the interop if that happens.
    pub fn confirm(reason: &str) -> Result<bool, String> {
        let r = UserConsentVerifier::RequestVerificationAsync(&HSTRING::from(reason)).and_then(|op| op.join()).map_err(|e| e.message())?;
        Ok(r == UserConsentVerificationResult::Verified)
    }
}

#[cfg(target_os = "macos")]
#[allow(unsafe_code)] // Objective-C calls; each is a plain LocalAuthentication API call.
mod imp {
    use std::sync::mpsc;

    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSError, NSString};
    use objc2_local_authentication::{LAContext, LAPolicy};

    const POLICY: LAPolicy = LAPolicy::DeviceOwnerAuthenticationWithBiometrics;

    pub fn available() -> bool {
        let ctx = unsafe { LAContext::new() };
        unsafe { ctx.canEvaluatePolicy_error(POLICY) }.is_ok()
    }

    pub fn confirm(reason: &str) -> Result<bool, String> {
        let ctx = unsafe { LAContext::new() };
        let (tx, rx) = mpsc::channel();
        let reply = RcBlock::new(move |ok: Bool, _error: *mut NSError| {
            let _ = tx.send(ok.as_bool());
        });
        unsafe { ctx.evaluatePolicy_localizedReason_reply(POLICY, &NSString::from_str(reason), &reply) };
        rx.recv().map_err(|_| "Touch ID didn't answer.".to_string())
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    pub fn available() -> bool {
        false
    }
    pub fn confirm(_: &str) -> Result<bool, String> {
        Err("Not available on this system.".into())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    #[cfg(not(any(windows, target_os = "macos")))]
    fn never_offered_on_linux() {
        assert!(!super::available());
        assert!(super::confirm("test").is_err());
    }
}
