//! Copy my meetings from Arvid (Arvid Staging only): production Arvid's meeting folders copied into Arvid Staging's
//! own events folder. Arvid's folder is only read: nothing is written, renamed, changed or removed there, and the copy
//! removes nothing anywhere. A meeting is written whole into a hidden `.<name>.part` folder and renamed into place only
//! when that folder holds exactly the files just written, so a list never shows half a meeting. A name Arvid Staging
//! already has is left as it is and counted.

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use std::sync::{Mutex, TryLockError};
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::Manager;

use crate::index::{self, IndexState, Why};
use crate::shell::ShellState;
use crate::{edition_settings, identity, panel};
use crate::meeting_name::Refused;
use crate::meeting_storage::{plan, resolve_folder};
use crate::meeting_visibility_edit;

/// The 30 days of "The last 30 days".
pub(crate) const SPAN_SECS: i64 = 30 * 24 * 60 * 60;

/// How far back the copy reaches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Since {
    Last30Days,
    All,
}

/// The choice as the window words it: exactly `30d` or `all`.
pub(crate) fn since_of(word: Option<&str>) -> Result<Since, &'static str> {
    match word {
        Some("30d") => Ok(Since::Last30Days),
        Some("all") => Ok(Since::All),
        _ => Err("wrong_since"),
    }
}

/// What a copy did, counted per meeting that took part.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize)]
pub(crate) struct Counts {
    pub copied: u32,
    pub here: u32,
    pub failed: u32,
}

fn language_ok(lang: &str) -> bool {
    (1..=16).contains(&lang.len()) && lang.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// The text files the meetings list reads, as the index helper's `passages::file_kind` names them: the four fixed
/// names, and a summary or a translation with a language of 1 to 16 ASCII letters, digits or `-`.
pub(crate) fn passage_name(name: &str) -> bool {
    if matches!(name, "assistant-notes.txt" | "transcript.txt" | "notes.txt" | "visual.txt") {
        return true;
    }
    ["summary_", "translated_"].iter().any(|p| name.strip_prefix(p).and_then(|r| r.strip_suffix(".txt")).is_some_and(language_ok))
}

/// The photos the meetings list counts, as the index helper's folder reader names them: `photo_`, one or more ASCII
/// digits, a dot (the first one), then one or more ASCII letters or digits.
pub(crate) fn photo_name(name: &str) -> bool {
    let Some((digits, ext)) = name.strip_prefix("photo_").and_then(|r| r.split_once('.')) else {
        return false;
    };
    !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) && !ext.is_empty() && ext.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// The files of a meeting folder that are copied, and no other.
pub(crate) fn file_allowed(name: &str) -> bool {
    matches!(name, "meeting.json" | "import.json") || passage_name(name) || photo_name(name)
}

/// Whether these `meeting.json` bytes may be written here: the uploader reads them as neither Team nor Private.
pub(crate) fn safe_to_write(meeting_json: &[u8]) -> bool {
    let text = String::from_utf8_lossy(meeting_json);
    !plan::shared_with_team(&text) && !plan::kept_private(&text)
}

/// A file made or truncated, and all of it written.
pub(crate) fn write_whole(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    fs::write(path, bytes)
}

/// Copy production's meetings into this build's own events folder.
pub(crate) fn copy_meetings(from_events: &Path, to_events: &Path, now: i64, since: Since) -> Result<Counts, &'static str> {
    copy_with(from_events, to_events, now, since, &mut |p: &Path, b: &[u8]| write_whole(p, b), &meeting_visibility_edit::drop_visibility)
}

/// The copy with its two actions passed in: the write of one file and the edit of `meeting.json`.
pub(crate) fn copy_with(
    from_events: &Path,
    to_events: &Path,
    now: i64,
    since: Since,
    write: &mut dyn FnMut(&Path, &[u8]) -> std::io::Result<()>,
    edit: &dyn Fn(&[u8]) -> Result<Vec<u8>, Refused>,
) -> Result<Counts, &'static str> {
    let entries = match fs::read_dir(from_events) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err("none"),
        Err(_) => return Err("unreadable"),
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| fs::symlink_metadata(from_events.join(n)).is_ok_and(|m| m.is_dir()) && resolve_folder(from_events, n).is_ok())
        .collect();
    names.sort();
    if names.is_empty() {
        return Err("none");
    }
    if since == Since::Last30Days {
        names.retain(|n| started_recently(&from_events.join(n), now));
        if names.is_empty() {
            return Err("noneRecent");
        }
    }
    let mut counts = Counts::default();
    for name in &names {
        if fs::symlink_metadata(to_events.join(name)).is_ok() {
            counts.here += 1;
            continue;
        }
        match copy_one(&from_events.join(name), to_events, name, write, edit) {
            Ok(true) => counts.copied += 1,
            Ok(false) => counts.here += 1,
            Err(()) => counts.failed += 1,
        }
    }
    Ok(counts)
}

/// Whether a meeting folder started at or after the press less the span. No `meeting.json` that is a regular file, or no
/// readable time, and it takes no part.
fn started_recently(folder: &Path, now: i64) -> bool {
    let file = folder.join("meeting.json");
    let Ok(meta) = fs::symlink_metadata(&file) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    let Some(mtime) = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64) else {
        return false;
    };
    let Ok(bytes) = fs::read(&file) else {
        return false;
    };
    plan::started_at(&String::from_utf8_lossy(&bytes), mtime) >= now - SPAN_SECS
}

