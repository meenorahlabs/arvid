//! The meeting folders: which folders are meetings, their list fields, and the text of the files read for passages.
//! Everything under the events folder is opened read only.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::{Read, Result as IoResult};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::passages::{self, Passage, Source};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Live,
    Upload,
    Link,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Participant,
    Organizer,
    Attendee,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MeetingDate {
    /// Milliseconds since 1970, from `startedAt`.
    Utc(i64),
    /// `YYYY-MM-DD HH:MM:SS` local wall time from the folder name, without a zone.
    Local(String),
    /// The folder's modified time in milliseconds.
    Modified(i64),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Person {
    pub name: String,
    pub key: String,
    pub role: Role,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MeetingMeta {
    pub id: String,
    pub title: String,
    pub date: MeetingDate,
    pub length_s: Option<i64>,
    pub ended: bool,
    pub kind: Kind,
    pub account: bool,
    pub people: Vec<Person>,
    pub photos: u32,
    pub screenshots: u32,
    pub meta_ok: bool,
    pub topic: Option<String>,
    pub references: Option<String>,
    pub dual: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileStat {
    pub name: String,
    pub size: u64,
    pub mtime_ns: i64,
    pub text: String,
}

#[derive(Debug, Clone)]
pub struct MeetingRead {
    pub meta: MeetingMeta,
    pub passages: Vec<Passage>,
    pub files: Vec<FileStat>,
}

/// One plain folder name: not empty, no separator, colon or NUL, no `..`, not hidden.
pub fn plain_name(name: &str) -> bool {
    !name.is_empty() && !name.contains(['/', '\\', ':', '\0']) && !name.contains("..") && !name.starts_with('.')
}

/// The canonical folder of a meeting directly inside the canonical events folder.
pub fn resolve(events: &Path, name: &str) -> Option<PathBuf> {
    if !plain_name(name) {
        return None;
    }
    let root = events.canonicalize().ok()?;
    let dir = events.join(name).canonicalize().ok()?;
    let direct = dir.parent() == Some(root.as_path()) && dir.file_name() == Some(OsStr::new(name));
    (direct && dir.is_dir()).then_some(dir)
}

/// The names of the real plain folders under `events`, sorted. A `read_dir` error is returned as it is.
pub fn list_folders(events: &Path) -> IoResult<Vec<String>> {
    let mut names = Vec::new();
    for entry in fs::read_dir(events)? {
        let Ok(entry) = entry else { continue };
        let Some(name) = entry.file_name().to_str().map(str::to_string) else { continue };
        let is_dir = fs::symlink_metadata(entry.path()).is_ok_and(|m| m.file_type().is_dir());
        if plain_name(&name) && is_dir && resolve(events, &name).is_some() {
            names.push(name);
        }
    }
    names.sort();
    Ok(names)
}

fn is_file(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_file())
}

fn modified_ms(p: &Path) -> i64 {
    let t = fs::metadata(p).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok());
    t.map_or(0, |d| d.as_millis() as i64)
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

fn days_in_month(y: i64, m: i64) -> i64 {
    match m {
        2 if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// `YYYY-MM-DDTHH:MM:SS`, optional `.fff…`, then `Z` or `±HH:MM`, as milliseconds since 1970. Anything else is `None`.
pub fn parse_iso_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 20 || !s.is_ascii() || [(4, b'-'), (7, b'-'), (10, b'T'), (13, b':'), (16, b':')].iter().any(|&(i, c)| b[i] != c) {
        return None;
    }
    let num = |a: usize, z: usize| -> Option<i64> { s[a..z].bytes().all(|c| c.is_ascii_digit()).then(|| s[a..z].parse().ok())? };
    let (y, mo, d, h, mi, sec) = (num(0, 4)?, num(5, 7)?, num(8, 10)?, num(11, 13)?, num(14, 16)?, num(17, 19)?);
    if !(1..=12).contains(&mo) || d < 1 || d > days_in_month(y, mo) || h > 23 || mi > 59 || sec > 59 {
        return None;
    }
    let mut i = 19;
    let mut ms = 0;
    if b[i] == b'.' {
        let start = i + 1;
        i = start;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == start {
            return None;
        }
        let three: String = s[start..i].chars().chain(std::iter::repeat('0')).take(3).collect();
        ms = three.parse().ok()?;
    }
    let offset = match *b.get(i)? {
        b'Z' if i + 1 == b.len() => 0,
        sign @ (b'+' | b'-') if i + 6 == b.len() && b[i + 3] == b':' => {
            let (oh, om) = (num(i + 1, i + 3)?, num(i + 4, i + 6)?);
            if oh > 23 || om > 59 {
                return None;
            }
            (oh * 3600 + om * 60) * if sign == b'+' { 1 } else { -1 }
        }
        _ => return None,
    };
    Some((days_from_civil(y, mo, d) * 86_400 + h * 3600 + mi * 60 + sec - offset) * 1000 + ms)
}

/// The folder name's slug and its local date and time, from `<slug>_YYYY-MM-DD_HHMMSS` (or `_HHMM`).
fn name_parts(name: &str) -> (&str, Option<String>) {
    for (i, _) in name.match_indices('_') {
        let r = name[i + 1..].as_bytes();
        let digits = |a: usize, z: usize| r[a..z].iter().all(u8::is_ascii_digit);
        if r.len() >= 11 && digits(0, 4) && r[4] == b'-' && digits(5, 7) && r[7] == b'-' && digits(8, 10) && r[10] == b'_' {
            let t = &r[11..];
            let local = (t.len() == 6 || t.len() == 4) && t.iter().all(u8::is_ascii_digit);
            let two = |k: usize| std::str::from_utf8(&t[k..k + 2]).unwrap_or("00");
            let sec = if t.len() == 6 { two(4) } else { "00" };
            let ok = |s: &str, max: u32| s.parse::<u32>().is_ok_and(|v| v <= max);
            let date_ok = ok(&name[i + 6..i + 8], 12) && ok(&name[i + 9..i + 11], 31);
            let when = (local && date_ok && ok(two(0), 23) && ok(two(2), 59) && ok(sec, 59))
                .then(|| format!("{} {}:{}:{}", &name[i + 1..i + 11], two(0), two(2), sec));
            return (&name[..i], when);
        }
    }
    (name, None)
}

/// The title of a meeting that has no details: its folder name's slug, with spaces for the dashes.
pub fn title_from_name(name: &str) -> String {
    name_parts(name).0.replace('-', " ")
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str).map(str::trim).filter(|t| !t.is_empty())
}

fn photo_files(dir: &Path) -> u32 {
    let Ok(rd) = fs::read_dir(dir) else { return 0 };
    let is_photo = |name: &str| {
        let Some((stem, ext)) = name.strip_prefix("photo_").and_then(|r| r.split_once('.')) else { return false };
        !stem.is_empty() && stem.bytes().all(|b| b.is_ascii_digit()) && !ext.is_empty() && ext.bytes().all(|b| b.is_ascii_alphanumeric())
    };
    rd.flatten().filter(|e| e.file_name().to_str().is_some_and(is_photo) && is_file(&e.path())).count() as u32
}

fn people(v: &Value, cal: &Value) -> Vec<Person> {
    let mut out: Vec<Person> = Vec::new();
    let mut add = |name: &str, role: Role| {
        let name = name.trim();
        let key = name.to_lowercase();
        if !name.is_empty() && !out.iter().any(|p| p.key == key) {
            out.push(Person { name: name.to_string(), key, role });
        }
    };
    for n in v.get("participants").and_then(Value::as_str).unwrap_or("").split([',', ';', '\n', '\r']) {
        add(n, Role::Participant);
    }
    add(cal.get("organizer").and_then(Value::as_str).unwrap_or(""), Role::Organizer);
    for a in cal.get("attendees").and_then(Value::as_array).into_iter().flatten() {
        add(text(a, "name").or(text(a, "email")).unwrap_or(""), Role::Attendee);
    }
    out
}

type Parsed = (MeetingMeta, Vec<String>, HashMap<String, String>);

fn kind_of(dir: &Path, upload: bool) -> Kind {
    if upload {
        Kind::Upload
    } else if is_file(&dir.join("import.json")) {
        Kind::Link
    } else {
        Kind::Live
    }
}

fn from_json(dir: &Path, id: &str, v: &Value) -> Parsed {
    let (slug, local) = name_parts(id);
    let cal = v.get("calendarEvent").unwrap_or(&Value::Null);
    let started = text(v, "startedAt").and_then(parse_iso_ms);
    let ended_at = text(v, "endedAt").and_then(parse_iso_ms);
    let date = match (started, local) {
        (Some(ms), _) => MeetingDate::Utc(ms),
        (None, Some(l)) => MeetingDate::Local(l),
        (None, None) => MeetingDate::Modified(modified_ms(dir)),
    };
    let duration = v.get("durationSeconds").and_then(Value::as_f64).filter(|d| *d >= 0.0).map(|d| d.floor() as i64);
    let span = started.zip(ended_at).map(|(s, e)| e - s).filter(|d| *d >= 0).map(|d| d / 1000);
    let kind = kind_of(dir, text(v, "source") == Some("file-upload"));
    let mut kinds = HashMap::new();
    let (mut photos, mut screenshots) = (0, 0);
    if let Some(list) = v.get("visuals").and_then(Value::as_array) {
        for rec in list {
            let shot = text(rec, "kind") == Some("screenshot");
            if shot { screenshots += 1 } else { photos += 1 }
            if let Some(f) = text(rec, "file") {
                kinds.insert(f.to_string(), if shot { "screenshot" } else { "photo" }.to_string());
            }
        }
    } else {
        photos = photo_files(dir);
    }
    let own = |k: &str| text(v, k).map(str::to_string);
    let meta = MeetingMeta {
        id: id.to_string(),
        title: own("name").or_else(|| text(cal, "title").map(str::to_string)).unwrap_or_else(|| slug.replace('-', " ")),
        date,
        length_s: duration.or(span),
        ended: ended_at.is_some() || kind != Kind::Live,
        kind,
        account: is_file(&dir.join("arvid-account.json")),
        people: people(v, cal),
        photos,
        screenshots,
        meta_ok: true,
        topic: own("topic"),
        references: own("references"),
        dual: v.get("dual") == Some(&Value::Bool(true)),
    };
    let parts = [own("name"), own("topic"), own("participants"), own("references"), text(cal, "title").map(str::to_string)];
    (meta, parts.into_iter().flatten().collect(), kinds)
}

/// The meta of a folder with no usable `meeting.json`, from the folder name and the files.
fn from_name(dir: &Path, id: &str, meta_ok: bool) -> Parsed {
    let local = name_parts(id).1;
    let kind = kind_of(dir, false);
    let meta = MeetingMeta {
        id: id.to_string(),
        title: title_from_name(id),
        date: local.map_or_else(|| MeetingDate::Modified(modified_ms(dir)), MeetingDate::Local),
        length_s: None,
        ended: kind != Kind::Live,
        kind,
        account: is_file(&dir.join("arvid-account.json")),
        people: Vec::new(),
        photos: photo_files(dir),
        screenshots: 0,
        meta_ok,
        topic: None,
        references: None,
        dual: false,
    };
    (meta, Vec::new(), HashMap::new())
}

/// At most `cap` bytes, decoded with replacement characters. A file longer than `cap`, and a file Arvid adds to line
/// by line while a meeting runs (`line_wise`: the transcript, the translations and the assistant notes), is kept up to and including its
/// last line break; any other file is kept whole, its last line too when no line break follows it.
fn read_text(path: &Path, cap: usize, line_wise: bool) -> IoResult<String> {
    let mut buf = Vec::new();
    File::open(path)?.take(cap as u64 + 1).read_to_end(&mut buf)?;
    if line_wise || buf.len() > cap {
        buf.truncate(cap);
        buf.truncate(buf.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1));
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

fn read_files(dir: &Path, cap: usize, kinds: &HashMap<String, String>) -> IoResult<(Vec<FileStat>, Vec<Passage>)> {
    let mut names: Vec<String> = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let Some(name) = entry.file_name().to_str().map(str::to_string) else { continue };
        if passages::file_kind(&name).is_some() && is_file(&entry.path()) {
            names.push(name);
        }
    }
    names.sort();
    let (mut files, mut cut) = (Vec::new(), Vec::new());
    for name in names {
        let path = dir.join(&name);
        let meta = fs::metadata(&path)?;
        let mtime_ns = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos() as i64);
        let kind = passages::file_kind(&name);
        let line_wise = matches!(kind, Some((Source::Transcript | Source::Translation | Source::Assistant, _)));
        let text = read_text(&path, cap, line_wise)?;
        if let Some((source, lang)) = kind {
            cut.extend(passages::cut(&name, source, lang.as_deref(), &text, kinds));
        }
        files.push(FileStat { name, size: meta.len(), mtime_ns, text });
    }
    Ok((files, cut))
}

/// Reads one meeting folder, or `None` when it is not a meeting (neither a regular `meeting.json` nor `transcript.txt`,
/// or an Arvid Help ask).
pub fn read_meeting(dir: &Path, id: &str, previous: Option<&MeetingMeta>, text_cap: usize) -> IoResult<Option<MeetingRead>> {
    let json_path = dir.join("meeting.json");
    let has_json = is_file(&json_path);
    if !has_json && !is_file(&dir.join("transcript.txt")) {
        return Ok(None);
    }
    let mut json = None;
    if has_json {
        let mut bytes = Vec::new();
        File::open(&json_path)?.read_to_end(&mut bytes)?;
        json = serde_json::from_slice::<Value>(&bytes).ok().filter(Value::is_object);
        if json.as_ref().and_then(|v| text(v, "source")) == Some("ask") {
            return Ok(None);
        }
        // The format number: none, 1 and 2 are read; a whole number above 2 was saved by a newer Arvid; anything else
        // is a damaged details file, read like one that does not parse.
        if let Some(version) = json.as_ref().and_then(|v| v.get("schemaVersion")) {
            match version.as_u64() {
                Some(1 | 2) => {}
                Some(3..) => return Err(crate::outcomes::newer_format_error()),
                _ => json = None,
            }
        }
    }
    let (meta, mut parts, kinds) = match (&json, has_json, previous) {
        (Some(v), _, _) => from_json(dir, id, v),
        (None, true, Some(p)) => {
            let parts = [Some(p.title.clone()), p.topic.clone(), p.references.clone()].into_iter().flatten().collect();
            (MeetingMeta { meta_ok: false, ..p.clone() }, parts, HashMap::new())
        }
        (None, broken, None) => from_name(dir, id, !broken),
        (None, false, Some(_)) => from_name(dir, id, true),
    };
    let (files, cut) = read_files(dir, text_cap, &kinds)?;
    for f in files.iter().filter(|f| f.name == "transcript.txt") {
        parts.extend(passages::header_values(&f.text));
    }
    parts.push(name_parts(id).0.to_string());
    let mut all = vec![passages::title(&parts)];
    all.extend(cut);
    Ok(Some(MeetingRead { meta, passages: all, files }))
}
