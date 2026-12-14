//! Removes Arvid's own copy of an added sound file once its transcript is written. The copy is `audio_source.<ending>`
//! in the meeting's folder; the person's own file is never touched, and the meeting keeps the file's name in
//! `meeting.json` (`soundFile`). A folder is cleared only when everything says it is an added file that finished on an
//! Arvid account: its mark has `goAt`, its `transcript.txt` is a regular file with text, and `meeting.json` says
//! `file-upload`, has `addedAt` and `soundFile`, and names `arvid-platform` as the transcript's maker. The one sound it
//! has must be a regular file, never a link, and end as `soundFile` does. Anything else is left exactly as it is.
//! The mark then gets `soundGone: true`, so a folder is cleared once and a sound a person puts there later stays.
//! Each folder is done on its own: trouble in one never stops the next, and one that failed is tried again at the next
//! start. Nothing here logs, and no path leaves it.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

use serde_json::Value;
use tauri::Manager;

use crate::added_sound::{allowed, sound_names};
use crate::direct_mode;
use crate::identity;
use crate::index::events_dir;
use crate::meeting_storage::resolve_folder;

const MARK: &str = "arvid-account.json";

/// The text of a regular file of the folder (never through a link).
fn read_plain(dir: &Path, name: &str) -> Option<Vec<u8>> {
    let path = dir.join(name);
    fs::symlink_metadata(&path).ok()?.is_file().then(|| fs::read(path).ok()).flatten()
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key)?.as_str().filter(|s| !s.is_empty())
}

/// The ending of a file name in small letters.
fn ending(name: &str) -> Option<String> {
    name.rsplit_once('.').map(|(_, e)| e.to_lowercase())
}

/// Clears one folder: Some when it was cleared or already was; None when it is not one to clear or something went wrong.
fn clear_folder(events: &Path, name: &str) -> Option<()> {
    let dir = resolve_folder(events, name).ok()?;
    let mut mark: Value = serde_json::from_slice(&read_plain(&dir, MARK)?).ok()?;
    if mark.get("arvidAccount") != Some(&Value::Bool(true)) || text(&mark, "eventId").is_none() || !mark.get("goAt")?.is_number() || mark.get("soundGone") == Some(&Value::Bool(true)) {
        return None;
    }
    let transcript = fs::symlink_metadata(dir.join("transcript.txt")).ok()?;
    if !transcript.is_file() || transcript.len() == 0 {
        return None;
    }
    let meeting: Value = serde_json::from_slice(&read_plain(&dir, "meeting.json")?).ok()?;
    let made_by = meeting.pointer("/madeWith/transcript/service").and_then(Value::as_str);
    if text(&meeting, "source") != Some("file-upload") || text(&meeting, "addedAt").is_none() || made_by != Some("arvid-platform") {
        return None;
    }
    let want = ending(text(&meeting, "soundFile")?)?;
    match sound_names(&dir)?.as_slice() {
        [] => {}
        [(sound, true)] if sound.strip_prefix("audio_source.") == Some(want.as_str()) && fs::symlink_metadata(dir.join(sound)).ok()?.is_file() => {
            fs::remove_file(dir.join(sound)).ok()?;
        }
        _ => return None,
    }
    mark["soundGone"] = Value::Bool(true);
    let (tmp, path) = (dir.join(format!("{MARK}.tmp")), dir.join(MARK));
    // A leftover of an earlier cut-off write is Arvid's own name; a link of that name is removed, never written through.
    let _ = fs::remove_file(&tmp);
    let mut file = OpenOptions::new().write(true).create_new(true).open(&tmp).ok()?;
    let written = file.write_all(&serde_json::to_vec(&mark).ok()?).and_then(|_| file.sync_all());
    if written.is_err() || fs::rename(&tmp, &path).is_err() {
        let _ = fs::remove_file(&tmp);
        return None;
    }
    Some(())
}

/// Clears every finished added file under `events`, for the main window in Direct mode only.
pub(crate) fn clear_for(label: &str, direct: bool, events: &Path) -> Result<(), String> {
    allowed(label, direct)?;
    let Ok(entries) = fs::read_dir(events) else { return Ok(()) };
    for entry in entries.flatten() {
        if let Ok(name) = entry.file_name().into_string() {
            let _ = clear_folder(events, &name);
        }
    }
    Ok(())
}

/// Removes the copy of every added sound file whose transcript is written. Takes no argument: it names no folder.
#[tauri::command]
pub async fn added_sounds_clear(window: tauri::Window) -> Result<(), String> {
    let docs = window.app_handle().path().document_dir().map_err(|_| "no_sound")?;
    let events = events_dir(&docs, identity::BUILD);
    let label = window.label().to_string();
    let direct = direct_mode::on();
    tauri::async_runtime::spawn_blocking(move || clear_for(&label, direct, &events)).await.map_err(|_| "no_sound".to_string())?
}