/// One meeting: `Ok(true)` copied, `Ok(false)` the name turned up before the rename, `Err` could not be copied.
fn copy_one(
    source: &Path,
    to_events: &Path,
    name: &str,
    write: &mut dyn FnMut(&Path, &[u8]) -> std::io::Result<()>,
    edit: &dyn Fn(&[u8]) -> Result<Vec<u8>, Refused>,
) -> Result<bool, ()> {
    let mut files: Vec<String> = fs::read_dir(source)
        .map_err(|_| ())?
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| file_allowed(n) && fs::symlink_metadata(source.join(n)).is_ok_and(|m| m.is_file()))
        .collect();
    files.sort();
    let mut edited = None;
    if files.iter().any(|f| f == "meeting.json") {
        let bytes = fs::read(source.join("meeting.json")).map_err(|_| ())?;
        let out = edit(&bytes).map_err(|_| ())?;
        if !safe_to_write(&out) {
            return Err(());
        }
        edited = Some(out);
    }
    fs::create_dir_all(to_events).map_err(|_| ())?;
    let part = to_events.join(format!(".{name}.part"));
    fs::create_dir_all(&part).map_err(|_| ())?;
    for f in &files {
        let bytes = match (&edited, f.as_str()) {
            (Some(out), "meeting.json") => out.clone(),
            _ => fs::read(source.join(f)).map_err(|_| ())?,
        };
        write(&part.join(f), &bytes).map_err(|_| ())?;
    }
    let held: BTreeSet<String> = fs::read_dir(&part)
        .map_err(|_| ())?
        .map(|e| e.map(|e| e.file_name().to_string_lossy().into_owned()))
        .collect::<Result<_, _>>()
        .map_err(|_| ())?;
    if held != files.iter().cloned().collect::<BTreeSet<String>>() {
        return Err(());
    }
    if fs::symlink_metadata(to_events.join(name)).is_ok() {
        return Ok(false);
    }
    fs::rename(&part, to_events.join(name)).map_err(|_| ())?;
    Ok(true)
}

/// Only Arvid Staging with its settings line on offers and runs the copy.
pub(crate) fn copy_on(build: identity::Build, line: bool) -> bool {
    build == identity::Build::Staging && line
}

/// What reaches the window: one word, or the three counts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(untagged)]
pub(crate) enum Answer {
    Word(&'static str),
    Counts(Counts),
}

/// Whether the copy is offered in this window; the main window only.
pub(crate) fn offered_call(label: &str, build: identity::Build, line: bool) -> Result<bool, &'static str> {
    if label != panel::MAIN_LABEL {
        return Err("wrong_window");
    }
    Ok(copy_on(build, line))
}

/// One press: the window, the build and line, the choice, a running meeting, one copy at a time, then the copy and
/// the one fresh scan it asks for. One log line per call, words and counts only.
pub(crate) fn run_call(
    label: &str,
    build: identity::Build,
    line: bool,
    since: Option<&str>,
    busy: bool,
    one: &Mutex<()>,
    copy: &mut dyn FnMut(Since) -> Result<Counts, &'static str>,
    scan: &mut dyn FnMut(),
    log: &mut dyn FnMut(&str),
) -> Result<Answer, &'static str> {
    if label != panel::MAIN_LABEL {
        log("arvid copy: wrong_window");
        return Err("wrong_window");
    }
    if !copy_on(build, line) {
        log("arvid copy: off");
        return Ok(Answer::Word("off"));
    }
    let s = match since_of(since) {
        Ok(s) => s,
        Err(w) => {
            log("arvid copy: wrong_since");
            return Err(w);
        }
    };
    if busy {
        log("arvid copy: busy");
        return Ok(Answer::Word("busy"));
    }
    let _guard = match one.try_lock() {
        Ok(g) => g,
        Err(TryLockError::Poisoned(p)) => p.into_inner(),
        Err(TryLockError::WouldBlock) => {
            log("arvid copy: running");
            return Ok(Answer::Word("running"));
        }
    };
    let span = if s == Since::All { "all" } else { "30d" };
    match copy(s) {
        Err(w) => {
            log(&format!("arvid copy: since={span} {w}"));
            Ok(Answer::Word(w))
        }
        Ok(c) => {
            if c.copied > 0 {
                scan();
            }
            log(&format!("arvid copy: since={span} copied={} here={} failed={}", c.copied, c.here, c.failed));
            Ok(Answer::Counts(c))
        }
    }
}

/// Whether this build offers the copy. Main window only.
#[tauri::command]
pub async fn arvid_copy_offered(window: tauri::Window) -> Result<bool, String> {
    let label = window.label().to_string();
    offered_call(&label, identity::BUILD, edition_settings::copy_from_arvid(identity::BUILD)).map_err(String::from)
}

/// Copies production Arvid's meetings into this build's own folder, one copy at a time. Main window only.
#[tauri::command]
pub async fn arvid_copy_run(app: tauri::AppHandle, window: tauri::Window, since: Option<String>) -> Result<Answer, String> {
    static ONE: Mutex<()> = Mutex::new(());
    let label = window.label().to_string();
    let line = edition_settings::copy_from_arvid(identity::BUILD);
    let busy = app.state::<ShellState>().any_busy();
    tauri::async_runtime::spawn_blocking(move || {
        let docs = app.path().document_dir();
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64);
        let mut copy = |s: Since| match &docs {
            Ok(docs) => copy_meetings(&docs.join(identity::OPEN_MEETINGS_ROOT).join("events"), &index::events_dir(docs, identity::BUILD), now, s),
            Err(_) => Err("unreadable"),
        };
        let mut scan = || {
            if let Some(sup) = app.try_state::<IndexState>().and_then(|s| s.get().cloned()) {
                let _ = sup.fresh_scan(Why::Copy);
            }
        };
        let mut say = |l: &str| eprintln!("{l}");
        run_call(&label, identity::BUILD, line, since.as_deref(), busy, &ONE, &mut copy, &mut scan, &mut say)
    })
    .await
    .unwrap_or(Err("failed"))
    .map_err(String::from)
}
