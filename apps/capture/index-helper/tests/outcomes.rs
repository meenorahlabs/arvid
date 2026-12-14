//! What a scan keeps about the meeting folders it could not fully use. Every folder under `events` ends a scan in one
//! of four outcomes: read; couldn't be read (`denied`, `missing`, `read_error`); not a meeting (`no_meeting_files`, or
//! `help_question` for Arvid Help's own folders); read in part (`details_unreadable`, `text_cut`). The index keeps each
//! reason, and a scan tells its observer only when a folder's reason appears, changes or goes, never because its
//! fingerprint alone changed. A folder that couldn't be read is read again on every scan, and a meeting read before
//! keeps its rows until it reads again. `status` gives the count and the list. Read failures are injected through the
//! observer, so every case runs on every system; the real "not allowed" of a folder and of a file is the Unix-only
//! test at the end.

#[path = "support/fixtures.rs"]
mod fixtures;

use std::collections::BTreeSet;
use std::fs;
use std::io::{self, ErrorKind};

use arvid_index::outcomes::{read_code, Change, Code};
use arvid_index::scan::{self, ScanObserver};
use arvid_index::state::Shared;
use arvid_index::store::{Opened, Store};
use serde_json::{json, Value};

use fixtures::*;

/// Fails the reads of the folders in `fail` with an error whose message carries a made-up word and a path, and keeps
/// every folder it was asked about and every change it was told.
#[derive(Default)]
struct Watch {
    fail: Vec<(String, ErrorKind)>,
    asked: Vec<String>,
    changes: Vec<Change>,
}

impl ScanObserver for Watch {
    fn before_read(&mut self, meeting: &str) -> io::Result<()> {
        self.asked.push(meeting.to_string());
        match self.fail.iter().find(|(m, _)| m == meeting) {
            Some((_, kind)) => Err(io::Error::new(*kind, "zqxhemmelig /Users/kari/Documents/Arvid/events")),
            None => Ok(()),
        }
    }

    fn outcome_changed(&mut self, change: &Change) {
        self.changes.push(change.clone());
    }
}

fn failing(folder: &str, kind: ErrorKind) -> Watch {
    Watch { fail: vec![(folder.to_string(), kind)], ..Watch::default() }
}

fn open(f: &Fixture) -> Store {
    Store::open(&f.index).unwrap().0
}

/// The changes in a stable order: the order inside one scan is not part of the contract.
fn sorted(mut v: Vec<Change>) -> Vec<Change> {
    v.sort_by_key(|c| format!("{c:?}"));
    v
}

/// One scan with `w` and the text cap `cap`: its changes, sorted. `w.asked` then holds the folders this scan read.
fn scan_cap(s: &mut Store, f: &Fixture, w: &mut Watch, cap: usize) -> Vec<Change> {
    w.asked.clear();
    w.changes.clear();
    scan::scan(s, &f.events, cap, w).unwrap();
    sorted(std::mem::take(&mut w.changes))
}

fn scan_with(s: &mut Store, f: &Fixture, w: &mut Watch) -> Vec<Change> {
    scan_cap(s, f, w, scan::MAX_TEXT_BYTES)
}

fn status(s: &Store, f: &Fixture) -> Value {
    Shared::new(&f.index, Some(Opened::Kept)).status(Some(s.conn()))
}

fn unreadable(folder: &str, code: Code, kind: &str) -> Change {
    Change::Unreadable { folder: folder.to_string(), code, error_kind: kind.to_string(), os_error: None }
}

fn not_a_meeting(folder: &str, code: Code) -> Change {
    Change::NotAMeeting { folder: folder.to_string(), code }
}

fn in_part(folder: &str, code: Code, files: &[&str]) -> Change {
    Change::ReadInPart { folder: folder.to_string(), code, files: files.iter().map(|f| f.to_string()).collect() }
}

fn resolved(folder: &str, was: Code, gone: bool) -> Change {
    Change::Resolved { folder: folder.to_string(), was, gone }
}

