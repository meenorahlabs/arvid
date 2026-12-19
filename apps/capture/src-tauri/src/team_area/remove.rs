//! What may be removed from the team area: a real folder that resolves to exactly `<area>/<email>/<folder>`, never
//! through a link, and the whole area by its own path without following a link.

use std::path::Path;

use crate::meeting_storage::names::segment_ok;

/// Removes one meeting's folder, and its email folder when that is left empty. The refusal word says why not:
/// `name`, `missing`, `link` or `outside`.
pub(crate) fn remove_folder(area: &Path, email: &str, folder: &str) -> Result<(), &'static str> {
    if !segment_ok(email) || !segment_ok(folder) {
        return Err("name");
    }
    let email_dir = area.join(email);
    let target = email_dir.join(folder);
    for p in [&email_dir, &target] {
        match std::fs::symlink_metadata(p) {
            Err(_) => return Err("missing"),
            Ok(m) if m.file_type().is_symlink() => return Err("link"),
            Ok(m) if !m.is_dir() => return Err("outside"),
            Ok(_) => {}
        }
    }
    let want = std::fs::canonicalize(area).map_err(|_| "missing")?.join(email).join(folder);
    if std::fs::canonicalize(&target).map_err(|_| "missing")? != want {
        return Err("outside");
    }
    std::fs::remove_dir_all(&target).map_err(|_| "outside")?;
    // Only an empty folder goes; a failure here leaves it.
    let _ = std::fs::remove_dir(&email_dir);
    Ok(())
}

/// Removes the whole area by its own path: a link is removed as a link, a folder with what is in it (links inside
/// as links). `Ok(false)`: nothing was there.
pub(crate) fn remove_area(area: &Path) -> std::io::Result<bool> {
    match std::fs::symlink_metadata(area) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
        Ok(m) if m.is_dir() => std::fs::remove_dir_all(area).map(|_| true),
        Ok(_) => remove_link_or_file(area).map(|_| true),
    }
}

fn remove_link_or_file(p: &Path) -> std::io::Result<()> {
    // A link to a folder is a directory entry on Windows and a file entry elsewhere.
    std::fs::remove_file(p).or_else(|_| std::fs::remove_dir(p))
}
