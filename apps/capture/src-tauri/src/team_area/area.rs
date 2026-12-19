//! The team area on disk: where it lives, how it is made, and how a file and a folder appear only whole. The area holds
//! `<email>/<folder>/…` and, at its root, the time of the last fetch.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::backup::{self, Runner};
use super::marker::{Kept, KEPT_FILE};
use crate::meeting_storage::names::segment_ok;

pub(crate) use super::remove::{remove_area, remove_folder};

/// The area's own file at its root. It starts with a dot, so it can never be a colleague's folder name.
pub(crate) const FETCHED_FILE: &str = ".fetched.json";

/// When the last pass fetched, and whether it read the whole listing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Fetched {
    /// Unix milliseconds.
    pub at: i64,
    pub full: bool,
}

/// `<app local data>/team`, beside the index; `team-dev` in a debug build.
pub(crate) fn dir(app_local_data: &Path, debug: bool) -> PathBuf {
    app_local_data.join(if debug { "team-dev" } else { "team" })
}

/// Makes the area when it is missing (0700 on Unix) and leaves it out of the backup once, then; an area already there
/// is closed to its owner again and nothing is asked. A link or a file in its place is an error. Answers
/// `Some("backup_exclusion")` when the exclusion failed, which never stops the area.
pub(crate) fn prepare(area: &Path, runner: &impl Runner) -> std::io::Result<Option<&'static str>> {
    let made = match std::fs::symlink_metadata(area) {
        Ok(m) if m.is_dir() => false,
        Ok(_) => return Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, "not a folder")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir_all(area)?;
            true
        }
        Err(e) => return Err(e),
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(area, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok((made && !backup::exclude(runner, area)).then_some("backup_exclusion"))
}

/// One file, whole: a temporary name in the same folder, then a rename over `name` (0600 on Unix).
pub(crate) fn write_file(folder: &Path, name: &str, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let tmp = folder.join(format!(".{name}.tmp"));
    let _ = std::fs::remove_file(&tmp);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    let result = (|| {
        let mut f = opts.open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        std::fs::rename(&tmp, folder.join(name))
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// Where a folder is built before it appears.
pub(crate) fn part_of(area: &Path, email: &str, folder: &str) -> PathBuf {
    area.join(email).join(format!(".{folder}.part"))
}

/// Puts a finished part in place as `<area>/<email>/<folder>`, a folder already there going first.
pub(crate) fn commit(area: &Path, email: &str, folder: &str) -> std::io::Result<()> {
    match remove_folder(area, email, folder) {
        Ok(()) | Err("missing") => {}
        Err(why) => return Err(std::io::Error::new(std::io::ErrorKind::Other, why)),
    }
    let part = part_of(area, email, folder);
    std::fs::create_dir_all(area.join(email))?;
    std::fs::rename(part, area.join(email).join(folder))
}

/// The real, non-hidden folders directly inside `dir` whose names pass the name rule, sorted.
fn plain_folders(dir: &Path) -> Vec<String> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    let mut names: Vec<String> = rd
        .flatten()
        .filter(|e| std::fs::symlink_metadata(e.path()).map_or(false, |m| m.is_dir()))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| segment_ok(n))
        .collect();
    names.sort();
    names
}

/// Removes every `.*.part` directly under each email folder, answering how many.
pub(crate) fn clear_parts(area: &Path) -> u32 {
    let mut n = 0;
    for email in plain_folders(area) {
        let Ok(rd) = std::fs::read_dir(area.join(&email)) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if !(name.starts_with('.') && name.ends_with(".part")) {
                continue;
            }
            let p = e.path();
            let gone = match std::fs::symlink_metadata(&p) {
                Ok(m) if m.is_dir() => std::fs::remove_dir_all(&p).is_ok(),
                Ok(_) => std::fs::remove_file(&p).or_else(|_| std::fs::remove_dir(&p)).is_ok(),
                Err(_) => false,
            };
            if gone {
                n += 1;
            }
        }
    }
    n
}

/// Removes the regular files named `.*.tmp` that a cut-off write left, directly in the area and in each team folder.
pub(crate) fn clear_cut_writes(area: &Path) {
    let clear = |dir: &Path| {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') && name.ends_with(".tmp") && std::fs::symlink_metadata(e.path()).is_ok_and(|m| m.is_file()) {
                let _ = std::fs::remove_file(e.path());
            }
        }
    };
    clear(area);
    for (email, folder) in local_folders(area) {
        clear(&area.join(email).join(folder));
    }
}

/// Whether the disk already holds this email or folder under another spelling (a disk may hold two names as one), so
/// that nothing of this listed folder goes in.
pub(crate) fn held_as_another(area: &Path, email: &str, folder: &str) -> bool {
    let held = |dir: &Path, name: &str| std::fs::symlink_metadata(dir.join(name)).is_ok() && !plain_folders(dir).iter().any(|n| n == name);
    held(area, email) || held(&area.join(email), folder)
}

/// The folders held here as `(email, folder)`, sorted: real folders only, no link, no hidden name.
pub(crate) fn local_folders(area: &Path) -> Vec<(String, String)> {
    plain_folders(area)
        .into_iter()
        .flat_map(|email| plain_folders(&area.join(&email)).into_iter().map(move |f| (email.clone(), f)))
        .collect()
}

/// A folder's record; missing or damaged reads as none.
pub(crate) fn read_kept(folder: &Path) -> Option<Kept> {
    serde_json::from_slice(&std::fs::read(folder.join(KEPT_FILE)).ok()?).ok()
}

pub(crate) fn write_kept(folder: &Path, kept: &Kept) -> std::io::Result<()> {
    let bytes = serde_json::to_vec(kept).map_err(std::io::Error::other)?;
    write_file(folder, KEPT_FILE, &bytes)
}

/// When the last pass fetched; missing or damaged reads as none.
pub(crate) fn read_fetched(area: &Path) -> Option<Fetched> {
    serde_json::from_slice(&std::fs::read(area.join(FETCHED_FILE)).ok()?).ok()
}

pub(crate) fn write_fetched(area: &Path, f: Fetched) -> std::io::Result<()> {
    let bytes = serde_json::to_vec(&f).map_err(std::io::Error::other)?;
    write_file(area, FETCHED_FILE, &bytes)
}
