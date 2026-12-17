//! A note an assistant saves in the running meeting (`assistant-notes.txt`, written by the plugin's door) should be
//! found by a search within about a minute. Arvid has no timer for it: at each call of the main window's watcher
//! (`running_meeting_set`, every 60 s while a meeting runs) Rust looks at the size and the time of the running
//! meeting's note file, never at its text, and asks the helper for one fresh scan (`why=assistant_notes`) when the
//! file is there and differs from the last look. The fresh scan's own rules hold: skipped while the helper is off,
//! not started or restarting, and remembered once while a scan waits. "None" and a build with the switch off look at
//! nothing. The helper is a fake and the clock a fake one (`index_fake.rs`). Wired from `lib.rs` as
//! `#[cfg(test)] mod index_running_look_tests;`.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::index::{Clock, Running, RunningMeeting, SupState, POLL};
use crate::index_fake::{eventually, rig_with, Behaviour, Rig};

#[test]
fn a_note_rewritten_to_the_same_size_is_seen_by_its_time() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path(), answering(), true);
    let path = notes(tmp.path(), KUNDE);
    append(&path, FIRST);
    let t0 = fs::metadata(&path).unwrap().modified().unwrap();
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW), Ok(Running::Set));
    eventually("the first look asked one scan", || scans(&r) == 1);
    let same_size = FIRST.replace("Tre", "Fem");
    assert_eq!(same_size.len(), FIRST.len());
    fs::write(&path, &same_size).unwrap();
    fs::OpenOptions::new().write(true).open(&path).unwrap().set_modified(t0 + std::time::Duration::from_secs(60)).unwrap();
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW + 60_000), Ok(Running::Set));
    eventually("a note changed in place asked one more scan", || scans(&r) == 2);
}

const NOW: u64 = 1_797_498_360_000;
const KUNDE: &str = "kundemote-fjordlys_2026-12-17_100500";
const OTHER: &str = "styremote_2026-12-16_140000";
const NOTES: &str = "assistant-notes.txt";
const FIRST: &str = "11:42 · Claude · Konkurrentenes priser\nTre leverandører, prisene fra nettsidene i dag.\n";
const SECOND: &str = "\n11:58 · Codex · Neste møte\nKari Nordmann foreslo torsdag.\n";

fn meeting(id: &str) -> RunningMeeting {
    RunningMeeting { meeting_id: id.to_string(), started_at: "2026-12-17T09:05:00.000Z".to_string() }
}

fn scan_result() -> Value {
    json!({"seen": 3, "added": 0, "changed": 1, "removed": 0, "unchanged": 2, "failed": 0, "changed_during_read": 0, "ms": 9})
}

fn answering() -> Behaviour {
    Behaviour { result_for: Some(("scan".into(), scan_result())), ..Behaviour::default() }
}

fn silent() -> Behaviour {
    Behaviour { answers: false, ..Behaviour::default() }
}

/// A supervisor over fakes whose index is in `dir/index` and whose meetings are in `dir/events`, with a folder for
/// each of the two meetings. The helper is started (asked nothing) unless `start` is false.
fn rig_in(dir: &Path, b: Behaviour, start: bool) -> Rig {
    for p in [dir.join("index"), dir.join("events").join(KUNDE), dir.join("events").join(OTHER)] {
        fs::create_dir_all(p).unwrap();
    }
    let r = rig_with(Some(b), dir.join("index").join("meetings.sqlite"), dir.join("events"));
    if start {
        r.sup.start();
        eventually("the helper runs", || r.sup.state() == SupState::Running);
    }
    r
}

fn notes(dir: &Path, id: &str) -> PathBuf {
    dir.join("events").join(id).join(NOTES)
}

fn append(path: &Path, text: &str) {
    fs::OpenOptions::new().create(true).append(true).open(path).unwrap().write_all(text.as_bytes()).unwrap();
}

fn scans(r: &Rig) -> usize {
    if r.spawner.spawn_count() == 0 {
        return 0;
    }
    r.spawner.last().methods().iter().filter(|m| *m == "scan").count()
}

