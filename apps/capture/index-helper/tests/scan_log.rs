//! The lines a scan adds to the kept log: one when a meeting folder's reason appears, changes or goes (never because
//! a folder only changed, so a running meeting or a folder being copied in writes nothing scan after scan), one when
//! meetings were added or removed, and one each when the meetings folder goes missing and comes back. Arvid Help's
//! own questions write nothing. Lines hold folder names, codes, plain sentences, counts and error kinds, never a
//! meeting's text or a path, and are all in the file before the scan answers.

#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/process.rs"]
mod process;

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use arvid_index::log_lines::{events_line, line_for, meetings_changed};
use arvid_index::outcomes::{Change, Code};
use arvid_index::scan::{self, ScanObserver};
use arvid_index::store::Store;
use serde_json::{json, Value};

use fixtures::*;
use process::Helper;

const VERSION: &str = "0.0.99";
const AGAIN: &str = "Arvid read this folder again, and this no longer applies.";
const GONE: &str = "This folder is no longer there.";
const MISSING: &str = "Arvid's meetings folder isn't there, so no meeting could be read.";
const BACK: &str = "Arvid's meetings folder is there again.";

type Line = (String, Value);

fn logs_of(f: &Fixture) -> PathBuf {
    f.events.parent().unwrap().join("logs")
}

fn start(f: &Fixture) -> Helper {
    let logs = logs_of(f);
    Helper::start_with(&[
        OsStr::new("--events"),
        f.events.as_os_str(),
        OsStr::new("--index"),
        f.index.as_os_str(),
        OsStr::new("--logs"),
        logs.as_os_str(),
        OsStr::new("--arvid-version"),
        OsStr::new(VERSION),
    ])
}

/// Every line so far as (kind, data), files in name order, each line's version checked and taken out.
fn kinds(f: &Fixture) -> Vec<Line> {
    let Ok(read) = fs::read_dir(logs_of(f)) else { return Vec::new() };
    let mut files: Vec<PathBuf> = read.map(|e| e.unwrap().path()).collect();
    files.sort();
    let mut out = Vec::new();
    for file in files {
        for text in fs::read_to_string(&file).unwrap().lines() {
            let v: Value = serde_json::from_str(text).unwrap_or_else(|e| panic!("not one JSON object ({e}): {text}"));
            let mut data = v["data"].clone();
            assert_eq!(data["version"], VERSION, "{text}");
            data.as_object_mut().unwrap().remove("version");
            out.push((v["type"].as_str().unwrap().to_string(), data));
        }
    }
    out
}

/// `outcomes` in a stable order (their order inside one scan is not part of the contract), then `count`.
fn expect(mut outcomes: Vec<Line>, count: Option<Line>) -> Vec<Line> {
    outcomes.sort_by_key(|l| format!("{l:?}"));
    outcomes.extend(count);
    outcomes
}

/// The lines after the first `from`, put in the same order as `expect`; a count line must be the job's last.
fn since(f: &Fixture, from: usize) -> Vec<Line> {
    let mut new = kinds(f).split_off(from);
    let count = new.iter().position(|(k, _)| k == "meetings_changed");
    let count = count.map(|i| {
        assert_eq!(i, new.len() - 1, "the count line comes last: {new:?}");
        new.pop().unwrap()
    });
    expect(new, count)
}

fn line(kind: &str, data: Value) -> Line {
    (kind.to_string(), data)
}

fn not_a_meeting(folder: &str) -> Line {
    line("not_a_meeting", json!({"folder": folder, "code": "no_meeting_files", "sentence": Code::NoMeetingFiles.sentence()}))
}

fn details(folder: &str) -> Line {
    line("read_in_part", json!({"folder": folder, "code": "details_unreadable", "sentence": Code::DetailsUnreadable.sentence(), "files": []}))
}

fn resolved(folder: &str, was: Code, gone: bool) -> Line {
    let (how, sentence) = if gone { ("gone", GONE) } else { ("read", AGAIN) };
    line("resolved", json!({"folder": folder, "was": was.word(), "how": how, "sentence": sentence}))
}

fn counted(added: usize, removed: usize, meetings: usize) -> Line {
    line("meetings_changed", json!({"added": added, "removed": removed, "meetings": meetings}))
}

/// Every file and folder under `dir`, with its size and change time.
fn snapshot(dir: &Path) -> BTreeMap<PathBuf, (u64, SystemTime)> {
    let mut out = BTreeMap::new();
    let mut todo = vec![dir.to_path_buf()];
    while let Some(d) = todo.pop() {
        for e in fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            let m = fs::symlink_metadata(&p).unwrap();
            if m.is_dir() {
                todo.push(p.clone());
            }
            out.insert(p, (m.len(), m.modified().unwrap()));
        }
    }
    out
}