/// What the first scan of the fixture tree reports, and `more`: the audio-only folder and Arvid Help's ask are not
/// meetings, and the cut-off `meeting.json` is read in part.
fn tree_changes(more: &[Change]) -> Vec<Change> {
    let mut v = vec![
        not_a_meeting(AUDIO_ONLY, Code::NoMeetingFiles),
        not_a_meeting(ASK, Code::HelpQuestion),
        in_part(BROKEN, Code::DetailsUnreadable, &[]),
    ];
    v.extend_from_slice(more);
    sorted(v)
}

#[test]
fn every_code_has_its_word_and_its_plain_sentence() {
    let table: Vec<(&str, &str, bool)> = Code::ALL.iter().map(|c| (c.word(), c.sentence(), c.counted())).collect();
    assert_eq!(
        table,
        vec![
            ("denied", "Arvid isn't allowed to open this folder or a file in it.", true),
            ("missing", "A file disappeared while Arvid was reading it.", true),
            ("read_error", "Arvid couldn't read a file in this folder.", true),
            ("newer_format", "This meeting was saved by a newer Arvid. Update Arvid to read it.", true),
            ("no_meeting_files", "There is no transcript and no meeting details in this folder.", false),
            ("help_question", "This is one of Arvid's own Help questions, not a meeting.", false),
            ("details_unreadable", "The meeting details file couldn't be read, so the meeting is listed by its folder name.", false),
            ("text_cut", "A file is too long; Arvid read only its first part.", false),
        ]
    );
    for c in Code::ALL {
        assert_eq!(Code::from_word(c.word()), Some(c));
        for word in ["I/O", "index", "error", "_", c.word()] {
            assert!(!c.sentence().contains(word), "the sentence of {} holds {word:?}", c.word());
        }
    }
    for other in ["", "Denied", "denied ", "unreadable", "other"] {
        assert_eq!(Code::from_word(other), None, "{other:?}");
    }
}

#[test]
fn the_read_code_comes_from_the_error_kind_alone() {
    let made = |kind: ErrorKind| io::Error::new(kind, "permission denied, not found");
    assert_eq!(read_code(&made(ErrorKind::PermissionDenied)), Code::Denied);
    assert_eq!(read_code(&made(ErrorKind::NotFound)), Code::Missing);
    for kind in [ErrorKind::InvalidData, ErrorKind::Interrupted, ErrorKind::TimedOut, ErrorKind::UnexpectedEof, ErrorKind::Other] {
        assert_eq!(read_code(&made(kind)), Code::ReadError, "{kind:?}");
    }
    #[cfg(unix)]
    {
        assert_eq!(read_code(&io::Error::from_raw_os_error(13)), Code::Denied, "EACCES");
        assert_eq!(read_code(&io::Error::from_raw_os_error(1)), Code::Denied, "EPERM: how a Mac's privacy settings refuse a folder");
        assert_eq!(read_code(&io::Error::from_raw_os_error(2)), Code::Missing, "ENOENT");
        assert_eq!(read_code(&io::Error::from_raw_os_error(5)), Code::ReadError, "EIO");
    }
    #[cfg(windows)]
    {
        assert_eq!(read_code(&io::Error::from_raw_os_error(5)), Code::Denied, "ERROR_ACCESS_DENIED");
        assert_eq!(read_code(&io::Error::from_raw_os_error(2)), Code::Missing, "ERROR_FILE_NOT_FOUND");
        assert_eq!(read_code(&io::Error::from_raw_os_error(3)), Code::Missing, "ERROR_PATH_NOT_FOUND");
        assert_eq!(read_code(&io::Error::from_raw_os_error(362)), Code::ReadError, "ERROR_CLOUD_FILE_PROVIDER_NOT_RUNNING");
    }
}

