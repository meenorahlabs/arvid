//! How the index reads `schemaVersion`, the format number of a meeting folder. No key, 1 and 2 are read exactly as
//! always, whatever other keys `meeting.json` carries. A whole number above 2 means a newer Arvid saved the meeting:
//! the folder couldn't be read (`newer_format`), it is counted, said once in the kept log, listed by the check and read
//! again on every scan, and a meeting read before keeps its rows. Any other value is a damaged details file
//! (`details_unreadable`): the meeting is listed by its folder name and its transcript is read. An Arvid Help question
//! is skipped before its version is looked at.

#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/process.rs"]
mod process;
#[path = "support/door.rs"]
mod door;

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use arvid_index::check::check;
use arvid_index::folder::{self, MeetingMeta, MeetingRead};
use arvid_index::outcomes::{read_code, Change, Code};
use arvid_index::passages::Passage;
use arvid_index::scan::{self, ScanObserver, MAX_TEXT_BYTES};
use arvid_index::state::Shared;
use arvid_index::store::{Opened, Store};
use serde_json::{json, Value};

use door::{built, ids, Door};
use fixtures::*;
use process::Helper;

const NEWER_SENTENCE: &str = "This meeting was saved by a newer Arvid. Update Arvid to read it.";
const DETAILS_SENTENCE: &str = "The meeting details file couldn't be read, so the meeting is listed by its folder name.";
/// How every fixture's `meeting.json` starts.
const V2: &str = r#"{"schemaVersion":2,"#;
/// A meeting a newer Arvid saved, beside the fixture tree's.
const LATER: &str = "kvartalsmote_2027-03-01_090000";
const LATER_V3: &str = r#"{"schemaVersion":3,"name":"Kvartalsmøte","startedAt":"2027-03-01T08:00:00.000Z"}"#;
const LATER_V2: &str = r#"{"schemaVersion":2,"name":"Kvartalsmøte","startedAt":"2027-03-01T08:00:00.000Z"}"#;
const LATER_TEXT: &str = "[00:00:01] Tallene for kvartalet.\n";
/// The versions this Arvid reads: no key, 1 and 2.
const KNOWN: [&str; 3] = ["", "1", "2"];
/// Whole numbers above 2, up to the largest that fits 64 bits.
const NEWER: [&str; 4] = ["3", "4", "1000", "18446744073709551615"];
/// Everything else: not a plain whole number from 1 up.
const DAMAGED: [&str; 14] =
    [r#""x""#, r#""2""#, r#""3""#, "2.5", "2.0", "3.0", "0", "-1", "true", "null", "[]", "{}", "18446744073709551616", "1e30"];
/// The keys a newer writer adds beside version 2; this reader ignores them.
const NEW_KEYS: &str = r#"{"schemaVersion":2,"appVersion":"0.1.7","owner":{"kind":"arvid-account","account":"a-fjordlys","person":"17"},"deviceId":"5f0c3a52-8d1e-4b7a-9c2e-0f1d2e3c4b5a","visibility":"private","madeWith":{"transcript":{"service":"arvid-platform","profile":17},"pictures":{"service":"arvid-platform","profile":17}},"#;
const VERSION: &str = "0.0.99";

/// The code this Arvid gives a meeting a newer one saved.
fn newer() -> Code {
    Code::from_word("newer_format").expect("there is a code newer_format")
}

/// `original` (a fixture's `meeting.json`) with its version written as `version`; `""` leaves the key out.
fn versioned(original: &str, version: &str) -> String {
    let rest = original.strip_prefix(V2).unwrap_or_else(|| panic!("not a fixture's meeting.json: {original}"));
    if version.is_empty() {
        format!("{{{rest}")
    } else {
        format!("{{\"schemaVersion\":{version},{rest}")
    }
}

fn details_of(f: &Fixture, id: &str) -> String {
    fs::read_to_string(f.folder(id).join("meeting.json")).unwrap()
}

fn read(f: &Fixture, id: &str, previous: Option<&MeetingMeta>) -> io::Result<Option<MeetingRead>> {
    folder::read_meeting(&f.folder(id), id, previous, MAX_TEXT_BYTES)
}

/// What the index keeps of a read: the list fields and the passages.
fn stored(read: io::Result<Option<MeetingRead>>) -> (MeetingMeta, Vec<Passage>) {
    let r = read.unwrap_or_else(|e| panic!("the read failed: {e:?}")).expect("a meeting");
    (r.meta, r.passages)
}

/// Keeps every folder it was asked to read and every change it was told.
#[derive(Default)]
struct Watch {
    asked: Vec<String>,
    changes: Vec<Change>,
}

impl ScanObserver for Watch {
    fn before_read(&mut self, meeting: &str) -> io::Result<()> {
        self.asked.push(meeting.to_string());
        Ok(())
    }

    fn outcome_changed(&mut self, change: &Change) {
        self.changes.push(change.clone());
    }
}

fn open(f: &Fixture) -> Store {
    Store::open(&f.index).unwrap().0
}

/// The changes in a stable order: the order inside one scan is not part of the contract.
fn sorted(mut v: Vec<Change>) -> Vec<Change> {
    v.sort_by_key(|c| format!("{c:?}"));
    v
}

fn scan_with(s: &mut Store, f: &Fixture, w: &mut Watch) -> Vec<Change> {
    w.asked.clear();
    w.changes.clear();
    scan::scan(s, &f.events, MAX_TEXT_BYTES, w).unwrap();
    sorted(std::mem::take(&mut w.changes))
}

fn status(s: &Store, f: &Fixture) -> Value {
    Shared::new(&f.index, Some(Opened::Kept)).status(Some(s.conn()))
}

fn saved_by_newer(folder: &str) -> Change {
    Change::Unreadable { folder: folder.to_string(), code: newer(), error_kind: "InvalidData".to_string(), os_error: None }
}

fn later(f: &Fixture, details: &str) {
    write(&f.folder(LATER), "meeting.json", details);
    write(&f.folder(LATER), "transcript.txt", LATER_TEXT);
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
fn a_details_file_with_no_version_or_version_1_or_2_reads_exactly_as_before_whatever_else_it_carries() {
    let f = tree();
    for id in [NORWEGIAN, DUAL, UPLOAD, ACCOUNT] {
        let original = details_of(&f, id);
        let before = stored(read(&f, id, None));
        assert!(before.0.meta_ok, "{id}");
        for version in KNOWN {
            write(&f.folder(id), "meeting.json", versioned(&original, version));
            assert_eq!(stored(read(&f, id, None)), before, "{id} with schemaVersion {version:?}");
            assert_eq!(stored(read(&f, id, Some(&before.0))), before, "{id} with schemaVersion {version:?}, read before");
        }
        let rest = original.strip_prefix(V2).unwrap();
        write(&f.folder(id), "meeting.json", format!("{NEW_KEYS}{rest}"));
        assert_eq!(stored(read(&f, id, None)), before, "{id} with the keys a newer writer adds");
    }
}

#[test]
fn a_details_file_saved_by_a_newer_arvid_is_not_read_and_an_arvid_help_question_is_skipped_before_its_version() {
    let f = tree();
    let original = details_of(&f, NORWEGIAN);
    let good = stored(read(&f, NORWEGIAN, None)).0;
    for version in NEWER {
        write(&f.folder(NORWEGIAN), "meeting.json", versioned(&original, version));
        for previous in [None, Some(&good)] {
            let e = read(&f, NORWEGIAN, previous).err().unwrap_or_else(|| panic!("schemaVersion {version} was read"));
            assert_eq!((read_code(&e), e.kind(), e.raw_os_error()), (newer(), ErrorKind::InvalidData, None), "schemaVersion {version}");
        }
    }
    let ask = details_of(&f, ASK);
    for version in NEWER.iter().chain(DAMAGED.iter()) {
        write(&f.folder(ASK), "meeting.json", versioned(&ask, version));
        assert!(read(&f, ASK, None).unwrap().is_none(), "the Help question with schemaVersion {version}");
    }
}

#[test]
fn a_damaged_version_is_read_like_a_details_file_that_does_not_parse() {
    let f = tree();
    let original = details_of(&f, NORWEGIAN);
    let good = stored(read(&f, NORWEGIAN, None)).0;
    write(&f.folder(NORWEGIAN), "meeting.json", r#"{"schemaVersion":2,"name":"Kundem"#);
    let cut_off = [stored(read(&f, NORWEGIAN, None)), stored(read(&f, NORWEGIAN, Some(&good)))];
    assert_eq!((cut_off[0].0.title.as_str(), cut_off[0].0.meta_ok), ("kundemote fjordlys", false), "listed by its folder name");
    assert!(cut_off[0].1.iter().any(|p| p.file == "transcript.txt"), "and its transcript is read");
    assert_eq!((cut_off[1].0.title.as_str(), cut_off[1].0.meta_ok), ("Kundemøte Fjordlys", false), "read before: kept as it was read");
    for version in DAMAGED {
        write(&f.folder(NORWEGIAN), "meeting.json", versioned(&original, version));
        let got = [stored(read(&f, NORWEGIAN, None)), stored(read(&f, NORWEGIAN, Some(&good)))];
        assert_eq!(got, cut_off, "schemaVersion {version}");
    }
}

#[test]
fn a_meeting_saved_by_a_newer_arvid_could_not_be_read_is_counted_and_is_read_again_on_every_scan() {
    let f = tree();
    later(&f, LATER_V3);
    write(&f.folder(ASK), "meeting.json", versioned(&details_of(&f, ASK), "3"));
    let mut s = open(&f);
    let mut w = Watch::default();
    let first = scan_with(&mut s, &f, &mut w);
    let st = status(&s, &f);
    assert_eq!((st["meetings"].clone(), st["unreadable_meetings"].clone()), (json!(7), json!(1)), "not read, and counted");
    let want = sorted(vec![
        Change::NotAMeeting { folder: AUDIO_ONLY.to_string(), code: Code::NoMeetingFiles },
        Change::NotAMeeting { folder: ASK.to_string(), code: Code::HelpQuestion },
        Change::ReadInPart { folder: BROKEN.to_string(), code: Code::DetailsUnreadable, files: Vec::new() },
        saved_by_newer(LATER),
    ]);
    assert_eq!(first, want, "a Help question with version 3 is still only a Help question");
    let since = st["unreadable"][0]["since"].as_i64().unwrap_or_else(|| panic!("{st}"));
    assert!(since > 1_600_000_000_000, "{since}");
    assert_eq!(st["unreadable"], json!([{"folder": LATER, "code": "newer_format", "since": since}]));
    for n in 2..5 {
        assert_eq!(scan_with(&mut s, &f, &mut w), vec![], "scan {n}: the same version again changes nothing");
        assert_eq!(w.asked, [LATER], "scan {n}: it is read again, and only it");
    }
    write(&f.folder(LATER), "meeting.json", LATER_V2);
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![Change::Resolved { folder: LATER.to_string(), was: newer(), gone: false }]);
    let st = status(&s, &f);
    assert_eq!((st["meetings"].clone(), st["unreadable_meetings"].clone(), st["unreadable"].clone()), (json!(8), json!(0), json!([])));
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![]);
}

#[test]
fn a_meeting_read_before_and_then_saved_by_a_newer_arvid_keeps_its_rows_until_it_can_be_read() {
    let f = tree();
    let mut s = open(&f);
    let mut w = Watch::default();
    scan_with(&mut s, &f, &mut w);
    let original = details_of(&f, NORWEGIAN);
    write(&f.folder(NORWEGIAN), "meeting.json", versioned(&original, "3"));
    let got = scan_with(&mut s, &f, &mut w);
    let st = status(&s, &f);
    assert_eq!((st["meetings"].clone(), st["unreadable_meetings"].clone()), (json!(7), json!(1)), "kept as it was read, and counted");
    assert_eq!(got, vec![saved_by_newer(NORWEGIAN)]);
    let (title, passages): (String, i64) = s
        .conn()
        .query_row("SELECT title, (SELECT count(*) FROM passages WHERE meeting_id = ?1) FROM meetings WHERE id = ?1", [NORWEGIAN], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(title, "Kundemøte Fjordlys", "the meeting stays as it was last read");
    assert!(passages > 1, "and stays searchable: {passages} passages");
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![]);
    assert_eq!(w.asked, [NORWEGIAN]);
    write(&f.folder(NORWEGIAN), "meeting.json", &original);
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![Change::Resolved { folder: NORWEGIAN.to_string(), was: newer(), gone: false }]);
    assert_eq!(status(&s, &f)["unreadable_meetings"], 0);
}

