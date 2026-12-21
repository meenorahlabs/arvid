//! The running meeting's own notes in `get_running_meeting`: while a meeting runs and its folder is there, the answer
//! carries `notes`, what the person has typed in the meeting's `notes.txt` so far, read at each call, each line as its
//! number, a tab and its text, numbered the way `read_meeting` numbers lines; and `notes_cut: true` only when the notes
//! were cut, by the read bound (at most 12,000 bytes and one are taken from the file, and past 12,000 the first part is
//! kept up to its last line break) or by the answer bound (whole lines dropped from the end until the answer is within
//! 20,000 bytes). The folder is the running file's meeting by the door's own rule (`folder::resolve`, through the
//! call's context), the file is `notes.txt` and no other name, looked at without following a link: an absent file is
//! empty notes; a link, a folder, a pipe or (on Unix) a second hard link is no notes. Nothing while the meeting starts,
//! when none runs, or for the latest meeting; nothing in the log. The switch and the time are arguments here (`Ctx`);
//! the process test takes the build's own switch. The names and words are made up.

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/door.rs"]
mod door;

use std::cell::Cell;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use arvid_index::folder;
use arvid_index::mcp_running::{read_capped, NOTES_FILE, NOTES_READ_MAX};
use arvid_index::mcp_tools::{call, tools, Ctx, MAX_TEXT_BYTES};
use serde_json::{json, Value};

use door::{build, notes_on, now_ms, write_running, Answer, Door, LEGACY};
use fixtures::{empty, write, Fixture};

/// 2026-12-17T09:33:20Z, the "now" of the in-process tests.
const NOW: i64 = 1_797_500_000_000;
const ID: &str = "weekly-planning_2026-12-17_100500";
const META: &str = r#"{"schemaVersion":2,"name":"Weekly planning","startedAt":"2026-12-17T09:05:00.000Z"}"#;

/// The meeting folder `ID` with its `meeting.json`, indexed, and `ID` running (`alive_at` = `alive`).
fn running_tree(alive: i64) -> Fixture {
    let f = empty();
    write(&f.folder(ID), "meeting.json", META);
    build(&f.events, &f.index);
    write_running(&f.index, ID, alive);
    f
}

fn put_notes(f: &Fixture, bytes: impl AsRef<[u8]>) {
    write(&f.folder(ID), NOTES_FILE, bytes);
}

/// The tool's answer through `ctx`: its body, and the text block the client gets.
fn ask_with(f: &Fixture, ctx: &Ctx) -> (Value, String) {
    let out = call("get_running_meeting", &json!({}), Some(&f.index), ctx);
    let text = out.result["content"][0]["text"].as_str().unwrap_or_else(|| panic!("no text block: {}", out.result)).to_string();
    (Answer::new(out.result).ok().clone(), text)
}

fn ask(f: &Fixture) -> (Value, String) {
    ask_with(f, &Ctx::new(true, None, NOW))
}

fn no_notes(b: &Value) -> bool {
    b.get("notes").is_none() && b.get("notes_cut").is_none()
}

#[test]
fn the_running_meeting_comes_with_its_notes_read_at_each_call_numbered_as_read_meeting_numbers_lines() {
    assert_eq!((NOTES_FILE, NOTES_READ_MAX), ("notes.txt", 12_000));
    let f = running_tree(NOW);
    put_notes(&f, "Budsjett for neste år\nPris: 120 kr per plass");
    let (b, _) = ask(&f);
    assert_eq!(b["running"], true);
    assert_eq!(b["notes"], "1\tBudsjett for neste år\n2\tPris: 120 kr per plass", "the last line too, with no line break after it");
    assert!(b.get("notes_cut").is_none(), "{b}");
    put_notes(&f, "\u{feff}Budsjett for neste år\r\nPris: 120 kr per plass\r\n\r\nNeste møte: fredag\n");
    let (b, _) = ask(&f);
    let notes = b["notes"].as_str().unwrap().to_string();
    assert_eq!(notes, "1\tBudsjett for neste år\n2\tPris: 120 kr per plass\n3\t\n4\tNeste møte: fredag", "read again at the next call");
    // The same lines, numbered the same way, as read_meeting answers them once the index has read the file.
    build(&f.events, &f.index);
    let out = call("read_meeting", &json!({"meeting_id": ID, "file": "notes.txt"}), Some(&f.index), &Ctx::new(true, None, NOW));
    let read = Answer::new(out.result);
    let lines: Vec<&str> = read.ok()["lines"].as_array().unwrap().iter().map(|l| l.as_str().unwrap()).collect();
    assert_eq!(lines.join("\n"), notes);
}