#[test]
fn each_change_is_one_line_with_its_plain_sentence_and_arvid_help_questions_are_left_out() {
    let folder = "mote_2026-01-01_100000";
    let s = |c: Code| c.sentence();
    let cases: Vec<(Change, Option<(&str, Value)>)> = vec![
        (
            Change::Unreadable { folder: folder.into(), code: Code::Denied, error_kind: "PermissionDenied".into(), os_error: Some(13) },
            Some(("unreadable", json!({"folder": folder, "code": "denied", "sentence": s(Code::Denied), "error_kind": "PermissionDenied", "os_error": 13}))),
        ),
        (
            Change::Unreadable { folder: folder.into(), code: Code::Missing, error_kind: "NotFound".into(), os_error: None },
            Some(("unreadable", json!({"folder": folder, "code": "missing", "sentence": s(Code::Missing), "error_kind": "NotFound", "os_error": null}))),
        ),
        (
            Change::NotAMeeting { folder: folder.into(), code: Code::NoMeetingFiles },
            Some(("not_a_meeting", json!({"folder": folder, "code": "no_meeting_files", "sentence": s(Code::NoMeetingFiles)}))),
        ),
        (Change::NotAMeeting { folder: folder.into(), code: Code::HelpQuestion }, None),
        (
            Change::ReadInPart { folder: folder.into(), code: Code::DetailsUnreadable, files: vec![] },
            Some(("read_in_part", json!({"folder": folder, "code": "details_unreadable", "sentence": s(Code::DetailsUnreadable), "files": []}))),
        ),
        (
            Change::ReadInPart { folder: folder.into(), code: Code::TextCut, files: vec!["notes.txt".into(), "transcript.txt".into()] },
            Some(("read_in_part", json!({"folder": folder, "code": "text_cut", "sentence": s(Code::TextCut), "files": ["notes.txt", "transcript.txt"]}))),
        ),
        (
            Change::Resolved { folder: folder.into(), was: Code::ReadError, gone: false },
            Some(("resolved", json!({"folder": folder, "was": "read_error", "how": "read", "sentence": AGAIN}))),
        ),
        (
            Change::Resolved { folder: folder.into(), was: Code::TextCut, gone: true },
            Some(("resolved", json!({"folder": folder, "was": "text_cut", "how": "gone", "sentence": GONE}))),
        ),
        (Change::Resolved { folder: folder.into(), was: Code::HelpQuestion, gone: false }, None),
        (Change::Resolved { folder: folder.into(), was: Code::HelpQuestion, gone: true }, None),
    ];
    for (change, want) in cases {
        assert_eq!(line_for(&change), want, "{change:?}");
    }
}

#[test]
fn the_count_line_comes_only_when_meetings_were_added_or_removed_and_the_meetings_folder_lines_say_it_plainly() {
    assert_eq!(meetings_changed(0, 0, 212), None);
    assert_eq!(meetings_changed(3, 0, 215), Some(("meetings_changed", json!({"added": 3, "removed": 0, "meetings": 215}))));
    assert_eq!(meetings_changed(0, 2, 213), Some(("meetings_changed", json!({"added": 0, "removed": 2, "meetings": 213}))));
    assert_eq!(events_line(true), ("events_missing", json!({"sentence": MISSING})));
    assert_eq!(events_line(false), ("events_back", json!({"sentence": BACK})));
}

/// Fails one folder's read with an error whose message holds a made-up word and a path, and keeps every change.
struct Failing(Vec<Change>);

impl ScanObserver for Failing {
    fn before_read(&mut self, meeting: &str) -> std::io::Result<()> {
        if meeting == UPLOAD {
            return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "zqxhemmelig /Users/kari/Documents/Arvid/events"));
        }
        Ok(())
    }

    fn outcome_changed(&mut self, change: &Change) {
        self.0.push(change.clone());
    }
}

#[test]
fn a_system_error_message_never_reaches_a_line() {
    let f = tree();
    let mut s = Store::open(&f.index).unwrap().0;
    let mut w = Failing(Vec::new());
    scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut w).unwrap();
    let lines: Vec<String> = w.0.iter().filter_map(line_for).map(|(kind, data)| format!("{kind} {data}")).collect();
    assert!(lines.iter().any(|l| l.starts_with("unreadable ") && l.contains(UPLOAD)), "{lines:?}");
    for l in &lines {
        assert!(!l.contains("zqxhemmelig") && !l.contains("kari") && !l.contains("Documents"), "{l}");
    }
}

