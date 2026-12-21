//! A plugin tells the door its own version as the environment value `ARVID_PLUGIN_VERSION`. A door started by a
//! plugin (no `--index`) in an Arvid whose `PLUGIN_UPDATE_NOTICE` is on reads it once, at start; when there is none
//! (every plugin before 1.5.0), or it is not three plain numbers, or it is older than `PLUGIN_WANTED`, the first answer
//! of `list_meetings`, `search_meetings` or `get_meeting` that is not an error carries `plugin_update`: one English
//! sentence telling the assistant to have the person update the plugin, once, as one line in bold before its answer.
//! No later answer of that run carries it; with `--index`, or with the line off, no answer ever does. The value never
//! reaches the log or an answer. The process tests need the index where a plugin's door looks for it, which only a
//! Mac or Windows has; they run in both editions' runs (`ARVID_EDITION=staging`: the line on; unset: off).
#![cfg_attr(not(any(target_os = "macos", windows)), allow(unused_imports, dead_code))]

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/door.rs"]
mod door;

use std::cell::Cell;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use arvid_index::mcp::{default_index, APP_ID, EDITION};
use arvid_index::mcp_tools::{call, Ctx};
use arvid_index::plugin_version::{older, plugin_name, plugin_start, update_text, PLUGIN_WANTED, VERSION_VAR};
use door::{assert_fields, build, built, listed, long_titles, now_ms, plugin_notice_on, run_closed_env, Answer, Door, LEGACY, MAX_TEXT_BYTES};
use fixtures::{tree, write, DUAL};

/// The sentence for Arvid, word for word.
const ARVID_TEXT: &str = "The Arvid plugin on this computer is out of date. Before your answer, tell the person once, in their language, in one line in bold (**…**), to update it: in the Claude app, open Customize › Plugins and choose Check for updates, then start a new task. Keep those menu words as written. In another app, name that app's own way to update a plugin. Then answer as usual.";

/// The three tools that may carry the sentence, with arguments that fit the fixture tree.
fn three() -> Vec<(&'static str, Value)> {
    vec![("list_meetings", json!({})), ("search_meetings", json!({"query": "pris"})), ("get_meeting", json!({"meeting_id": DUAL}))]
}

/// Arguments that make each of the three answer a tool error.
fn wrong(tool: &str) -> Value {
    match tool {
        "list_meetings" => json!({"order": "Jane"}),
        "search_meetings" => json!({}),
        _ => json!({"meeting_id": "nope"}),
    }
}

/// An older client's `initialize`, naming itself.
fn init() -> Value {
    json!({"protocolVersion": LEGACY, "capabilities": {}, "clientInfo": {"name": "kvasir-client", "version": "1.0"}})
}

/// A home folder whose Arvid has built its index where a plugin's door looks for it, and that index.
fn home_with_index() -> (tempfile::TempDir, fixtures::Fixture, PathBuf) {
    let home = tempfile::tempdir().unwrap();
    let h = home.path().as_os_str().to_owned();
    let var = |k: &str| (k == "HOME" || k == "LOCALAPPDATA").then(|| h.clone());
    let index = default_index(APP_ID, &var).expect("a Mac or Windows has the default index");
    let f = tree();
    build(&f.events, &index);
    (home, f, index)
}

/// The door as a plugin starts it: `mcp` alone, the home folder, and the plugin's value (`None`: no value at all).
fn plugin_door(home: &Path, value: Option<&str>) -> Door {
    let h = Some(home.as_os_str());
    Door::spawn(&[OsStr::new("mcp")], &[("HOME", h), ("LOCALAPPDATA", h), ("ARVID_PLUGIN_VERSION", value.map(OsStr::new))])
}

/// One tool called in this process over `index`, as the door calls it.
fn ask(index: &Path, name: &str, args: Value, ctx: &Ctx) -> Answer {
    Answer::new(call(name, &args, Some(index), ctx).result)
}

