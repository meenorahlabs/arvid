//! What a meeting folder uploads, decided in one place and in pure functions: which file names go up, in what
//! order, which of them changed since the last upload, whether a folder is this build's own, and whether the launch
//! sweep takes it. No file, network or clock is touched here.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The per-folder upload marker's name. Rust only: the open bundle must never contain the literal `sync.json`,
/// which this name contains. It is not on the closed sync's allowlist, and it is not on this one's either.
pub(crate) const MARKER: &str = "storage-sync.json";

fn lang_ok(l: &str) -> bool {
    let (primary, region) = match l.split_once('-') {
        Some((p, r)) => (p, Some(r)),
        None => (l, None),
    };
    (2..=3).contains(&primary.len())
        && primary.chars().all(|c| c.is_ascii_lowercase())
        && region.map_or(true, |r| (2..=4).contains(&r.len()) && r.chars().all(|c| c.is_ascii_alphabetic()))
}

fn photo(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("photo_") else { return false };
    let Some((digits, ext)) = rest.rsplit_once('.') else { return false };
    (2..=4).contains(&digits.len()) && digits.chars().all(|c| c.is_ascii_digit()) && matches!(ext, "jpg" | "png")
}

/// The names a meeting folder may upload: the record's text files and the photos. Never a sound file.
pub(crate) fn allowed(name: &str) -> bool {
    match name {
        "meeting.json" | "transcript.txt" | "notes.txt" | "visual.txt" => true,
        _ => {
            name.strip_prefix("summary_").and_then(|r| r.strip_suffix(".txt")).is_some_and(lang_ok)
                || photo(name)
        }
    }
}

/// Text first (the record itself, small), then photos, each tier sorted, so a pass cut short leaves the heavy files behind.
pub(crate) fn order(mut names: Vec<String>) -> Vec<String> {
    names.sort_by(|a, b| {
        let tier = |n: &str| if photo(n) { 1 } else { 0 };
        (tier(a), a).cmp(&(tier(b), b))
    });
    names
}

/// One plain name directly under the events folder: no separator, no `..`, not hidden.
pub(crate) fn folder_ok(name: &str) -> bool {
    !name.is_empty() && !name.contains(['/', '\\', ':', '\0']) && !name.contains("..") && !name.starts_with('.')
}

/// Whether the meeting was recorded by the build whose mark this is (`recordedBy` in `meeting.json`).
pub(crate) fn has_mark(meeting_json: &str, mark: &str) -> bool {
    serde_json::from_str::<Value>(meeting_json).ok().is_some_and(|v| v["recordedBy"].as_str() == Some(mark))
}

/// Whether the meeting is the team's to send: the whole text is one JSON object with exactly one top-level member
/// whose key (decoded) is `visibility`, and that member's raw value text is exactly `"team"`. Anything else, a damaged
/// file included, stays on this computer.
pub(crate) fn shared_with_team(meeting_json: &str) -> bool {
    visibility_is(meeting_json, "\"team\"")
}

/// Whether the meeting is kept private: the same reading as `shared_with_team`, with the raw value `"private"`.
pub(crate) fn kept_private(meeting_json: &str) -> bool {
    visibility_is(meeting_json, "\"private\"")
}

fn visibility_is(meeting_json: &str, raw_value: &str) -> bool {
    if !matches!(serde_json::from_str::<Value>(meeting_json), Ok(Value::Object(_))) {
        return false;
    }
    // The text is one valid object, so the members can be read off it in order; a map would keep only the last of two
    // equal keys.
    let mut values = top_level_members(meeting_json).into_iter().filter(|(key, _)| key == "visibility");
    matches!((values.next(), values.next()), (Some((_, raw)), None) if raw == raw_value)
}

