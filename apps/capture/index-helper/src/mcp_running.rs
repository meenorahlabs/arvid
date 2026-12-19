//! The running meeting, as Arvid keeps it in `running-meeting.json` beside the index file while a meeting runs:
//! `{"version": 1, "meeting_id", "started_at", "alive_at"}`, `alive_at` renewed every minute. The door only reads it:
//! it counts as running when it is whole, plain, small and fresh. Nothing here writes, renames or removes a file.

use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde_json::{json, Map, Value};

use crate::folder::{self, parse_iso_ms, plain_name};
use crate::list::{list_meetings, ListQuery};
use crate::mcp_tools::{db, local, meeting, meta, unreadable_meetings, Answer, MAX_TEXT_BYTES};

pub const RUNNING_FILE: &str = "running-meeting.json";
/// The oldest `alive_at` that still counts, in ms before now.
pub const STALE_MS: i64 = 180_000;
/// The furthest `alive_at` ahead of now that still counts, in ms.
pub const AHEAD_MS: i64 = 60_000;
/// The most bytes of the file that are read.
pub const MAX_BYTES: u64 = 4_096;

/// The running meeting: its folder's name and its start in ms.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Running {
    pub meeting_id: String,
    pub started_ms: i64,
}

/// Where the file is: in the index file's own folder.
pub fn running_path(index: &Path) -> Option<PathBuf> {
    index.parent().map(|p| p.join(RUNNING_FILE))
}

