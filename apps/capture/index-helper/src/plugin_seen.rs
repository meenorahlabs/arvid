//! The door's start record and its one write: a door a plugin started tells Arvid, in one small file beside the
//! index's folder, whether the plugin is old. Arvid's Settings reads it. The record is written on a Mac only.

use std::path::{Path, PathBuf};

pub const RECORD_FILE: &str = "plugin-start.json";

/// Where the record goes: in the folder above the index's folder, never inside it.
pub fn record_path(index: &Path) -> Option<PathBuf> {
    Some(index.parent()?.parent()?.join(RECORD_FILE))
}

/// The record's whole text.
pub fn record_text(old: bool) -> &'static [u8] {
    if old {
        br#"{"old": true}"#
    } else {
        br#"{"old": false}"#
    }
}

/// Writes the record whole, with one call, into a plain file at `path`: the open follows no link and never waits
/// for the other end of a pipe, no folder or temporary file is made, and what was opened must say it is a plain
/// file before anything is written.
#[cfg(target_os = "macos")]
pub fn write(path: &Path, old: bool) -> std::io::Result<()> {
    use std::fs::OpenOptions;
    use std::io::{Error, ErrorKind, Write};
    use std::os::unix::fs::OpenOptionsExt;
    const O_NONBLOCK: i32 = 0x0004;
    const O_NOFOLLOW: i32 = 0x0100;
    let text = record_text(old);
    let mut file = OpenOptions::new().write(true).create(true).truncate(true).custom_flags(O_NOFOLLOW | O_NONBLOCK).open(path)?;
    if !file.metadata()?.is_file() {
        return Err(Error::new(ErrorKind::InvalidInput, "not a plain file"));
    }
    if file.write(text)? != text.len() {
        return Err(Error::new(ErrorKind::WriteZero, "short write"));
    }
    Ok(())
}
