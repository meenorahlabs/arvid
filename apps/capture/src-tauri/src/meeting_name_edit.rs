//! The byte edit of `name` in meeting.json. The file is first read as JSON with the same version rule as the meetings
//! index helper (`index-helper/src/folder.rs`, `read_meeting`: keep the two in step). A small scanner then finds the
//! top-level members of the already valid text, and only the name's own place changes: its value is replaced, the
//! member is put in after `schemaVersion` (first when there is none) in the file's own spacing, or it is taken out
//! with one comma. Every other byte stays. The result is parsed again and must equal the old object in everything but
//! `name` before it is handed back.

use serde_json::Value;

use crate::meeting_name::Refused;

const MAX_NAME_CHARS: usize = 300;

pub(crate) struct Member {
    pub(crate) key_start: usize,
    pub(crate) key_end: usize,
    pub(crate) val_start: usize,
    pub(crate) val_end: usize,
    pub(crate) key: String,
}

pub(crate) struct Scan {
    pub(crate) open: usize,
    pub(crate) members: Vec<Member>,
}

fn skip_ws(b: &[u8], mut i: usize) -> usize {
    while matches!(b.get(i), Some(b' ' | b'\t' | b'\n' | b'\r')) {
        i += 1;
    }
    i
}

/// The index after the string that opens at `start`.
fn string_end(b: &[u8], start: usize) -> Option<usize> {
    let mut i = start + 1;
    loop {
        match *b.get(i)? {
            b'"' => return Some(i + 1),
            b'\\' => i += 2,
            _ => i += 1,
        }
    }
}

/// The index after the value that starts at `start`.
fn value_end(b: &[u8], start: usize) -> Option<usize> {
    match *b.get(start)? {
        b'"' => string_end(b, start),
        b'{' | b'[' => {
            let (mut depth, mut i) = (0usize, start);
            loop {
                match *b.get(i)? {
                    b'"' => i = string_end(b, i)?,
                    b'{' | b'[' => {
                        depth += 1;
                        i += 1;
                    }
                    b'}' | b']' => {
                        depth -= 1;
                        i += 1;
                        if depth == 0 {
                            return Some(i);
                        }
                    }
                    _ => i += 1,
                }
            }
        }
        _ => {
            let mut i = start;
            while !matches!(b.get(i), None | Some(b',' | b'}' | b']' | b' ' | b'\t' | b'\n' | b'\r')) {
                i += 1;
            }
            Some(i)
        }
    }
}

pub(crate) fn scan(b: &[u8]) -> Option<Scan> {
    let open = skip_ws(b, 0);
    if *b.get(open)? != b'{' {
        return None;
    }
    let (mut i, mut members) = (open + 1, Vec::new());
    loop {
        i = skip_ws(b, i);
        if *b.get(i)? == b'}' {
            return Some(Scan { open, members });
        }
        let key_start = i;
        let key_end = string_end(b, i)?;
        let key = serde_json::from_slice::<String>(&b[key_start..key_end]).ok()?;
        i = skip_ws(b, key_end);
        if *b.get(i)? != b':' {
            return None;
        }
        let val_start = skip_ws(b, i + 1);
        let val_end = value_end(b, val_start)?;
        members.push(Member { key_start, key_end, val_start, val_end, key });
        i = skip_ws(b, val_end);
        match *b.get(i)? {
            b',' => i += 1,
            b'}' => return Some(Scan { open, members }),
            _ => return None,
        }
    }
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::trim).filter(|t| !t.is_empty()).map(String::from)
}

/// The file as an object, or why it cannot be renamed.
pub(crate) fn parse_meeting(bytes: &[u8]) -> Result<Value, Refused> {
    let v = serde_json::from_slice::<Value>(bytes).map_err(|_| Refused::Damaged)?;
    if !v.is_object() {
        return Err(Refused::Damaged);
    }
    if text(&v, "source").as_deref() == Some("ask") {
        return Err(Refused::NoDetails);
    }
    match v.get("schemaVersion") {
        None => Ok(v),
        Some(n) => match n.as_u64() {
            Some(1 | 2) => Ok(v),
            Some(3..) => Err(Refused::Newer),
            _ => Err(Refused::Damaged),
        },
    }
}

