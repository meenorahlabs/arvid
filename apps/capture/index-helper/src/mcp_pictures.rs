//! The door's pictures: the picture files in a meeting's folder, listed anew on every call, and `get_picture`. This is
//! the only file of the door that touches a meeting folder. A name is opened only when the very listing just made
//! holds it; links are never listed or followed; nothing is written, renamed or deleted. A JPEG or PNG over 1 MiB is
//! sent as its smaller copy, `.thumbnails/<file>.jpg`, which the scan's pass makes; the door only reads that copy.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde_json::{json, Value};

use crate::folder;
use crate::list;
use crate::mcp_meeting;
use crate::mcp_arvid::Asked;
use crate::mcp_team;
use crate::mcp_team_picture;
use crate::mcp_tools::{meeting, meta, Fail, Image, Sent};

/// Arvid's rule for meeting photos: the lead, then the people rule of Arvid's own photo description, the very file the
/// app's prompt takes its people bullet from (`picture_rules/photo.txt`). A macro so `INSTRUCTIONS` can `concat!` it.
macro_rules! photo_line {
    () => {
        concat!(
            "Arvid's rule for meeting photos, which you keep to whenever you describe or discuss one: ",
            include_str!("picture_rules/photo.txt")
        )
    };
}
pub(crate) use photo_line;

/// Arvid's rule for meeting screenshots, from `picture_rules/screenshot.txt`, the file the app's screenshot prompt
/// takes its people bullet from.
const SCREENSHOT_LINE: &str = concat!(
    "Arvid's rule for meeting screenshots, which you keep to whenever you describe or discuss one: ",
    include_str!("picture_rules/screenshot.txt")
);

const fn has_cr(b: &[u8]) -> bool {
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'\r' {
            return true;
        }
        i += 1;
    }
    false
}
// A CRLF checkout would change the prompt bytes that the meeting server's digest checks.
const _: () = assert!(
    !has_cr(include_bytes!("picture_rules/photo.txt")) && !has_cr(include_bytes!("picture_rules/screenshot.txt")),
    "a picture rule file holds a carriage return"
);

/// The rule that goes with a picture of this kind: a screenshot's, otherwise a photo's.
pub(crate) fn rule_for(kind: &str) -> &'static str {
    if kind == "screenshot" { SCREENSHOT_LINE } else { photo_line!() }
}

/// The largest picture sent as an image, in bytes of the original.
pub const PICTURE_MAX_BYTES: usize = 1_048_576;

/// Followed by the picture's path.
pub const PICTURE_UNREADABLE: &str =
    "This picture could not be opened from the meeting's folder on this computer. Open it from the folder: ";

pub(crate) fn not_found_picture(file: &str) -> String {
    format!("The meeting has no picture {file}. Use get_meeting to see its pictures.")
}

fn too_large(path: &str) -> String {
    format!("This picture is larger than {PICTURE_MAX_BYTES} bytes, too large to send. Open it from the folder: {path}")
}

fn other_format(path: &str) -> String {
    format!("This picture is not a JPEG, PNG, GIF or WebP file, so it is not sent. Open it from the folder: {path}")
}

/// The checked inputs of `get_picture`: the meeting id and the picture's name.
pub fn check(args: &Value) -> Result<(String, String), String> {
    let (mut id, mut file) = (None, None);
    for (key, v) in args.as_object().into_iter().flatten() {
        match key.as_str() {
            "meeting_id" => id = Some(mcp_meeting::text("meeting_id", v)?),
            "file" => file = Some(mcp_meeting::text("file", v)?),
            other => return Err(format!("{other}: not an input of this tool")),
        }
    }
    Ok((id.ok_or("meeting_id: required")?, file.ok_or("file: required")?))
}