#[test]
fn a_folder_that_cannot_be_read_is_kept_with_its_reason_and_read_again_on_every_scan() {
    let f = tree();
    let mut s = open(&f);
    let mut w = failing(UPLOAD, ErrorKind::PermissionDenied);
    assert_eq!(scan_with(&mut s, &f, &mut w), tree_changes(&[unreadable(UPLOAD, Code::Denied, "PermissionDenied")]));
    let st = status(&s, &f);
    assert_eq!((st["meetings"].clone(), st["unreadable_meetings"].clone()), (json!(6), json!(1)), "a folder never read is not in the index");
    let since = st["unreadable"][0]["since"].as_i64().unwrap_or_else(|| panic!("{st}"));
    assert!(since > 1_600_000_000_000, "{since}");
    assert_eq!(st["unreadable"], json!([{"folder": UPLOAD, "code": "denied", "since": since}]));
    for n in 2..5 {
        assert_eq!(scan_with(&mut s, &f, &mut w), vec![], "scan {n}: a folder that fails the same way again changes nothing");
        assert_eq!(w.asked, [UPLOAD], "scan {n}: the failing folder is read again, and only it");
    }
    assert_eq!(status(&s, &f)["unreadable"][0]["since"], since, "since stays while the code stays");
    w.fail.clear();
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![resolved(UPLOAD, Code::Denied, false)], "allowed again, its fingerprint unchanged");
    let st = status(&s, &f);
    assert_eq!((st["meetings"].clone(), st["unreadable_meetings"].clone(), st["unreadable"].clone()), (json!(7), json!(0), json!([])));
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![]);
}

#[test]
fn a_meeting_read_before_that_now_fails_keeps_its_rows_and_is_counted_once() {
    let f = tree();
    let mut s = open(&f);
    let mut w = Watch::default();
    scan_with(&mut s, &f, &mut w);
    let added = f.folder(NORWEGIAN).join("summary_en.txt");
    fs::write(&added, "The meeting was about the price.\n").unwrap();
    w.fail.push((NORWEGIAN.to_string(), ErrorKind::InvalidData));
    for n in 1..4 {
        let got = scan_with(&mut s, &f, &mut w);
        let want = if n == 1 { vec![unreadable(NORWEGIAN, Code::ReadError, "InvalidData")] } else { vec![] };
        assert_eq!(got, want, "scan {n}");
        assert_eq!(w.asked, [NORWEGIAN], "scan {n}: the changed folder is read again");
        let st = status(&s, &f);
        assert_eq!((st["meetings"].clone(), st["unreadable_meetings"].clone()), (json!(7), json!(1)), "scan {n}");
    }
    let (title, passages): (String, i64) = s
        .conn()
        .query_row("SELECT title, (SELECT count(*) FROM passages WHERE meeting_id = ?1) FROM meetings WHERE id = ?1", [NORWEGIAN], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(title, "Kundemøte Fjordlys", "the meeting stays as it was last read");
    assert!(passages > 1, "and stays searchable: {passages} passages");
    fs::remove_file(&added).unwrap();
    w.fail.clear();
    assert_eq!(
        scan_with(&mut s, &f, &mut w),
        vec![resolved(NORWEGIAN, Code::ReadError, false)],
        "put back as it was, so its fingerprint is the stored one again, and fixed: read again all the same"
    );
    assert_eq!(w.asked, [NORWEGIAN]);
    let st = status(&s, &f);
    assert_eq!((st["meetings"].clone(), st["unreadable_meetings"].clone()), (json!(7), json!(0)));
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![]);
    assert!(w.asked.is_empty(), "nothing left to read: {:?}", w.asked);
}

