//! `running-meeting.json` and `get_running_meeting`, in the program's own process: Arvid keeps the file beside its
//! index while a meeting runs (`{"version": 1, "meeting_id", "started_at", "alive_at"}`, `alive_at` renewed every
//! minute), and the door reads it only when it is whole, plain and fresh: at most 180 s old and at most 60 s ahead.
//! The tool answers the running meeting with its title, start and folder, `starting` while the folder is not there,
//! or `running: false` with the latest meeting. Also where the door takes the client's name: from each request in the
//! newer era, from `initialize` in the older one, never from a tool's arguments. The switch and the time are arguments
//! here (`Ctx`); the process tests are in `mcp_notes_door.rs`. The names are made up.

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/door.rs"]
mod door;

use std::fs;
use std::path::{Path, PathBuf};

use arvid_index::folder::title_from_name;
use arvid_index::mcp::client_name;
use arvid_index::mcp_running::{running, running_path, Running, AHEAD_MS, MAX_BYTES, RUNNING_FILE, STALE_MS};
use arvid_index::mcp_tools::{call, Ctx};
use serde_json::{json, Value};

use door::{build, built, key_set, Answer, NO_INDEX};
use fixtures::{empty, tree, write, NORWEGIAN, NORWEGIAN_STARTED_MS};

/// 2026-12-17T09:33:20Z, the "now" of every test.
const NOW: i64 = 1_797_500_000_000;
const PILOT: &str = "pilot-med-nordlys_2026-12-17_100500";
const PILOT_STARTED: &str = "2026-12-17T09:05:00.000Z";
const PILOT_STARTED_MS: i64 = 1_797_498_300_000;

/// A time in ms as `YYYY-MM-DD HH:MM` in this process's zone, the way the door makes it.
fn local(ms: i64) -> String {
    let c = rusqlite::Connection::open_in_memory().unwrap();
    c.query_row("SELECT strftime('%Y-%m-%d %H:%M', ?1 / 1000, 'unixepoch', 'localtime')", [ms], |r| r.get(0)).unwrap()
}

fn running_file(index: &Path) -> PathBuf {
    index.parent().unwrap().join(RUNNING_FILE)
}

fn put_running(index: &Path, text: &str) {
    fs::create_dir_all(index.parent().unwrap()).unwrap();
    fs::write(running_file(index), text).unwrap();
}

fn fresh(index: &Path, id: &str, started_at: &str, alive_at: i64) {
    put_running(index, &json!({"version": 1, "meeting_id": id, "started_at": started_at, "alive_at": alive_at}).to_string());
}

fn ask(index: &Path, notes: bool) -> (Answer, &'static str, usize) {
    let out = call("get_running_meeting", &json!({}), Some(index), &Ctx::new(notes, None, NOW));
    (Answer::new(out.result), out.word, out.items)
}

#[test]
fn the_running_file_is_beside_the_index_file() {
    assert_eq!((RUNNING_FILE, STALE_MS, AHEAD_MS, MAX_BYTES), ("running-meeting.json", 180_000, 60_000, 4_096));
    let index = Path::new("arvid").join("index").join("meetings.sqlite");
    assert_eq!(running_path(&index), Some(Path::new("arvid").join("index").join("running-meeting.json")));
    assert_eq!(title_from_name(PILOT), "pilot med nordlys");
    assert_eq!(title_from_name("capture_2026-12-17_100500"), "capture");
}

#[test]
fn a_fresh_file_answers_the_running_meeting_with_its_title_start_and_folder() {
    let f = tree();
    built(&f);
    fresh(&f.index, NORWEGIAN, "2026-11-12T08:14:05.000Z", NOW - 1_000);
    assert_eq!(running(&f.index, NOW), Some(Running { meeting_id: NORWEGIAN.into(), started_ms: NORWEGIAN_STARTED_MS }));
    let (a, word, items) = ask(&f.index, true);
    let b = a.ok();
    assert_eq!((word, items), ("ok", 1));
    assert_eq!(
        key_set(b),
        ["running", "meeting_id", "title", "started", "folder", "notes", "index_updated", "unreadable_meetings"].into_iter().collect()
    );
    assert_eq!(b["running"], true);
    assert_eq!(b["meeting_id"], NORWEGIAN);
    assert_eq!(b["title"], "Kundemøte Fjordlys", "the index's title");
    assert_eq!(b["started"], local(NORWEGIAN_STARTED_MS));
    assert_eq!(b["folder"], json!(f.events.join(NORWEGIAN).to_string_lossy()));
    assert!(b["index_updated"].is_string() && b["unreadable_meetings"].is_u64(), "{b}");
    let out = call("get_running_meeting", &json!({"meeting_id": NORWEGIAN}), Some(&f.index), &Ctx::new(true, None, NOW));
    Answer::new(out.result).invalid("meeting_id");
}