/// The meeting's own name: trimmed, none when missing, blank or not text.
pub(crate) fn name_of(v: &Value) -> Option<String> {
    text(v, "name")
}

/// The member `key` with `value` (JSON text) put in after `schemaVersion`, first when there is none, in the file's spacing.
pub(crate) fn insert(b: &[u8], s: &Scan, key: &str, value: &str) -> Vec<u8> {
    let ms = &s.members;
    let colon: &[u8] = ms.first().map_or(b":", |m| &b[m.key_end..m.val_start]);
    let member = [format!("\"{key}\"").as_bytes(), colon, value.as_bytes()].concat();
    let version = ms.iter().position(|m| m.key == "schemaVersion");
    let gap = |i: usize| &b[ms[i].val_end..ms[i + 1].key_start];
    let sep: Vec<u8> = match version {
        Some(v) if v + 1 < ms.len() => gap(v).to_vec(),
        _ if ms.len() >= 2 => gap(0).to_vec(),
        _ if ms.len() == 1 => [b",", &b[s.open + 1..ms[0].key_start]].concat(),
        _ => Vec::new(),
    };
    let (at, put) = match version {
        Some(v) => (ms[v].val_end, [sep, member].concat()),
        None if ms.is_empty() => (s.open + 1, member),
        None => (ms[0].key_start, [member, sep].concat()),
    };
    [&b[..at], &put, &b[at..]].concat()
}

pub(crate) fn remove(b: &[u8], ms: &[Member], i: usize) -> Vec<u8> {
    let (from, to) = if ms.len() == 1 {
        (ms[i].key_start, ms[i].val_end)
    } else if i + 1 < ms.len() {
        (ms[i].key_start, ms[i + 1].key_start)
    } else {
        (ms[i - 1].val_end, ms[i].val_end)
    };
    [&b[..from], &b[to..]].concat()
}

fn without_name(v: &Value) -> Value {
    let mut v = v.clone();
    if let Some(o) = v.as_object_mut() {
        o.remove("name");
    }
    v
}

/// The file's bytes with `name` as asked (trimmed; none or blank takes it out). The same name gives the same bytes.
pub(crate) fn with_name(bytes: &[u8], name: Option<&str>) -> Result<Vec<u8>, Refused> {
    let want = name.map(str::trim).filter(|n| !n.is_empty());
    if let Some(n) = want {
        if n.chars().count() > MAX_NAME_CHARS || n.chars().any(char::is_control) {
            return Err(Refused::BadName);
        }
    }
    let old = parse_meeting(bytes)?;
    let s = scan(bytes).ok_or(Refused::Failed)?;
    let named: Vec<usize> = (0..s.members.len()).filter(|&i| s.members[i].key == "name").collect();
    if named.len() > 1 {
        return Err(Refused::Damaged);
    }
    if name_of(&old).as_deref() == want {
        return Ok(bytes.to_vec());
    }
    let out = match (named.first(), want) {
        (Some(&i), Some(n)) => {
            let m = &s.members[i];
            [&bytes[..m.val_start], serde_json::to_string(n).map_err(|_| Refused::Failed)?.as_bytes(), &bytes[m.val_end..]].concat()
        }
        (Some(&i), None) => remove(bytes, &s.members, i),
        (None, Some(n)) => insert(bytes, &s, "name", &serde_json::to_string(n).map_err(|_| Refused::Failed)?),
        (None, None) => return Ok(bytes.to_vec()),
    };
    let new = serde_json::from_slice::<Value>(&out).map_err(|_| Refused::Failed)?;
    let named_ok = match want {
        Some(n) => new.get("name").and_then(Value::as_str) == Some(n),
        None => new.get("name").is_none(),
    };
    if !new.is_object() || without_name(&new) != without_name(&old) || !named_ok {
        return Err(Refused::Failed);
    }
    Ok(out)
}