#[test]
fn a_code_change_is_one_change_and_a_failing_folder_that_goes_is_one_more() {
    let f = tree();
    let mut s = open(&f);
    let mut w = failing(LINK, ErrorKind::PermissionDenied);
    scan_with(&mut s, &f, &mut w);
    let set_since = |s: &Store, ms: i64| s.conn().execute("UPDATE unreadable SET since = ?1", [ms]).unwrap();
    set_since(&s, 1);
    w.fail = vec![(LINK.to_string(), ErrorKind::NotFound)];
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![unreadable(LINK, Code::Missing, "NotFound")]);
    let row = status(&s, &f)["unreadable"][0].clone();
    assert_eq!(row["code"], "missing");
    assert!(row["since"].as_i64().unwrap_or(0) > 1_600_000_000_000, "since is set again when the code changes: {row}");
    w.fail = vec![(LINK.to_string(), ErrorKind::TimedOut)];
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![unreadable(LINK, Code::ReadError, "TimedOut")]);
    set_since(&s, 2);
    w.fail = vec![(LINK.to_string(), ErrorKind::Interrupted)];
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![], "another error kind under the same code is no change");
    assert_eq!(status(&s, &f)["unreadable"][0]["code"], "read_error");
    assert_eq!(status(&s, &f)["unreadable"][0]["since"], 2, "since stays while the code stays");
    fs::remove_dir_all(f.folder(LINK)).unwrap();
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![resolved(LINK, Code::ReadError, true)]);
    assert_eq!(status(&s, &f)["unreadable_meetings"], 0);
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![]);
}

#[test]
fn a_folder_that_is_not_a_meeting_changes_only_when_its_code_does() {
    let f = empty();
    let mut s = open(&f);
    let mut w = Watch::default();
    let copy = "kopi_2026-02-01_100000";
    let d = f.folder(copy);
    write(&d, "notes.txt", "[10:00:00] Første linje.\n");
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![not_a_meeting(copy, Code::NoMeetingFiles)]);
    let mut notes = String::from("[10:00:00] Første linje.\n");
    for n in 2..6 {
        notes.push_str(&format!("[10:0{n}:00] Linje {n}.\n"));
        write(&d, "notes.txt", &notes);
        assert_eq!(scan_with(&mut s, &f, &mut w), vec![], "scan {n}: only the fingerprint changed");
        assert_eq!(w.asked, [copy], "scan {n}: the folder was read again");
    }
    write(&d, "transcript.txt", "[00:00:01] Nå er den her.\n");
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![resolved(copy, Code::NoMeetingFiles, false)]);
    assert_eq!(status(&s, &f)["meetings"], 1);
    let ask = "ask_2026-02-02_100000";
    write(&f.folder(ask), "meeting.json", r#"{"schemaVersion":2,"source":"ask"}"#);
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![not_a_meeting(ask, Code::HelpQuestion)]);
    write(&f.folder(ask), "meeting.json", r#"{"schemaVersion":2,"source":"ask","startedAt":"2026-02-02T09:00:00.000Z"}"#);
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![], "the ask changed, its code did not");
    assert_eq!(w.asked, [ask]);
    fs::remove_file(d.join("transcript.txt")).unwrap();
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![not_a_meeting(copy, Code::NoMeetingFiles)], "a meeting that is not one any more");
    assert_eq!(status(&s, &f)["meetings"], 0);
    fs::remove_dir_all(&d).unwrap();
    fs::remove_dir_all(f.folder(ask)).unwrap();
    assert_eq!(scan_with(&mut s, &f, &mut w), sorted(vec![resolved(copy, Code::NoMeetingFiles, true), resolved(ask, Code::HelpQuestion, true)]));
    let st = status(&s, &f);
    assert_eq!((st["unreadable_meetings"].clone(), st["unreadable"].clone()), (json!(0), json!([])), "never counted");
}

