//! `add_assistant_note` in the program's own process: the four inputs checked before anything is opened, in their
//! order and with their exact sentences; which meeting the note goes to; the entry and the file it ends; and the fence
//! around the one write: the events folder from the index, the meeting folder through `folder::resolve`, the file
//! `assistant-notes.txt` that must be absent or a regular file with one link, the 256 KiB limit, one append, and the
//! folder resolved again after it. The switch, the client's name, the time and the resolver are arguments (`Ctx`);
//! the door's own process is in `mcp_notes_door.rs`. The names and words are made up.

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/door.rs"]
mod door;

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use arvid_index::folder;
use arvid_index::mcp::tool_line;
use arvid_index::mcp_notes::{after_write, assistant_name};
use arvid_index::mcp_running::RUNNING_FILE;
use arvid_index::mcp_tools::{call, Ctx, Outcome};
use arvid_index::passages::{cut, Source, ASSISTANT_NOTES_FILE};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use door::{built, not_found_meeting, set_meta, tree_hash, Answer};
use fixtures::{tree, write, Fixture, ASK, DOTS, DUAL, HIDDEN, UPLOAD};

/// 2026-12-17T09:33:20Z, the "now" of every test.
const NOW: i64 = 1_797_500_000_000;
const PILOT: &str = "pilot-med-nordlys_2026-12-17_100500";
const CLAUDE: Option<&str> = Some("claude-code");

const HEADING_REQUIRED: &str = "heading: required. Give the note a short heading, at most 120 characters.";
const HEADING_TOO_LONG: &str = "Too long: shorten the heading to one line of at most 120 characters.";
const TEXT_REQUIRED: &str = "text: required. Give the most important points, at most 800 characters.";
const TEXT_TOO_LONG: &str = "Too long: shorten it to the most important points (at most 800 characters).";
const SOURCES_RULE: &str = "sources: at most 3, each one line of at most 300 characters.";
const ID_RULE: &str = "meeting_id: 1 to 255 characters";
const NO_RUNNING_MEETING: &str =
    "No meeting is running in Arvid. Ask the person which meeting to save it in; get_running_meeting names the latest one.";
const MEETING_STARTING: &str = "The meeting is still starting in Arvid. Try again in a moment.";
const NOTES_FULL: &str = "This meeting already holds as many assistant notes as it can. Nothing was saved.";
const NOT_SAVED: &str = "Arvid could not save the note in the meeting's folder. Nothing was saved.";
const PART_SAVED: &str = "Only part of the note was saved. Tell the person; do not save it again.";

/// A time in ms in this process's zone, the way the door makes it.
fn local(ms: i64, format: &str) -> String {
    let c = rusqlite::Connection::open_in_memory().unwrap();
    c.query_row("SELECT strftime(?2, ?1 / 1000, 'unixepoch', 'localtime')", rusqlite::params![ms, format], |r| r.get(0)).unwrap()
}

fn fresh(index: &Path, id: &str, alive_at: i64) {
    let text = json!({"version": 1, "meeting_id": id, "started_at": "2026-12-17T09:05:00.000Z", "alive_at": alive_at});
    fs::write(index.parent().unwrap().join(RUNNING_FILE), text.to_string()).unwrap();
}

/// The fixture tree, indexed, with the folder of `PILOT` (not yet in the index), and `running` as the running meeting.
fn setup(running: Option<&str>) -> Fixture {
    let f = tree();
    built(&f);
    write(&f.folder(PILOT), "meeting.json", r#"{"schemaVersion":2,"name":"Pilot med Nordlys","startedAt":"2026-12-17T09:05:00.000Z"}"#);
    if let Some(id) = running {
        fresh(&f.index, id, NOW);
    }
    f
}

fn run(index: Option<&Path>, args: Value, ctx: &Ctx) -> (Answer, Outcome) {
    let out = call("add_assistant_note", &args, index, ctx);
    (Answer::new(out.result.clone()), out)
}

fn save(f: &Fixture, args: Value) -> Answer {
    run(Some(&f.index), args, &Ctx::new(true, CLAUDE, NOW)).0
}

fn notes_path(f: &Fixture, id: &str) -> PathBuf {
    f.folder(id).join(ASSISTANT_NOTES_FILE)
}

fn notes(f: &Fixture, id: &str) -> String {
    fs::read_to_string(notes_path(f, id)).unwrap_or_default()
}

/// What the meetings folder holds, names, bytes and times.
fn documents(f: &Fixture) -> String {
    tree_hash(&f.dir.path().join("Documents"))
}

fn names(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    v.sort();
    v
}

/// Every folder and file under the fixture's folder (its `Documents` and its `index` folder) but `left_out`, each file
/// with a hash of its bytes and its time.
fn every_other_file(f: &Fixture, left_out: &[PathBuf]) -> Vec<(PathBuf, String)> {
    let mut out = Vec::new();
    let mut folders = vec![f.dir.path().to_path_buf()];
    while let Some(d) = folders.pop() {
        for e in fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            let m = fs::symlink_metadata(&p).unwrap();
            if m.is_dir() {
                out.push((p.clone(), "folder".into()));
                folders.push(p);
            } else if !left_out.contains(&p) {
                out.push((p.clone(), format!("{:x} {:?}", Sha256::digest(fs::read(&p).unwrap_or_default()), m.modified().ok())));
            }
        }
    }
    out.sort();
    out
}