#[test]
fn no_notes_file_is_empty_notes_and_no_other_file_of_the_folder_is_read() {
    let f = running_tree(NOW);
    for (name, text) in [
        ("notes-draft.txt", "zqxmerke utkast\n"),
        ("assistant-notes.txt", "10:00 · zqxmerke\nTekst.\n\n"),
        ("transcript.txt", "[10:05:00] zqxmerke sa noe\n"),
        ("notes.txt.tmp", "zqxmerke halvskrevet\n"),
    ] {
        write(&f.folder(ID), name, text);
    }
    let (b, text) = ask(&f);
    assert_eq!(b["notes"], "", "{b}");
    assert!(b.get("notes_cut").is_none(), "{b}");
    assert!(!text.contains("zqxmerke"), "{text}");
    put_notes(&f, "");
    let (b, _) = ask(&f);
    assert_eq!(b["notes"], "", "an empty file");
    let out = call("get_running_meeting", &json!({"file": "transcript.txt"}), Some(&f.index), &Ctx::new(true, None, NOW));
    Answer::new(out.result).invalid("file");
}

#[test]
fn no_notes_while_the_meeting_starts_when_none_runs_or_for_the_latest_meeting() {
    let f = empty();
    write(&f.folder(ID), "meeting.json", META);
    put_notes(&f, "zqxmerke\n");
    build(&f.events, &f.index);
    let (b, text) = ask(&f);
    assert_eq!((b["running"].clone(), b["latest"]["meeting_id"].clone()), (json!(false), json!(ID)));
    assert!(no_notes(&b) && no_notes(&b["latest"]), "{b}");
    assert!(!text.contains("zqxmerke"), "{text}");
    write_running(&f.index, "weekly-planning_2026-12-17_110000", NOW);
    let (b, _) = ask(&f);
    assert_eq!((b["running"].clone(), b["starting"].clone()), (json!(true), json!(true)));
    assert!(no_notes(&b), "{b}");
}

#[test]
fn a_stale_running_file_reads_no_folder_and_no_file() {
    let f = running_tree(NOW - 180_001);
    put_notes(&f, "zqxmerke\n");
    let looked = Cell::new(0);
    let resolve = |events: &Path, id: &str| -> Option<PathBuf> {
        looked.set(looked.get() + 1);
        folder::resolve(events, id)
    };
    let append = |_: &Path, _: &[u8]| -> std::io::Result<usize> { panic!("get_running_meeting never writes") };
    let ctx = Ctx { notes: true, team: false, client: None, now_ms: NOW, resolve: &resolve, append: &append, plugin_update: None };
    let (b, text) = ask_with(&f, &ctx);
    assert_eq!(b["running"], false);
    assert_eq!(looked.get(), 0, "no meeting folder is looked for");
    assert!(!text.contains("zqxmerke"), "{text}");
    write_running(&f.index, ID, NOW);
    let (b, _) = ask_with(&f, &ctx);
    assert_eq!((b["notes"].clone(), looked.get()), (json!("1\tzqxmerke"), 1), "fresh: the folder by the door's rule, once");
}

