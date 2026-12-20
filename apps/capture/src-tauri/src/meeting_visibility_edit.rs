//! The byte edit of `visibility` in meeting.json, with the scanner of `meeting_name_edit.rs`: the file is read as JSON
//! under the rename's version rule, the member's own value is replaced, or the member is put in after `schemaVersion`
//! (first when there is none) in the file's own spacing. Every other byte stays, the file's first byte stays where it
//! was, and the result is parsed again and must equal the old object in everything but `visibility`.

use serde_json::Value;

use crate::meeting_name::Refused;
use crate::meeting_name_edit::{insert, parse_meeting, remove, scan};

const KEY: &str = "visibility";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Visibility {
    Team,
    Private,
}

impl Visibility {
    pub(crate) fn word(self) -> &'static str {
        match self {
            Visibility::Team => "team",
            Visibility::Private => "private",
        }
    }

    /// Exactly the two words, nothing trimmed or folded.
    pub(crate) fn from_word(w: &str) -> Option<Visibility> {
        match w {
            "team" => Some(Visibility::Team),
            "private" => Some(Visibility::Private),
            _ => None,
        }
    }
}

fn without_visibility(v: &Value) -> Value {
    let mut v = v.clone();
    if let Some(o) = v.as_object_mut() {
        o.remove(KEY);
    }
    v
}

/// The file's bytes with no top-level `visibility` member, for a copy that must arrive Private and never be sent: the
/// member is taken out with one comma, every other byte stays. A file without it comes back byte for byte.
pub(crate) fn drop_visibility(bytes: &[u8]) -> Result<Vec<u8>, Refused> {
    let old = match serde_json::from_slice::<Value>(bytes) {
        Ok(v) if v.is_object() => v,
        _ => {
            let word = KEY.as_bytes();
            return if bytes.windows(word.len()).any(|w| w == word) { Err(Refused::Damaged) } else { Ok(bytes.to_vec()) };
        }
    };
    let s = scan(bytes).ok_or(Refused::Failed)?;
    let own: Vec<usize> = (0..s.members.len()).filter(|&i| s.members[i].key == KEY).collect();
    let i = match own.as_slice() {
        [] => return Ok(bytes.to_vec()),
        [i] => *i,
        _ => return Err(Refused::Damaged),
    };
    let out = remove(bytes, &s.members, i);
    let new = serde_json::from_slice::<Value>(&out).map_err(|_| Refused::Failed)?;
    if !new.is_object() || new != without_visibility(&old) {
        return Err(Refused::Failed);
    }
    Ok(out)
}

/// The file's bytes with `visibility` as asked. The same raw value gives the same bytes.
pub(crate) fn with_visibility(bytes: &[u8], v: Visibility) -> Result<Vec<u8>, Refused> {
    let old = parse_meeting(bytes)?;
    let s = scan(bytes).ok_or(Refused::Failed)?;
    let own: Vec<usize> = (0..s.members.len()).filter(|&i| s.members[i].key == KEY).collect();
    if own.len() > 1 || (own.len() == 1 && !old.get(KEY).is_some_and(Value::is_string)) {
        return Err(Refused::Damaged);
    }
    let value = format!("\"{}\"", v.word());
    let out = match own.first() {
        Some(&i) => {
            let m = &s.members[i];
            if &bytes[m.val_start..m.val_end] == value.as_bytes() {
                return Ok(bytes.to_vec());
            }
            [&bytes[..m.val_start], value.as_bytes(), &bytes[m.val_end..]].concat()
        }
        None => insert(bytes, &s, KEY, &value),
    };
    let new = serde_json::from_slice::<Value>(&out).map_err(|_| Refused::Failed)?;
    if !new.is_object() || without_visibility(&new) != without_visibility(&old) || new.get(KEY).and_then(Value::as_str) != Some(v.word()) {
        return Err(Refused::Failed);
    }
    Ok(out)
}