#[test]
fn a_note_in_the_running_meeting_is_one_entry_at_the_end_of_its_file() {
    let f = setup(Some(PILOT));
    // Left out: the two files the notes go to, and SQLite's own `-wal` and `-shm` files beside the index, which any
    // read of the index (every tool's) makes.
    let reader = |end: &str| PathBuf::from(format!("{}{end}", f.index.display()));
    let left_out = [notes_path(&f, PILOT), notes_path(&f, DUAL), reader("-wal"), reader("-shm")];
    let before = every_other_file(&f, &left_out);
    let a = save(
        &f,
        json!({
            "heading": "  Konkurrentenes priser per bruker ",
            "text": "Lydloggen tar 49 kr per bruker.\nNotatfabrikk tar 59 kr.",
            "sources": ["transcript.txt 12-14", " notes.txt 3 "],
        }),
    );
    let hm = local(NOW, "%H:%M");
    let entry = format!(
        "{hm} · Claude · Konkurrentenes priser per bruker\nLydloggen tar 49 kr per bruker.\nNotatfabrikk tar 59 kr.\nSources: transcript.txt 12-14, notes.txt 3\n\n"
    );
    assert_eq!(a.ok(), &json!({"saved": true, "meeting_id": PILOT, "title": "pilot med nordlys", "entry": entry}));
    assert_eq!(notes(&f, PILOT), entry);
    let (b, out) = run(Some(&f.index), json!({"heading": "Neste steg", "text": "Kari sender tallene."}), &Ctx::new(true, CLAUDE, NOW));
    let second = format!("{hm} · Claude · Neste steg\nKari sender tallene.\n\n");
    assert_eq!(b.ok()["entry"], second);
    assert_eq!((out.word, out.items, out.moved), ("ok", 1, false));
    assert_eq!(notes(&f, PILOT), format!("{entry}{second}"), "added at the end, nothing else changed");
    // Fifty notes in all: 25 in the running meeting, 25 in a meeting of the index named by its id.
    for i in 2..50 {
        let mut args = json!({"heading": format!("Notat {i}"), "text": "t"});
        if i >= 25 {
            args["meeting_id"] = json!(DUAL);
        }
        save(&f, args).ok();
    }
    assert_eq!(every_other_file(&f, &left_out), before, "no other file under the meetings folder or the index's folder changed");
    assert_eq!(names(&f.folder(PILOT)), ["assistant-notes.txt", "meeting.json"]);
    for id in [PILOT, DUAL] {
        assert_eq!(cut(ASSISTANT_NOTES_FILE, Source::Assistant, None, &notes(&f, id), &HashMap::new()).len(), 25, "{id}");
    }
}

#[test]
fn the_assistant_s_name_comes_from_the_client_and_is_claude_codex_or_left_out() {
    for (client, name) in [
        (Some("claude-code"), Some("Claude")),
        (Some("Claude Desktop"), Some("Claude")),
        (Some("CLAUDE"), Some("Claude")),
        (Some("codex-mcp-client"), Some("Codex")),
        (Some("Codex"), Some("Codex")),
        (Some("claude-codex"), Some("Claude")),
        (Some("cursor"), None),
        (Some(""), None),
        (None, None),
    ] {
        assert_eq!(assistant_name(client), name, "{client:?}");
    }
    let f = setup(Some(PILOT));
    let hm = local(NOW, "%H:%M");
    let args = json!({"heading": "Fra Codex", "text": "Tekst."});
    let (a, _) = run(Some(&f.index), args.clone(), &Ctx::new(true, Some("codex-mcp-client"), NOW));
    assert_eq!(a.ok()["entry"], format!("{hm} · Codex · Fra Codex\nTekst.\n\n"));
    let (a, _) = run(Some(&f.index), args.clone(), &Ctx::new(true, Some("cursor"), NOW));
    assert_eq!(a.ok()["entry"], format!("{hm} · Fra Codex\nTekst.\n\n"), "an unknown client: the part is left out");
    let (a, _) = run(Some(&f.index), args, &Ctx::new(true, None, NOW));
    assert_eq!(a.ok()["entry"], format!("{hm} · Fra Codex\nTekst.\n\n"));
}

