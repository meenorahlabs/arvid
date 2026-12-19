//! The running meeting's assistant notes, read for the main window's "Assistant notes" tab: `assistant_notes_read`
//! answers the text of `<events>/<meeting>/assistant-notes.txt` up to its last line break. In this order: a window other
//! than the main one is `wrong_window`; with `ASSISTANT_NOTES` off it is `off`; a meeting id that is not a plain folder
//! name is `bad_meeting`; only then is a path built. The meeting folder counts only by the door's own rule (its true
//! path directly inside the true events folder, the same name, a folder), so a linked meeting folder is never
//! followed; the notes file is looked at without following a link, and a link, a folder or (on Unix) a file with a
//! second hard link is no file. At most 512 KiB and one byte are read, never the whole file first; past 512 KiB the
//! first 512 KiB are kept, cut at their last line break; a byte that is not UTF-8 becomes U+FFFD. Every other case is
//! the empty text, and nothing is logged. This module's name starts with `index_`, the filter the Windows pull-request
//! job runs (`pr-rust-windows.yml`); the link and hard-link cases are Unix only. Wired from `lib.rs` as
//! `#[cfg(test)] mod index_live_notes_tests;`.

use std::cell::Cell;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use crate::index::{notes_read_call, read_capped, LIVE_NOTES_MAX};

const KUNDE: &str = "kundemote-fjordlys_2026-12-17_100500";
const OTHER: &str = "styremote_2026-12-16_140000";
const FIRST: &str = "10:14 · Claude · Pris avtalt\nFjordlys betaler 4 200 kr i måneden fra januar.\nSources: transcript 10:12\n\n";
const SECOND: &str = "10:20 · Neste møte\nTorsdag 10:00.\n\n";

/// `dir/events` with a folder for each of the two meetings.
fn events_in(dir: &Path) -> PathBuf {
    let events = dir.join("events");
    for meeting in [KUNDE, OTHER] {
        fs::create_dir_all(events.join(meeting)).unwrap();
    }
    events
}

fn notes(events: &Path, meeting: &str) -> PathBuf {
    events.join(meeting).join("assistant-notes.txt")
}

/// The command's logic for the main window with the switch on, over `events`.
fn read(events: &Path, meeting: &str) -> Result<String, &'static str> {
    notes_read_call("main", true, meeting, &|| Some(events.to_path_buf()))
}

#[test]
fn the_window_then_the_switch_then_the_name_are_checked_and_no_path_is_built_before_all_three_pass() {
    let tmp = tempfile::tempdir().unwrap();
    let events = events_in(tmp.path());
    fs::write(notes(&events, KUNDE), FIRST).unwrap();
    let built = Cell::new(0);
    let place = || {
        built.set(built.get() + 1);
        Some(events.clone())
    };
    for label in ["panel", "detect", "", "Main", "main ", "main2"] {
        for on in [true, false] {
            for id in [KUNDE, "../x", ""] {
                assert_eq!(notes_read_call(label, on, id, &place), Err("wrong_window"), "{label:?} {on} {id:?}");
            }
        }
    }
    for id in [KUNDE, "../x", "", "."] {
        assert_eq!(notes_read_call("main", false, id, &place), Err("off"), "{id:?}: the switch answers before the name");
    }
    assert_eq!(notes_read_call("main", true, "../x", &place), Err("bad_meeting"));
    assert_eq!(built.get(), 0, "no path is built before the three checks pass");
    assert_eq!(notes_read_call("main", true, KUNDE, &place), Ok(FIRST.to_string()));
    assert_eq!(built.get(), 1);
}

#[test]
fn a_meeting_id_that_is_not_a_plain_folder_name_is_bad_meeting() {
    let tmp = tempfile::tempdir().unwrap();
    let events = events_in(tmp.path());
    fs::write(notes(&events, KUNDE), FIRST).unwrap();
    let trailing = format!("{KUNDE}/");
    let nul = format!("{KUNDE}\0");
    let inside = format!("{KUNDE}/assistant-notes.txt");
    for id in [
        "", ".", "..", "../x", "x/..", ".hidden", "a/b", "a\\b", "a:b", "/abs", "\\abs", "C:", "kunde..mote",
        nul.as_str(), trailing.as_str(), inside.as_str(),
    ] {
        assert_eq!(read(&events, id), Err("bad_meeting"), "{id:?}");
    }
    assert_eq!(read(&events, KUNDE), Ok(FIRST.to_string()));
}