/// `photo_` + one or more ASCII digits + `.` + one or more ASCII letters or digits, nothing else (AIDX's rule).
fn is_photo(name: &str) -> bool {
    let Some((stem, ext)) = name.strip_prefix("photo_").and_then(|r| r.split_once('.')) else { return false };
    !stem.is_empty() && stem.bytes().all(|b| b.is_ascii_digit()) && !ext.is_empty() && ext.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// What a listing found: no folder at all, a folder that cannot be listed, or the pictures (name, bytes) in name order.
enum Listing {
    NoFolder,
    Unreadable,
    Files(PathBuf, Vec<(String, u64)>),
}

/// The meeting folder's pictures now; `Files` carries the resolved folder.
fn listing(conn: &Connection, id: &str) -> Listing {
    let Some(events) = meta(conn, "events") else { return Listing::NoFolder };
    let events = PathBuf::from(events);
    match fs::symlink_metadata(events.join(id)) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Listing::NoFolder,
        Err(_) => return Listing::Unreadable,
        Ok(_) => {}
    }
    let Some(dir) = folder::resolve(&events, id) else { return Listing::Unreadable };
    let Ok(rd) = fs::read_dir(&dir) else { return Listing::Unreadable };
    let mut files: Vec<(String, u64)> = rd
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok().filter(|n| is_photo(n))?;
            let m = fs::symlink_metadata(e.path()).ok().filter(|m| m.file_type().is_file())?;
            Some((name, m.len()))
        })
        .collect();
    files.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    Listing::Files(dir, files)
}

/// The index's kind and description of each picture: the first `visual` passage (by line) naming the file.
pub(crate) fn index_pictures(conn: &Connection, id: &str) -> rusqlite::Result<BTreeMap<String, (String, Option<String>)>> {
    let mut stmt = conn.prepare(
        "SELECT photo, visual_kind, body FROM passages WHERE meeting_id = ?1 AND source = 'visual' AND photo IS NOT NULL ORDER BY line_start",
    )?;
    let rows = stmt.query_map([id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?))
    })?;
    let mut out = BTreeMap::new();
    for row in rows {
        let (file, kind, body) = row?;
        out.entry(file).or_insert((kind.unwrap_or_else(|| "photo".into()), body));
    }
    Ok(out)
}

fn entry(file: &str, known: &BTreeMap<String, (String, Option<String>)>, bytes: Option<u64>) -> Value {
    let (kind, description) = known.get(file).cloned().unwrap_or_else(|| ("photo".into(), None));
    json!({"file": file, "kind": kind, "description": description, "bytes": bytes})
}

/// Whether the meeting is a colleague's: its pictures are in the company's storage, never in a folder here.
fn colleague(row: &Value) -> bool {
    row["mine"].as_bool() == Some(false)
}

/// `get_meeting`'s pictures: the folder's files now, or, when the folder cannot be listed, the index's names without
/// sizes. A colleague's meeting lists only the pictures the index describes, with no size and no folder read.
pub fn for_meeting(conn: &Connection, id: &str) -> rusqlite::Result<Vec<Value>> {
    let known = index_pictures(conn, id)?;
    if list::meeting_row(conn, id).is_ok_and(|r| colleague(&r)) {
        return Ok(known.keys().map(|n| entry(n, &known, None)).collect());
    }
    Ok(match listing(conn, id) {
        Listing::Files(_, files) => files.iter().map(|(n, b)| entry(n, &known, Some(*b))).collect(),
        _ => known.keys().map(|n| entry(n, &known, None)).collect(),
    })
}