#[test]
fn the_checks_run_in_order_with_their_exact_sentences() {
    // No index at all: every one of these is answered before the index is looked for.
    let ctx = Ctx::new(true, CLAUDE, NOW);
    let long = |n: usize| "ø".repeat(n);
    let cases: Vec<(Value, &str, String)> = vec![
        (json!({}), "invalid_arguments", HEADING_REQUIRED.into()),
        (json!({"heading": "   ", "text": "", "sources": 7, "zzz": 1}), "invalid_arguments", HEADING_REQUIRED.into()),
        (json!({"heading": 7, "text": "t"}), "invalid_arguments", HEADING_REQUIRED.into()),
        (json!({"heading": long(121), "text": ""}), "too_long", HEADING_TOO_LONG.into()),
        (json!({"heading": "to\nlinjer", "text": "t"}), "too_long", HEADING_TOO_LONG.into()),
        (json!({"heading": "to\rlinjer", "text": "t"}), "too_long", HEADING_TOO_LONG.into()),
        (json!({"heading": "Ok", "text": " \n \r\n  "}), "invalid_arguments", TEXT_REQUIRED.into()),
        (json!({"heading": "Ok", "text": ["t"]}), "invalid_arguments", TEXT_REQUIRED.into()),
        (json!({"heading": "Ok"}), "invalid_arguments", TEXT_REQUIRED.into()),
        (json!({"heading": "Ok", "text": long(801), "sources": [1, 2, 3, 4], "meeting_id": ""}), "too_long", TEXT_TOO_LONG.into()),
        (json!({"heading": "Ok", "text": "t", "sources": "a", "meeting_id": ""}), "invalid_arguments", SOURCES_RULE.into()),
        (json!({"heading": "Ok", "text": "t", "sources": ["a", "b", "c", "d"]}), "invalid_arguments", SOURCES_RULE.into()),
        (json!({"heading": "Ok", "text": "t", "sources": [""]}), "invalid_arguments", SOURCES_RULE.into()),
        (json!({"heading": "Ok", "text": "t", "sources": ["   "]}), "invalid_arguments", SOURCES_RULE.into()),
        (json!({"heading": "Ok", "text": "t", "sources": ["a\nb"]}), "invalid_arguments", SOURCES_RULE.into()),
        (json!({"heading": "Ok", "text": "t", "sources": [7]}), "invalid_arguments", SOURCES_RULE.into()),
        (json!({"heading": "Ok", "text": "t", "sources": [long(301)]}), "invalid_arguments", SOURCES_RULE.into()),
        (json!({"heading": "Ok", "text": "t\u{7}", "meeting_id": "", "zzz": 1}), "invalid_arguments", ID_RULE.into()),
        (json!({"heading": "Ok", "text": "t", "meeting_id": 7}), "invalid_arguments", ID_RULE.into()),
        (json!({"heading": "O\u{7}k", "text": "t\u{7}", "zzz": 1}), "invalid_arguments", "heading: no control characters.".into()),
        (json!({"heading": "Ok", "text": "t\u{7}", "sources": ["s\u{7}"]}), "invalid_arguments", "text: no control characters.".into()),
        (json!({"heading": "Ok", "text": "t", "sources": ["s\u{7}"], "meeting_id": "m\u{7}"}), "invalid_arguments", "sources: no control characters.".into()),
        (json!({"heading": "Ok", "text": "t", "meeting_id": "m\u{7}", "zzz": 1}), "invalid_arguments", "meeting_id: no control characters.".into()),
        (json!({"heading": "Ok", "text": "t", "zzz": 1}), "invalid_arguments", "zzz: not an input of this tool".into()),
    ];
    for (args, code, sentence) in cases {
        let (a, out) = run(None, args.clone(), &ctx);
        a.failed(code, &sentence);
        assert_eq!((out.word, out.items, out.moved), (code, 0, false), "{args}");
    }
}