#[test]
fn the_notes_are_answered_as_written_up_to_their_last_line_break() {
    // The temporary folder's path holds a link on the Mac (/var is /private/var): the door's rule compares the true
    // paths of both folders, so a meeting read through it still counts.
    let tmp = tempfile::tempdir().unwrap();
    let events = events_in(tmp.path());
    let path = notes(&events, KUNDE);
    fs::write(&path, format!("{FIRST}{SECOND}")).unwrap();
    assert_eq!(read(&events, KUNDE), Ok(format!("{FIRST}{SECOND}")));
    fs::write(&path, format!("{FIRST}{SECOND}10:31 · Codex · Halvskrevet")).unwrap();
    assert_eq!(read(&events, KUNDE), Ok(format!("{FIRST}{SECOND}")), "a note being written is never half shown");
    let crlf = "10:14 · Claude · Pris\r\nTekst\r\n\r\n";
    fs::write(&path, crlf).unwrap();
    assert_eq!(read(&events, KUNDE), Ok(crlf.to_string()), "line ends come back as written");
    fs::write(&path, "uten linjeskift").unwrap();
    assert_eq!(read(&events, KUNDE), Ok(String::new()), "a file with no line break shows nothing");
    fs::write(&path, "").unwrap();
    assert_eq!(read(&events, KUNDE), Ok(String::new()));
    fs::write(notes(&events, OTHER), SECOND).unwrap();
    assert_eq!(read(&events, OTHER), Ok(SECOND.to_string()), "any meeting folder the main window names");
}

#[test]
fn no_events_folder_no_meeting_folder_or_no_notes_file_answers_the_empty_text() {
    let tmp = tempfile::tempdir().unwrap();
    let events = tmp.path().join("events");
    assert_eq!(read(&events, KUNDE), Ok(String::new()), "no events folder");
    fs::create_dir_all(&events).unwrap();
    assert_eq!(read(&events, KUNDE), Ok(String::new()), "no meeting folder");
    fs::create_dir_all(events.join(KUNDE)).unwrap();
    assert_eq!(read(&events, KUNDE), Ok(String::new()), "no notes file");
    assert_eq!(notes_read_call("main", true, KUNDE, &|| None), Ok(String::new()), "no Documents folder");
    fs::write(notes(&events, KUNDE), FIRST).unwrap();
    assert_eq!(read(&events, KUNDE), Ok(FIRST.to_string()));
}

#[test]
fn a_folder_named_like_the_notes_file_or_a_file_named_like_the_meeting_answers_the_empty_text() {
    let tmp = tempfile::tempdir().unwrap();
    let events = events_in(tmp.path());
    fs::create_dir_all(notes(&events, KUNDE)).unwrap();
    fs::write(notes(&events, KUNDE).join("inside.txt"), FIRST).unwrap();
    assert_eq!(read(&events, KUNDE), Ok(String::new()), "a folder where the notes file should be");
    let loose = "loose_2026-12-17_090000";
    fs::write(events.join(loose), FIRST).unwrap();
    assert_eq!(read(&events, loose), Ok(String::new()), "a file where a meeting folder should be");
}

#[cfg(unix)]
#[test]
fn a_notes_file_that_is_a_link_is_never_followed() {
    use std::os::unix::fs::symlink;
    let tmp = tempfile::tempdir().unwrap();
    let events = events_in(tmp.path());
    let elsewhere = tmp.path().join("elsewhere.txt");
    fs::write(&elsewhere, "zqxmerke · utenfor\n").unwrap();
    symlink(&elsewhere, notes(&events, KUNDE)).unwrap();
    assert_eq!(read(&events, KUNDE), Ok(String::new()), "a link to a file outside");
    fs::remove_file(notes(&events, KUNDE)).unwrap();
    fs::write(notes(&events, OTHER), FIRST).unwrap();
    symlink(notes(&events, OTHER), notes(&events, KUNDE)).unwrap();
    assert_eq!(read(&events, KUNDE), Ok(String::new()), "a link to another meeting's notes");
    fs::remove_file(notes(&events, KUNDE)).unwrap();
    symlink(tmp.path().join("gone.txt"), notes(&events, KUNDE)).unwrap();
    assert_eq!(read(&events, KUNDE), Ok(String::new()), "a link to nothing");
}