#[test]
fn read_in_part_changes_when_its_state_appears_changes_or_goes() {
    let f = empty();
    let mut s = open(&f);
    let mut w = Watch::default();
    let cap = 64;
    let id = "delvis_2026-03-01_100000";
    let d = f.folder(id);
    let step = |s: &mut Store, w: &mut Watch, file: &str, text: String| {
        write(&d, file, text);
        scan_cap(s, &f, w, cap)
    };
    let line = |n: usize| format!("[10:00:00] {}\n", "x".repeat(n - 12));
    assert_eq!(line(64).len(), 64);
    let cut_off = r#"{"schemaVersion":2,"name":"Delv"#.to_string();
    assert_eq!(step(&mut s, &mut w, "meeting.json", cut_off), vec![in_part(id, Code::DetailsUnreadable, &[])], "listed by its folder name");
    assert_eq!(step(&mut s, &mut w, "transcript.txt", "[00:00:01] Første linje.\n".into()), vec![]);
    let two = "[00:00:01] Første linje.\n[00:00:02] Andre.\n".to_string();
    assert_eq!(step(&mut s, &mut w, "transcript.txt", two.clone()), vec![], "still unreadable details; only the fingerprint changed");
    assert_eq!(w.asked, [id]);
    assert_eq!(step(&mut s, &mut w, "notes.txt", line(64)), vec![], "a file of exactly the cap is read whole");
    assert_eq!(step(&mut s, &mut w, "notes.txt", line(65)), vec![in_part(id, Code::TextCut, &["notes.txt"])]);
    assert_eq!(step(&mut s, &mut w, "transcript.txt", line(92)), vec![in_part(id, Code::TextCut, &["notes.txt", "transcript.txt"])]);
    let good = r#"{"schemaVersion":2,"name":"Delvis","startedAt":"2026-03-01T09:00:00.000Z"}"#.to_string();
    assert_eq!(step(&mut s, &mut w, "meeting.json", good), vec![resolved(id, Code::DetailsUnreadable, false)]);
    assert_eq!(step(&mut s, &mut w, "notes.txt", line(64)), vec![in_part(id, Code::TextCut, &["transcript.txt"])]);
    assert_eq!(step(&mut s, &mut w, "transcript.txt", two.clone()), vec![resolved(id, Code::TextCut, false)]);
    assert_eq!(step(&mut s, &mut w, "transcript.txt", line(80)), vec![in_part(id, Code::TextCut, &["transcript.txt"])]);
    fs::remove_dir_all(&d).unwrap();
    assert_eq!(scan_cap(&mut s, &f, &mut w, cap), vec![resolved(id, Code::TextCut, true)]);
    assert_eq!(status(&s, &f)["unreadable_meetings"], 0, "never counted");
}

#[test]
fn a_rebuild_reports_every_reason_afresh() {
    let f = tree();
    let mut s = open(&f);
    let mut w = failing(UPLOAD, ErrorKind::PermissionDenied);
    let first = scan_with(&mut s, &f, &mut w);
    assert_eq!(first, tree_changes(&[unreadable(UPLOAD, Code::Denied, "PermissionDenied")]));
    w.changes.clear();
    scan::rebuild(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut w).unwrap();
    assert_eq!(sorted(std::mem::take(&mut w.changes)), first, "the same reasons again, and nothing resolved");
    assert_eq!(status(&s, &f)["unreadable_meetings"], 1);
}