#[test]
fn the_read_bound_is_12000_bytes_and_one_and_past_12000_the_notes_end_at_the_last_line_break() {
    let f = running_tree(NOW);
    let line = format!("{}\n", "x".repeat(99));
    put_notes(&f, line.repeat(120));
    let (b, _) = ask(&f);
    assert_eq!(b["notes"].as_str().unwrap().split('\n').count(), 120, "12,000 bytes are read whole");
    assert!(b.get("notes_cut").is_none());
    put_notes(&f, format!("{}y", line.repeat(120)));
    let (b, _) = ask(&f);
    let notes = b["notes"].as_str().unwrap();
    assert_eq!((notes.split('\n').count(), notes.split('\n').last().unwrap()), (120, format!("120\t{}", "x".repeat(99)).as_str()));
    assert_eq!(b["notes_cut"], true, "12,001 bytes: the part after the last line break within 12,000 goes");
    put_notes(&f, format!("{}{}", line.repeat(119), "z".repeat(150)));
    let (b, _) = ask(&f);
    assert_eq!((b["notes"].as_str().unwrap().split('\n').count(), b["notes_cut"].clone()), (119, json!(true)), "a last line typed past 12,000");
    put_notes(&f, "w".repeat(12_000));
    let (b, _) = ask(&f);
    assert_eq!(b["notes"], format!("1\t{}", "w".repeat(12_000)), "one line of 12,000 bytes is whole");
    assert!(b.get("notes_cut").is_none());
    put_notes(&f, "w".repeat(12_001));
    let (b, _) = ask(&f);
    assert_eq!((b["notes"].clone(), b["notes_cut"].clone()), (json!(""), json!(true)), "12,001 bytes with no line break keep nothing");
}

/// A reader of `size` bytes, `x` with a line break as every hundredth, counting what is taken from it.
struct Counting {
    size: usize,
    taken: usize,
}

impl Read for Counting {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = buf.len().min(self.size - self.taken);
        for (i, b) in buf[..n].iter_mut().enumerate() {
            *b = if (self.taken + i) % 100 == 99 { b'\n' } else { b'x' };
        }
        self.taken += n;
        Ok(n)
    }
}

#[test]
fn the_reader_never_takes_more_than_12001_bytes_from_a_file_of_any_size() {
    for size in [0, 11_999, 12_000, 12_001, 12_002, 8 << 20] {
        let mut from = Counting { size, taken: 0 };
        let (bytes, cut) = read_capped(&mut from).unwrap();
        assert!(from.taken <= 12_001, "{size}: took {}", from.taken);
        assert_eq!((bytes.len(), cut), (size.min(12_000), size > 12_000), "{size}");
    }
    let f = running_tree(NOW);
    let mut big = Vec::with_capacity(8 << 20);
    Counting { size: 8 << 20, taken: 0 }.read_to_end(&mut big).unwrap();
    put_notes(&f, &big);
    let (b, _) = ask(&f);
    assert_eq!((b["notes"].as_str().unwrap().split('\n').count(), b["notes_cut"].clone()), (120, json!(true)), "8 MiB: the first 12,000 bytes");
}

#[test]
fn the_answer_bound_drops_whole_lines_from_the_end_until_the_answer_is_within_20000_bytes() {
    assert_eq!(MAX_TEXT_BYTES, 20_000);
    let f = running_tree(NOW);
    let cases: [(&str, Vec<u8>); 3] = [
        ("12,000 empty lines", b"\n".repeat(12_000)),
        ("3,000 lines of bytes that are not UTF-8", b"\xff\xfe\xfd\n".repeat(3_000)),
        ("2,400 lines of control characters", b"\x01\x02\x03\x04\n".repeat(2_400)),
    ];
    for (what, bytes) in cases {
        assert_eq!(bytes.len(), 12_000, "{what}");
        put_notes(&f, &bytes);
        let (b, text) = ask(&f);
        assert!(text.len() <= MAX_TEXT_BYTES, "{what}: {} bytes", text.len());
        assert!(text.len() + 64 > MAX_TEXT_BYTES, "{what}: no more lines dropped than needed, {} bytes", text.len());
        assert_eq!(b["notes_cut"], true, "{what}");
        let numbers: Vec<usize> = b["notes"].as_str().unwrap().split('\n').map(|l| l.split('\t').next().unwrap().parse().unwrap()).collect();
        assert!(numbers.len() > 100, "{what}: {} lines kept", numbers.len());
        assert_eq!(numbers, (1..=numbers.len()).collect::<Vec<_>>(), "{what}: the first lines, in order");
    }
    put_notes(&f, b"Pris \xff\xfe for kunde\nBl\xe5b\xe6r\n");
    let (b, _) = ask(&f);
    assert_eq!(b["notes"], "1\tPris \u{fffd}\u{fffd} for kunde\n2\tBl\u{fffd}b\u{fffd}r", "bytes that are not UTF-8 are U+FFFD");
}