#[cfg(unix)]
#[test]
fn a_notes_file_with_a_second_hard_link_answers_the_empty_text() {
    let tmp = tempfile::tempdir().unwrap();
    let events = events_in(tmp.path());
    fs::write(notes(&events, KUNDE), FIRST).unwrap();
    assert_eq!(read(&events, KUNDE), Ok(FIRST.to_string()));
    let twin = tmp.path().join("twin.txt");
    fs::hard_link(notes(&events, KUNDE), &twin).unwrap();
    assert_eq!(read(&events, KUNDE), Ok(String::new()));
    fs::remove_file(&twin).unwrap();
    assert_eq!(read(&events, KUNDE), Ok(FIRST.to_string()), "one link again: read");
}

#[cfg(unix)]
#[test]
fn a_meeting_folder_that_is_a_link_is_never_followed() {
    use std::os::unix::fs::symlink;
    let tmp = tempfile::tempdir().unwrap();
    let events = events_in(tmp.path());
    fs::write(notes(&events, OTHER), FIRST).unwrap();
    let linked = "lenket_2026-12-17_110000";
    symlink(events.join(OTHER), events.join(linked)).unwrap();
    assert_eq!(read(&events, linked), Ok(String::new()), "a link to another meeting folder inside");
    let outside = tmp.path().join("outside");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("assistant-notes.txt"), "zqxmerke\n").unwrap();
    let away = "borte_2026-12-17_120000";
    symlink(&outside, events.join(away)).unwrap();
    assert_eq!(read(&events, away), Ok(String::new()), "a link to a folder outside");
    let same = tmp.path().join("elsewhere").join(KUNDE);
    fs::create_dir_all(&same).unwrap();
    fs::write(same.join("assistant-notes.txt"), "zqxmerke\n").unwrap();
    fs::remove_dir_all(events.join(KUNDE)).unwrap();
    symlink(&same, events.join(KUNDE)).unwrap();
    assert_eq!(read(&events, KUNDE), Ok(String::new()), "a link to a folder of the same name elsewhere");
    assert_eq!(read(&events, OTHER), Ok(FIRST.to_string()), "the real folder still reads");
}

#[test]
fn only_the_assistant_notes_file_is_ever_read() {
    let tmp = tempfile::tempdir().unwrap();
    let events = events_in(tmp.path());
    for (name, text) in [("transcript.txt", "zqxmerke transkripsjon\n"), ("notes.txt", "zqxmerke notater\n"), ("meeting.json", "{\"zqxmerke\": 1}\n")] {
        fs::write(events.join(KUNDE).join(name), text).unwrap();
    }
    assert_eq!(read(&events, KUNDE), Ok(String::new()), "the meeting's other files are not the notes");
    fs::write(notes(&events, KUNDE), FIRST).unwrap();
    let got = read(&events, KUNDE).unwrap();
    assert_eq!(got, FIRST);
    assert!(!got.contains("zqxmerke"));
}

#[test]
fn a_file_of_512_kib_is_read_whole_and_a_longer_one_keeps_its_first_512_kib_up_to_the_last_line_break() {
    assert_eq!(LIVE_NOTES_MAX, 512 * 1024);
    let tmp = tempfile::tempdir().unwrap();
    let events = events_in(tmp.path());
    let path = notes(&events, KUNDE);
    let line = format!("{}\n", "a".repeat(1023));
    let exact = line.repeat(512);
    assert_eq!(exact.len(), 524_288);
    fs::write(&path, &exact).unwrap();
    assert_eq!(read(&events, KUNDE).unwrap(), exact, "exactly 512 KiB: whole");
    fs::write(&path, format!("{exact}b")).unwrap();
    assert_eq!(read(&events, KUNDE).unwrap(), exact, "512 KiB and one byte: the first 512 KiB");
    fs::write(&path, format!("{exact}\n")).unwrap();
    assert_eq!(read(&events, KUNDE).unwrap(), exact, "the byte after 512 KiB is never kept, a line break neither");
    fs::write(&path, format!("{}zzzzzzzzzz", line.repeat(599))).unwrap();
    assert_eq!(read(&events, KUNDE).unwrap(), exact, "600 KiB: the first 512 KiB");
    fs::write(&path, format!("xyz{}", line.repeat(600))).unwrap();
    assert_eq!(read(&events, KUNDE).unwrap(), format!("xyz{}", line.repeat(511)), "cut at the last line break inside 512 KiB");
    fs::write(&path, "a".repeat(600 * 1024)).unwrap();
    assert_eq!(read(&events, KUNDE).unwrap(), "", "600 KiB without a line break shows nothing");
}