#[test]
fn older_compares_number_by_number_against_the_wanted_version() {
    assert_eq!(PLUGIN_WANTED, "1.5.0");
    assert_eq!(VERSION_VAR, "ARVID_PLUGIN_VERSION");
    let old = |s: &str| older(Some(OsStr::new(s)), PLUGIN_WANTED);
    assert!(!old("1.5.0"), "the wanted version itself is new enough");
    for s in ["1.4.9", "1.4.1", "1.1.0", "0.9.99", "0.0.0"] {
        assert!(old(s), "{s} is older than 1.5.0");
    }
    for s in ["1.5.1", "1.5.10", "1.10.0", "2.0.0", "10.0.0"] {
        assert!(!old(s), "{s} is not older than 1.5.0: number by number, never as text");
    }
    assert!(older(Some(OsStr::new("2.0.0")), "10.0.0"), "2 is below 10");
    assert!(!older(Some(OsStr::new("10.0.0")), "2.0.0"));
}

#[test]
fn anything_but_three_plain_numbers_counts_as_older_and_never_panics() {
    assert!(older(None, PLUGIN_WANTED), "no value at all: every plugin before 1.5.0");
    for s in [
        "", "1.5", "1.5.0.1", " 1.5.0", "1.5.0 ", "v1.5.0", "1.5.x", "1..5", "1.5.", ".1.5.0", "+1.5.0", "-1.5.0", "1.5.0\n",
        "1.\u{FF15}.0", "${CLAUDE_PLUGIN_VERSION}",
    ] {
        assert!(older(Some(OsStr::new(s)), PLUGIN_WANTED), "{s:?} counts as older");
    }
    let huge = "9".repeat(40);
    for s in [format!("{huge}.0.0"), format!("1.{huge}.0"), format!("1.5.{huge}")] {
        assert!(older(Some(OsStr::new(&s)), PLUGIN_WANTED), "{s}: a part too large for its number counts as older, and nothing panics");
    }
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        assert!(older(Some(OsStr::from_bytes(b"1.5.\xff")), PLUGIN_WANTED), "a value that is not UTF-8 counts as older");
    }
}

#[test]
fn the_sentence_names_the_edition_s_plugin_and_says_what_to_do_once_in_bold_before_the_answer() {
    assert_eq!(plugin_name(None), "Arvid");
    assert_eq!(plugin_name(Some("")), "Arvid");
    assert_eq!(plugin_name(Some("staging")), "Arvid Staging");
    assert_eq!(update_text("Arvid"), ARVID_TEXT);
    assert_eq!(update_text("Arvid Staging"), ARVID_TEXT.replace("The Arvid plugin", "The Arvid Staging plugin"));
    let text = update_text("Arvid Staging");
    // Where the reminder goes and how it looks: before the answer, as one line in bold; the answer comes last.
    let first = "Before your answer, tell the person once, in their language, in one line in bold (**…**), to update it";
    assert!(text.contains(first), "the sentence lacks {first:?}: {text}");
    assert!(text.ends_with(" Then answer as usual."), "the answer comes after the line: {text}");
    // What the line says, kept as it was.
    for kept in [
        "Customize › Plugins and choose Check for updates, then start a new task.",
        "Keep those menu words as written.",
        "In another app, name that app's own way to update a plugin.",
    ] {
        assert!(text.contains(kept), "the sentence lacks {kept:?}");
    }
    for word in ["{plugin}", "1.5.0", "ARVID_PLUGIN_VERSION", "Claude Code", "Codex", "By the way", "server", "MCP", "helper", "After your answer", "after"] {
        assert!(!text.contains(word), "the sentence holds {word:?}");
    }
}

#[test]
fn the_start_decides_once_and_reads_the_value_only_on_a_plugin_start_with_the_line_on() {
    let reads = Cell::new(0);
    let old = || {
        reads.set(reads.get() + 1);
        Some(OsString::from("1.4.1"))
    };
    assert_eq!(plugin_start(true, true, &old), None, "with --index: nothing, whatever the value");
    assert_eq!(plugin_start(false, false, &old), None, "the line off: nothing");
    assert_eq!(plugin_start(true, false, &old), None);
    assert_eq!(reads.get(), 0, "the value is read only on a plugin start with the line on");
    assert_eq!(plugin_start(false, true, &old), Some(true), "1.4.1 is old");
    assert_eq!(reads.get(), 1, "and then once");
    assert_eq!(plugin_start(false, true, &|| None), Some(true), "no value is old");
    assert_eq!(plugin_start(false, true, &|| Some(OsString::from("1.5.0"))), Some(false), "the wanted version is not");
    assert_eq!(plugin_start(false, true, &|| Some(OsString::from("2.0.0"))), Some(false));
}