#[test]
fn a_meeting_not_yet_in_the_index_takes_its_title_from_the_folder_name() {
    let f = tree();
    built(&f);
    write(&f.folder(PILOT), "transcript.txt", "[10:05:00] Hei.\n");
    fresh(&f.index, PILOT, PILOT_STARTED, NOW);
    let (a, _, _) = ask(&f.index, true);
    let b = a.ok();
    assert_eq!([&b["meeting_id"], &b["title"], &b["started"]], [&json!(PILOT), &json!("pilot med nordlys"), &json!(local(PILOT_STARTED_MS))]);
    assert!(b.get("starting").is_none(), "its folder is there: {b}");
}

#[test]
fn starting_while_the_folder_does_not_exist_yet() {
    let f = tree();
    built(&f);
    fresh(&f.index, PILOT, PILOT_STARTED, NOW);
    let (a, _, _) = ask(&f.index, true);
    assert_eq!(a.ok()["starting"], true);
    assert_eq!(a.ok()["running"], true);
    assert!(!f.folder(PILOT).exists(), "the door never makes the folder");
    write(&f.folder(PILOT), "meeting.json", r#"{"schemaVersion":2,"name":"Pilot med Nordlys"}"#);
    let (a, _, _) = ask(&f.index, true);
    assert!(a.ok().get("starting").is_none(), "{}", a.body);
}

#[test]
fn staleness_is_three_minutes_back_and_one_minute_ahead() {
    let f = tree();
    built(&f);
    for (alive, is_running) in [
        (NOW, true),
        (NOW - 180_000, true),
        (NOW - 180_001, false),
        (NOW + 60_000, true),
        (NOW + 60_001, false),
        (0, false),
    ] {
        fresh(&f.index, NORWEGIAN, "2026-11-12T08:14:05.000Z", alive);
        assert_eq!(running(&f.index, NOW).is_some(), is_running, "alive_at {} ms from now", alive - NOW);
        let (a, _, _) = ask(&f.index, true);
        assert_eq!(a.ok()["running"], is_running, "alive_at {} ms from now", alive - NOW);
    }
}

#[test]
fn a_missing_damaged_or_foreign_file_is_not_running() {
    let f = tree();
    built(&f);
    let ok = json!({"version": 1, "meeting_id": NORWEGIAN, "started_at": "2026-11-12T08:14:05.000Z", "alive_at": NOW});
    let with = |key: &str, v: Value| {
        let mut o = ok.clone();
        o[key] = v;
        o.to_string()
    };
    let without = |key: &str| {
        let mut o = ok.clone();
        o.as_object_mut().unwrap().remove(key);
        o.to_string()
    };
    assert_eq!(running(&f.index, NOW), None, "no file");
    let mut bad = vec![
        String::new(),
        "not json".into(),
        "[]".into(),
        format!("{ok} {ok}"),
        with("version", json!(2)),
        with("version", json!("1")),
        with("alive_at", json!(NOW as f64 + 0.5)),
        with("alive_at", json!(NOW.to_string())),
        with("started_at", json!("yesterday")),
        with("meeting_id", json!(42)),
        without("version"),
        without("meeting_id"),
        without("started_at"),
        without("alive_at"),
    ];
    for id in ["", "..", "../x", ".skjult", "a/b", "a\\b", "C:x", "x:", "a\u{0}b"] {
        bad.push(with("meeting_id", json!(id)));
    }
    for text in &bad {
        put_running(&f.index, text);
        assert_eq!(running(&f.index, NOW), None, "{text:?}");
        let (a, _, _) = ask(&f.index, true);
        assert_eq!(a.ok()["running"], false, "{text:?}");
    }
    put_running(&f.index, &with("person", json!("Kari Nordmann")));
    assert!(running(&f.index, NOW).is_some(), "a key the door does not know is ignored");
    fs::remove_file(running_file(&f.index)).unwrap();
    fs::create_dir(running_file(&f.index)).unwrap();
    assert_eq!(running(&f.index, NOW), None, "a folder of that name");
}

#[test]
fn a_running_file_over_4096_bytes_is_not_read() {
    let f = tree();
    built(&f);
    let text = json!({"version": 1, "meeting_id": NORWEGIAN, "started_at": "2026-11-12T08:14:05.000Z", "alive_at": NOW}).to_string();
    let padded = |n: usize| format!("{text}{}", " ".repeat(n - text.len()));
    put_running(&f.index, &padded(4_096));
    assert!(running(&f.index, NOW).is_some(), "4,096 bytes are read");
    put_running(&f.index, &padded(4_097));
    assert_eq!(running(&f.index, NOW), None, "4,097 bytes are not");
}

#[test]
fn not_running_names_the_latest_meeting_or_null_for_an_empty_index() {
    let f = tree();
    built(&f);
    let (a, word, items) = ask(&f.index, true);
    let b = a.ok();
    assert_eq!((word, items), ("ok", 1));
    assert_eq!(key_set(b), ["running", "latest", "index_updated", "unreadable_meetings"].into_iter().collect());
    assert_eq!(b["running"], false);
    assert_eq!(
        b["latest"],
        json!({"meeting_id": NORWEGIAN, "title": "Kundemøte Fjordlys", "date": local(NORWEGIAN_STARTED_MS), "ended": true})
    );
    let e = empty();
    build(&e.events, &e.index);
    let (a, _, items) = ask(&e.index, true);
    assert_eq!((a.ok()["running"].clone(), a.ok()["latest"].clone(), items), (json!(false), Value::Null, 0));
}

#[test]
fn without_an_index_it_is_no_index() {
    let f = tree();
    fresh(&f.index, NORWEGIAN, "2026-11-12T08:14:05.000Z", NOW);
    assert!(!f.index.exists());
    let (a, word, _) = ask(&f.index, true);
    a.failed("no_index", NO_INDEX);
    assert_eq!(word, "no_index");
    let out = call("get_running_meeting", &json!({}), None, &Ctx::new(true, None, NOW));
    Answer::new(out.result).failed("no_index", NO_INDEX);
}

#[test]
fn with_the_switch_off_the_tool_is_answered_as_an_unknown_name() {
    let f = tree();
    built(&f);
    fresh(&f.index, NORWEGIAN, "2026-11-12T08:14:05.000Z", NOW);
    let (off, word, items) = ask(&f.index, false);
    let unknown = call("no_such_tool", &json!({}), Some(&f.index), &Ctx::new(false, None, NOW));
    assert_eq!((off.result.clone(), word, items), (unknown.result, unknown.word, unknown.items));
    assert!(off.is_error, "{}", off.body);
}

#[test]
fn the_client_s_name_is_read_per_request_in_the_newer_era_and_kept_from_initialize_in_the_older() {
    let mut kept = None;
    let init = json!({"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "codex-mcp-client", "version": "1"}});
    assert_eq!(client_name("initialize", &init, false, &mut kept).as_deref(), Some("codex-mcp-client"));
    assert_eq!(kept.as_deref(), Some("codex-mcp-client"));
    let call_args = json!({"name": "add_assistant_note", "arguments": {"heading": "h", "clientInfo": {"name": "zqxmerke"}}});
    assert_eq!(client_name("tools/call", &call_args, false, &mut kept).as_deref(), Some("codex-mcp-client"), "kept for the run");
    let meta = |info: Value| {
        json!({"name": "list_meetings", "_meta": {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": info,
        }})
    };
    assert_eq!(client_name("tools/call", &meta(json!({"name": "claude-code", "version": "2"})), true, &mut kept).as_deref(), Some("claude-code"));
    assert_eq!(kept.as_deref(), Some("codex-mcp-client"), "a newer-era request changes nothing kept");
    assert_eq!(client_name("tools/call", &meta(json!({"version": "2"})), true, &mut kept), None, "never the kept one");
    assert_eq!(client_name("tools/call", &meta(json!({"name": 7})), true, &mut kept), None);
    let mut none = None;
    assert_eq!(client_name("tools/call", &call_args, false, &mut none), None, "never from a tool's arguments");
    assert_eq!(client_name("initialize", &json!({"protocolVersion": "2025-11-25"}), false, &mut kept), None);
    assert_eq!(kept, None, "a later initialize without a name forgets the kept one");
}
