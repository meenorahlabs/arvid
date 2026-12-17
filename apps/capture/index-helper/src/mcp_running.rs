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
use crate::mcp_tools::{db, local, meeting, meta, unreadable_meetings, Answer};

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

/// `get_running_meeting`: the running meeting from `running-meeting.json`, or the index's latest meeting.
pub fn answer(conn: &Connection, index: &Path, now_ms: i64) -> Answer {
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
    }
    Ok((Value::Object(b), 1))
}