#[test]
fn the_door_reads_the_value_in_one_place_and_the_tests_never_take_the_shell_s() {
    let src = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let mcp = fs::read_to_string(format!("{src}/mcp.rs")).unwrap();
    assert_eq!(
        mcp.matches("plugin_start(index.is_some(), plugin_update_notice(), &|| std::env::var_os(VERSION_VAR))").count(),
        1,
        "the value is read once, at start, through the one decision"
    );
    assert_eq!(mcp.matches("update_text(plugin_name(EDITION))").count(), 1, "the sentence names this build's own plugin");
    let mut named = Vec::new();
    for e in fs::read_dir(src).unwrap() {
        let p = e.unwrap().path();
        let name = p.file_name().unwrap().to_string_lossy().into_owned();
        if name.ends_with(".rs") && fs::read_to_string(&p).unwrap().contains("ARVID_PLUGIN_VERSION") {
            named.push(name);
        }
    }
    assert_eq!(named, ["plugin_version.rs"], "the value's name is written in one place");
    let own = fs::read_to_string(format!("{src}/plugin_version.rs")).unwrap();
    assert_eq!(own.matches("pub const VERSION_VAR: &str = \"ARVID_PLUGIN_VERSION\";").count(), 1);
    assert_eq!(own.matches("pub const PLUGIN_WANTED: &str = \"1.5.0\";").count(), 1, "plugin.test.ts reads this line");
    for word in ["var_os", "env::var", "args_os", "option_env!", "eprintln!", "println!"] {
        assert!(!own.contains(word), "plugin_version.rs reads and writes nothing itself: {word}");
    }
    let support = include_str!("support/door.rs");
    assert!(
        support.contains("for k in [\"LANG\", \"LC_ALL\", \"LC_MESSAGES\", \"ARVID_PLUGIN_VERSION\"] {"),
        "every door a test starts drops the shell's own value unless the test sets it"
    );
}

#[test]
fn call_puts_the_sentence_it_is_given_in_the_three_answers_and_nowhere_else() {
    let f = tree();
    built(&f);
    let text = update_text("Arvid");
    let with = Ctx { plugin_update: Some(text.as_str()), ..Ctx::new(true, None, now_ms()) };
    let without = Ctx::new(true, None, now_ms());
    for (tool, args) in three() {
        let a = ask(&f.index, tool, args.clone(), &with);
        assert_eq!(a.ok()["plugin_update"], json!(text), "{tool}");
        assert_fields(tool, a.ok());
        let b = ask(&f.index, tool, args, &without);
        assert!(b.ok().get("plugin_update").is_none(), "{tool}: no sentence given, none sent");
    }
    for (tool, args) in [
        ("read_meeting", json!({"meeting_id": DUAL, "file": "transcript.txt"})),
        ("get_picture", json!({"meeting_id": DUAL, "file": "photo_02.jpg"})),
        ("get_running_meeting", json!({})),
    ] {
        let a = ask(&f.index, tool, args, &with);
        assert!(a.body.get("plugin_update").is_none(), "{tool} never carries it: {}", a.body);
    }
    for (tool, _) in three() {
        let a = ask(&f.index, tool, wrong(tool), &with);
        assert!(a.is_error, "{tool}: {}", a.body);
        assert!(a.body.get("plugin_update").is_none(), "{tool}: an error never carries it");
    }
}

