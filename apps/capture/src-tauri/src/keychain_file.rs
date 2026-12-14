//! A saved-sign-in store that keeps one sealed file per item, for Windows (`keychain.rs`' Windows arm seals with
//! DPAPI, which ties a file to the signed-in Windows user). The file logic is plain and compiled on every
//! platform, so the Mac's tests cover it; only `Dpapi` exists on Windows alone. Each call may block on the disk:
//! callers are threads, never the main thread.

#![cfg_attr(not(windows), allow(dead_code))]

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

/// Seals bytes so that only this user on this machine can open them.
pub(crate) trait Seal {
    fn seal(&self, plain: &[u8]) -> Result<Vec<u8>, String>;
    fn open(&self, sealed: &[u8]) -> Result<Vec<u8>, String>;
}

/// Windows DPAPI for the current user: `CryptProtectData` / `CryptUnprotectData` with no prompt and no extra entropy.
/// The output buffer is Windows' own: copied out, then `LocalFree`d.
#[cfg(windows)]
pub(crate) struct Dpapi;

#[cfg(windows)]
impl Dpapi {
    fn blob(bytes: &[u8]) -> Result<windows_sys::Win32::Security::Cryptography::CRYPT_INTEGER_BLOB, String> {
        let len = u32::try_from(bytes.len()).map_err(|_| "saved sign-in is too large".to_string())?;
        Ok(windows_sys::Win32::Security::Cryptography::CRYPT_INTEGER_BLOB { cbData: len, pbData: bytes.as_ptr() as *mut u8 })
    }

    /// Copies a Windows-allocated blob into a `Vec` and frees it.
    ///
    /// # Safety
    /// `out` must have been filled by a successful `CryptProtectData` / `CryptUnprotectData` call.
    unsafe fn take(out: windows_sys::Win32::Security::Cryptography::CRYPT_INTEGER_BLOB) -> Vec<u8> {
        let copy = if out.pbData.is_null() { Vec::new() } else { std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec() };
        if !out.pbData.is_null() {
            windows_sys::Win32::Foundation::LocalFree(out.pbData as windows_sys::Win32::Foundation::HLOCAL);
        }
        copy
    }
}

#[cfg(windows)]
impl Seal for Dpapi {
    fn seal(&self, plain: &[u8]) -> Result<Vec<u8>, String> {
        use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};
        let input = Self::blob(plain)?;
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
        // SAFETY: `input` points at `plain` for the call; the optional arguments are null; `out` is written by the call.
        let ok = unsafe { CryptProtectData(&input, std::ptr::null(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) };
        if ok == 0 {
            return Err("saved sign-in: Windows could not seal it".into());
        }
        // SAFETY: the call succeeded.
        Ok(unsafe { Self::take(out) })
    }

    fn open(&self, sealed: &[u8]) -> Result<Vec<u8>, String> {
        use windows_sys::Win32::Security::Cryptography::{CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};
        let input = Self::blob(sealed)?;
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
        // SAFETY: as in `seal`; the description out-pointer is null, so Windows allocates none.
        let ok = unsafe { CryptUnprotectData(&input, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) };
        if ok == 0 {
            return Err("saved sign-in: Windows could not open it".into());
        }
        // SAFETY: the call succeeded.
        Ok(unsafe { Self::take(out) })
    }
}

/// `<dir>/<service>--<account>.bin`. `--` is in no service or account name this app uses, so two items never share a file.
pub(crate) fn item_path(dir: &Path, service: &str, account: &str) -> PathBuf {
    dir.join(format!("{service}--{account}.bin"))
}

/// `Ok(None)` only when there is no file (a missing folder included); a file that cannot be read or opened is an `Err`.
pub(crate) fn read(dir: &Path, s: &impl Seal, service: &str, account: &str) -> Result<Option<Vec<u8>>, String> {
    let sealed = match fs::read(item_path(dir, service, account)) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("saved sign-in: {}", e.kind())),
    };
    s.open(&sealed).map(Some).map_err(|_| "saved sign-in is unreadable".to_string())
}

/// Creates the folder if needed, writes a temp file beside the target, then renames it over the target in one step.
pub(crate) fn write(dir: &Path, s: &impl Seal, service: &str, account: &str, bytes: &[u8]) -> Result<(), String> {
    let sealed = s.seal(bytes)?;
    fs::create_dir_all(dir).map_err(|e| format!("saved sign-in: {}", e.kind()))?;
    let target = item_path(dir, service, account);
    // The process id keeps two running copies of the app from sharing one temp file.
    let temp = target.with_extension(format!("{}.tmp", std::process::id()));
    let put = || -> std::io::Result<()> {
        let mut f = fs::File::create(&temp)?;
        f.write_all(&sealed)?;
        f.sync_all()?;
        fs::rename(&temp, &target)
    };
    put().map_err(|e| {
        let _ = fs::remove_file(&temp);
        format!("saved sign-in: {}", e.kind())
    })
}