#[test]
fn a_damaged_version_is_read_in_part_listed_by_its_folder_name_and_its_transcript_is_read() {
    let f = empty();
    let mut s = open(&f);
    let mut w = Watch::default();
    let folders = [("skadet-a_2026-05-01_100000", r#""x""#), ("skadet-b_2026-05-02_100000", "2.5"), ("skadet-c_2026-05-03_100000", "0"), ("skadet-d_2026-05-04_100000", "-1")];
    for (id, version) in folders {
        write(&f.folder(id), "meeting.json", format!(r#"{{"schemaVersion":{version},"name":"Skadet møte","startedAt":"2026-05-01T08:00:00.000Z"}}"#));
        write(&f.folder(id), "transcript.txt", "[00:00:01] Budsjettet for våren.\n");
    }
    let got = scan_with(&mut s, &f, &mut w);
    let rows = |s: &Store| -> Vec<(String, bool)> {
        let mut stmt = s.conn().prepare("SELECT title, meta_ok FROM meetings ORDER BY id").unwrap();
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect()
    };
    let by_name = |t: &str| (t.to_string(), false);
    assert_eq!(rows(&s), [by_name("skadet a"), by_name("skadet b"), by_name("skadet c"), by_name("skadet d")], "listed by folder name");
    let want: Vec<Change> =
        folders.iter().map(|(id, _)| Change::ReadInPart { folder: id.to_string(), code: Code::DetailsUnreadable, files: Vec::new() }).collect();
    assert_eq!(got, sorted(want));
    let read: i64 = s.conn().query_row("SELECT count(DISTINCT meeting_id) FROM passages WHERE file = 'transcript.txt'", [], |r| r.get(0)).unwrap();
    assert_eq!(read, 4, "every transcript is read");
    let st = status(&s, &f);
    assert_eq!((st["meetings"].clone(), st["unreadable_meetings"].clone()), (json!(4), json!(0)), "read, and never counted");
    let fixed = folders[0].0;
    write(&f.folder(fixed), "meeting.json", r#"{"schemaVersion":2,"name":"Skadet møte","startedAt":"2026-05-01T08:00:00.000Z"}"#);
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![Change::Resolved { folder: fixed.to_string(), was: Code::DetailsUnreadable, gone: false }]);
    assert_eq!(rows(&s)[0], ("Skadet møte".to_string(), true));
}

fn logs_of(f: &Fixture) -> PathBuf {
    f.events.parent().unwrap().join("logs")
}

/// Every line of the kept log so far as (kind, data), files in name order, each line's version checked and taken out.
fn lines(f: &Fixture) -> Vec<(String, Value)> {
    let Ok(read) = fs::read_dir(logs_of(f)) else { return Vec::new() };
    let mut files: Vec<PathBuf> = read.map(|e| e.unwrap().path()).collect();
    files.sort();
    let mut out = Vec::new();
    for file in files {
        let text = fs::read_to_string(&file).unwrap();
        for word in ["Kvartalsmøte", "Tallene", "kvartalet"] {
            assert!(!text.contains(word), "meeting text in the log: {text}");
        }
        for one in text.lines() {
            let v: Value = serde_json::from_str(one).unwrap_or_else(|e| panic!("not one JSON object ({e}): {one}"));
            let mut data = v["data"].clone();
            assert_eq!(data["version"], VERSION, "{one}");
            data.as_object_mut().unwrap().remove("version");
            out.push((v["type"].as_str().unwrap().to_string(), data));
        }
    }
    out
}

#[test]
fn a_meeting_saved_by_a_newer_arvid_is_one_line_in_the_kept_log_however_many_scans_find_it() {
    let f = empty();
    later(&f, LATER_V3);
    let logs = logs_of(&f);
    let mut h = Helper::start_with(&[
        OsStr::new("--events"),
        f.events.as_os_str(),
        OsStr::new("--index"),
        f.index.as_os_str(),
        OsStr::new("--logs"),
        logs.as_os_str(),
        OsStr::new("--arvid-version"),
        OsStr::new(VERSION),
    ]);
    for id in 1..4 {
        h.result(id, "scan", json!({}));
    }
    let st = h.result(4, "status", json!({}));
    assert_eq!((st["meetings"].clone(), st["unreadable_meetings"].clone()), (json!(0), json!(1)), "{st}");
    let line = |kind: &str, data: Value| (kind.to_string(), data);
    let unreadable = line(
        "unreadable",
        json!({"folder": LATER, "code": "newer_format", "sentence": NEWER_SENTENCE, "error_kind": "InvalidData", "os_error": null}),
    );
    assert_eq!(lines(&f), [line("index_start", json!({"meetings": 0, "unreadable_meetings": 0})), unreadable], "one line for three scans");
    write(&f.folder(LATER), "meeting.json", LATER_V2);
    h.result(5, "scan", json!({}));
    assert_eq!(
        lines(&f)[2..],
        [
            line("resolved", json!({"folder": LATER, "was": "newer_format", "how": "read", "sentence": "Arvid read this folder again, and this no longer applies."})),
            line("meetings_changed", json!({"added": 1, "removed": 0, "meetings": 1})),
        ]
    );
    assert_eq!(h.finish(), Some(0));
}

#[test]
fn the_check_names_a_meeting_saved_by_a_newer_arvid_and_reads_a_damaged_version_by_its_folder_name() {
    let f = empty();
    let meeting = |id: &str, head: &str| {
        write(&f.folder(id), "meeting.json", format!(r#"{head}"name":"Møte","startedAt":"2026-05-01T08:00:00.000Z"}}"#));
        write(&f.folder(id), "transcript.txt", "[00:00:01] Hei.\n");
    };
    let damaged = "skadet_2026-05-02_100000";
    meeting(LATER, r#"{"schemaVersion":3,"#);
    meeting(damaged, r#"{"schemaVersion":"x","#);
    meeting("uten-nummer_2026-05-03_100000", "{");
    meeting("en_2026-05-04_100000", r#"{"schemaVersion":1,"#);
    meeting("to_2026-05-05_100000", r#"{"schemaVersion":2,"#);
    let before = snapshot(&f.events);
    let temp = tempfile::tempdir().unwrap();
    let r = check(&f.events, temp.path(), &mut (), MAX_TEXT_BYTES, true);
    let want = format!(
        "Checked with Arvid's own reader: {}\nFound 5 folders.\n\n3 read fine.\n\n1 couldn't be read:\n  {LATER}: {NEWER_SENTENCE} (newer_format)\n\n1 was read only in part:\n  {damaged}: {DETAILS_SENTENCE} (details_unreadable)\n\nNothing was written in this folder.\n",
        f.events.display()
    );
    assert_eq!(r.text, want, "no Mac note: that is for a folder Arvid isn't allowed to open");
    assert_eq!(r.code, 1, "a folder couldn't be read");
    assert_eq!(snapshot(&f.events), before, "nothing was written in the folder");
    assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 0, "the temporary index was left behind");
}

#[test]
fn the_meetings_tool_counts_a_meeting_saved_by_a_newer_arvid_among_those_it_could_not_read() {
    let f = tree();
    later(&f, LATER_V3);
    built(&f);
    let mut d = Door::start(&f.index);
    let list = d.tool(1, "list_meetings", json!({}));
    assert_eq!(list.ok()["unreadable_meetings"], 1, "{}", list.ok());
    assert!(!ids(list.ok()).iter().any(|id| id == LATER), "{}", list.ok());
    assert_eq!(d.finish(), Some(0));
}
