//! `add_assistant_note`: the four inputs checked before anything is opened, which meeting the note belongs to, the
//! entry, and the fence around the door's one write (the append in `note_file.rs`, reached through the tool call's context). The
//! events folder is the index's own, the meeting folder comes from `folder::resolve`, and the file must be absent or a
//! regular file with one link, at most `MAX_FILE_BYTES` long. Nothing here makes a folder or touches another file.

use std::cell::Cell;
use std::fs;
use std::io;
use std::path::Path;

use rusqlite::Connection;
use serde_json::{json, Value};

use crate::list::meeting_row;
use crate::mcp_meeting::not_found_meeting;
use crate::mcp_tools::{meta, Answer, Ctx, Fail};
use crate::{folder, mcp_running};

pub use crate::passages::ASSISTANT_NOTES_FILE;

pub const MAX_HEADING: usize = 120;
pub const MAX_TEXT: usize = 800;
pub const MAX_SOURCES: usize = 3;
pub const MAX_SOURCE: usize = 300;
pub const MAX_FILE_BYTES: u64 = 262_144;

pub const HEADING_REQUIRED: &str = "heading: required. Give the note a short heading, at most 120 characters.";
pub const HEADING_TOO_LONG: &str = "Too long: shorten the heading to one line of at most 120 characters.";
pub const TEXT_REQUIRED: &str = "text: required. Give the most important points, at most 800 characters.";
pub const TEXT_TOO_LONG: &str = "Too long: shorten it to the most important points (at most 800 characters).";
pub const SOURCES_RULE: &str = "sources: at most 3, each one line of at most 300 characters.";
pub const ID_RULE: &str = "meeting_id: 1 to 255 characters";
pub const NO_RUNNING_MEETING: &str =
    "No meeting is running in Arvid. Ask the person which meeting to save it in; get_running_meeting names the latest one.";
pub const MEETING_STARTING: &str = "The meeting is still starting in Arvid. Try again in a moment.";
pub const NOTES_FULL: &str = "This meeting already holds as many assistant notes as it can. Nothing was saved.";
pub const NOT_SAVED: &str = "Arvid could not save the note in the meeting's folder. Nothing was saved.";
pub const PART_SAVED: &str = "Only part of the note was saved. Tell the person; do not save it again.";

/// A code and its whole sentence.
pub type Refusal = (&'static str, &'static str);

/// The checked inputs of one note.
pub struct Note {
    heading: String,
    text: String,
    sources: Vec<String>,
    meeting_id: Option<String>,
}

/// `Claude` or `Codex` for the client's name in any letter case (`claude` looked for first), else nothing.
pub fn assistant_name(client: Option<&str>) -> Option<&'static str> {
    let name = client?.to_lowercase();
    if name.contains("claude") {
        Some("Claude")
    } else if name.contains("codex") {
        Some("Codex")
    } else {
        None
    }
}

/// What a count from the append means: the whole buffer is saved, a part of it or none of it is not.
pub fn after_write(written: io::Result<usize>, len: usize) -> Result<(), Refusal> {
    match written {
        Ok(n) if n == len => Ok(()),
        Ok(n) if n > 0 => Err(("not_saved", PART_SAVED)),
        _ => Err(("not_saved", NOT_SAVED)),
    }
}

/// Lines end in `\n`, lose the white space at their ends, and the lines that are then empty go: the index's own
/// blank-line rule, so no saved line is one the index counts blank.
fn clean(text: &str) -> String {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    text.lines().map(str::trim_end).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n")
}

fn control(s: &str) -> bool {
    s.chars().any(|c| {
        (c.is_control() && c != '\n') || matches!(c, '\u{2028}' | '\u{2029}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
    })
}

/// The inputs of the tool, in the order of the rules; the first one broken is the answer.
pub fn check(args: &Value) -> Result<Note, (&'static str, String)> {
    let bad = |s: &str| ("invalid_arguments", s.to_string());
    let long = |s: &str| ("too_long", s.to_string());
    let get = |k: &str| args.get(k);
    let heading = get("heading").and_then(Value::as_str).map(str::trim).filter(|h| !h.is_empty()).ok_or_else(|| bad(HEADING_REQUIRED))?;
    if heading.chars().count() > MAX_HEADING || heading.contains(['\n', '\r']) {
        return Err(long(HEADING_TOO_LONG));
    }
    let text = clean(get("text").and_then(Value::as_str).unwrap_or_default());
    if text.is_empty() {
        return Err(bad(TEXT_REQUIRED));
    }
    if text.chars().count() > MAX_TEXT {
        return Err(long(TEXT_TOO_LONG));
    }
    let mut sources = Vec::new();
    if let Some(v) = get("sources") {
        let items = v.as_array().filter(|a| a.len() <= MAX_SOURCES).ok_or_else(|| bad(SOURCES_RULE))?;
        for item in items {
            let s = item.as_str().map(str::trim).filter(|s| (1..=MAX_SOURCE).contains(&s.chars().count()) && !s.contains(['\n', '\r']));
            sources.push(s.ok_or_else(|| bad(SOURCES_RULE))?.to_string());
        }
    }
    let meeting_id = match get("meeting_id") {
        None => None,
        Some(v) => Some(v.as_str().filter(|s| (1..=255).contains(&s.chars().count())).ok_or_else(|| bad(ID_RULE))?.to_string()),
    };
    let id = meeting_id.as_deref().unwrap_or_default();
    let inputs = [("heading", heading), ("text", text.as_str())];
    for (name, value) in inputs.into_iter().chain(sources.iter().map(|s| ("sources", s.as_str()))).chain([("meeting_id", id)]) {
        if control(value) {
            return Err(bad(&format!("{name}: no control characters.")));
        }
    }
    if let Some(key) = args.as_object().and_then(|o| o.keys().find(|k| !["heading", "text", "sources", "meeting_id"].contains(&k.as_str()))) {
        return Err(bad(&format!("{key}: not an input of this tool")));
    }
    Ok(Note { heading: heading.to_string(), text, sources, meeting_id: meeting_id.clone() })
}

fn refused(sentence: &'static str) -> Fail {
    Fail::Coded("not_saved", sentence)
}

/// A time in ms in the door's zone, in SQLite's `strftime` format.
fn local(conn: &Connection, ms: i64, format: &str) -> Result<String, Fail> {
    let sql = "SELECT strftime(?2, ?1 / 1000, 'unixepoch', 'localtime')";
    Ok(conn.query_row(sql, rusqlite::params![ms, format], |r| r.get::<_, String>(0))?)
}

/// The line breaks to put before an entry so it starts on a line of its own after a blank line: blank here is a line
/// with no characters or a lone `\r`, so a last line of white space is a line with text.
fn lead(existing: &[u8]) -> &'static str {
    if existing.is_empty() {
        return "";
    }
    if existing.last() != Some(&b'\n') {
        return "\n\n";
    }
    let body = String::from_utf8_lossy(&existing[..existing.len() - 1]);
    if body.rsplit('\n').next().is_some_and(|last| last.is_empty() || last == "\r") { "" } else { "\n" }
}