/// A reader over `left` bytes (a line break every 1,024) that counts what is taken from it.
struct Counted {
    left: usize,
    at: usize,
    taken: usize,
}

impl Read for Counted {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = buf.len().min(self.left);
        for b in &mut buf[..n] {
            self.at += 1;
            *b = if self.at % 1024 == 0 { b'\n' } else { b'a' };
        }
        self.left -= n;
        self.taken += n;
        Ok(n)
    }
}

#[test]
fn the_reader_never_takes_more_than_512_kib_and_one_byte_from_a_file_of_any_size() {
    for len in [0, 10, 524_288, 524_289, 524_290, 8 * 1024 * 1024] {
        let mut from = Counted { left: len, at: 0, taken: 0 };
        let got = read_capped(&mut from).unwrap();
        assert!(from.taken <= 524_289, "{len} bytes: {} taken", from.taken);
        assert_eq!(got.len(), len.min(524_289), "{len} bytes");
    }
    let tmp = tempfile::tempdir().unwrap();
    let events = events_in(tmp.path());
    fs::write(notes(&events, KUNDE), format!("{}\n", "b".repeat(1023)).repeat(3 * 1024)).unwrap();
    assert!(read(&events, KUNDE).unwrap().len() <= 524_288, "a 3 MiB file answers at most 512 KiB");
}

#[test]
fn a_byte_that_is_not_utf8_becomes_the_replacement_character_and_the_rest_is_kept() {
    let tmp = tempfile::tempdir().unwrap();
    let events = events_in(tmp.path());
    let mut bytes = "10:14 · Claude · Pris\n".as_bytes().to_vec();
    bytes.extend_from_slice(b"Fjordlys \xFF betaler\n\n");
    fs::write(notes(&events, KUNDE), &bytes).unwrap();
    assert_eq!(read(&events, KUNDE), Ok("10:14 · Claude · Pris\nFjordlys \u{FFFD} betaler\n\n".to_string()));
}

#[test]
fn the_read_logs_nothing_keeps_no_timer_and_names_its_file_through_the_running_file_s_name() {
    // The logic takes no log sink, so a marker in the notes (`only_the_assistant_notes_file_is_ever_read`) can only go
    // back to the window; the command itself writes nowhere either: no output macro, no index state (the index's
    // supervisor, which writes the index's log lines, is reached through it), no file written. The file is read only through the capped reader: `read_live_notes` calls
    // `read_capped` once, and the one `read_to_end` is inside `read_capped`, after its `.take(`.
    let own = include_str!("index/live_notes.rs");
    for never in [
        "eprintln!", "println!", "writeln!", "stderr", "dbg!", "log::", "tracing", "thread::sleep", "thread::spawn",
        "read_to_string", "fs::read(", "\"assistant-notes.txt\"", "open_url", ".emit(",
        "IndexState", "state::<", "fs::write", "File::create", "OpenOptions", "write_all",
    ] {
        assert!(!own.contains(never), "index/live_notes.rs holds {never}");
    }
    for (needle, count) in [
        ("assistant_notes(identity::BUILD)", 1),
        ("window.label()", 1),
        ("spawn_blocking(", 1),
        ("symlink_metadata(", 1),
        ("canonicalize(", 2),
        (".take(", 1),
        ("read_capped(", 2),
        ("read_to_end(", 1),
        ("pub async fn assistant_notes_read(", 1),
    ] {
        assert_eq!(own.matches(needle).count(), count, "{needle}");
    }
    for needle in ["NOTES_FILE", "events_dir(", "nlink", "from_utf8_lossy"] {
        assert!(own.contains(needle), "index/live_notes.rs lacks {needle}");
    }
    let running = include_str!("index/running.rs");
    assert_eq!(running.matches("\"assistant-notes.txt\"").count(), 1, "the file is named once, in running.rs");
    let lib = include_str!("lib.rs");
    for line in ["index::assistant_notes_read,", "mod index_live_notes_tests;"] {
        assert_eq!(lib.matches(line).count(), 1, "lib.rs: {line}");
    }
}
