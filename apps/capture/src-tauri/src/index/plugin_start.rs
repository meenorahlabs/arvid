//! The helper's start record as Settings reads it: `plugin-start.json` in the folder above the index's folder, which
//! says `{"old": true}` when the plugin on this computer last started Arvid's tools at an older version. Nothing here
//! changes anything on disk: the record is only read, never through a link and never more than `READ_CAP` bytes.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use super::assistants::plugin_program;

/// The record's file name, the one the helper writes.
pub(crate) const RECORD_FILE: &str = "plugin-start.json";
/// The most bytes of the record that are read; a longer file is never old.
pub(crate) const READ_CAP: u64 = 64;

/// The record beside this Arvid's index: two folders above the index file, as the helper finds it.
pub(crate) fn record_path(index: &Path) -> Option<PathBuf> {
    Some(index.parent()?.parent()?.join(RECORD_FILE))
}

/// True only for a plain file of at most `READ_CAP` bytes whose text, white space trimmed, is exactly `{"old": true}`.
pub(crate) fn record_says_old(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else { return false };
    if !meta.file_type().is_file() || meta.len() > READ_CAP {
        return false;
    }
    let Ok(file) = fs::File::open(path) else { return false };
    let mut bytes = Vec::new();
    if file.take(READ_CAP + 1).read_to_end(&mut bytes).is_err() || bytes.len() as u64 > READ_CAP {
        return false;
    }
    std::str::from_utf8(&bytes).map(|text| text.trim() == r#"{"old": true}"#).unwrap_or(false)
}

/// The update line is shown when the build's line is on, the build has a plugin of its own and the record says old.
pub(crate) fn plugin_old(build: crate::identity::Build, on: bool, index: &Path) -> bool {
    on && plugin_program(build).is_some() && record_path(index).is_some_and(|at| record_says_old(&at))
}
