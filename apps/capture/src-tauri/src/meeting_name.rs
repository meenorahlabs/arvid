//! Renaming a meeting afterwards: `meeting_name_get` hands the main window the meeting's own `name` from its
//! meeting.json, `meeting_name_set` changes it. The edit is on the file's bytes (`meeting_name_edit.rs`); the write is
//! one at a time, whole or not at all: a temporary file in the same folder is made new (an old one or a link of that
//! name is removed first, never followed), written and synced, then renamed over meeting.json, which before each try
//! is read again and must still be what was edited. Any failure removes the temporary file and leaves meeting.json as
//! it was. Only the main window may ask. Nothing is logged.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use tauri::{Manager, Window};

use crate::identity;
use crate::index::events_dir;
use crate::meeting_name_edit::{name_of, parse_meeting};
use crate::meeting_storage::resolve_folder;
use crate::panel::MAIN_LABEL;

pub(crate) use crate::meeting_name_edit::with_name;

const FILE: &str = "meeting.json";
const TEMP: &str = "meeting.json.tmp";
const RENAME_TRIES: usize = 5;
const RENAME_WAIT: Duration = Duration::from_millis(100);
pub(crate) static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Refused {
    WrongWindow,
    NoDetails,
    Damaged,
    Newer,
    BadName,
    BadVisibility,
    NoTeam,
    Failed,
}

impl Refused {
    /// The word the window switches on.
    pub(crate) fn word(self) -> &'static str {
        match self {
            Refused::WrongWindow => "wrong_window",
            Refused::NoDetails => "no_details",
            Refused::Damaged => "damaged",
            Refused::Newer => "newer",
            Refused::BadName => "bad_name",
            Refused::BadVisibility => "bad_visibility",
            Refused::NoTeam => "no_team",
            Refused::Failed => "failed",
        }
    }
}

/// The two steps a test may take over: what happens once the temporary file is written, and the rename itself.
pub(crate) struct Steps<'a> {
    pub after_temp: &'a dyn Fn(),
    pub rename: &'a dyn Fn(&Path, &Path) -> io::Result<()>,
}

/// meeting.json of a meeting: its folder is one plain name directly in `events`, the file a regular file (never a link).
pub(crate) fn read_details(events: &Path, id: &str) -> Result<(PathBuf, PathBuf, Vec<u8>, fs::Permissions), Refused> {
    let folder = resolve_folder(events, id).map_err(|_| Refused::NoDetails)?;
    let path = folder.join(FILE);
    let meta = fs::symlink_metadata(&path).map_err(|_| Refused::NoDetails)?;
    if !meta.file_type().is_file() {
        return Err(Refused::NoDetails);
    }
    let bytes = fs::read(&path).map_err(|_| Refused::Failed)?;
    Ok((folder, path, bytes, meta.permissions()))
}

pub(crate) fn own_name(events: &Path, id: &str) -> Result<Option<String>, Refused> {
    let (_, _, bytes, _) = read_details(events, id)?;
    Ok(name_of(&parse_meeting(&bytes)?))
}

pub(crate) fn set_name(events: &Path, id: &str, name: &str) -> Result<(), Refused> {
    set_name_with(events, id, name, &Steps { after_temp: &|| {}, rename: &|from, to| fs::rename(from, to) })
}

pub(crate) fn set_name_with(events: &Path, id: &str, name: &str, steps: &Steps) -> Result<(), Refused> {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let (folder, path, old, perms) = read_details(events, id)?;
    let new = with_name(&old, Some(name))?;
    if new == old {
        return Ok(());
    }
    // A read-only file could not be renamed over on Windows, and its copy could not be removed again.
    if perms.readonly() {
        return Err(Refused::Failed);
    }
    let temp = folder.join(TEMP);
    let done = write_over(&temp, &path, &old, &new, &perms, steps);
    if done.is_err() {
        let _ = fs::remove_file(&temp);
    }
    done
}

pub(crate) fn write_over(temp: &Path, path: &Path, old: &[u8], new: &[u8], perms: &fs::Permissions, steps: &Steps) -> Result<(), Refused> {
    let failed = |_: io::Error| Refused::Failed;
    if fs::symlink_metadata(temp).is_ok() {
        fs::remove_file(temp).map_err(failed)?;
    }
    let mut file = OpenOptions::new().write(true).create_new(true).open(temp).map_err(failed)?;
    file.write_all(new).map_err(failed)?;
    file.sync_all().map_err(failed)?;
    drop(file);
    fs::set_permissions(temp, perms.clone()).map_err(failed)?;
    (steps.after_temp)();
    for attempt in 1..=RENAME_TRIES {
        // Before every try: another program may have written the file since it was read.
        // A read that fails while the file is still a regular file means it is held: that uses up the try.
        let held = match fs::symlink_metadata(path) {
            Ok(m) if m.file_type().is_file() => match fs::read(path) {
                Ok(now) if now == old => false,
                Ok(_) => return Err(Refused::Failed),
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(Refused::Failed),
                Err(_) => true,
            },
            _ => return Err(Refused::Failed),
        };
        if !held && (steps.rename)(temp, path).is_ok() {
            return Ok(());
        }
        if attempt < RENAME_TRIES {
            std::thread::sleep(RENAME_WAIT);
        }
    }
    Err(Refused::Failed)
}

pub(crate) fn main_window_only(label: &str) -> Result<(), Refused> {
    if label == MAIN_LABEL { Ok(()) } else { Err(Refused::WrongWindow) }
}

pub(crate) fn get_for(label: &str, events: &Path, id: &str) -> Result<Option<String>, Refused> {
    main_window_only(label)?;
    own_name(events, id)
}

pub(crate) fn set_for(label: &str, events: &Path, id: &str, name: &str) -> Result<(), Refused> {
    main_window_only(label)?;
    set_name(events, id, name)
}

pub(crate) fn events_of(window: &Window) -> Result<PathBuf, Refused> {
    let docs = window.app_handle().path().document_dir().map_err(|_| Refused::Failed)?;
    Ok(events_dir(&docs, identity::BUILD))
}

#[tauri::command]
pub async fn meeting_name_get(window: Window, id: String) -> Result<Option<String>, String> {
    let label = window.label().to_string();
    main_window_only(&label).map_err(|r| r.word().to_string())?;
    let events = events_of(&window).map_err(|r| r.word().to_string())?;
    tauri::async_runtime::spawn_blocking(move || get_for(&label, &events, &id))
        .await
        .map_err(|_| Refused::Failed.word().to_string())?
        .map_err(|r| r.word().to_string())
}

#[tauri::command]
pub async fn meeting_name_set(window: Window, id: String, name: String) -> Result<(), String> {
    let label = window.label().to_string();
    main_window_only(&label).map_err(|r| r.word().to_string())?;
    let events = events_of(&window).map_err(|r| r.word().to_string())?;
    tauri::async_runtime::spawn_blocking(move || set_for(&label, &events, &id, &name))
        .await
        .map_err(|_| Refused::Failed.word().to_string())?
        .map_err(|r| r.word().to_string())
}