#[test]
fn the_first_scan_names_each_folder_it_could_not_fully_use_and_a_scan_with_nothing_new_writes_nothing() {
    let f = tree();
    let before = snapshot(&f.events);
    let mut h = start(&f);
    h.result(1, "scan", json!({}));
    assert_eq!(kinds(&f)[0], line("index_start", json!({"meetings": 0, "unreadable_meetings": 0})));
    assert_eq!(since(&f, 1), expect(vec![not_a_meeting(AUDIO_ONLY), details(BROKEN)], Some(counted(7, 0, 7))), "Arvid Help's question writes nothing");
    let n = kinds(&f).len();
    for id in 2..5 {
        h.result(id, "scan", json!({}));
    }
    assert_eq!(kinds(&f).len(), n, "scans that find nothing new write nothing");
    let files: Vec<PathBuf> = fs::read_dir(logs_of(&f)).unwrap().map(|e| e.unwrap().path()).collect();
    assert_eq!(files.len(), 1, "one log file: {files:?}");
    let text = fs::read_to_string(&files[0]).unwrap();
    let words = ["Kundemøte", "Fjordlys", "Nordmann", "Sørensen", "Acme", "Styremøte", "Pris for neste", "Tilbud", "ringer", "Documents"];
    for word in words {
        assert!(!text.contains(word), "a line holds a title, a person, a topic, a transcript word or a path ({word}): {text}");
    }
    assert_eq!(snapshot(&f.events), before, "nothing was written in the meetings folder");
    assert_eq!(h.finish(), Some(0));
    let stderr = h.stderr();
    for word in words {
        assert!(!stderr.contains(word), "stderr holds a title, a person, a topic, a transcript word or a path ({word}): {stderr}");
    }
    let mut h = start(&f);
    h.result(1, "scan", json!({}));
    assert_eq!(
        since(&f, n),
        [line("index_start", json!({"meetings": 7, "unreadable_meetings": 0}))],
        "a restart over the same folders says its start and repeats no line"
    );
    let n = n + 1;
    for gone in [AUDIO_ONLY, BROKEN, ASK] {
        fs::remove_dir_all(f.folder(gone)).unwrap();
    }
    h.result(2, "scan", json!({}));
    assert_eq!(
        since(&f, n),
        expect(vec![resolved(AUDIO_ONLY, Code::NoMeetingFiles, true), resolved(BROKEN, Code::DetailsUnreadable, true)], Some(counted(0, 1, 6))),
        "the question goes without a line"
    );
    assert_eq!(h.finish(), Some(0));
}

