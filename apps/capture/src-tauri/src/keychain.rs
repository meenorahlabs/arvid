//! The macOS keychain's generic-password primitives on bytes, shared by the
//! features that keep a refresh token: the calendar (`calendar/secrets.rs`,
//! one item per provider) and the login (`login/secrets.rs`, one item). Each
//! keeps its own service name and value type and does its own JSON.
//! `security-framework`'s generic passwords: SecItemAdd / SecItemCopyMatching /
//! SecItemDelete under the hood. On Windows the same three functions keep one DPAPI-sealed file per item
//! (`keychain_file.rs`). Elsewhere: nothing stored, nothing read.
//! The account item's delete (`delete_item_status`) keeps the Keychain's number when it fails, so a refusal can be named.
//! Every call here may block on a keychain prompt: callers are threads (or
//! `spawn_blocking`), never the main thread, and never under a feature's lock.

#![cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]

#[cfg(target_os = "macos")]
mod imp {
    use security_framework::passwords::{delete_generic_password, get_generic_password, set_generic_password};

    /// errSecItemNotFound
    const NOT_FOUND: i32 = -25300;

    /// `Ok(None)` only when there is no item; a locked keychain or a denied prompt is an `Err`, never "nothing saved".
    pub fn read_item(service: &str, account: &str) -> Result<Option<Vec<u8>>, String> {
        match get_generic_password(service, account) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.code() == NOT_FOUND => Ok(None),
            Err(e) => Err(format!("keychain: {e}")),
        }
    }

    /// Creates or updates.
    pub fn write_item(service: &str, account: &str, bytes: &[u8]) -> Result<(), String> {
        set_generic_password(service, account, bytes).map_err(|e| format!("keychain: {e}"))
    }

    /// Ok when there was nothing to delete.
    pub fn delete_item(service: &str, account: &str) -> Result<(), String> {
        match delete_generic_password(service, account) {
            Ok(()) => Ok(()),
            Err(e) if e.code() == NOT_FOUND => Ok(()),
            Err(e) => Err(format!("keychain: {e}")),
        }
    }

    /// Like `delete_item`, but a failure keeps the Keychain's number and nothing else (never Apple's message).
    pub fn delete_item_status(service: &str, account: &str) -> Result<(), Option<i32>> {
        match delete_generic_password(service, account) {
            Ok(()) => Ok(()),
            Err(e) if e.code() == NOT_FOUND => Ok(()),
            Err(e) => Err(Some(e.code())),
        }
    }
}

#[cfg(windows)]
mod imp {
    use std::path::PathBuf;
    use std::sync::OnceLock;

    use crate::keychain_file::{self as file, Dpapi};

    static STORE_DIR: OnceLock<PathBuf> = OnceLock::new();

    /// Names the folder of the saved sign-ins; `lib.rs` calls it once at launch, before `login::start`.
    pub(crate) fn set_store_dir(dir: PathBuf) {
        let _ = STORE_DIR.set(dir);
    }

    fn dir() -> Result<&'static PathBuf, String> {
        STORE_DIR.get().ok_or_else(|| "sign-in store not ready".to_string())
    }

    /// `Ok(None)` only when there is no item; an unreadable file is an `Err`, never "nothing saved".
    pub fn read_item(service: &str, account: &str) -> Result<Option<Vec<u8>>, String> {
        file::read(dir()?, &Dpapi, service, account)
    }

    /// Creates or replaces.
    pub fn write_item(service: &str, account: &str, bytes: &[u8]) -> Result<(), String> {
        file::write(dir()?, &Dpapi, service, account, bytes)
    }

    /// Ok when there was nothing to delete.
    pub fn delete_item(service: &str, account: &str) -> Result<(), String> {
        file::delete(dir()?, service, account)
    }

    /// Like `delete_item`; the file store has no code, so any failure answers `None`.
    pub fn delete_item_status(service: &str, account: &str) -> Result<(), Option<i32>> {
        delete_item(service, account).map_err(|_| None)
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod imp {
    pub fn read_item(_service: &str, _account: &str) -> Result<Option<Vec<u8>>, String> {
        Ok(None)
    }
    pub fn write_item(_service: &str, _account: &str, _bytes: &[u8]) -> Result<(), String> {
        Err("unsupported".into())
    }
    pub fn delete_item(_service: &str, _account: &str) -> Result<(), String> {
        Ok(())
    }
    pub fn delete_item_status(_service: &str, _account: &str) -> Result<(), Option<i32>> {
        Ok(())
    }
}

#[cfg(windows)]
pub(crate) use imp::set_store_dir;
pub(crate) use imp::{delete_item, delete_item_status, read_item, write_item};

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// DPAPI for real: run by hand at a Windows PC's console or over RDP (not over SSH, where DPAPI has no logon
    /// session): `cargo test -p arvid-capture --lib keychain::tests::windows_store_round_trip -- --ignored --exact --nocapture`.
    /// A test service, never the app's. It prints only the stored value's length.
    #[test]
    #[ignore = "needs a Windows user session; see the doc comment"]
    fn windows_store_round_trip() {
        let service = "com.meenorah.arvid.test.store";
        let account = "round-trip";
        let dir = std::env::temp_dir().join(format!("arvid-store-test-{}", std::process::id()));
        set_store_dir(dir.clone());
        let first = vec![7u8; 5000];   // longer than a Credential Manager item may be
        write_item(service, account, &first).unwrap();
        let got = read_item(service, account).unwrap().unwrap();
        assert_eq!(got, first);
        println!("stored and read back {} bytes", got.len());
        write_item(service, account, b"second").unwrap();
        assert_eq!(read_item(service, account).unwrap().unwrap(), b"second");
        delete_item(service, account).unwrap();
        assert_eq!(read_item(service, account).unwrap(), None);
        delete_item(service, account).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        println!("ok");
    }
}
