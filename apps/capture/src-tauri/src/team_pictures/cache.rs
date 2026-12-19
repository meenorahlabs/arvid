//! The checked photos kept on this computer, beside the team area: `<area>-pictures/<email>/<folder>/<md5 hex>`. The
//! cache is closed to its owner, left out of the computer's backup when it is made, capped as a whole (the photo
//! opened longest ago leaves first), and never holds a photo the area's records no longer list. Every call takes the one
//! lock of the cache, never held across an `.await`.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, UNIX_EPOCH};

use super::ask::{md5_hex, wanted, Wanted};
use crate::team_area::area::local_folders;
use crate::team_area::area::read_kept;
use crate::team_area::area::write_file;
use crate::team_area::backup::{exclude, Runner};

pub(crate) const MAX_CACHE_BYTES: u64 = 200 * 1024 * 1024;
pub(crate) const MAX_PICTURE_BYTES: u64 = 32 * 1024 * 1024;

/// The sizes the cache holds to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Caps {
    pub total: u64,
    pub picture: u64,
}

pub(crate) const CAPS: Caps = Caps { total: MAX_CACHE_BYTES, picture: MAX_PICTURE_BYTES };

/// What `keep` did.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Stored {
    Yes,
    /// Handed over, not kept; nothing was dropped for it.
    TooBig,
    /// The request no longer holds against the area (or nothing could be written): nothing is kept.
    Gone,
}

static LOCK: Mutex<()> = Mutex::new(());

/// The cache's one lock; a poisoned lock is taken as it is.
pub(crate) fn lock() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// The area's sibling named `<the area's own name>-pictures`.
pub(crate) fn dir_for(area: &Path) -> PathBuf {
    let mut name = area.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push("-pictures");
    area.with_file_name(name)
}

fn make_dir(path: &Path) -> std::io::Result<bool> {
    let mut b = std::fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
    match b.create(path) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(e),
    }
}

fn touch(path: &Path, now_ms: i64) {
    let at = UNIX_EPOCH + Duration::from_millis(now_ms.max(0) as u64);
    if let Ok(f) = std::fs::OpenOptions::new().write(true).open(path) {
        let _ = f.set_modified(at);
    }
}

fn is_real_dir(p: &Path) -> bool {
    std::fs::symlink_metadata(p).map_or(false, |m| m.is_dir())
}

fn remove_any(p: &Path) {
    if is_real_dir(p) {
        let _ = std::fs::remove_dir_all(p);
    } else {
        let _ = std::fs::remove_file(p).or_else(|_| std::fs::remove_dir(p));
    }
}

/// Every regular file under `dir` as `(modified ms, path, size)`.
fn files_under(dir: &Path, out: &mut Vec<(u128, PathBuf, u64)>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        let Ok(m) = std::fs::symlink_metadata(&p) else { continue };
        if m.is_dir() {
            files_under(&p, out);
        } else if m.is_file() {
            let at = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis());
            out.push((at, p, m.len()));
        }
    }
}

fn trim(cache: &Path, total_cap: u64) {
    let mut files = vec![];
    files_under(cache, &mut files);
    files.sort();
    let mut total: u64 = files.iter().map(|f| f.2).sum();
    for (_, path, size) in files {
        if total <= total_cap {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total -= size;
        }
    }
}

/// Keeps a checked photo, unless the request no longer holds against the area.
pub(crate) fn keep(area: &Path, w: &Wanted, bytes: &[u8], caps: &Caps, runner: &impl Runner, now_ms: i64) -> Stored {
    let _g = lock();
    if wanted(area, &format!("{}/{}", w.email, w.folder), &w.name).as_ref() != Ok(w) {
        return Stored::Gone;
    }
    if bytes.len() as u64 > caps.total {
        return Stored::TooBig;
    }
    let Some(hex) = md5_hex(&w.md5) else { return Stored::Gone };
    let cache = dir_for(area);
    match make_dir(&cache) {
        Ok(true) => {
            if !exclude(runner, &cache) {
                eprintln!("team: picture backup_exclusion=failed");
            }
        }
        Ok(false) => {}
        Err(_) => return Stored::Gone,
    }
    let folder = cache.join(&w.email).join(&w.folder);
    if make_dir(&cache.join(&w.email)).is_err() || make_dir(&folder).is_err() {
        return Stored::Gone;
    }
    if write_file(&folder, &hex, bytes).is_err() {
        return Stored::Gone;
    }
    touch(&folder.join(&hex), now_ms);
    trim(&cache, caps.total);
    Stored::Yes
}

/// A kept photo, marked as opened now.
pub(crate) fn read(area: &Path, w: &Wanted, now_ms: i64) -> Option<Vec<u8>> {
    let _g = lock();
    let path = dir_for(area).join(&w.email).join(&w.folder).join(md5_hex(&w.md5)?);
    let m = std::fs::symlink_metadata(&path).ok()?;
    if !m.is_file() || m.len() > MAX_PICTURE_BYTES {
        return None;
    }
    let bytes = std::fs::read(&path).ok()?;
    touch(&path, now_ms);
    Some(bytes)
}

fn is_hex_name(n: &str) -> bool {
    n.len() == 32 && n.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn names_in(dir: &Path) -> Vec<(String, PathBuf)> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    rd.flatten().map(|e| (e.file_name().to_string_lossy().into_owned(), e.path())).collect()
}

fn is_empty_dir(p: &Path) -> bool {
    std::fs::read_dir(p).map_or(false, |mut r| r.next().is_none())
}

/// Keeps only what the area's records list; nothing once the area is gone.
pub(crate) fn follow(area: &Path) {
    let _g = lock();
    let cache = dir_for(area);
    if !is_real_dir(area) {
        if std::fs::symlink_metadata(&cache).is_ok() {
            remove_any(&cache);
        }
        return;
    }
    let held: HashSet<(String, String)> = local_folders(area).into_iter().collect();
    for (email, email_path) in names_in(&cache) {
        if !is_real_dir(&email_path) {
            remove_any(&email_path);
            continue;
        }
        for (folder, folder_path) in names_in(&email_path) {
            if !is_real_dir(&folder_path) || !held.contains(&(email.clone(), folder.clone())) {
                remove_any(&folder_path);
                continue;
            }
            let listed: HashSet<String> = read_kept(&area.join(&email).join(&folder))
                .map(|k| k.pictures.values().filter_map(|m| md5_hex(m)).collect())
                .unwrap_or_default();
            for (name, p) in names_in(&folder_path) {
                let regular = std::fs::symlink_metadata(&p).map_or(false, |m| m.is_file());
                if !(regular && is_hex_name(&name) && listed.contains(&name)) {
                    remove_any(&p);
                }
            }
            if is_empty_dir(&folder_path) {
                let _ = std::fs::remove_dir(&folder_path);
            }
        }
        if is_empty_dir(&email_path) {
            let _ = std::fs::remove_dir(&email_path);
        }
    }
}