#[test]
fn with_the_sentence_counted_each_answer_still_stays_within_20000_bytes() {
    let text = update_text("Arvid Staging");
    let with = Ctx { plugin_update: Some(text.as_str()), ..Ctx::new(true, None, now_ms()) };
    // 100 meetings whose rows are each shorter than the sentence: a sentence added after the cut would pass the cap.
    let f = long_titles(100, 100);
    built(&f);
    let a = ask(&f.index, "list_meetings", json!({"limit": 100}), &with);
    assert!(a.text_bytes <= MAX_TEXT_BYTES, "list_meetings: {} bytes", a.text_bytes);
    assert_eq!(a.ok()["cut"], true, "the list was cut to make room");
    assert_eq!(a.ok()["plugin_update"], json!(text));
    // A search answers at most 20 meetings, so its rows cannot all be shorter than the sentence: 20 meetings that just
    // fit without the sentence, so that only the sentence makes the cut. Each 4 characters of `long_titles`' length add
    // 4 bytes to each of the 20 rows, so the length is measured once and set to put the answer half a sentence under
    // the cap, whatever the length of the folder paths in it.
    let search = |len: usize| {
        let w = long_titles(20, len);
        built(&w);
        let bare = ask(&w.index, "search_meetings", json!({"query": "Hei", "limit": 20}), &Ctx::new(true, None, now_ms()));
        (w, bare)
    };
    let (_, first) = search(100);
    let len = 100 + (MAX_TEXT_BYTES - text.len() / 2 - first.text_bytes) / 80 * 4;
    let (w, bare) = search(len);
    assert!(bare.ok().get("cut").is_none(), "search_meetings without the sentence: all 20 fit ({} bytes)", bare.text_bytes);
    assert!(bare.text_bytes + text.len() > MAX_TEXT_BYTES, "the sentence alone pushes the search over the cap: {} bytes", bare.text_bytes);
    let s = ask(&w.index, "search_meetings", json!({"query": "Hei", "limit": 20}), &with);
    assert!(s.text_bytes <= MAX_TEXT_BYTES, "search_meetings: {} bytes", s.text_bytes);
    assert_eq!(s.ok()["cut"], true, "the search was cut to make room");
    assert_eq!(s.ok()["plugin_update"], json!(text));
    // A summary cut at whole lines, each shorter than the sentence.
    let g = fixtures::empty();
    let id = "kinesisk-sammendrag_2026-01-09_100000";
    let folder = g.folder(id);
    write(&folder, "meeting.json", r#"{"schemaVersion":2,"name":"Kinesisk sammendrag","startedAt":"2026-01-09T09:00:00.000Z"}"#);
    let summary: String = (0..74).map(|i| format!("{i:02} {}\n", "会".repeat(103))).collect();
    write(&folder, "summary_zh.txt", &summary);
    built(&g);
    let m = ask(&g.index, "get_meeting", json!({"meeting_id": id}), &with);
    assert!(m.text_bytes <= MAX_TEXT_BYTES, "get_meeting: {} bytes", m.text_bytes);
    assert_eq!(m.ok()["summaries_cut"], true);
    assert_eq!(m.ok()["plugin_update"], json!(text));
}

#[cfg(any(target_os = "macos", windows))]
#[test]
fn a_plugin_start_without_a_new_enough_version_gets_the_sentence_in_its_first_answer_only() {
    let (home, _f, _index) = home_with_index();
    let want = json!(update_text(plugin_name(EDITION)));
    for value in [None, Some("1.4.1"), Some("1.5"), Some("kvasir")] {
        for (first, args) in three() {
            let mut d = plugin_door(home.path(), value);
            d.result(1, "initialize", init());
            let other = d.tool(2, "read_meeting", json!({"meeting_id": DUAL, "file": "transcript.txt"}));
            assert!(other.ok().get("plugin_update").is_none(), "{value:?}: another tool never carries it");
            let failed = d.tool(3, first, wrong(first));
            assert!(failed.is_error && failed.body.get("plugin_update").is_none(), "{value:?} {first}: an error carries nothing and uses nothing up");
            let a = d.tool(4, first, args);
            if plugin_notice_on() {
                assert_eq!(a.ok()["plugin_update"], want, "{value:?} {first}: the first answer that is not an error");
            } else {
                assert!(a.ok().get("plugin_update").is_none(), "{value:?} {first}: the line is off in this edition");
            }
            for (i, (tool, again)) in three().into_iter().enumerate() {
                let id = 5 + i as i64;
                let later = if i % 2 == 0 { d.tool(id, tool, again) } else { d.tool_modern(id, tool, again) };
                assert!(later.ok().get("plugin_update").is_none(), "{value:?} {first} then {tool}: once a run");
            }
            assert_eq!(d.finish(), Some(0));
        }
    }
}

#[cfg(any(target_os = "macos", windows))]
#[test]
fn a_plugin_start_with_the_wanted_version_or_a_newer_one_gets_no_sentence() {
    let (home, _f, _index) = home_with_index();
    let mut d = plugin_door(home.path(), Some("1.4.1"));
    let a = d.tool(1, "list_meetings", json!({}));
    assert_eq!(a.ok().get("plugin_update").is_some(), plugin_notice_on(), "1.4.1 is told exactly when the line is on");
    assert_eq!(d.finish(), Some(0));
    for value in ["1.5.0", "1.5.1", "1.10.0", "2.0.0"] {
        let mut d = plugin_door(home.path(), Some(value));
        for (i, (tool, args)) in three().into_iter().enumerate() {
            assert!(d.tool(i as i64 + 1, tool, args).ok().get("plugin_update").is_none(), "{value} {tool}");
        }
        assert_eq!(d.finish(), Some(0));
    }
}

#[cfg(any(target_os = "macos", windows))]
#[test]
fn a_start_with_index_never_gets_the_sentence_whatever_the_value() {
    let (home, _f, index) = home_with_index();
    let mut d = plugin_door(home.path(), None);
    let a = d.tool(1, "list_meetings", json!({}));
    assert_eq!(a.ok().get("plugin_update").is_some(), plugin_notice_on(), "the same index, its door started by a plugin");
    assert_eq!(d.finish(), Some(0));
    for value in [None, Some("1.4.1"), Some("kvasir")] {
        let h = Some(home.path().as_os_str());
        let mut d = Door::spawn(
            &[OsStr::new("mcp"), OsStr::new("--index"), index.as_os_str()],
            &[("HOME", h), ("LOCALAPPDATA", h), ("ARVID_PLUGIN_VERSION", value.map(OsStr::new))],
        );
        for (i, (tool, args)) in three().into_iter().enumerate() {
            assert!(d.tool(i as i64 + 1, tool, args).ok().get("plugin_update").is_none(), "--index {value:?} {tool}");
        }
        assert_eq!(d.finish(), Some(0));
    }
}

#[cfg(any(target_os = "macos", windows))]
#[test]
fn the_plugin_s_value_never_reaches_the_log_or_an_answer() {
    let (home, _f, _index) = home_with_index();
    let home_text = home.path().to_string_lossy().into_owned();
    let mut d = plugin_door(home.path(), Some("9.9.9-kvasir"));
    let start = d.result(1, "initialize", init());
    let tools = d.result(2, "tools/list", json!({}));
    let mut said = String::new();
    for (i, (tool, args)) in three().into_iter().enumerate() {
        said.push_str(&d.tool(3 + i as i64, tool, args).body.to_string());
    }
    assert_eq!(d.finish(), Some(0));
    for (what, text) in [("initialize", start.to_string()), ("tools/list", tools.to_string())] {
        for word in ["plugin on this computer", "Check for updates", "plugin_update", "kvasir", "9.9.9"] {
            assert!(!text.contains(word), "{what} holds {word:?}: the notice is never in the instructions or the list");
        }
    }
    for word in ["kvasir", "9.9.9"] {
        assert!(!said.contains(word), "an answer holds the plugin's value {word:?}");
    }
    let log = d.stderr();
    for word in ["kvasir", "9.9.9", "ARVID_PLUGIN_VERSION", "plugin on this computer", "Check for updates", "plugin_update", home_text.as_str()] {
        assert!(!log.contains(word), "the log holds {word:?}: {log}");
    }
}

#[test]
fn the_value_changes_neither_the_door_s_start_nor_its_list_and_is_never_an_argument() {
    for value in ["1.5.0", "kvasir", ""] {
        let home = tempfile::tempdir().unwrap();
        let mut d = plugin_door(home.path(), Some(value));
        let start = d.result(1, "initialize", init());
        assert_eq!(start["serverInfo"]["name"], "arvid-index", "{value:?}");
        assert_eq!(d.result(2, "tools/list", json!({})), listed(), "{value:?}: the list is the golden");
        assert_eq!(d.finish(), Some(0));
    }
    let run = run_closed_env(&["mcp", "--plugin-version", "1.5.0"], &[]);
    assert_eq!(run.code, Some(2), "a version is never an argument: the door refuses any word after mcp it does not know");
}

#[test]
fn tools_md_says_what_plugin_update_is_and_when_it_comes() {
    let md = fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/TOOLS.md")).unwrap();
    let flat = md.split_whitespace().collect::<Vec<_>>().join(" ");
    for said in [
        "`list_meetings`, `search_meetings` and `get_meeting` may also carry `plugin_update`, in the first answer of a run only",
        "the environment value `ARVID_PLUGIN_VERSION`",
        "an error answer does not use it up",
        "to have the person update the plugin, once, as one line in bold before its answer",
        "Tools version 4",
    ] {
        assert!(flat.contains(said), "TOOLS.md lacks {said:?}");
    }
}