#[test]
fn status_holds_exactly_its_keys_with_the_count_and_the_sorted_list() {
    let f = tree();
    let mut s = open(&f);
    let mut w = Watch {
        fail: vec![
            (UPLOAD.to_string(), ErrorKind::PermissionDenied),
            (LINK.to_string(), ErrorKind::NotFound),
            (ACCOUNT.to_string(), ErrorKind::InvalidData),
        ],
        ..Watch::default()
    };
    scan_with(&mut s, &f, &mut w);
    let keys = BTreeSet::from([
        "state", "version", "index_version", "sqlite", "meetings", "passages", "bytes", "opened", "events_read", "last_scan",
        "last_read_at", "progress", "settings", "unreadable_meetings", "unreadable",
    ]);
    let st = status(&s, &f);
    assert_eq!(st.as_object().unwrap().keys().map(String::as_str).collect::<BTreeSet<_>>(), keys);
    assert_eq!(st["unreadable_meetings"], 3);
    let list = st["unreadable"].as_array().unwrap();
    let rows: Vec<(&str, &str)> = list.iter().map(|r| (r["folder"].as_str().unwrap(), r["code"].as_str().unwrap())).collect();
    assert_eq!(rows, [(ACCOUNT, "read_error"), (UPLOAD, "denied"), (LINK, "missing")], "sorted by folder name");
    for r in list {
        assert_eq!(r.as_object().unwrap().keys().map(String::as_str).collect::<BTreeSet<_>>(), BTreeSet::from(["folder", "code", "since"]));
    }
    let none = Shared::new(&f.index, None).status(None);
    assert_eq!(none.as_object().unwrap().keys().map(String::as_str).collect::<BTreeSet<_>>(), keys);
    assert_eq!((none["unreadable_meetings"].clone(), none["unreadable"].clone()), (json!(0), json!([])));
}

#[test]
fn a_meeting_read_in_part_that_is_not_a_meeting_any_more_has_its_read_in_part_reason_go() {
    let f = empty();
    let mut s = open(&f);
    let mut w = Watch::default();
    let cap = 64;
    let id = "kort_2026-04-01_100000";
    let d = f.folder(id);
    write(&d, "transcript.txt", format!("[00:00:01] {}\n", "x".repeat(80)));
    assert_eq!(scan_cap(&mut s, &f, &mut w, cap), vec![in_part(id, Code::TextCut, &["transcript.txt"])]);
    fs::remove_file(d.join("transcript.txt")).unwrap();
    write(&d, "notes.txt", "[10:00:00] Bare notater.\n");
    assert_eq!(
        scan_cap(&mut s, &f, &mut w, cap),
        sorted(vec![resolved(id, Code::TextCut, false), not_a_meeting(id, Code::NoMeetingFiles)]),
        "a meeting that is not one any more: its read-in-part reason goes with it"
    );
    assert_eq!(status(&s, &f)["meetings"], 0);
}

#[test]
fn a_meeting_read_before_that_fails_and_then_goes_leaves_the_index_in_the_same_scan() {
    let f = tree();
    let mut s = open(&f);
    let mut w = Watch::default();
    scan_with(&mut s, &f, &mut w);
    fs::write(f.folder(NORWEGIAN).join("summary_en.txt"), "The meeting was about the price.\n").unwrap();
    w.fail.push((NORWEGIAN.to_string(), ErrorKind::InvalidData));
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![unreadable(NORWEGIAN, Code::ReadError, "InvalidData")]);
    fs::remove_dir_all(f.folder(NORWEGIAN)).unwrap();
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![resolved(NORWEGIAN, Code::ReadError, true)]);
    let st = status(&s, &f);
    assert_eq!((st["meetings"].clone(), st["unreadable_meetings"].clone()), (json!(6), json!(0)), "gone from the index with its reason");
}