/// The running meeting, or `None` for every other case: no file, not a regular file, over `MAX_BYTES`, not the one
/// JSON object of the format, a plain name or a time that does not read, or an `alive_at` out of range.
pub fn running(index: &Path, now_ms: i64) -> Option<Running> {
    let path = running_path(index)?;
    let meta = fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(&path).ok()?.take(MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_BYTES {
        return None;
    }
    let v: Value = serde_json::from_slice(&bytes).ok()?;
    let o = v.as_object()?;
    if o.get("version")?.as_i64()? != 1 {
        return None;
    }
    let meeting_id = o.get("meeting_id")?.as_str().filter(|id| plain_name(id))?;
    let started_ms = parse_iso_ms(o.get("started_at")?.as_str()?)?;
    let alive = o.get("alive_at")?.as_i64()?;
    if alive < now_ms - STALE_MS || alive > now_ms + AHEAD_MS {
        return None;
    }
    Some(Running { meeting_id: meeting_id.to_string(), started_ms })
}

/// The file of a meeting folder that holds what the person types in the meeting, and no other name is read.
pub const NOTES_FILE: &str = "notes.txt";
/// The most bytes of the notes that are kept.
pub const NOTES_READ_MAX: usize = 12_000;

/// Reads at most `NOTES_READ_MAX` bytes and one more from `from`. Past `NOTES_READ_MAX` the bytes are cut to their last
/// line break (none: nothing) and the flag is true; otherwise the bytes as they came and false.
pub fn read_capped(from: &mut dyn Read) -> std::io::Result<(Vec<u8>, bool)> {
    let mut bytes = Vec::new();
    from.take(NOTES_READ_MAX as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() <= NOTES_READ_MAX {
        return Ok((bytes, false));
    }
    bytes.truncate(NOTES_READ_MAX);
    let keep = bytes.iter().rposition(|b| *b == b'\n').map_or(0, |p| p + 1);
    bytes.truncate(keep);
    Ok((bytes, true))
}

#[cfg(unix)]
fn links(m: &fs::Metadata) -> u64 {
    std::os::unix::fs::MetadataExt::nlink(m)
}

#[cfg(not(unix))]
fn links(_: &fs::Metadata) -> u64 {
    1
}

/// The notes of a running meeting's folder: `Some((text, cut))`, or `None` when the folder's file is not plain.
fn notes_of(folder: &Path) -> Option<(String, bool)> {
    let path = folder.join(NOTES_FILE);
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some((String::new(), false)),
        Ok(m) if m.file_type().is_file() && links(&m) == 1 => {}
        _ => return None,
    }
    let (bytes, cut) = read_capped(&mut File::open(&path).ok()?).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<String> = crate::passages::lines(&text).iter().enumerate().map(|(i, l)| format!("{}\t{l}", i + 1)).collect();
    Some((lines.join("\n"), cut))
}

/// Puts `notes` (and `notes_cut` when cut) into the answer, dropping whole lines from the end until the serialized
/// answer is within `MAX_TEXT_BYTES`.
fn put_notes(b: &mut Map<String, Value>, text: &str, mut cut: bool) {
    let mut lines: Vec<&str> = if text.is_empty() { Vec::new() } else { text.split('\n').collect() };
    let fits = |b: &mut Map<String, Value>, lines: &[&str], cut: bool| {
        b.insert("notes".into(), json!(lines.join("\n")));
        if cut {
            b.insert("notes_cut".into(), json!(true));
        }
        Value::Object(b.clone()).to_string().len() <= MAX_TEXT_BYTES
    };
    if !fits(b, &lines, cut) {
        cut = true;
        // An estimate from the line sizes first, then the real size.
        b.insert("notes".into(), json!(""));
        b.insert("notes_cut".into(), json!(true));
        let base = Value::Object(b.clone()).to_string().len();
        let (mut n, mut used) = (0, base);
        for (i, l) in lines.iter().enumerate() {
            used += serde_json::to_string(l).map_or(0, |s| s.len() - 2) + usize::from(i > 0) * 2;
            if used > MAX_TEXT_BYTES {
                break;
            }
            n += 1;
        }
        lines.truncate(n);
        while !fits(b, &lines, cut) && !lines.is_empty() {
            lines.pop();
        }
    }
    if !cut {
        b.remove("notes_cut");
    }
}

/// `get_running_meeting`: the running meeting from `running-meeting.json`, or the index's latest meeting. A running
/// meeting whose folder is there also carries its notes, read now.
pub fn answer(conn: &Connection, index: &Path, now_ms: i64, resolve: &dyn Fn(&Path, &str) -> Option<PathBuf>) -> Answer {
    let mut b = Map::new();
    let Some(r) = running(index, now_ms) else {
        let q = json!({"sort": "date", "order": "desc", "filters": {}, "limit": 1, "offset": 0});
        let found = list_meetings(conn, &db(ListQuery::from_params(&q))?)?;
        let latest = found["meetings"].as_array().and_then(|m| m.first()).map(|row| {
            let m = meeting(conn, row);
            json!({"meeting_id": m["meeting_id"], "title": m["title"], "date": m["date"], "ended": row["ended"]})
        });
        let items = usize::from(latest.is_some());
        b.insert("running".into(), json!(false));
        b.insert("latest".into(), latest.unwrap_or(Value::Null));
        b.insert("index_updated".into(), local(conn, meta(conn, "last_read_at").and_then(|s| s.parse().ok())));
        b.insert("unreadable_meetings".into(), unreadable_meetings(conn));
        return Ok((Value::Object(b), items));
    };
    let events = meta(conn, "events");
    let title = crate::list::meeting_row(conn, &r.meeting_id)
        .ok()
        .and_then(|row| row["title"].as_str().map(str::to_string))
        .unwrap_or_else(|| folder::title_from_name(&r.meeting_id));
    b.insert("running".into(), json!(true));
    b.insert("meeting_id".into(), json!(r.meeting_id));
    b.insert("title".into(), json!(title));
    b.insert("started".into(), local(conn, Some(r.started_ms)));
    b.insert("folder".into(), events.as_deref().map_or(Value::Null, |e| json!(Path::new(e).join(&r.meeting_id).to_string_lossy())));
    b.insert("index_updated".into(), local(conn, meta(conn, "last_read_at").and_then(|s| s.parse().ok())));
    b.insert("unreadable_meetings".into(), unreadable_meetings(conn));
    let missing = events
        .as_deref()
        .is_some_and(|e| std::fs::symlink_metadata(Path::new(e).join(&r.meeting_id)).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound));
    if missing {
        b.insert("starting".into(), json!(true));
    } else if let Some(folder) = events.as_deref().and_then(|e| resolve(Path::new(e), &r.meeting_id)) {
        if let Some((text, cut)) = notes_of(&folder) {
            put_notes(&mut b, &text, cut);
        }
    }
    Ok((Value::Object(b), 1))
}