/// The `(decoded key, raw value text)` of each top-level member of a text that is already known to be one JSON object.
fn top_level_members(text: &str) -> Vec<(String, &str)> {
    let b = text.as_bytes();
    let skip_ws = |mut i: usize| {
        while i < b.len() && matches!(b[i], b' ' | b'\t' | b'\n' | b'\r') {
            i += 1;
        }
        i
    };
    // The end (exclusive) of the string that starts at `i`.
    let string_end = |mut i: usize| {
        i += 1;
        while i < b.len() && b[i] != b'"' {
            i += if b[i] == b'\\' { 2 } else { 1 };
        }
        i + 1
    };
    let mut out = Vec::new();
    let mut i = skip_ws(1);
    while i < b.len() && b[i] == b'"' {
        let key_end = string_end(i);
        let Ok(key) = serde_json::from_str::<String>(&text[i..key_end]) else { break };
        i = skip_ws(skip_ws(key_end) + 1);
        let start = i;
        let mut depth = 0usize;
        while i < b.len() {
            match b[i] {
                b'"' => i = string_end(i) - 1,
                b'{' | b'[' => depth += 1,
                b'}' | b']' if depth == 0 => break,
                b'}' | b']' => depth -= 1,
                b',' if depth == 0 => break,
                _ => {}
            }
            i += 1;
        }
        out.push((key, text[start..i].trim_end()));
        i = skip_ws(i);
        if i < b.len() && b[i] == b',' {
            i = skip_ws(i + 1);
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Uploaded {
    pub md5_b64: String,
    pub uploaded_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub(crate) struct Marker {
    #[serde(default)]
    pub files: BTreeMap<String, Uploaded>,
    /// The digest of `files` as it was when the marker blob last went up. An older marker file without it reads as
    /// never sent, so its marker blob goes up once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent: Option<String>,
    /// Who sent the files: the team sign-in. Not part of `digest`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<By>,
    /// Where the files went. A marker with files and no place was written by an older Arvid.
    #[serde(rename = "where", default, skip_serializing_if = "Option::is_none")]
    pub place: Option<Place>,
}

/// The team sign-in a meeting was sent under.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct By {
    pub email: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// The storage a meeting was sent to, and the name it was sent under.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Place {
    pub account: String,
    pub container: String,
    pub sent_under: String,
}

/// What a marker says about where the meeting was sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Sent {
    Nothing,
    To(Place),
    Unknown,
}

impl Marker {
    /// Where the files went: nothing sent, a known place, or files sent somewhere unrecorded.
    pub(crate) fn sent_to(&self) -> Sent {
        match (&self.place, self.files.is_empty()) {
            (_, true) => Sent::Nothing,
            (Some(p), false) => Sent::To(p.clone()),
            (None, false) => Sent::Unknown,
        }
    }

    /// The digest of the files list as it is now (md5 of its JSON, base64).
    pub(crate) fn digest(&self) -> String {
        use base64::Engine;
        use md5::{Digest, Md5};
        base64::engine::general_purpose::STANDARD.encode(Md5::digest(serde_json::to_string(&self.files).unwrap_or_default()))
    }

    /// Whether the marker blob in the container is behind: there are files, and the list was not sent as it is now.
    pub(crate) fn blob_stale(&self) -> bool {
        !self.files.is_empty() && self.sent.as_deref() != Some(self.digest().as_str())
    }
}

/// What goes up on this pass: the allowed names whose md5 is absent from the marker or differs from it (a file edited
/// after its upload goes up again), in upload order.
pub(crate) fn to_upload(listing: &[(String, String)], marker: &Marker) -> Vec<String> {
    let names = listing
        .iter()
        .filter(|(n, md5)| allowed(n) && marker.files.get(n).map(|u| u.md5_b64.as_str()) != Some(md5.as_str()))
        .map(|(n, _)| n.clone())
        .collect();
    order(names)
}

/// When the meeting started, in unix seconds: `startedAt` in `meeting.json`. The file's modification time only stands
/// in when `startedAt` is missing or unreadable, because that time moves whenever the metadata is saved again.
pub(crate) fn started_at(meeting_json: &str, mtime: i64) -> i64 {
    serde_json::from_str::<Value>(meeting_json)
        .ok()
        .and_then(|v| v["startedAt"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|d| d.timestamp()))
        .unwrap_or(mtime)
}

/// Whether the launch sweep takes a folder: it started after sync was first configured here, or an earlier partial
/// pass already left a marker in it.
pub(crate) fn sweep_includes(started_at: i64, since: i64, has_marker: bool) -> bool {
    has_marker || started_at >= since
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn the_file_name_table() {
        for ok in [
            "meeting.json", "transcript.txt", "notes.txt", "visual.txt", "summary_nb.txt", "summary_en.txt", "summary_nb-NO.txt", "summary_yue.txt",
            "photo_01.jpg", "photo_12.png", "photo_0003.jpg",
        ] {
            assert!(allowed(ok), "{ok} goes up");
        }
        for audio in ["audio_source.mp3", "audio_you.mp3", "audio_them.mp3", "audio_you.m4a", "audio_them.wav", "audio_source.ogg", "audio_x.webm"] {
            assert!(!allowed(audio), "{audio} never goes up");
        }
        for no in [
            "assist.txt", "sync.json", "storage-sync.json", "notes-draft.txt", ".DS_Store", "summary_.txt", "summary_nb.txt.bak", "summary_NB.txt",
            "photo_1.jpg", "photo_01.gif", "photo_01.jpg.tmp", "photo_ab.jpg", "audio_.mp3", "audio_source.txt", "audio_source.mp3.part", "Meeting.json",
            "meeting.json ", "transcript.txt~", "", "sub/notes.txt", "..", "notes.txt/", "audio_a/b.mp3",
        ] {
            assert!(!allowed(no), "{no:?} is refused");
        }
    }

    /// The notes an assistant saved at the person's request (`assistant-notes.txt`) stay on this computer: company
    /// storage never takes them, in any spelling, so sending them later is a decision of its own. `assist.txt` is Arvid
    /// Help's file and is refused here as it always was.
    #[test]
    fn assistant_notes_stay_on_the_computer() {
        for no in ["assistant-notes.txt", "Assistant-notes.txt", "assistant_notes.txt", "assistant-notes.txt.tmp", "assistant-notes.md", "assistant-notes"] {
            assert!(!allowed(no), "{no:?} never goes up");
        }
        let l = listing(&[("assistant-notes.txt", "QUJD"), ("notes.txt", "REVG"), ("meeting.json", "R0hJ")]);
        assert_eq!(to_upload(&l, &Marker::default()), s(&["meeting.json", "notes.txt"]));
    }

    #[test]
    fn the_order_is_text_then_photos() {
        let got = order(s(&["photo_02.jpg", "visual.txt", "photo_01.jpg", "transcript.txt", "meeting.json", "summary_nb.txt", "notes.txt"]));
        assert_eq!(got, s(&["meeting.json", "notes.txt", "summary_nb.txt", "transcript.txt", "visual.txt", "photo_01.jpg", "photo_02.jpg"]));
    }

    fn marker_with(files: &[(&str, &str)]) -> Marker {
        Marker { files: files.iter().map(|(n, m)| (n.to_string(), Uploaded { md5_b64: m.to_string(), uploaded_at: "2026-01-01T10:00:00Z".into() })).collect(), sent: None, ..Marker::default() }
    }

    fn listing(v: &[(&str, &str)]) -> Vec<(String, String)> {
        v.iter().map(|(n, m)| (n.to_string(), m.to_string())).collect()
    }

    #[test]
    fn an_edited_file_goes_up_again() {
        let l = listing(&[("meeting.json", "A"), ("notes.txt", "B2"), ("transcript.txt", "C"), ("assist.txt", "Z"), ("audio_you.mp3", "D"), ("photo_01.jpg", "E")]);
        let m = marker_with(&[("meeting.json", "A"), ("notes.txt", "B1"), ("transcript.txt", "C")]);
        assert_eq!(to_upload(&l, &m), s(&["notes.txt", "photo_01.jpg"]), "the edited notes and the new photo; the sound and assist.txt are not allowed");
        let all = marker_with(&[("meeting.json", "A"), ("notes.txt", "B2"), ("transcript.txt", "C"), ("photo_01.jpg", "E")]);
        assert!(to_upload(&l, &all).is_empty(), "nothing changed: nothing goes up");
        assert_eq!(to_upload(&l, &Marker::default()), s(&["meeting.json", "notes.txt", "transcript.txt", "photo_01.jpg"]));
    }

    #[test]
    fn folder_names_that_climb_out_are_refused() {
        for bad in ["..", "a/b", "a\\b", "C:x", "name::$DATA", ".hidden", "", ".", "a..b", "../x", "x\0y"] {
            assert!(!folder_ok(bad), "{bad:?}");
        }
        for good in ["hinge-review_2026-11-20_101500", "a", "Q3 review_2026-01-01_100000", "møte_2026-01-01_100000"] {
            assert!(folder_ok(good), "{good:?}");
        }
    }

    #[test]
    fn a_meeting_without_the_mark_is_refused() {
        assert!(has_mark(r#"{"schemaVersion":1,"recordedBy":"arvid-open"}"#, "arvid-open"));
        assert!(!has_mark(r#"{"schemaVersion":1}"#, "arvid-open"), "no recordedBy");
        assert!(!has_mark(r#"{"recordedBy":"arvid-capture"}"#, "arvid-open"), "another build's mark");
        assert!(!has_mark(r#"{"recordedBy":7}"#, "arvid-open"));
        assert!(!has_mark(r#"{"recordedBy":null}"#, "arvid-open"));
        assert!(!has_mark("not json", "arvid-open"));
        assert!(!has_mark("", "arvid-open"));
        assert!(!has_mark(r#"["arvid-open"]"#, "arvid-open"));
    }

    #[test]
    fn started_at_reads_the_meeting_and_falls_back_to_the_file_time_only_without_it() {
        let t = 1_800_000_000;
        assert_eq!(started_at(r#"{"startedAt":"2026-11-20T10:15:00.000Z"}"#, t), 1_795_169_700);
        assert_eq!(started_at(r#"{"startedAt":"2026-11-20T11:15:00+01:00"}"#, t), 1_795_169_700, "an offset is honoured");
        assert_eq!(started_at(r#"{"name":"x"}"#, t), t, "no startedAt");
        assert_eq!(started_at(r#"{"startedAt":"yesterday"}"#, t), t, "unreadable");
        assert_eq!(started_at(r#"{"startedAt":5}"#, t), t, "not a string");
        assert_eq!(started_at("not json", t), t);
    }

    #[test]
    fn the_sweep_skips_folders_older_than_since_unless_marked() {
        let since = 1_800_000_000;
        assert!(sweep_includes(since + 1, since, false), "started after sync was configured");
        assert!(sweep_includes(since, since, false), "the boundary itself is in");
        assert!(!sweep_includes(since - 1, since, false), "started before sync was configured");
        assert!(sweep_includes(since - 1_000_000, since, true), "a marker from an earlier partial pass is never skipped");
        // Started before `since`, but meeting.json saved again after it: the start decides, not the file time.
        let json = r#"{"startedAt":"2026-01-01T10:00:00Z"}"#;
        let mtime_after_since = since + 500;
        assert!(!sweep_includes(started_at(json, mtime_after_since), since, false));
        // No startedAt: the modification time decides.
        assert!(sweep_includes(started_at("{}", mtime_after_since), since, false));
        assert!(!sweep_includes(started_at("{}", since - 5), since, false));
    }

    #[test]
    fn the_marker_round_trips_and_an_empty_one_reads() {
        let m = marker_with(&[("notes.txt", "B1")]);
        let text = serde_json::to_string(&m).unwrap();
        assert!(text.contains("md5B64") && text.contains("uploadedAt"));
        assert_eq!(serde_json::from_str::<Marker>(&text).unwrap(), m);
        assert_eq!(serde_json::from_str::<Marker>("{}").unwrap(), Marker::default());
    }

    /// The gate: only a meeting whose `meeting.json` says exactly `"visibility": "team"`, once, at the top, goes up.
    /// Anything else, a damaged file included, stays on this computer.
    #[test]
    fn the_gate_sends_only_one_exact_team_member() {
        let base = r#""recordedBy":"arvid-open","startedAt":"2026-11-20T10:15:00Z""#;
        let with = |v: &str| format!("{{{base},{v}}}");
        assert!(shared_with_team(&with(r#""visibility":"team""#)));
        assert!(shared_with_team(&format!("{{\n  \"visibility\" : \"team\",\n  {base}\n}}\n")), "spacing and order do not matter");
        assert!(shared_with_team(&with("\"visibilit\\u0079\":\"team\"")), "the key is compared decoded");
        let refused = [
            ("missing", format!("{{{base}}}")),
            ("private", with(r#""visibility":"private""#)),
            ("another case", with(r#""visibility":"Team""#)),
            ("a space inside", with(r#""visibility":" team""#)),
            ("null", with(r#""visibility":null"#)),
            ("true", with(r#""visibility":true"#)),
            ("a number", with(r#""visibility":1"#)),
            ("an object", with(r#""visibility":{"team":true}"#)),
            ("a list", with(r#""visibility":["team"]"#)),
            ("an escape in the value", with("\"visibility\":\"te\\u0061m\"")),
            ("two members", with(r#""visibility":"team","visibility":"private""#)),
            ("the same member twice", with(r#""visibility":"team","visibility":"team""#)),
            ("a second key that decodes the same", with("\"visibilit\\u0079\":\"private\",\"visibility\":\"team\"")),
            ("nested only", with(r#""calendarEvent":{"visibility":"team"}"#)),
            ("damaged", format!("{{{base},\"visibility\":\"team\"")),
            ("text after the object", format!("{} x", with(r#""visibility":"team""#))),
            ("not an object", r#"["visibility","team"]"#.to_string()),
            ("empty", String::new()),
        ];
        for (why, text) in refused {
            assert!(!shared_with_team(&text), "{why}: {text}");
        }
    }

    /// Each member is read in its own place: a `visibility` inside a nested object, a list or a text never counts, a
    /// quote, a comma or a brace inside a text does not move the reading, and a file that does not start as an object
    /// stays on this computer.
    #[test]
    fn the_gate_reads_each_member_in_its_own_place() {
        let base = r#""recordedBy":"arvid-open""#;
        let team = r#""visibility":"team""#;
        let sent = [
            ("a quote and a comma inside a text before it", format!(r#"{{{base},"title":"say \"hi\", then go",{team}}}"#)),
            ("a key with a quote in it before it", format!(r#"{{"a\"b":1,{base},{team}}}"#)),
            ("braces inside a text before it", format!(r#"{{{base},"title":"}}]{{[",{team}}}"#)),
            ("a nested object and list before it", format!(r#"{{{base},"calendarEvent":{{"a":1,"b":[2,{{"c":3}}]}},{team}}}"#)),
            ("a long text before it", format!(r#"{{{base},"notes":"{}",{team}}}"#, "x".repeat(1 << 20))),
        ];
        for (why, text) in sent {
            assert!(shared_with_team(&text), "{why}");
        }
        let kept = [
            ("in a nested object after another member", format!(r#"{{{base},"calendarEvent":{{"title":"x",{team}}}}}"#)),
            ("in a list of objects", format!(r#"{{{base},"people":[{{"name":"Kari Nordmann"}},{{{team}}}]}}"#)),
            ("inside a text", format!(r#"{{{base},"title":"x\",\"visibility\":\"team"}}"#)),
            ("inside a text, the real member private", format!(r#"{{{base},"title":"\",\"visibility\":\"team\",\"x","visibility":"private"}}"#)),
            ("a byte order mark first", format!("\u{feff}{{{base},{team}}}")),
        ];
        for (why, text) in kept {
            assert!(!shared_with_team(&text), "{why}");
        }
    }

    fn kari_here() -> Place {
        Place { account: "acmearvidmeetings".into(), container: "meetings".into(), sent_under: "kari@example.com".into() }
    }

    #[test]
    fn the_marker_says_who_sent_it_and_where_and_an_older_one_reads_without() {
        let mut m = marker_with(&[("notes.txt", "B1")]);
        m.by = Some(By { email: "kari@example.com".into(), name: Some("Kari Nordmann".into()) });
        m.place = Some(kari_here());
        let v = serde_json::to_value(&m).unwrap();
        assert_eq!(v["by"], serde_json::json!({ "email": "kari@example.com", "name": "Kari Nordmann" }));
        assert_eq!(v["where"], serde_json::json!({ "account": "acmearvidmeetings", "container": "meetings", "sentUnder": "kari@example.com" }));
        assert_eq!(serde_json::from_value::<Marker>(v).unwrap(), m);
        let old: Marker = serde_json::from_str(r#"{"files":{"notes.txt":{"md5B64":"B1","uploadedAt":"x"}}}"#).unwrap();
        assert_eq!((old.by, old.place), (None, None));
        let digest = m.digest();
        m.by = None;
        m.place = None;
        assert_eq!(m.digest(), digest, "who and where are not part of what was sent");
        let empty = serde_json::to_string(&Marker::default()).unwrap();
        assert!(!empty.contains("where") && !empty.contains("by"), "{empty}");
    }

    #[test]
    fn what_a_marker_says_about_where_the_meeting_was_sent() {
        assert_eq!(Marker::default().sent_to(), Sent::Nothing);
        let mut m = Marker { place: Some(kari_here()), ..Marker::default() };
        assert_eq!(m.sent_to(), Sent::Nothing, "a place and no file sent is nothing sent");
        m.files = marker_with(&[("notes.txt", "B1")]).files;
        assert_eq!(m.sent_to(), Sent::To(kari_here()));
        m.place = None;
        assert_eq!(m.sent_to(), Sent::Unknown, "files and no place: sent by an older Arvid, somewhere");
    }

    #[test]
    fn kept_private_is_one_exact_private_member() {
        let base = r#""recordedBy":"arvid-open""#;
        let with = |v: &str| format!("{{{base},{v}}}");
        assert!(kept_private(&with(r#""visibility":"private""#)));
        assert!(kept_private(&format!("{{\n  \"visibility\" : \"private\",\n  {base}\n}}\n")));
        assert!(kept_private(&with("\"visibilit\\u0079\":\"private\"")), "the key is compared decoded");
        for (why, text) in [
            ("missing", format!("{{{base}}}")),
            ("team", with(r#""visibility":"team""#)),
            ("another case", with(r#""visibility":"Private""#)),
            ("an escape in the value", with("\"visibility\":\"priv\\u0061te\"")),
            ("a second key that decodes the same", with("\"visibilit\\u0079\":\"private\",\"visibility\":\"private\"")),
            ("two members", with(r#""visibility":"private","visibility":"private""#)),
            ("nested only", with(r#""calendarEvent":{"visibility":"private"}"#)),
            ("damaged", format!("{{{base},\"visibility\":\"private\"")),
            ("empty", String::new()),
        ] {
            assert!(!kept_private(&text), "{why}: {text}");
        }
    }
}