#[cfg(unix)]
#[test]
fn a_folder_or_a_file_the_user_may_not_read_is_denied_and_read_again_once_allowed() {
    use std::os::unix::fs::PermissionsExt;
    let f = tree();
    let mut s = open(&f);
    let mut w = Watch::default();
    let file = f.folder(UPLOAD).join("transcript.txt");
    fs::set_permissions(&file, fs::Permissions::from_mode(0o000)).unwrap();
    fs::set_permissions(f.folder(LINK), fs::Permissions::from_mode(0o000)).unwrap();
    let blocked = fs::File::open(&file).is_err() && fs::read_dir(f.folder(LINK)).is_err();
    let got = scan_with(&mut s, &f, &mut w);
    fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
    fs::set_permissions(f.folder(LINK), fs::Permissions::from_mode(0o755)).unwrap();
    if !blocked {
        eprintln!("this runner reads a 000 file or folder (root): the denied case is not observable here");
        return;
    }
    let denied = |folder: &str| Change::Unreadable { folder: folder.to_string(), code: Code::Denied, error_kind: "PermissionDenied".into(), os_error: Some(13) };
    assert_eq!(got, tree_changes(&[denied(UPLOAD), denied(LINK)]));
    assert_eq!(status(&s, &f)["unreadable_meetings"], 2);
    assert_eq!(
        scan_with(&mut s, &f, &mut w),
        sorted(vec![resolved(UPLOAD, Code::Denied, false), resolved(LINK, Code::Denied, false)]),
        "allowed again: a change of permission is no change of fingerprint, and both are read"
    );
    let st = status(&s, &f);
    assert_eq!((st["meetings"].clone(), st["unreadable_meetings"].clone()), (json!(7), json!(0)));
    fs::set_permissions(f.folder(LINK), fs::Permissions::from_mode(0o000)).unwrap();
    let again = scan_with(&mut s, &f, &mut w);
    let st = status(&s, &f);
    fs::set_permissions(f.folder(LINK), fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(again, vec![denied(LINK)], "a meeting read before that is not allowed any more");
    assert_eq!((st["meetings"].clone(), st["unreadable_meetings"].clone()), (json!(7), json!(1)), "kept as it was read, and counted");
    assert_eq!(
        scan_with(&mut s, &f, &mut w),
        vec![resolved(LINK, Code::Denied, false)],
        "allowed again with exactly the fingerprint it had when it was read: read all the same"
    );
    assert_eq!(status(&s, &f)["unreadable_meetings"], 0);
}

#[cfg(windows)]
#[test]
fn a_meeting_folder_windows_will_not_let_the_user_list_is_kept_counted_as_denied_and_read_again_once_allowed() {
    use std::process::Command;
    /// Takes the deny entry off again however the test ends, so the temporary folder can be removed.
    struct Allow(std::path::PathBuf, String);
    impl Drop for Allow {
        fn drop(&mut self) {
            let removed = Command::new("icacls").arg(&self.0).arg("/remove:d").arg(&self.1).output();
            if !removed.map(|o| o.status.success()).unwrap_or(false) {
                let _ = Command::new("icacls").arg(&self.0).arg("/reset").output();
            }
        }
    }
    let f = tree();
    let mut s = open(&f);
    let mut w = Watch::default();
    scan_with(&mut s, &f, &mut w);
    assert_eq!(status(&s, &f)["meetings"], 7);
    let user = std::env::var("USERNAME").expect("USERNAME names the user running the tests");
    let dir = f.folder(LINK);
    let deny = Command::new("icacls").arg(&dir).arg("/deny").arg(format!("{user}:(R)")).output().unwrap();
    let allow = Allow(dir.clone(), user);
    assert!(deny.status.success(), "icacls /deny failed: {}", String::from_utf8_lossy(&deny.stdout));
    let err = match fs::read_dir(&dir) {
        Ok(_) => {
            eprintln!("this runner still lists a folder whose Read is denied (an elevated token): the denied case is not observable here");
            return;
        }
        Err(err) => err,
    };
    assert_eq!(err.raw_os_error(), Some(5), "{err:?}");
    let got = scan_with(&mut s, &f, &mut w);
    let st = status(&s, &f);
    drop(allow);
    let denied = Change::Unreadable { folder: LINK.to_string(), code: Code::Denied, error_kind: "PermissionDenied".into(), os_error: Some(5) };
    assert_eq!(got, vec![denied], "still listed: the meeting is kept and counted, not removed");
    assert_eq!((st["meetings"].clone(), st["unreadable_meetings"].clone()), (json!(7), json!(1)));
    assert!(fs::read_dir(&dir).is_ok(), "the deny entry was taken off again");
    assert_eq!(scan_with(&mut s, &f, &mut w), vec![resolved(LINK, Code::Denied, false)], "allowed again, its fingerprint unchanged");
    assert_eq!(status(&s, &f)["unreadable_meetings"], 0);
}