fn fresh_lines(r: &Rig) -> Vec<String> {
    r.logs().into_iter().filter(|l| l.starts_with("index: fresh_scan ")).collect()
}

fn polls(r: &Rig, n: usize) {
    for _ in 0..n {
        r.clock.sleep(POLL);
    }
}

/// The silent helper answers its `n`th request (from 0) with a scan's result.
fn answer(r: &Rig, n: usize) {
    let p = r.spawner.last();
    let id = p.requests.lock().unwrap()[n]["id"].clone();
    let line = json!({"jsonrpc": "2.0", "id": id, "result": scan_result()}).to_string();
    assert!(p.write_line(&line), "the fake helper's stdout is closed");
}

#[test]
fn one_scan_is_asked_for_each_change_of_the_running_meeting_s_notes_and_none_while_it_is_absent_or_unchanged() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path(), answering(), true);
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW), Ok(Running::Set));
    polls(&r, 50);
    assert_eq!(scans(&r), 0, "no notes yet, no scan");
    append(&notes(tmp.path(), KUNDE), FIRST);
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW + 60_000), Ok(Running::Set));
    eventually("the first note asked one scan", || scans(&r) == 1);
    eventually("its line was written", || fresh_lines(&r).len() == 1);
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW + 120_000), Ok(Running::Set));
    polls(&r, 50);
    assert_eq!(scans(&r), 1, "an unchanged file asks nothing");
    append(&notes(tmp.path(), KUNDE), SECOND);
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW + 180_000), Ok(Running::Set));
    eventually("the second note asked one more scan", || scans(&r) == 2);
    assert_eq!(r.sup.running_set(true, None, NOW + 240_000), Ok(Running::Cleared));
    polls(&r, 50);
    assert_eq!(scans(&r), 2, "the meeting's end through this command asks no scan of its own");
    assert_eq!(fs::read_to_string(notes(tmp.path(), KUNDE)).unwrap(), format!("{FIRST}{SECOND}"), "the file was not touched");
}

#[test]
fn none_off_and_a_note_in_another_meeting_ask_nothing_and_a_note_found_later_is_asked_for_then() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path(), answering(), true);
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW), Ok(Running::Set));
    append(&notes(tmp.path(), OTHER), FIRST);
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW + 60_000), Ok(Running::Set));
    polls(&r, 50);
    assert_eq!(scans(&r), 0, "a note in a meeting that is not running is not this look's");
    append(&notes(tmp.path(), KUNDE), FIRST);
    assert_eq!(r.sup.running_set(true, None, NOW + 120_000), Ok(Running::Cleared));
    assert_eq!(r.sup.running_set(false, Some(&meeting(KUNDE)), NOW + 180_000), Ok(Running::Off));
    polls(&r, 50);
    assert_eq!(scans(&r), 0, "none and off look at nothing");
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW + 240_000), Ok(Running::Set));
    eventually("the note is asked for at the next call that looks", || scans(&r) == 1);
    // A folder or a link of the file's name is no note.
    fs::remove_file(notes(tmp.path(), OTHER)).unwrap();
    fs::create_dir(notes(tmp.path(), OTHER)).unwrap();
    assert_eq!(r.sup.running_set(true, Some(&meeting(OTHER)), NOW + 300_000), Ok(Running::Set));
    polls(&r, 50);
    assert_eq!(scans(&r), 1, "a folder named like the file asked a scan");
    // With indexing off the scan is skipped with its word, and the answer to the window is still Set.
    let off = tempfile::tempdir().unwrap();
    let o = rig_in(off.path(), answering(), false);
    o.sup.start_with(false);
    append(&notes(off.path(), KUNDE), FIRST);
    assert_eq!(o.sup.running_set(true, Some(&meeting(KUNDE)), NOW), Ok(Running::Set));
    assert_eq!(o.spawner.spawn_count(), 0);
    assert_eq!(fresh_lines(&o), vec!["index: fresh_scan why=assistant_notes skipped=off".to_string()]);
}

