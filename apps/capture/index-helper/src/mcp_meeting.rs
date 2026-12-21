//! `get_meeting` and `read_meeting` for the door: one meeting answered from the index alone. Ids and file names are
//! looked up in the index with `=`, never joined into a path; no meeting folder is opened here.

use std::path::Path;
use std::sync::OnceLock;

use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};

use crate::list;
use crate::mcp_pictures;
use crate::mcp_team;
use crate::mcp_tools::{local, meeting, meta, Answer, Fail, MAX_TEXT_BYTES};
use crate::passages::{self, Source};

/// The most characters the summaries of `get_meeting` hold together.
const MAX_SUMMARY_CHARS: usize = 8_000;
/// Lines of `read_meeting` when `to_line` is left out, and the most for any call.
const DEFAULT_LINES: u64 = 200;
const MAX_LINES: u64 = 400;

/// The checked inputs of `read_meeting`.
pub struct Read {
    id: String,
    file: String,
    from: Option<u64>,
    to: Option<u64>,
}

/// A text input of 1 to 255 characters.
pub(crate) fn text(name: &str, v: &Value) -> Result<String, String> {
    match v.as_str().filter(|s| (1..=255).contains(&s.chars().count())) {
        Some(s) => Ok(s.to_string()),
        None => Err(format!("{name}: 1 to 255 characters")),
    }
}

/// A line number: a whole number from 1.
fn line(name: &str, v: &Value) -> Result<u64, String> {
    v.as_u64().filter(|n| *n >= 1).ok_or_else(|| format!("{name}: a whole number from 1"))
}

pub fn check_get(args: &Value) -> Result<String, String> {
    let mut id = None;
    for (key, v) in args.as_object().into_iter().flatten() {
        match key.as_str() {
            "meeting_id" => id = Some(text("meeting_id", v)?),
            other => return Err(format!("{other}: not an input of this tool")),
        }
    }
    id.ok_or_else(|| "meeting_id: required".into())
}

pub fn check_read(args: &Value) -> Result<Read, String> {
    let (mut id, mut file, mut from, mut to) = (None, None, None, None);
    for (key, v) in args.as_object().into_iter().flatten() {
        match key.as_str() {
            "meeting_id" => id = Some(text("meeting_id", v)?),
            "file" => file = Some(text("file", v)?),
            "from_line" => from = Some(line("from_line", v)?),
            "to_line" => to = Some(line("to_line", v)?),
            other => return Err(format!("{other}: not an input of this tool")),
        }
    }
    let id = id.ok_or("meeting_id: required")?;
    let file = file.ok_or("file: required")?;
    if let (Some(f), Some(t)) = (from, to) {
        if t < f {
            return Err("to_line: not before from_line".into());
        }
    }
    Ok(Read { id, file, from, to })
}

/// The two letters (or more) of the person's language: the text before `_`, `.` or `@` of the first non-empty of
/// `LC_ALL`, `LC_MESSAGES`, `LANG`; `C` and `POSIX` name none. Read once.
fn language() -> Option<&'static str> {
    static LANG: OnceLock<Option<String>> = OnceLock::new();
    LANG.get_or_init(|| {
        let set = ["LC_ALL", "LC_MESSAGES", "LANG"].iter().find_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty()))?;
        let lang = set.split(['_', '.', '@']).next().unwrap_or("");
        (!lang.is_empty() && lang != "C" && lang != "POSIX").then(|| lang.to_string())
    })
    .as_deref()
}

