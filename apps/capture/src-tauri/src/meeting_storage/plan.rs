//! What a meeting folder uploads, decided in one place and in pure functions: which file names go up, in what
//! order, which of them changed since the last upload, whether a folder is this build's own, and whether the launch
//! sweep takes it. No file, network or clock is touched here.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The per-folder upload marker's name. Rust only: the open bundle must never contain the literal `sync.json`,
/// which this name contains. It is not on the closed sync's allowlist, and it is not on this one's either.
pub(crate) const MARKER: &str = "storage-sync.json";

const AUDIO_EXT: [&str; 5] = ["mp3", "m4a", "wav", "ogg", "webm"];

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

fn audio(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("audio_") else { return false };
    let Some((stem, ext)) = rest.rsplit_once('.') else { return false };
    !stem.is_empty() && stem.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-')) && AUDIO_EXT.contains(&ext)
}

/// The names a meeting folder may upload: the record's text files, the photos, and the audio only when it is on.
pub(crate) fn allowed(name: &str, audio_on: bool) -> bool {
    match name {
        "meeting.json" | "transcript.txt" | "notes.txt" | "visual.txt" => true,
        _ => {
            name.strip_prefix("summary_").and_then(|r| r.strip_suffix(".txt")).is_some_and(lang_ok)
                || photo(name)
                || (audio_on && audio(name))
        }
    }
}

/// Text first (the record itself, small), then audio, then photos, each tier sorted: the same order as the closed
/// sync's `planFolderSync`, so a pass cut short leaves the heavy files behind.
pub(crate) fn order(mut names: Vec<String>) -> Vec<String> {
    names.sort_by(|a, b| {
        let tier = |n: &str| if audio(n) { 1 } else if photo(n) { 2 } else { 0 };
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
}

impl Marker {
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
pub(crate) fn to_upload(listing: &[(String, String)], marker: &Marker, audio_on: bool) -> Vec<String> {
    let names = listing
        .iter()
        .filter(|(n, md5)| allowed(n, audio_on) && marker.files.get(n).map(|u| u.md5_b64.as_str()) != Some(md5.as_str()))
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
            assert!(allowed(ok, false), "{ok} goes up");
            assert!(allowed(ok, true), "{ok} goes up with audio on too");
        }
        for audio in ["audio_source.mp3", "audio_you.m4a", "audio_them.wav", "audio_source.ogg", "audio_x.webm"] {
            assert!(allowed(audio, true), "{audio} goes up with audio on");
            assert!(!allowed(audio, false), "{audio} stays home with audio off");
        }
        for no in [
            "assist.txt", "sync.json", "storage-sync.json", "notes-draft.txt", ".DS_Store", "summary_.txt", "summary_nb.txt.bak", "summary_NB.txt",
            "photo_1.jpg", "photo_01.gif", "photo_01.jpg.tmp", "photo_ab.jpg", "audio_.mp3", "audio_source.txt", "audio_source.mp3.part", "Meeting.json",
            "meeting.json ", "transcript.txt~", "", "sub/notes.txt", "..", "notes.txt/", "audio_a/b.mp3",
        ] {
            assert!(!allowed(no, true), "{no:?} is refused, even with audio on");
        }
    }

    #[test]
    fn the_order_is_text_audio_photos() {
        let got = order(s(&["photo_02.jpg", "audio_you.mp3", "visual.txt", "photo_01.jpg", "transcript.txt", "meeting.json", "audio_them.mp3", "summary_nb.txt", "notes.txt"]));
        assert_eq!(got, s(&["meeting.json", "notes.txt", "summary_nb.txt", "transcript.txt", "visual.txt", "audio_them.mp3", "audio_you.mp3", "photo_01.jpg", "photo_02.jpg"]));
    }

    fn marker_with(files: &[(&str, &str)]) -> Marker {
        Marker { files: files.iter().map(|(n, m)| (n.to_string(), Uploaded { md5_b64: m.to_string(), uploaded_at: "2026-01-01T10:00:00Z".into() })).collect(), sent: None }
    }

    fn listing(v: &[(&str, &str)]) -> Vec<(String, String)> {
        v.iter().map(|(n, m)| (n.to_string(), m.to_string())).collect()
    }

    #[test]
    fn an_edited_file_goes_up_again() {
        let l = listing(&[("meeting.json", "A"), ("notes.txt", "B2"), ("transcript.txt", "C"), ("assist.txt", "Z"), ("audio_you.mp3", "D"), ("photo_01.jpg", "E")]);
        let m = marker_with(&[("meeting.json", "A"), ("notes.txt", "B1"), ("transcript.txt", "C")]);
        assert_eq!(to_upload(&l, &m, false), s(&["notes.txt", "photo_01.jpg"]), "the edited notes and the new photo; audio is off; assist.txt is not allowed");
        assert_eq!(to_upload(&l, &m, true), s(&["notes.txt", "audio_you.mp3", "photo_01.jpg"]));
        let all = marker_with(&[("meeting.json", "A"), ("notes.txt", "B2"), ("transcript.txt", "C"), ("photo_01.jpg", "E")]);
        assert!(to_upload(&l, &all, false).is_empty(), "nothing changed: nothing goes up");
        assert_eq!(to_upload(&l, &Marker::default(), false), s(&["meeting.json", "notes.txt", "transcript.txt", "photo_01.jpg"]));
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
}