/// Ok when there was nothing to delete. Also removes every leftover `<service>--<account>.*.tmp` a crashed write left
/// beside the item (errors on those are ignored), so a signed-out folder is empty.
pub(crate) fn delete(dir: &Path, service: &str, account: &str) -> Result<(), String> {
    let result = match fs::remove_file(item_path(dir, service, account)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("saved sign-in: {}", e.kind())),
    };
    let prefix = format!("{service}--{account}.");
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.starts_with(&prefix) && name.ends_with(".tmp") {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reverses the bytes and ends them with a marker; opening refuses anything without the marker.
    struct Reverse;
    impl Seal for Reverse {
        fn seal(&self, plain: &[u8]) -> Result<Vec<u8>, String> {
            let mut v: Vec<u8> = plain.iter().rev().copied().collect();
            v.push(0xAB);
            Ok(v)
        }
        fn open(&self, sealed: &[u8]) -> Result<Vec<u8>, String> {
            match sealed.split_last() {
                Some((0xAB, rest)) => Ok(rest.iter().rev().copied().collect()),
                _ => Err("not sealed".into()),
            }
        }
    }

    #[test]
    fn round_trip_overwrite_delete_and_a_missing_item() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(read(d.path(), &Reverse, "svc", "acc"), Ok(None));
        write(d.path(), &Reverse, "svc", "acc", b"one").unwrap();
        assert_eq!(read(d.path(), &Reverse, "svc", "acc"), Ok(Some(b"one".to_vec())));
        write(d.path(), &Reverse, "svc", "acc", b"two").unwrap();
        assert_eq!(read(d.path(), &Reverse, "svc", "acc"), Ok(Some(b"two".to_vec())));
        assert_ne!(fs::read(item_path(d.path(), "svc", "acc")).unwrap(), b"two", "the file holds the sealed bytes");
        delete(d.path(), "svc", "acc").unwrap();
        assert_eq!(read(d.path(), &Reverse, "svc", "acc"), Ok(None));
        assert_eq!(delete(d.path(), "svc", "acc"), Ok(()));
    }

    /// A fresh Windows install has no `saved-sign-in` folder yet.
    #[test]
    fn a_missing_folder_reads_as_nothing_and_the_first_write_creates_it() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join("saved-sign-in");
        assert_eq!(read(&dir, &Reverse, "svc", "acc"), Ok(None));
        assert_eq!(delete(&dir, "svc", "acc"), Ok(()));
        write(&dir, &Reverse, "svc", "acc", b"first").unwrap();
        assert_eq!(read(&dir, &Reverse, "svc", "acc"), Ok(Some(b"first".to_vec())));
    }

    #[test]
    fn a_temp_file_left_by_a_crash_is_never_read() {
        let d = tempfile::tempdir().unwrap();
        write(d.path(), &Reverse, "svc", "acc", b"good").unwrap();
        let stray = item_path(d.path(), "svc", "acc").with_extension("tmp");
        fs::write(&stray, b"half written").unwrap();
        assert_eq!(read(d.path(), &Reverse, "svc", "acc"), Ok(Some(b"good".to_vec())));
        write(d.path(), &Reverse, "svc", "acc", b"newer").unwrap();
        assert_eq!(read(d.path(), &Reverse, "svc", "acc"), Ok(Some(b"newer".to_vec())));
        let other = tempfile::tempdir().unwrap();
        fs::write(item_path(other.path(), "svc", "acc").with_extension("tmp"), b"only a stray").unwrap();
        assert_eq!(read(other.path(), &Reverse, "svc", "acc"), Ok(None), "a stray temp file alone is nothing saved");
    }

    /// The write goes through its own temp file and a rename: it leaves no temp file behind, and a temp file that
    /// cannot be made fails the write with the old item intact.
    #[test]
    fn a_write_goes_through_a_temp_file_and_leaves_none() {
        let d = tempfile::tempdir().unwrap();
        write(d.path(), &Reverse, "svc", "acc", b"old").unwrap();
        let names: Vec<_> = fs::read_dir(d.path()).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        assert_eq!(names, ["svc--acc.bin"], "no temp file is left behind");
        let temp = item_path(d.path(), "svc", "acc").with_extension(format!("{}.tmp", std::process::id()));
        fs::create_dir(&temp).unwrap();
        assert!(write(d.path(), &Reverse, "svc", "acc", b"new").is_err(), "the write must go through the temp file");
        assert_eq!(read(d.path(), &Reverse, "svc", "acc"), Ok(Some(b"old".to_vec())));
    }

    /// Sign-out leaves the folder empty even when a crashed write left a temp file of an older process.
    #[test]
    fn delete_also_removes_leftover_temp_files() {
        let d = tempfile::tempdir().unwrap();
        write(d.path(), &Reverse, "svc", "acc", b"x").unwrap();
        fs::write(item_path(d.path(), "svc", "acc").with_extension("4242.tmp"), b"old sealed copy").unwrap();
        delete(d.path(), "svc", "acc").unwrap();
        assert_eq!(fs::read_dir(d.path()).unwrap().count(), 0, "neither the item nor its temp file is left");
    }

    #[test]
    fn a_file_that_does_not_open_is_an_error_not_nothing() {
        let d = tempfile::tempdir().unwrap();
        fs::write(item_path(d.path(), "svc", "acc"), b"garbage").unwrap();
        assert_eq!(read(d.path(), &Reverse, "svc", "acc"), Err("saved sign-in is unreadable".to_string()));
    }

    /// A read that fails for any reason but "no such file" must not look like "nothing saved".
    #[test]
    fn a_file_that_cannot_be_read_is_an_error_not_nothing() {
        let d = tempfile::tempdir().unwrap();
        fs::create_dir(item_path(d.path(), "svc", "acc")).unwrap();
        assert!(read(d.path(), &Reverse, "svc", "acc").is_err());
    }

    #[test]
    fn item_path_keeps_service_and_account_apart() {
        let d = Path::new("dir");
        assert_ne!(item_path(d, "a.b", "c"), item_path(d, "a", "b.c"));
        assert_eq!(item_path(d, "svc", "acc"), Path::new("dir").join("svc--acc.bin"));
    }
}