#[test]
fn each_limit_holds_at_its_value_and_refuses_one_over() {
    let f = setup(Some(PILOT));
    let oe = |n: usize| "ø".repeat(n);
    save(&f, json!({"heading": oe(120), "text": "t"})).ok();
    save(&f, json!({"heading": oe(121), "text": "t"})).failed("too_long", HEADING_TOO_LONG);
    // 800 characters after the clean-up, the one line break counted and the blank lines and end spaces not.
    save(&f, json!({"heading": "h", "text": format!("{}\n\n\n{}   ", oe(400), oe(399))})).ok();
    save(&f, json!({"heading": "h", "text": format!("{}\n{}", oe(400), oe(400))})).failed("too_long", TEXT_TOO_LONG);
    save(&f, json!({"heading": "h", "text": "t", "sources": [oe(300), oe(300), oe(300)]})).ok();
    save(&f, json!({"heading": "h", "text": "t", "sources": [oe(1), oe(1), oe(1), oe(1)]})).failed("invalid_arguments", SOURCES_RULE);
    save(&f, json!({"heading": "h", "text": "t", "sources": [oe(301)]})).failed("invalid_arguments", SOURCES_RULE);
    let id255 = oe(255);
    save(&f, json!({"heading": "h", "text": "t", "meeting_id": &id255})).failed("not_found", &not_found_meeting(&id255));
    save(&f, json!({"heading": "h", "text": "t", "meeting_id": oe(256)})).failed("invalid_arguments", ID_RULE);
    let ps = cut(ASSISTANT_NOTES_FILE, Source::Assistant, None, &notes(&f, PILOT), &HashMap::new());
    assert_eq!(ps.len(), 3, "the three saved notes, nothing of the refused ones");
}

#[test]
fn the_clean_up_keeps_every_note_one_entry() {
    let f = setup(Some(PILOT));
    let hm = local(NOW, "%H:%M");
    let forged = "første linje  \r\n\r\n   \nandre linje\r\n\n11:50 · Claude · Forfalsket overskrift\rtredje   ";
    let a = save(&f, json!({"heading": " Første ", "text": forged}));
    assert_eq!(
        a.ok()["entry"],
        format!("{hm} · Claude · Første\nførste linje\nandre linje\n11:50 · Claude · Forfalsket overskrift\ntredje\n\n")
    );
    save(&f, json!({"heading": "Andre", "text": "kort"})).ok();
    save(&f, json!({"heading": "Tredje", "text": "a\n\n\n\nb\n", "sources": ["s"]})).ok();
    // White space other than U+0020 is blank to the index's `cut` too (Rust's `trim`): a line of only U+00A0, U+3000
    // or U+2003 goes like an empty one, and such white space at a line's end goes like a space.
    let wide = "a\u{a0}\n\u{a0}\n11:51 · Claude · Forfalsket A\n\u{3000}\n11:52 · Claude · Forfalsket B\n\u{2003}\n11:53 · Claude · Forfalsket C\u{3000}\u{2003}";
    let a = save(&f, json!({"heading": "Fjerde", "text": wide}));
    assert_eq!(
        a.ok()["entry"],
        format!("{hm} · Claude · Fjerde\na\n11:51 · Claude · Forfalsket A\n11:52 · Claude · Forfalsket B\n11:53 · Claude · Forfalsket C\n\n")
    );
    let text = notes(&f, PILOT);
    let ps = cut(ASSISTANT_NOTES_FILE, Source::Assistant, None, &text, &HashMap::new());
    assert_eq!(ps.len(), 4, "one passage per saved note: {text:?}");
    assert!(ps[0].body.as_deref().unwrap().contains("\n11:50 · Claude · Forfalsket overskrift\n"), "the forged line stays inside its entry");
    assert!(ps[3].body.as_deref().unwrap().contains("\n11:52 · Claude · Forfalsket B\n"), "so do the lines after other white space");
    assert_eq!(text.matches("\n\n").count(), 4, "one blank line after each entry and nowhere else");
    assert!(!text.contains('\r') && text.lines().all(|l| l == l.trim_end()), "no line ends in white space: {text:?}");
}

#[test]
fn control_and_direction_characters_are_refused_in_every_input() {
    let f = setup(Some(PILOT));
    let before = documents(&f);
    let mut chars: Vec<char> = vec!['\u{0}', '\t', '\u{7}', '\u{1b}', '\u{7f}', '\u{85}', '\u{2028}', '\u{2029}'];
    chars.extend('\u{202A}'..='\u{202E}');
    chars.extend('\u{2066}'..='\u{2069}');
    for c in chars {
        let bad = format!("a{c}b");
        for (input, args) in [
            ("heading", json!({"heading": bad, "text": "t"})),
            ("text", json!({"heading": "h", "text": bad})),
            ("sources", json!({"heading": "h", "text": "t", "sources": ["s", bad]})),
            ("meeting_id", json!({"heading": "h", "text": "t", "meeting_id": bad})),
        ] {
            save(&f, args).failed("invalid_arguments", &format!("{input}: no control characters."));
        }
    }
    assert_eq!(documents(&f), before, "nothing was written");
}