#[test]
fn a_folder_copied_in_bit_by_bit_and_a_running_meeting_write_a_line_only_when_the_outcome_changes() {
    let f = empty();
    let mut h = start(&f);
    h.result(1, "scan", json!({}));
    assert_eq!(kinds(&f), [line("index_start", json!({"meetings": 0, "unreadable_meetings": 0}))], "nothing added: no count line");
    let copy = "gammelt-mote_2026-03-01_100000";
    let d = f.folder(copy);
    write(&d, "audio.webm", vec![1u8; 4096]);
    h.result(2, "scan", json!({}));
    assert_eq!(since(&f, 1), [not_a_meeting(copy)]);
    write(&d, "audio.webm", vec![1u8; 8192]);
    h.result(3, "scan", json!({}));
    write(&d, "notes.txt", "[10:00:00] Første linje.\n");
    h.result(4, "scan", json!({}));
    assert_eq!(kinds(&f).len(), 2, "more audio, then notes: still not a meeting, nothing new to say");
    write(&d, "meeting.json", r#"{"schemaVersion":2,"name":"Gammelt møte","startedAt":"2026-03-01T09:00:00.000Z"}"#);
    h.result(5, "scan", json!({}));
    assert_eq!(since(&f, 2), expect(vec![resolved(copy, Code::NoMeetingFiles, false)], Some(counted(1, 0, 1))));
    let mut transcript = String::new();
    for n in 1..4 {
        transcript.push_str(&format!("[00:00:0{n}] Linje {n}.\n"));
        write(&d, "transcript.txt", &transcript);
        assert_eq!(h.result(5 + n, "scan", json!({}))["changed"], 1, "scan {n}");
    }
    assert_eq!(kinds(&f).len(), 4, "a meeting that only grows writes nothing");
    let whole = "helt-mote_2026-03-02_100000";
    write(&f.folder(whole), "meeting.json", r#"{"schemaVersion":2,"name":"Helt møte","startedAt":"2026-03-02T09:00:00.000Z"}"#);
    write(&f.folder(whole), "transcript.txt", "[00:00:01] Hei.\n");
    h.result(9, "scan", json!({}));
    assert_eq!(since(&f, 4), [counted(1, 0, 2)]);
    fs::remove_dir_all(&d).unwrap();
    h.result(10, "scan", json!({}));
    assert_eq!(since(&f, 5), [counted(0, 1, 1)], "a meeting with no reason goes without a resolved line");
    assert_eq!(h.finish(), Some(0));
}

#[test]
fn the_meetings_folder_going_missing_and_coming_back_is_one_line_each() {
    let f = tree();
    let mut h = start(&f);
    h.result(1, "scan", json!({}));
    // The pictures pass runs on the helper's writer thread right after the scan has answered, and reads inside the
    // meetings folder; Windows will not move a folder while something inside it is open. So the move waits for the
    // pass's own line, bounded. No pass follows a failed scan, so the move back below needs no wait.
    h.previews_lines(1);
    let n = kinds(&f).len();
    let away = f.events.with_file_name("events-away");
    fs::rename(&f.events, &away).unwrap();
    for id in 2..4 {
        let a = h.call(id, "scan", json!({}));
        assert!(a.get("error").is_some(), "{a}");
    }
    assert_eq!(since(&f, n), [line("events_missing", json!({"sentence": MISSING}))], "once, however many scans find it missing");
    fs::rename(&away, &f.events).unwrap();
    h.result(4, "scan", json!({}));
    h.result(5, "scan", json!({}));
    assert_eq!(since(&f, n + 1), [line("events_back", json!({"sentence": BACK}))], "once, and no count line: nothing was added or removed");
    assert_eq!(h.finish(), Some(0));
}

#[test]
fn a_rebuild_says_it_was_asked_and_names_every_reason_again() {
    let f = tree();
    let mut h = start(&f);
    h.result(1, "scan", json!({}));
    let n = kinds(&f).len();
    assert_eq!(h.result(2, "rebuild", json!({})), json!({"started": true}));
    loop {
        if h.next_line()["method"] == "changed" {
            break;
        }
    }
    assert_eq!(kinds(&f)[n], line("index_remade", json!({"reason": "asked"})));
    assert_eq!(since(&f, n + 1), expect(vec![not_a_meeting(AUDIO_ONLY), details(BROKEN)], Some(counted(7, 0, 7))), "and no resolved line");
    assert_eq!(h.finish(), Some(0));
}

#[cfg(unix)]
#[test]
fn a_folder_the_user_may_not_open_is_one_line_with_its_error_kind_and_one_more_when_allowed_again() {
    use std::os::unix::fs::PermissionsExt;
    let f = tree();
    fs::set_permissions(f.folder(LINK), fs::Permissions::from_mode(0o000)).unwrap();
    let blocked = fs::read_dir(f.folder(LINK)).is_err();
    let mut h = start(&f);
    h.result(1, "scan", json!({}));
    h.result(2, "scan", json!({}));
    let first_run = kinds(&f);
    let first_end = h.finish();
    let mut h = start(&f);
    h.result(1, "scan", json!({}));
    let second_run = kinds(&f);
    fs::set_permissions(f.folder(LINK), fs::Permissions::from_mode(0o755)).unwrap();
    if !blocked {
        eprintln!("this runner opens a 000 folder (root): the denied case is not observable here");
        return;
    }
    let denied = line(
        "unreadable",
        json!({"folder": LINK, "code": "denied", "sentence": Code::Denied.sentence(), "error_kind": "PermissionDenied", "os_error": 13}),
    );
    let mut first = first_run[1..].to_vec();
    let count = first.pop();
    assert_eq!(expect(first, count), expect(vec![denied, not_a_meeting(AUDIO_ONLY), details(BROKEN)], Some(counted(6, 0, 6))), "the second scan wrote nothing");
    assert_eq!(first_end, Some(0));
    assert_eq!(
        second_run[first_run.len()..],
        [line("index_start", json!({"meetings": 6, "unreadable_meetings": 1}))],
        "a restart while the folder is still not allowed says the count and repeats no line"
    );
    let n = kinds(&f).len();
    h.result(2, "scan", json!({}));
    assert_eq!(since(&f, n), expect(vec![resolved(LINK, Code::Denied, false)], Some(counted(1, 0, 7))));
    assert_eq!(h.finish(), Some(0));
}
