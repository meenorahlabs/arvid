//! The disk side of the uploader: which folder a name stands for, what a folder holds, its marker, and the first
//! time sync was configured on this computer.

use std::path::{Path, PathBuf};

use super::http::md5_and_len;
use super::plan;

/// `{ "since": <unix> }` in the app-data folder: when sync was first configured on this computer.
const SINCE_FILE: &str = "meeting-storage.json";

/// The folder a name under the events folder stands for: a plain name, and after `canonicalize` a directory that sits
/// directly in the events folder under that very name. A symlink or a junction that leads elsewhere fails here.
pub(crate) fn resolve_folder(events: &Path, name: &str) -> Result<PathBuf, String> {
    if !plan::folder_ok(name) {
        return Err("not a plain folder name".into());
    }
    let events = events.canonicalize().map_err(|_| "no events folder".to_string())?;
    let folder = events.join(name).canonicalize().map_err(|_| "no such folder".to_string())?;
    if folder.parent() != Some(events.as_path()) || folder.file_name().and_then(|n| n.to_str()) != Some(name) {
        return Err("outside the events folder".into());
    }
    Ok(folder)
}

/// The names of the folders directly under the events folder.
pub(super) fn folder_names(events: &Path) -> Vec<String> {
    std::fs::read_dir(events)
        .map(|rd| rd.filter_map(|e| e.ok()).filter(|e| e.file_type().map_or(false, |t| t.is_dir())).filter_map(|e| e.file_name().to_str().map(String::from)).collect())
        .unwrap_or_default()
}

pub(crate) fn read_since(dir: &Path) -> Option<i64> {
    let text = std::fs::read_to_string(dir.join(SINCE_FILE)).ok()?;
    serde_json::from_str::<serde_json::Value>(&text).ok()?["since"].as_i64()
}

/// `since`, written the first time it is asked for.
pub(crate) fn ensure_since(dir: &Path, now: i64) -> i64 {
    if let Some(s) = read_since(dir) {
        return s;
    }
    restart_since(dir, now);
    now
}

/// `since`, written whatever is there: a new connection starts counting from `now`.
pub(crate) fn restart_since(dir: &Path, now: i64) {
    let _ = std::fs::create_dir_all(dir);
    let tmp = dir.join(format!("{SINCE_FILE}.tmp"));
    if std::fs::write(&tmp, format!("{{ \"since\": {now} }}\n")).and_then(|_| std::fs::rename(&tmp, dir.join(SINCE_FILE))).is_err() {
        eprintln!("storage sync: the first-configured time could not be saved");
    }
}

/// The files of a folder that may go up, each with its md5. Only regular files: a link inside the folder is not followed.
pub(super) fn list_dir(folder: &Path) -> Result<Vec<(String, String)>, String> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(folder).map_err(|e| e.kind().to_string())? {
        let entry = entry.map_err(|e| e.kind().to_string())?;
        let Some(name) = entry.file_name().to_str().map(String::from) else { continue };
        if !plan::allowed(&name) || !entry.file_type().map_or(false, |t| t.is_file()) {
            continue;
        }
        if let Ok((md5, _)) = md5_and_len(&entry.path()) {
            out.push((name, md5));
        }
    }
    Ok(out)
}

pub(super) fn read_marker_file(folder: &Path) -> plan::Marker {
    std::fs::read_to_string(folder.join(plan::MARKER)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

pub(super) fn write_marker_file(folder: &Path, marker: &plan::Marker) -> Result<(), String> {
    let tmp = folder.join(format!("{}.tmp", plan::MARKER));
    // Temp file, then rename: a crash mid-write must never leave half a marker.
    let text = serde_json::to_string_pretty(marker).map_err(|e| e.to_string())? + "\n";
    std::fs::write(&tmp, text).and_then(|_| std::fs::rename(&tmp, folder.join(plan::MARKER))).map_err(|e| e.kind().to_string())
}

/// Removes the folder's own marker file: a regular file only, and a missing one is fine.
pub(super) fn remove_marker_file(folder: &Path) -> Result<(), String> {
    let path = folder.join(plan::MARKER);
    match std::fs::symlink_metadata(&path) {
        Ok(m) if m.is_file() => std::fs::remove_file(&path).map_err(|e| e.kind().to_string()),
        Ok(_) => Err("not-a-file".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.kind().to_string()),
    }
}

/// `meeting.json` as text with its modification time (unix seconds). A regular file only: a link to some other file is
/// not this meeting's record, so it cannot carry the mark.
pub(super) fn read_meeting_json(folder: &Path) -> Option<(String, i64)> {
    let path = folder.join("meeting.json");
    if !std::fs::symlink_metadata(&path).ok()?.is_file() {
        return None;
    }
    let text = std::fs::read_to_string(&path).ok()?;
    let mtime = std::fs::metadata(&path).and_then(|m| m.modified()).ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs() as i64;
    Some((text, mtime))
}