#[cfg(unix)]
#[test]
fn a_link_named_like_the_notes_file_is_not_followed() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path(), answering(), true);
    let elsewhere = tmp.path().join("elsewhere.txt");
    fs::write(&elsewhere, FIRST).unwrap();
    std::os::unix::fs::symlink(&elsewhere, notes(tmp.path(), KUNDE)).unwrap();
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW), Ok(Running::Set));
    append(&elsewhere, SECOND);
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW + 60_000), Ok(Running::Set));
    polls(&r, 50);
    assert_eq!(scans(&r), 0, "a link counts as no notes file");
}

#[test]
fn a_change_while_a_scan_waits_is_remembered_once_and_asked_when_that_scan_ends() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path(), silent(), true);
    assert_eq!(r.sup.fresh_scan(crate::index::Why::MeetingEnd), crate::index::Fresh::Asked);
    eventually("the meeting-end scan reached the helper", || scans(&r) == 1);
    append(&notes(tmp.path(), KUNDE), FIRST);
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW), Ok(Running::Set));
    append(&notes(tmp.path(), KUNDE), SECOND);
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW + 60_000), Ok(Running::Set));
    polls(&r, 20);
    assert_eq!(scans(&r), 1, "never two scans at once");
    answer(&r, 0);
    eventually("the remembered ask was made once", || scans(&r) == 2);
    answer(&r, 1);
    eventually("both scans' lines are written", || fresh_lines(&r).len() == 4);
    polls(&r, 50);
    assert_eq!(scans(&r), 2, "two changes while one scan waited make one more scan, not two");
    let lines = fresh_lines(&r);
    assert_eq!(lines[0], "index: fresh_scan why=assistant_notes skipped=running");
    assert_eq!(lines[1], "index: fresh_scan why=assistant_notes skipped=running");
    assert!(lines[2].starts_with("index: fresh_scan why=meeting_end ms="), "{lines:?}");
    assert!(lines[3].starts_with("index: fresh_scan why=assistant_notes ms="), "{lines:?}");
}

#[test]
fn the_scan_s_line_names_the_reason_and_never_the_meeting_or_a_path_and_the_look_never_reads_the_file() {
    let tmp = tempfile::Builder::new().prefix("zqxmappe").tempdir().unwrap();
    let r = rig_in(tmp.path(), answering(), true);
    let marked = "zqxmerke-moete_2026-12-17_090500";
    fs::create_dir_all(tmp.path().join("events").join(marked)).unwrap();
    append(&notes(tmp.path(), marked), FIRST);
    assert_eq!(r.sup.running_set(true, Some(&meeting(marked)), NOW), Ok(Running::Set));
    eventually("one scan's line", || fresh_lines(&r).len() == 1);
    let line = &fresh_lines(&r)[0];
    assert!(line.starts_with("index: fresh_scan why=assistant_notes ms="), "{line}");
    assert!(line.ends_with(" seen=3 added=0 changed=1 removed=0 failed=0"), "{line}");
    for l in r.logs() {
        for word in ["zqxmerke", "zqxmappe", "assistant-notes", "Konkurrentenes", "Claude", "11:42", "events"] {
            assert!(!l.contains(word), "a log line carries {word:?}: {l}");
        }
    }
    let fresh = include_str!("index/fresh.rs");
    assert_eq!(fresh.matches("\"assistant_notes\"").count(), 1, "the reason's word is fresh.rs's");
    assert!(fresh.contains("\"meeting_end\"") && fresh.contains("\"launch\""), "the other two reasons stay");
    let running = include_str!("index/running.rs");
    assert_eq!(running.matches("fresh_scan(Why::AssistantNotes)").count(), 1);
    assert_eq!(running.matches("\"assistant-notes.txt\"").count(), 1, "the file is named once");
    assert!(running.contains("symlink_metadata("), "the look never follows a link");
    for word in ["fs::read(", "read_to_string", "File::open", ".read(true)", "fs::metadata("] {
        assert!(!running.contains(word), "running.rs holds {word}: it only looks at the size and time");
    }
}