/// The summaries, the person's language first, then English, then the rest in name order, whole while the running
/// total stays within 8,000 characters; the first that would pass it is cut to the whole lines that fit, the rest are
/// left out. The second value is whether anything was cut or left out.
fn summaries(conn: &Connection, id: &str, files: &[Value]) -> rusqlite::Result<(Vec<Value>, bool)> {
    let mut names: Vec<(&str, &str)> = files
        .iter()
        .filter(|f| f["source"] == json!(Source::Summary))
        .filter_map(|f| Some((f["name"].as_str()?, f["lang"].as_str().unwrap_or(""))))
        .collect();
    let rank = |lang: &str| if Some(lang) == language() { 0 } else if lang == "en" { 1 } else { 2 };
    names.sort_by_key(|(_, lang)| rank(lang));
    let (mut out, mut total, mut cut) = (Vec::new(), 0usize, false);
    for (name, lang) in names {
        let body: Option<String> =
            conn.query_row("SELECT text FROM files WHERE meeting_id = ?1 AND name = ?2", [id, name], |r| r.get(0)).optional()?;
        let body = body.unwrap_or_default();
        let whole: String = passages::lines(&body).iter().map(|l| format!("{l}\n")).collect();
        let chars = whole.chars().count();
        if total + chars <= MAX_SUMMARY_CHARS {
            total += chars;
            out.push(json!({"file": name, "lang": lang, "text": whole}));
            continue;
        }
        cut = true;
        let mut part = String::new();
        for l in passages::lines(&body) {
            let n = l.chars().count() + 1;
            if total + part.chars().count() + n > MAX_SUMMARY_CHARS {
                break;
            }
            part.push_str(l);
            part.push('\n');
        }
        if !part.is_empty() {
            out.push(json!({"file": name, "lang": lang, "text": part}));
        }
        break;
    }
    Ok((out, cut))
}

/// One meeting by id. `root` is the team folder in team mode: the answer then says who recorded the meeting and when the
/// team's meetings were last fetched, and outside it a colleague's id is no meeting.
pub fn get_meeting(conn: &Connection, id: &str, root: Option<&Path>, notice: Option<&str>) -> Answer {
    let found = list::get_meeting(conn, id)?.filter(|_| !mcp_team::hidden(root, id));
    let Some(found) = found else { return Err(Fail::NotFound(not_found_meeting(id))) };
    let row = &found["meeting"];
    let files = found["files"].as_array().cloned().unwrap_or_default();
    let (mut summaries, cut) = summaries(conn, id, &files)?;
    let mut b = meeting(conn, row);
    if let Some(text) = notice {
        b.insert("plugin_update".into(), json!(text));
    }
    mcp_team::mark(root, row, &mut b);
    mcp_team::stamp(conn, root, &mut b);
    b.insert("index_updated".into(), local(conn, meta(conn, "last_read_at").and_then(|s| s.parse().ok())));
    b.insert("unreadable_meetings".into(), crate::mcp_tools::unreadable_meetings(conn));
    b.insert("ended".into(), row["ended"].clone());
    b.insert("kind".into(), row["kind"].clone());
    b.insert("topic".into(), found["topic"].clone());
    b.insert("references".into(), found["references"].clone());
    b.insert("people".into(), found["people"].clone());
    b.insert(
        "folder".into(),
        meta(conn, "events")
            .filter(|_| row["mine"].as_bool() != Some(false))
            .map_or(Value::Null, |e| Value::String(Path::new(&e).join(id).to_string_lossy().into_owned())),
    );
    let listed: Vec<Value> = files.iter().map(|f| json!({"file": f["name"], "source": f["source"], "lang": f["lang"]})).collect();
    b.insert("files".into(), json!(listed));
    b.insert("photos".into(), row["photos"].clone());
    b.insert("screenshots".into(), row["screenshots"].clone());
    b.insert("summaries".into(), json!(summaries));
    if cut {
        b.insert("summaries_cut".into(), json!(true));
    }
    // The 8,000 characters can be more than the byte cap in some scripts: the answer without pictures is brought
    // within it by taking whole lines off the end of the summaries.
    b.insert("pictures".into(), json!([]));
    while serde_json::to_string(&b).map_or(0, |s| s.len()) > MAX_TEXT_BYTES {
        let Some(last) = summaries.last_mut() else { break };
        let text = last["text"].as_str().unwrap_or("").trim_end_matches('\n');
        let kept = text.rfind('\n').map_or("", |i| &text[..=i]).to_string();
        if kept.is_empty() {
            summaries.pop();
        } else {
            last["text"] = json!(kept);
        }
        b.insert("summaries".into(), json!(summaries));
        b.insert("summaries_cut".into(), json!(true));
    }
    // The pictures go last and are left off the end while the answer would pass the byte cap.
    let all = mcp_pictures::for_meeting(conn, id)?;
    let mut n = all.len();
    b.insert("pictures".into(), json!(all));
    while n > 0 && serde_json::to_string(&b).map_or(0, |s| s.len()) > MAX_TEXT_BYTES {
        n -= 1;
        b.insert("pictures".into(), json!(&all[..n]));
        b.insert("cut".into(), json!(true));
    }
    Ok((Value::Object(b), 1))
}