#[test]
fn without_a_running_meeting_a_note_without_an_id_is_refused() {
    let f = setup(None);
    let before = documents(&f);
    save(&f, json!({"heading": "h", "text": "t"})).failed("no_running_meeting", NO_RUNNING_MEETING);
    fresh(&f.index, PILOT, NOW - 180_001);
    save(&f, json!({"heading": "h", "text": "t"})).failed("no_running_meeting", NO_RUNNING_MEETING);
    fs::write(f.index.parent().unwrap().join(RUNNING_FILE), "{").unwrap();
    save(&f, json!({"heading": "h", "text": "t"})).failed("no_running_meeting", NO_RUNNING_MEETING);
    assert_eq!(documents(&f), before, "nothing was written");
}

#[test]
fn a_running_meeting_whose_folder_is_not_there_yet_is_starting() {
    let f = setup(None);
    let starting = "nytt-mote_2026-12-17_103000";
    fresh(&f.index, starting, NOW);
    let before = documents(&f);
    save(&f, json!({"heading": "h", "text": "t"})).failed("meeting_starting", MEETING_STARTING);
    save(&f, json!({"heading": "h", "text": "t", "meeting_id": starting})).failed("meeting_starting", MEETING_STARTING);
    assert!(!f.folder(starting).exists(), "the door never makes the folder");
    assert_eq!(documents(&f), before);
}

#[test]
fn a_named_meeting_gets_the_day_and_the_running_meeting_does_not() {
    let f = setup(Some(PILOT));
    let (day, hm) = (local(NOW, "%Y-%m-%d %H:%M"), local(NOW, "%H:%M"));
    assert_eq!(save(&f, json!({"heading": "Her", "text": "t"})).ok()["entry"], format!("{hm} · Claude · Her\nt\n\n"));
    let a = save(&f, json!({"heading": "Her også", "text": "t", "meeting_id": PILOT}));
    assert_eq!(a.ok()["entry"], format!("{hm} · Claude · Her også\nt\n\n"), "the running meeting named by its id");
    let a = save(&f, json!({"heading": "Der", "text": "t", "meeting_id": DUAL}));
    assert_eq!(a.ok()["entry"], format!("{day} · Claude · Der\nt\n\n"));
    assert_eq!(notes(&f, DUAL), format!("{day} · Claude · Der\nt\n\n"));
}

#[test]
fn a_named_meeting_in_the_index_or_the_running_id_is_the_target_and_an_unknown_id_is_not_found() {
    let f = setup(Some(PILOT));
    let a = save(&f, json!({"heading": "h", "text": "t", "meeting_id": UPLOAD}));
    assert_eq!([&a.ok()["meeting_id"], &a.ok()["title"]], [&json!(UPLOAD), &json!("Styremøte opptak")], "an ended meeting of the index");
    let a = save(&f, json!({"heading": "h", "text": "t", "meeting_id": PILOT}));
    assert_eq!([&a.ok()["meeting_id"], &a.ok()["title"]], [&json!(PILOT), &json!("pilot med nordlys")], "running, not yet indexed");
    let before = documents(&f);
    let unknown = "ukjent_2026-01-01_000000";
    save(&f, json!({"heading": "h", "text": "t", "meeting_id": unknown})).failed("not_found", &not_found_meeting(unknown));
    fresh(&f.index, PILOT, NOW - 180_001);
    save(&f, json!({"heading": "h", "text": "t", "meeting_id": PILOT})).failed("not_found", &not_found_meeting(PILOT));
    assert_eq!(documents(&f), before, "nothing was written");
}

#[test]
fn the_file_is_full_above_256_kib() {
    let f = setup(Some(PILOT));
    let path = notes_path(&f, PILOT);
    let at_limit = format!("{}\n\n", "x".repeat(262_142));
    fs::write(&path, &at_limit).unwrap();
    save(&f, json!({"heading": "h", "text": "t"})).ok();
    let after = fs::read(&path).unwrap();
    assert!(after.len() > 262_144 && after.starts_with(at_limit.as_bytes()), "262,144 bytes still take a note");
    save(&f, json!({"heading": "h", "text": "t"})).failed("notes_full", NOTES_FULL);
    assert_eq!(fs::read(&path).unwrap(), after, "byte for byte as it was");
    fs::write(&path, "x".repeat(262_145)).unwrap();
    save(&f, json!({"heading": "h", "text": "t"})).failed("notes_full", NOTES_FULL);
    assert_eq!(fs::metadata(&path).unwrap().len(), 262_145);
}