/// The standard base64 alphabet, with padding.
pub(crate) fn base64(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (u32::from(c[0]) << 16) | (u32::from(*c.get(1).unwrap_or(&0)) << 8) | u32::from(*c.get(2).unwrap_or(&0));
        out.push(A[((n >> 18) & 63) as usize] as char);
        out.push(A[((n >> 12) & 63) as usize] as char);
        out.push(if c.len() > 1 { A[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if c.len() > 2 { A[(n & 63) as usize] as char } else { '=' });
    }
    out
}

/// The image type of a file name's extension (ASCII case ignored), when the door sends it.
fn mime(file: &str) -> Option<&'static str> {
    match file.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

/// The smaller copy of the picture `name` in `dir`, `.thumbnails/<name>.jpg`, when it can be sent: `.thumbnails` a real
/// folder, the copy a regular file not older than the picture and at most 1 MiB. Any other case is `None`.
fn smaller_copy(dir: &Path, name: &str) -> Option<Vec<u8>> {
    let t = dir.join(".thumbnails");
    if !fs::symlink_metadata(&t).ok()?.file_type().is_dir() {
        return None;
    }
    let c = t.join(format!("{name}.jpg"));
    let meta = fs::symlink_metadata(&c).ok()?;
    if !meta.file_type().is_file() || meta.len() > PICTURE_MAX_BYTES as u64 {
        return None;
    }
    let original = fs::symlink_metadata(dir.join(name)).ok()?;
    if meta.modified().ok()? < original.modified().ok()? {
        return None;
    }
    let mut data = Vec::new();
    File::open(&c).ok()?.take(PICTURE_MAX_BYTES as u64 + 1).read_to_end(&mut data).ok()?;
    (data.len() <= PICTURE_MAX_BYTES).then_some(data)
}

/// `get_picture`; in team mode (`root`) its answer says who recorded the meeting and when the team's meetings were
/// last fetched. A colleague's id outside team mode is no meeting. `ask` fetches a colleague's picture by the
/// meeting's id and the picture's name.
pub fn get_picture(conn: &Connection, id: &str, file: &str, root: Option<&Path>, ask: &dyn Fn(&str, &str) -> Asked) -> Result<Sent, Fail> {
    if mcp_team::hidden(root, id) {
        return Err(Fail::NotFound(mcp_meeting::not_found_meeting(id)));
    }
    let (mut body, items, image, rule) = picture(conn, id, file, ask)?;
    if let (Some(row), Some(m)) = (root.and_then(|_| list::meeting_row(conn, id).ok()), body.as_object_mut()) {
        mcp_team::mark(root, &row, m);
        mcp_team::stamp(conn, root, m);
    }
    Ok((body, items, image, rule))
}

fn picture(conn: &Connection, id: &str, file: &str, ask: &dyn Fn(&str, &str) -> Asked) -> Result<Sent, Fail> {
    let Some(found) = list::get_meeting(conn, id)? else { return Err(Fail::NotFound(mcp_meeting::not_found_meeting(id))) };
    if colleague(&found["meeting"]) {
        return mcp_team_picture::team_picture(conn, id, file, ask);
    }
    let Some(events) = meta(conn, "events") else { return Err(Fail::NotFound(not_found_picture(file))) };
    let path = Path::new(&events).join(id).join(file).to_string_lossy().into_owned();
    let (dir, files) = match listing(conn, id) {
        Listing::NoFolder => return Err(Fail::NotFound(not_found_picture(file))),
        Listing::Unreadable => return Err(Fail::Unreadable(path)),
        Listing::Files(dir, files) => (dir, files),
    };
    let Some((name, bytes)) = files.iter().find(|(n, _)| n == file) else { return Err(Fail::NotFound(not_found_picture(file))) };
    let known = index_pictures(conn, id)?;
    let (kind, description) = known.get(file).cloned().unwrap_or_else(|| ("photo".into(), None));
    let rule = rule_for(&kind);
    let mut head = meeting(conn, &found["meeting"]);
    head.remove("length_min");
    head.insert("file".into(), json!(file));
    head.insert("kind".into(), json!(kind));
    head.insert("description".into(), json!(description));
    let path_answer = |bytes: u64, reason: &str, message: String| -> Result<Sent, Fail> {
        let mut b = head.clone();
        b.insert("bytes".into(), json!(bytes));
        b.insert("path".into(), json!(path));
        b.insert("reason".into(), json!(reason));
        b.insert("message".into(), json!(message));
        Ok((Value::Object(b), 1, None, Some(rule)))
    };
    let Some(mime) = mime(file) else { return path_answer(*bytes, "format", other_format(&path)) };
    if *bytes > PICTURE_MAX_BYTES as u64 {
        if mime == "image/jpeg" || mime == "image/png" {
            if let Some(copy) = smaller_copy(&dir, name) {
                let mut b = head.clone();
                b.insert("bytes".into(), json!(bytes));
                b.insert("mime_type".into(), json!("image/jpeg"));
                b.insert("path".into(), json!(path));
                b.insert("preview".into(), json!(true));
                b.insert("preview_bytes".into(), json!(copy.len()));
                let image: Image = (base64(&copy), "image/jpeg");
                return Ok((Value::Object(b), 1, Some(image), Some(rule)));
            }
        }
        return path_answer(*bytes, "too_large", too_large(&path));
    }
    let mut data = Vec::new();
    let read = File::open(dir.join(name)).and_then(|f| f.take(PICTURE_MAX_BYTES as u64 + 1).read_to_end(&mut data));
    if read.is_err() {
        return Err(Fail::Unreadable(path.clone()));
    }
    if data.len() > PICTURE_MAX_BYTES {
        return path_answer(data.len() as u64, "too_large", too_large(&path));
    }
    head.insert("bytes".into(), json!(data.len()));
    head.insert("mime_type".into(), json!(mime));
    let image: Image = (base64(&data), mime);
    Ok((Value::Object(head), 1, Some(image), Some(rule)))
}