#[test]
fn a_line_that_alone_passes_the_answer_bound_goes_whole_and_leaves_what_comes_before_it() {
    let f = running_tree(NOW);
    let wide = "\u{1}".repeat(4_000);
    put_notes(&f, &wide);
    let (b, text) = ask(&f);
    assert!(text.len() <= MAX_TEXT_BYTES, "{} bytes", text.len());
    assert_eq!((b["notes"].clone(), b["notes_cut"].clone()), (json!(""), json!(true)));
    put_notes(&f, format!("Budsjett\nPris\n{wide}\n"));
    let (b, _) = ask(&f);
    assert_eq!((b["notes"].clone(), b["notes_cut"].clone()), (json!("1\tBudsjett\n2\tPris"), json!(true)));
}

#[test]
fn a_notes_txt_that_is_a_folder_is_no_notes() {
    let f = running_tree(NOW);
    write(&f.folder(ID).join(NOTES_FILE), "inni.txt", "zqxmerke\n");
    let (b, text) = ask(&f);
    assert_eq!(b["running"], true);
    assert!(no_notes(&b), "{b}");
    assert!(!text.contains("zqxmerke"), "{text}");
}

#[cfg(unix)]
#[test]
fn a_meeting_folder_that_is_a_link_is_never_followed() {
    use std::os::unix::fs::symlink;
    let f = empty();
    let other = "budsjett_2026-12-01_090000";
    write(&f.folder(other), "meeting.json", r#"{"schemaVersion":2,"name":"Budsjett"}"#);
    write(&f.folder(other), NOTES_FILE, "zqxmerke inne\n");
    let outside = f.dir.path().join("utenfor").join(ID);
    write(&outside, NOTES_FILE, "zqxmerke ute\n");
    build(&f.events, &f.index);
    write_running(&f.index, ID, NOW);
    for target in [f.folder(other), outside.clone()] {
        let _ = fs::remove_file(f.folder(ID));
        symlink(&target, f.folder(ID)).unwrap();
        let (b, text) = ask(&f);
        assert_eq!(b["running"], true, "{target:?}");
        assert!(b.get("starting").is_none(), "the link is there: {b}");
        assert!(no_notes(&b), "{target:?}: {b}");
        assert!(!text.contains("zqxmerke"), "{target:?}: {text}");
    }
}

#[cfg(unix)]
#[test]
fn a_notes_file_that_is_a_link_a_pipe_or_a_second_hard_link_is_no_notes_and_never_holds_the_door() {
    use std::os::unix::fs::symlink;
    let f = running_tree(NOW);
    let notes = f.folder(ID).join(NOTES_FILE);
    let elsewhere = f.dir.path().join("hemmelig.txt");
    fs::write(&elsewhere, "zqxmerke\n").unwrap();
    symlink(&elsewhere, &notes).unwrap();
    let (b, text) = ask(&f);
    assert!(no_notes(&b) && !text.contains("zqxmerke"), "a link: {b}");
    fs::remove_file(&notes).unwrap();
    fs::write(&notes, "zqxmerke\n").unwrap();
    fs::hard_link(&notes, f.dir.path().join("andre.txt")).unwrap();
    let (b, text) = ask(&f);
    assert!(no_notes(&b) && !text.contains("zqxmerke"), "a second hard link: {b}");
    fs::remove_file(&notes).unwrap();
    assert!(std::process::Command::new("mkfifo").arg(&notes).status().unwrap().success());
    // A pipe nobody writes to would hold a reader forever: the call runs on its own thread, waited for with a bound.
    let (tx, rx) = std::sync::mpsc::channel();
    let index = f.index.clone();
    std::thread::spawn(move || {
        let out = call("get_running_meeting", &json!({}), Some(&index), &Ctx::new(true, None, NOW));
        let _ = tx.send(Answer::new(out.result).ok().clone());
    });
    let b = rx.recv_timeout(std::time::Duration::from_secs(20)).expect("a pipe named notes.txt held the door");
    assert!(no_notes(&b), "a pipe: {b}");
}

#[test]
fn the_notes_are_read_only_through_the_capped_reader_and_nothing_is_logged_or_written() {
    let src = include_str!("../src/mcp_running.rs");
    let count = |s: &str| src.matches(s).count();
    assert_eq!(count("read_capped("), 2, "its definition and its one call");
    assert_eq!(count(".take("), 2, "the running file's cap and the notes' cap");
    assert_eq!(count("read_to_end("), 2);
    for never in [
        "fs::read(", "read_to_string", "BufReader", "eprintln!", "println!", "writeln!", "dbg!", "fs::write", "OpenOptions",
        "File::create", "write_all", "rename(", "remove_file",
    ] {
        assert_eq!(count(never), 0, "{never}");
    }
}

#[test]
fn through_the_door_the_notes_come_only_where_the_build_lists_the_note_tools_and_the_log_names_none_of_them() {
    let f = empty();
    write(&f.folder(ID), "meeting.json", META);
    put_notes(&f, "Pris for zqxmerke: 120 kr\n");
    build(&f.events, &f.index);
    write_running(&f.index, ID, now_ms());
    let mut d = Door::start(&f.index);
    d.result(1, "initialize", json!({"protocolVersion": LEGACY, "capabilities": {}, "clientInfo": {"name": "test-client", "version": "1"}}));
    if notes_on() {
        assert_eq!(d.tool(2, "get_running_meeting", json!({})).ok()["notes"], "1\tPris for zqxmerke: 120 kr");
    } else {
        let (code, message, _) = d.error(2, "tools/call", json!({"name": "get_running_meeting", "arguments": {}}));
        assert_eq!((code, message.as_str()), (-32602, "invalid_params"), "off: the tool is unknown, so there are no notes");
    }
    assert_eq!(d.finish(), Some(0));
    let err = d.stderr();
    let path = f.dir.path().to_string_lossy().into_owned();
    for said in ["zqx", "120 kr", ID, "Weekly planning", "weekly planning", "notes.txt", path.as_str()] {
        assert!(!err.contains(said), "the log names {said:?}: {err}");
    }
    let tool_lines: Vec<&str> = err.lines().filter(|l| l.contains(" tool=")).collect();
    if notes_on() {
        assert_eq!(tool_lines.len(), 1, "{err}");
        assert!(tool_lines[0].starts_with("arvid-index: mcp tool=get_running_meeting result=ok items=1 ms="), "{err}");
    } else {
        assert!(tool_lines.is_empty(), "{err}");
    }
}

#[test]
fn the_tool_s_description_and_tools_md_say_what_notes_and_notes_cut_mean() {
    let all = tools(true);
    let tool = all["tools"].as_array().unwrap().iter().find(|t| t["name"] == "get_running_meeting").unwrap();
    let said = tool["description"].as_str().unwrap().to_lowercase();
    for want in [
        "a running meeting comes with notes",
        "read them again for newer notes",
        "notes_cut true means the notes are longer than shown and their end is missing",
    ] {
        assert!(said.contains(want), "the description lacks {want:?}: {said}");
    }
    let md = fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/TOOLS.md")).unwrap();
    let flat = md.split_whitespace().collect::<Vec<_>>().join(" ");
    for want in [
        "the running meeting's own notes",
        "`notes`, what the person has typed in the meeting's `notes.txt` so far",
        "either cut adds `notes_cut: true`",
        "The notes go to the assistant at every call of this tool",
    ] {
        assert!(flat.contains(want), "TOOLS.md lacks {want:?}");
    }
}
