//! The running meeting's assistant notes, read for the main window's "Assistant notes" tab. The command checks the
//! window, then the switch, then the meeting's name, and only then builds a path. The meeting folder counts by the
//! door's own rule (its true path directly inside the true events folder, the same name, a folder); the notes file is
//! looked at without following a link, and a link, a folder or (on Unix) a file with a second hard link is no file.
//! At most 512 KiB and one byte are taken from it, the text is cut at its last line break, and a byte that is not UTF-8
//! becomes U+FFFD. Every other case is the empty text. Nothing is logged and nothing is written.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use tauri::Manager;

use super::running::{plain, NOTES_FILE};
use super::paths::events_dir;
use crate::{edition_settings, identity};

/// The most the read keeps: 512 KiB.
pub(crate) const LIVE_NOTES_MAX: usize = 524_288;

/// Everything the reader gives, never more than one byte past the cap, whatever the size of what it reads.
pub(crate) fn read_capped(from: &mut dyn Read) -> std::io::Result<Vec<u8>> {
    let mut limited = from.take(LIVE_NOTES_MAX as u64 + 1);
    let mut bytes = Vec::new();
    limited.read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// The notes file's text up to its last line break, or the empty text for anything that is not a plain file in the
/// meeting's own folder.
pub(crate) fn read_live_notes(events: &Path, meeting_id: &str) -> String {
    read_inner(events, meeting_id).unwrap_or_default()
}

fn read_inner(events: &Path, meeting_id: &str) -> Option<String> {
    if !plain(meeting_id) {
        return None;
    }
    let root = events.canonicalize().ok()?;
    let folder = events.join(meeting_id).canonicalize().ok()?;
    if folder.parent() != Some(root.as_path()) || folder.file_name().and_then(|n| n.to_str()) != Some(meeting_id) || !folder.is_dir() {
        return None;
    }
    let file = folder.join(NOTES_FILE);
    let look = fs::symlink_metadata(&file).ok()?;
    if !look.is_file() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if look.nlink() != 1 {
            return None;
        }
    }
    let mut open = fs::File::open(&file).ok()?;
    let mut bytes = read_capped(&mut open).ok()?;
    bytes.truncate(LIVE_NOTES_MAX);
    let end = bytes.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
    bytes.truncate(end);
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// The command's logic: the window, then the switch, then the name; only then is the events folder asked for.
pub(crate) fn notes_read_call(
    label: &str,
    on: bool,
    meeting_id: &str,
    events: &dyn Fn() -> Option<PathBuf>,
) -> Result<String, &'static str> {
    if label != crate::panel::MAIN_LABEL {
        return Err("wrong_window");
    }
    if !on {
        return Err("off");
    }
    if !plain(meeting_id) {
        return Err("bad_meeting");
    }
    match events() {
        None => Ok(String::new()),
        Some(dir) => Ok(read_live_notes(&dir, meeting_id)),
    }
}

#[tauri::command]
pub async fn assistant_notes_read(app: tauri::AppHandle, window: tauri::Window, meeting_id: String) -> Result<String, String> {
    let label = window.label().to_string();
    let on = edition_settings::assistant_notes(identity::BUILD);
    let docs = app.path().document_dir().ok();
    match tauri::async_runtime::spawn_blocking(move || {
        notes_read_call(&label, on, &meeting_id, &|| docs.as_deref().map(|d| events_dir(d, identity::BUILD)))
    })
    .await
    {
        Ok(answer) => answer.map_err(|code| code.to_string()),
        Err(_) => Ok(String::new()),
    }
}