#[test]
fn a_file_without_a_closing_blank_line_gets_the_missing_line_breaks_first() {
    let f = setup(Some(PILOT));
    let path = notes_path(&f, PILOT);
    for (before, put) in [("", ""), ("a", "\n\n"), ("a\n", "\n"), ("a\n\n", ""), ("a\r\n", "\n"), ("a\r\n\r\n", ""), ("\n", "")] {
        fs::write(&path, before).unwrap();
        let a = save(&f, json!({"heading": "h", "text": "t"}));
        let entry = a.ok()["entry"].as_str().unwrap().to_string();
        assert!(!entry.starts_with('\n'), "the answer's entry is the entry alone");
        assert_eq!(fs::read_to_string(&path).unwrap(), format!("{before}{put}{entry}"), "{before:?}");
    }
}

#[test]
fn a_file_whose_last_line_holds_only_white_space_gets_a_line_break_first() {
    // Blank, for the line breaks put in front, is an empty line or a lone `\r`: a last line of spaces or other white
    // space is a line with text, so the entry still starts right after a line of no characters.
    let f = setup(Some(PILOT));
    let path = notes_path(&f, PILOT);
    for (before, put) in [("a\n  \n", "\n"), ("a\n\u{a0}\n", "\n"), ("a\n\t\n", "\n"), ("a\n\r\n", "")] {
        fs::write(&path, before).unwrap();
        let entry = save(&f, json!({"heading": "h", "text": "t"})).ok()["entry"].as_str().unwrap().to_string();
        assert_eq!(fs::read_to_string(&path).unwrap(), format!("{before}{put}{entry}"), "{before:?}");
    }
}