/// The size of the notes file, 0 when it is not there; the file must otherwise be a regular file with one link.
fn size_of(path: &Path) -> Option<u64> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Some(0),
        Ok(m) if m.file_type().is_file() && links(&m) == 1 => Some(m.len()),
        _ => None,
    }
}

#[cfg(unix)]
fn links(m: &fs::Metadata) -> u64 {
    std::os::unix::fs::MetadataExt::nlink(m)
}

#[cfg(not(unix))]
fn links(_: &fs::Metadata) -> u64 {
    1
}

/// Saves one note: picks the meeting, goes through the fence, adds the entry with one append. `moved` is set when the
/// meeting's folder resolves to another place after the write.
pub fn save(conn: &Connection, index: &Path, note: &Note, ctx: &Ctx, moved: &Cell<bool>) -> Answer {
    let running = mcp_running::running(index, ctx.now_ms);
    let (id, is_running) = match (&note.meeting_id, running) {
        (None, Some(r)) => (r.meeting_id, true),
        (None, None) => return Err(Fail::Coded("no_running_meeting", NO_RUNNING_MEETING)),
        (Some(id), Some(r)) if *id == r.meeting_id => (r.meeting_id, true),
        (Some(id), _) => (id.clone(), false),
    };
    let title = match meeting_row(conn, &id) {
        Ok(row) => row["title"].as_str().map(str::to_string),
        Err(rusqlite::Error::QueryReturnedNoRows) => None,
        Err(e) => return Err(Fail::Sql(e)),
    };
    if title.is_none() && !is_running {
        return Err(Fail::NotFound(not_found_meeting(&id)));
    }
    let title = title.unwrap_or_else(|| folder::title_from_name(&id));
    let events = meta(conn, "events").map(std::path::PathBuf::from).ok_or_else(|| refused(NOT_SAVED))?;
    if is_running && fs::symlink_metadata(events.join(&id)).is_err_and(|e| e.kind() == io::ErrorKind::NotFound) {
        return Err(Fail::Coded("meeting_starting", MEETING_STARTING));
    }
    let dir = (ctx.resolve)(&events, &id).ok_or_else(|| refused(NOT_SAVED))?;
    let path = dir.join(ASSISTANT_NOTES_FILE);
    let size = size_of(&path).ok_or_else(|| refused(NOT_SAVED))?;
    if size > MAX_FILE_BYTES {
        return Err(Fail::Coded("notes_full", NOTES_FULL));
    }
    let existing = if size == 0 { Vec::new() } else { fs::read(&path).map_err(|_| refused(NOT_SAVED))? };
    let when = local(conn, ctx.now_ms, if is_running { "%H:%M" } else { "%Y-%m-%d %H:%M" })?;
    let mut entry = match assistant_name(ctx.client) {
        Some(name) => format!("{when} · {name} · {}\n{}\n", note.heading, note.text),
        None => format!("{when} · {}\n{}\n", note.heading, note.text),
    };
    if !note.sources.is_empty() {
        entry.push_str(&format!("Sources: {}\n", note.sources.join(", ")));
    }
    entry.push('\n');
    let buffer = format!("{}{entry}", lead(&existing));
    after_write((ctx.append)(&path, buffer.as_bytes()), buffer.len()).map_err(|(code, sentence)| Fail::Coded(code, sentence))?;
    moved.set((ctx.resolve)(&events, &id).as_deref() != Some(dir.as_path()));
    Ok((json!({"saved": true, "meeting_id": id, "title": title, "entry": entry}), 1))
}