pub(crate) fn not_found_meeting(id: &str) -> String {
    format!("No meeting with the id {id}. Use search_meetings or list_meetings to find it.")
}

fn not_found_file(file: &str) -> String {
    format!("The meeting has no file {file}. Use get_meeting to see its files.")
}

/// Lines of one file of a meeting; `root` as for `get_meeting`.
pub fn read_meeting(conn: &Connection, r: &Read, root: Option<&Path>) -> Answer {
    let found = list::get_meeting(conn, &r.id)?.filter(|_| !mcp_team::hidden(root, &r.id));
    let Some(found) = found else { return Err(Fail::NotFound(not_found_meeting(&r.id))) };
    let listed = found["files"].as_array().into_iter().flatten().any(|f| f["name"] == r.file.as_str());
    let body: Option<String> = if listed {
        conn.query_row("SELECT text FROM files WHERE meeting_id = ?1 AND name = ?2", [&r.id, &r.file], |x| x.get(0)).optional()?
    } else {
        None
    };
    let Some(body) = body else { return Err(Fail::NotFound(not_found_file(&r.file))) };
    let all = passages::lines(&body);
    let total = all.len() as u64;
    let from = r.from.unwrap_or(1);
    if from > total.max(1) {
        return Err(Fail::Invalid(format!("from_line: not past the file's last line, {total}")));
    }
    let last = r.to.unwrap_or(from + DEFAULT_LINES - 1).min(from + MAX_LINES - 1).min(total);
    let candidates: Vec<String> = (from..=last).map(|n| format!("{n}\t{}", all[(n - 1) as usize])).collect();
    let source = found["files"].as_array().into_iter().flatten().find(|f| f["name"] == r.file.as_str()).map(|f| f["source"].clone());
    let head = |n: usize| -> Value {
        let sent = from - 1 + n as u64;
        let mut b = meeting(conn, &found["meeting"]);
        b.remove("length_min");
        mcp_team::mark(root, &found["meeting"], &mut b);
        mcp_team::stamp(conn, root, &mut b);
        b.insert("file".into(), json!(r.file));
        b.insert("source".into(), source.clone().unwrap_or(Value::Null));
        b.insert("from_line".into(), json!(from));
        b.insert("to_line".into(), json!(sent));
        b.insert("total_lines".into(), json!(total));
        b.insert("lines".into(), json!(&candidates[..n]));
        if sent < total {
            b.insert("next_from_line".into(), json!(sent + 1));
        }
        Value::Object(b)
    };
    // The most lines whose answer stays within the byte cap: an estimate from the line sizes, then the real size.
    let (mut n, mut used) = (0, 0usize);
    for l in &candidates {
        used += serde_json::to_string(l).map_or(0, |s| s.len()) + 1;
        if used > MAX_TEXT_BYTES {
            break;
        }
        n += 1;
    }
    n = n.max(1).min(candidates.len());
    let mut body = head(n);
    while body.to_string().len() > MAX_TEXT_BYTES && n > 1 {
        n -= 1;
        body = head(n);
    }
    Ok((body, n))
}