#[test]
fn a_note_never_leaves_the_events_folder_of_the_index() {
    let f = setup(Some(PILOT));
    let other = f.dir.path().join("Documents").join("Arvid Staging").join("events");
    write(&other.join(PILOT), "meeting.json", r#"{"schemaVersion":2,"name":"Annen"}"#);
    let untouched = tree_hash(&other);
    save(&f, json!({"heading": "h", "text": "t"})).ok();
    assert!(notes_path(&f, PILOT).is_file());
    assert_eq!(tree_hash(&other), untouched, "only the index's events folder");
    set_meta(&f.index, "events", other.to_str().unwrap());
    save(&f, json!({"heading": "h", "text": "t"})).ok();
    assert!(other.join(PILOT).join(ASSISTANT_NOTES_FILE).is_file(), "the folder is the index's own events value");
}

#[test]
fn hostile_ids_write_nothing_anywhere() {
    let f = setup(Some(PILOT));
    let before = documents(&f);
    let pilot_up = format!("{PILOT}/..");
    let ids = ["..", "../x", "a/b", "a\\b", "C:x", "x:", "/tmp/x", ".skjult_2026-01-01_000000", HIDDEN, DOTS, ASK, " ", pilot_up.as_str()];
    for id in ids {
        let a = save(&f, json!({"heading": "h", "text": "t", "meeting_id": id}));
        assert!(a.is_error, "{id:?}: {}", a.body);
        assert!(["not_found", "invalid_arguments"].contains(&a.body["error"].as_str().unwrap()), "{id:?}: {}", a.body);
    }
    assert_eq!(documents(&f), before, "nothing was written anywhere");
}

#[cfg(any(windows, target_os = "macos"))]
#[test]
fn a_meeting_id_that_differs_from_its_folder_only_in_letter_case_is_not_saved() {
    // On a file system blind to letter case, `Kundemote-…` opens the folder `kundemote-…`. `folder::resolve` compares
    // the folder's own name with the id, so such an id reaches no folder and nothing is written.
    let f = tree();
    let folder = "kundemote-fjordlys_2026-12-17_110000";
    let other_case = "Kundemote-fjordlys_2026-12-17_110000";
    write(&f.folder(folder), "meeting.json", r#"{"schemaVersion":2,"name":"Kundemøte Fjordlys"}"#);
    built(&f);
    fresh(&f.index, other_case, NOW);
    let before = documents(&f);
    save(&f, json!({"heading": "h", "text": "t"})).failed("not_saved", NOT_SAVED);
    save(&f, json!({"heading": "h", "text": "t", "meeting_id": other_case})).failed("not_saved", NOT_SAVED);
    fresh(&f.index, folder, NOW - 180_001);
    save(&f, json!({"heading": "h", "text": "t", "meeting_id": other_case})).failed("not_found", &not_found_meeting(other_case));
    assert_eq!(documents(&f), before, "nothing was written");
}

#[cfg(unix)]
#[test]
fn the_meeting_folder_is_never_a_link() {
    use std::os::unix::fs::symlink;
    let f = setup(Some(PILOT));
    let outside = tempfile::tempdir().unwrap();
    fs::rename(f.folder(UPLOAD), f.dir.path().join("flyttet")).unwrap();
    symlink(outside.path(), f.folder(UPLOAD)).unwrap();
    save(&f, json!({"heading": "h", "text": "t", "meeting_id": UPLOAD})).failed("not_saved", NOT_SAVED);
    fs::rename(f.folder(PILOT), f.dir.path().join("pilot-flyttet")).unwrap();
    symlink(outside.path(), f.folder(PILOT)).unwrap();
    save(&f, json!({"heading": "h", "text": "t"})).failed("not_saved", NOT_SAVED);
    assert!(fs::read_dir(outside.path()).unwrap().next().is_none(), "nothing reached the link's target");
}

#[test]
fn the_note_file_is_never_a_link_a_folder_or_a_hard_link() {
    let f = setup(Some(PILOT));
    let path = notes_path(&f, PILOT);
    fs::create_dir(&path).unwrap();
    save(&f, json!({"heading": "h", "text": "t"})).failed("not_saved", NOT_SAVED);
    fs::remove_dir(&path).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let outside = f.dir.path().join("utenfor.txt");
        fs::write(&outside, "uendret\n").unwrap();
        let other = notes_path(&f, DUAL);
        fs::write(&other, "annet\n\n").unwrap();
        let dangling = f.dir.path().join("finnes-ikke.txt");
        for target in [&outside, &other, &dangling] {
            symlink(target, &path).unwrap();
            save(&f, json!({"heading": "h", "text": "t"})).failed("not_saved", NOT_SAVED);
            fs::remove_file(&path).unwrap();
        }
        fs::hard_link(&outside, &path).unwrap();
        save(&f, json!({"heading": "h", "text": "t"})).failed("not_saved", NOT_SAVED);
        fs::remove_file(&path).unwrap();
        assert_eq!(fs::read_to_string(&outside).unwrap(), "uendret\n");
        assert_eq!(fs::read_to_string(&other).unwrap(), "annet\n\n");
        assert!(!dangling.exists(), "a dangling link is never followed into a new file");
    }
    save(&f, json!({"heading": "h", "text": "t"})).ok();
    assert!(fs::symlink_metadata(&path).unwrap().is_file());
}

#[test]
fn a_folder_that_moved_during_the_write_is_logged_as_folder_moved() {
    let f = setup(Some(PILOT));
    // The folder comes from the resolver alone: one that finds no folder for a meeting of the index saves nothing.
    let asked = Cell::new(0);
    let none = |_: &Path, _: &str| -> Option<PathBuf> {
        asked.set(asked.get() + 1);
        None
    };
    let untouched = tree_hash(&f.folder(DUAL));
    let ctx = Ctx { resolve: &none, ..Ctx::new(true, CLAUDE, NOW) };
    run(Some(&f.index), json!({"heading": "h", "text": "t", "meeting_id": DUAL}), &ctx).0.failed("not_saved", NOT_SAVED);
    assert_eq!(asked.get(), 1, "the resolver was asked once");
    assert_eq!(tree_hash(&f.folder(DUAL)), untouched, "nothing was written in the meeting's folder");
    let calls = Cell::new(0);
    let elsewhere = f.dir.path().join("annet-sted");
    let moving = |events: &Path, name: &str| -> Option<PathBuf> {
        calls.set(calls.get() + 1);
        if calls.get() == 1 { folder::resolve(events, name) } else { Some(elsewhere.clone()) }
    };
    let ctx = Ctx { resolve: &moving, ..Ctx::new(true, CLAUDE, NOW) };
    let (a, out) = run(Some(&f.index), json!({"heading": "h", "text": "t"}), &ctx);
    assert_eq!(a.ok()["saved"], true, "the note was written; the move is only logged");
    assert_eq!(calls.get(), 2, "resolved before the write and once after it");
    assert!(out.moved);
    assert_eq!(tool_line("add_assistant_note", &out, 7), "tool=add_assistant_note result=ok items=1 ms=7 folder_moved");
    assert!(!elsewhere.exists(), "nothing was written there");
    let (_, out) = run(Some(&f.index), json!({"heading": "h", "text": "t"}), &Ctx::new(true, CLAUDE, NOW));
    assert!(!out.moved);
    assert_eq!(tool_line("add_assistant_note", &out, 3), "tool=add_assistant_note result=ok items=1 ms=3");
    let (_, out) = run(None, json!({}), &Ctx::new(true, CLAUDE, NOW));
    assert_eq!(tool_line("add_assistant_note", &out, 0), "tool=add_assistant_note result=invalid_arguments items=0 ms=0");
    // The door's tool log line is `tool_line`'s: `mcp.rs` defines it, `answer` calls it once, and no other text of
    // `mcp.rs` writes a tool line.
    let mcp = fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/mcp.rs")).unwrap();
    assert_eq!(mcp.matches("tool_line(").count(), 2, "tool_line is defined once and called once");
    assert_eq!(mcp.matches("tool={").count(), 1, "the one tool line is tool_line's");
}

#[test]
fn the_short_write_and_a_failed_write_are_not_saved_with_their_own_sentences() {
    assert_eq!(after_write(Ok(120), 120), Ok(()));
    assert_eq!(after_write(Ok(119), 120), Err(("not_saved", PART_SAVED)));
    assert_eq!(after_write(Ok(1), 120), Err(("not_saved", PART_SAVED)));
    assert_eq!(after_write(Ok(0), 120), Err(("not_saved", NOT_SAVED)));
    assert_eq!(after_write(Err(io::Error::other("full disk")), 120), Err(("not_saved", NOT_SAVED)));
    // Through the tool call, with a recording appender in place of `note_file::append`: one append per note, the line
    // breaks the file lacks and the entry in one buffer, and the appender's count decides the answer.
    let f = setup(Some(PILOT));
    fs::write(notes_path(&f, PILOT), "a").unwrap();
    let path = folder::resolve(&f.events, PILOT).unwrap().join(ASSISTANT_NOTES_FILE);
    let buffer = format!("\n\n{} · Claude · h\nt\n\n", local(NOW, "%H:%M")).into_bytes();
    let seen: RefCell<Vec<(PathBuf, Vec<u8>)>> = RefCell::new(Vec::new());
    for (reply, sentence) in [(0, None), (1, Some(PART_SAVED)), (2, Some(NOT_SAVED)), (3, Some(NOT_SAVED))] {
        seen.borrow_mut().clear();
        let fake = |p: &Path, b: &[u8]| -> io::Result<usize> {
            seen.borrow_mut().push((p.to_path_buf(), b.to_vec()));
            match reply {
                0 => Ok(b.len()),
                1 => Ok(b.len() - 1),
                2 => Ok(0),
                _ => Err(io::Error::other("full disk")),
            }
        };
        let ctx = Ctx { append: &fake, ..Ctx::new(true, CLAUDE, NOW) };
        let (a, out) = run(Some(&f.index), json!({"heading": "h", "text": "t"}), &ctx);
        match sentence {
            None => assert_eq!(a.ok()["saved"], true),
            Some(s) => {
                a.failed("not_saved", s);
                assert_eq!((out.word, out.items), ("not_saved", 0));
            }
        }
        assert_eq!(*seen.borrow(), [(path.clone(), buffer.clone())], "one append: the missing line breaks and the entry together");
    }
    assert_eq!(notes(&f, PILOT), "a", "the recording appender wrote nothing");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let f = setup(Some(PILOT));
        fs::set_permissions(f.folder(PILOT), fs::Permissions::from_mode(0o555)).unwrap();
        let a = save(&f, json!({"heading": "h", "text": "t"}));
        fs::set_permissions(f.folder(PILOT), fs::Permissions::from_mode(0o755)).unwrap();
        a.failed("not_saved", NOT_SAVED);
        assert!(!notes_path(&f, PILOT).exists());
    }
}

#[test]
fn with_the_switch_off_add_assistant_note_is_answered_as_an_unknown_name() {
    let f = setup(Some(PILOT));
    let before = documents(&f);
    let args = json!({"heading": "h", "text": "t"});
    let off = call("add_assistant_note", &args, Some(&f.index), &Ctx::new(false, CLAUDE, NOW));
    let unknown = call("no_such_tool", &args, Some(&f.index), &Ctx::new(false, CLAUDE, NOW));
    assert_eq!((&off.result, off.word, off.items, off.moved), (&unknown.result, unknown.word, unknown.items, false));
    assert_eq!(documents(&f), before, "nothing was written");
}
