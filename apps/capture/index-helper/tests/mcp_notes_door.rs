//! The note tools through the door, `arvid-index mcp`, as a client meets them, and the switch that lists them. The
//! switch is the build's own: `ASSISTANT_NOTES` in its edition's settings file, compiled in. The in-process tests take
//! it as an argument and cover on and off in every run; the process tests take their expectation from the value the
//! program was built with (`notes_on`), and CI runs them once as production Arvid (off) and once as Arvid Staging
//! (on). There is no other way to switch the tools on. The names and words are made up.

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/door.rs"]
mod door;

use std::collections::BTreeSet;
use std::fs;

use arvid_index::mcp::assistant_notes;
use arvid_index::mcp_tools::{call, instructions, is_tool, tools, Ctx};
use arvid_index::passages::ASSISTANT_NOTES_FILE;
use serde_json::{json, Value};

use door::{
    assert_fields, built, listed, listed_tools, modern, notes_on, now_ms, write_running, Answer, Door, FIELDS, LEGACY,
    NOTE_RULES, NOTE_TOOLS, TOOLS,
};
use fixtures::{tree, write, Fixture};

const PILOT: &str = "pilot-med-nordlys_2026-12-17_100500";
const CLIENT_KEY: &str = "io.modelcontextprotocol/clientInfo";

/// The fixture tree, indexed, with the folder of `PILOT`, and `PILOT` running now.
fn running_tree() -> Fixture {
    let f = tree();
    write(&f.folder(PILOT), "meeting.json", r#"{"schemaVersion":2,"name":"Pilot med Nordlys","startedAt":"2026-12-17T09:05:00.000Z"}"#);
    built(&f);
    write_running(&f.index, PILOT, now_ms());
    f
}

fn notes_file(f: &Fixture) -> std::path::PathBuf {
    f.folder(PILOT).join(ASSISTANT_NOTES_FILE)
}

/// An entry without its time: the entry must start with `HH:MM`.
fn after_time(entry: &str) -> String {
    let b = entry.as_bytes();
    assert!(b.len() > 5 && b[..5].iter().enumerate().all(|(i, c)| if i == 2 { *c == b':' } else { c.is_ascii_digit() }), "{entry:?}");
    entry[5..].to_string()
}

fn all_keys(v: &Value, out: &mut BTreeSet<String>) {
    match v {
        Value::Object(o) => {
            for (k, x) in o {
                out.insert(k.clone());
                all_keys(x, out);
            }
        }
        Value::Array(a) => a.iter().for_each(|x| all_keys(x, out)),
        _ => {}
    }
}

#[test]
fn the_list_and_the_instructions_take_the_switch() {
    let names = |v: Value| -> Vec<String> { v["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect() };
    let golden: Value = serde_json::from_str(include_str!("golden/tools_list.json")).unwrap();
    assert_eq!(tools(true), golden, "on: the golden list of seven");
    assert_eq!(names(tools(true)), TOOLS);
    let reading: Vec<&str> = TOOLS.iter().copied().filter(|t| !NOTE_TOOLS.contains(t)).collect();
    assert_eq!(names(tools(false)), reading, "off: the five reading tools");
    for t in TOOLS {
        assert!(is_tool(t, true), "{t}");
        assert_eq!(is_tool(t, false), !NOTE_TOOLS.contains(&t), "{t}");
    }
    assert!(!is_tool("no_such_tool", true));
    let (on, off) = (instructions(true).to_lowercase(), instructions(false).to_lowercase());
    for rule in NOTE_RULES {
        assert!(on.contains(rule), "on: the instructions lack {rule:?}");
        assert!(!off.contains(rule), "off: the instructions hold {rule:?}");
    }
    for word in ["save", "get_running_meeting", "add_assistant_note", "too_long"] {
        assert!(!off.contains(word), "off: the instructions name {word:?}");
    }
    for text in [instructions(true), instructions(false)] {
        assert!(text.ends_with(" Arvid tools version 4."), "the version stays last: {text}");
        assert!(text.len() < 2_400, "{} bytes", text.len());
    }
    assert!(on.starts_with(&off[..off.len() - " arvid tools version 4.".len()]), "on is off with the note sentences added");
}

#[test]
fn the_door_lists_the_note_tools_only_when_its_build_has_them_on() {
    assert_eq!(notes_on(), assistant_notes(), "the door's switch is its edition's line");
    let f = running_tree();
    let mut d = Door::start(&f.index);
    let init = d.result(1, "initialize", json!({"protocolVersion": LEGACY, "capabilities": {}, "clientInfo": {"name": "test-client", "version": "1"}}));
    let text = init["instructions"].as_str().unwrap().to_lowercase();
    for rule in NOTE_RULES {
        assert_eq!(text.contains(rule), notes_on(), "{rule:?}");
    }
    let list = d.result(2, "tools/list", json!({}));
    assert_eq!(list, listed());
    let names: Vec<&str> = list["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names, listed_tools());
    if notes_on() {
        assert_eq!(d.tool(3, "get_running_meeting", json!({})).ok()["meeting_id"], PILOT);
        assert_eq!(d.tool(4, "add_assistant_note", json!({"heading": "h", "text": "t"})).ok()["saved"], true);
        assert!(notes_file(&f).is_file());
    } else {
        for (id, name) in [(3, "get_running_meeting"), (4, "add_assistant_note")] {
            let (code, message, _) = d.error(id, "tools/call", json!({"name": name, "arguments": {"heading": "h", "text": "t"}}));
            assert_eq!((code, message.as_str()), (-32602, "invalid_params"), "{name}");
        }
        assert!(!notes_file(&f).exists(), "nothing was written");
    }
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn in_both_eras_the_client_s_own_name_heads_the_entry() {
    let f = running_tree();
    let mut d = Door::start(&f.index);
    d.result(1, "initialize", json!({"protocolVersion": LEGACY, "capabilities": {}, "clientInfo": {"name": "claude-code", "version": "2"}}));
    if !notes_on() {
        let (code, _, _) = d.error(2, "tools/call", json!({"name": "add_assistant_note", "arguments": {"heading": "h", "text": "t"}}));
        assert_eq!(code, -32602);
        assert_eq!(d.finish(), Some(0));
        return;
    }
    let older = d.tool(2, "add_assistant_note", json!({"heading": "Fra Claude", "text": "Tekst."}));
    let mut p = modern(json!({"name": "add_assistant_note", "arguments": {"heading": "Fra Codex", "text": "Tekst."}}));
    p["_meta"][CLIENT_KEY] = json!({"name": "codex-mcp-client", "version": "0.1"});
    let newer = Answer::new(d.result(3, "tools/call", p));
    let bare = d.tool_modern(4, "add_assistant_note", json!({"heading": "Uten navn", "text": "Tekst."}));
    let entries: Vec<String> = [&older, &newer, &bare].iter().map(|a| a.ok()["entry"].as_str().unwrap().to_string()).collect();
    assert_eq!(after_time(&entries[0]), " · Claude · Fra Claude\nTekst.\n\n", "the older era: the name from initialize");
    assert_eq!(after_time(&entries[1]), " · Codex · Fra Codex\nTekst.\n\n", "the newer era: the name from the request");
    assert_eq!(after_time(&entries[2]), " · Uten navn\nTekst.\n\n", "a newer request without a name has none");
    assert_eq!(fs::read_to_string(notes_file(&f)).unwrap(), entries.concat());
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn the_log_names_no_note_text_id_title_or_path() {
    let f = running_tree();
    let mut d = Door::start(&f.index);
    d.result(1, "initialize", json!({"protocolVersion": LEGACY, "capabilities": {}, "clientInfo": {"name": "claude-zqxklient", "version": "1"}}));
    let calls = [
        ("get_running_meeting", json!({})),
        ("add_assistant_note", json!({"heading": "Zqxoverskrift", "text": "Zqxtekst om prisen.", "sources": ["transcript.txt zqxkilde"], "meeting_id": PILOT})),
        ("add_assistant_note", json!({"heading": "Zqxoverskrift"})),
        ("add_assistant_note", json!({"heading": "h", "text": "t", "meeting_id": "zqxukjent_2026-01-01_000000"})),
    ];
    for (i, (name, args)) in calls.iter().enumerate() {
        d.request(i as i64 + 2, "tools/call", json!({"name": name, "arguments": args}));
    }
    assert_eq!(d.finish(), Some(0));
    let err = d.stderr();
    let path = f.dir.path().to_string_lossy().into_owned();
    for said in ["zqx", "Zqx", PILOT, "Pilot med Nordlys", "pilot med nordlys", "transcript.txt", "assistant-notes", "laude", path.as_str()] {
        assert!(!err.contains(said), "the log names {said:?}: {err}");
    }
    let tool_lines: Vec<String> = err
        .lines()
        .filter(|l| l.contains(" tool="))
        .map(|l| {
            let parts: Vec<&str> = l.strip_prefix("arvid-index: mcp ").unwrap_or_else(|| panic!("{l}")).split(' ').collect();
            assert_eq!(parts.len(), 4, "{l}");
            assert!(parts[3].strip_prefix("ms=").is_some_and(|m| !m.is_empty() && m.bytes().all(|b| b.is_ascii_digit())), "{l}");
            parts[..3].join(" ")
        })
        .collect();
    if notes_on() {
        assert_eq!(
            tool_lines,
            [
                "tool=get_running_meeting result=ok items=1",
                "tool=add_assistant_note result=ok items=1",
                "tool=add_assistant_note result=invalid_arguments items=0",
                "tool=add_assistant_note result=not_found items=0",
            ]
        );
    } else {
        assert!(tool_lines.is_empty(), "{tool_lines:?}");
        assert_eq!(err.lines().filter(|l| *l == "arvid-index: mcp error=invalid_params").count(), 4, "{err}");
    }
}

#[test]
fn the_log_names_no_client_name_and_no_hostile_id_in_either_era() {
    let f = running_tree();
    let mut d = Door::start(&f.index);
    d.result(1, "initialize", json!({"protocolVersion": LEGACY, "capabilities": {}, "clientInfo": {"name": "zqxmerke-claude", "version": "1"}}));
    let calls = [
        json!({"heading": "zqxmerke overskrift", "text": "zqxmerke tekst", "sources": ["zqxmerke kilde"]}),
        json!({"heading": "h", "text": "t", "meeting_id": "../zqxmerke"}),
        json!({"heading": "h", "text": "t", "meeting_id": "zqxmerke\\..\\x"}),
        json!({"heading": "h", "text": "t", "meeting_id": "C:zqxmerke"}),
    ];
    let mut id = 2;
    for args in &calls {
        d.request(id, "tools/call", json!({"name": "add_assistant_note", "arguments": args}));
        let mut p = modern(json!({"name": "add_assistant_note", "arguments": args}));
        p["_meta"][CLIENT_KEY] = json!({"name": "zqxmerke-claude", "version": "1"});
        d.request(id + 1, "tools/call", p);
        id += 2;
    }
    assert_eq!(d.finish(), Some(0));
    let err = d.stderr();
    for said in ["zqx", "merke", "laude"] {
        assert!(!err.contains(said), "the log names {said:?}: {err}");
    }
    let words: Vec<&str> = err.lines().filter_map(|l| l.split(' ').find(|w| w.starts_with("result="))).collect();
    if notes_on() {
        let saved = fs::read_to_string(notes_file(&f)).unwrap();
        assert_eq!(saved.matches("zqxmerke overskrift").count(), 2, "both eras saved the note: {saved:?}");
        assert_eq!(words, ["result=ok", "result=ok", "result=not_found", "result=not_found", "result=not_found", "result=not_found", "result=not_found", "result=not_found"]);
    } else {
        assert!(words.is_empty(), "{err}");
        assert!(!notes_file(&f).exists(), "nothing was written");
    }
}

#[test]
fn two_doors_writing_a_hundred_notes_each_leave_two_hundred_whole_entries() {
    let f = running_tree();
    let text = |w: &str, i: usize| format!("{w} {i:03} {}", "ø".repeat(400));
    std::thread::scope(|s| {
        for w in ["A", "B"] {
            let index = f.index.clone();
            s.spawn(move || {
                let mut d = Door::start(&index);
                for i in 0..100 {
                    let args = json!({"heading": format!("{w}-{i:03}"), "text": text(w, i)});
                    let id = i as i64 + 1;
                    if notes_on() {
                        assert_eq!(d.tool(id, "add_assistant_note", args).ok()["saved"], true);
                    } else {
                        assert_eq!(d.error(id, "tools/call", json!({"name": "add_assistant_note", "arguments": args})).0, -32602);
                    }
                }
                assert_eq!(d.finish(), Some(0));
            });
        }
    });
    if !notes_on() {
        assert!(!notes_file(&f).exists(), "nothing was written");
        return;
    }
    let all = fs::read_to_string(notes_file(&f)).unwrap();
    assert!(all.ends_with("\n\n"));
    let entries: Vec<&str> = all.split_terminator("\n\n").collect();
    assert_eq!(entries.len(), 200, "two hundred entries apart by one blank line each");
    let mut seen = BTreeSet::new();
    for e in entries {
        let rest = after_time(e);
        let (head, body) = rest.split_once('\n').unwrap_or_else(|| panic!("{e:?}"));
        let (w, i) = head.strip_prefix(" · ").and_then(|h| h.split_once('-')).unwrap_or_else(|| panic!("{head:?}"));
        let i: usize = i.parse().unwrap();
        assert_eq!(body, text(w, i), "each entry whole, never mixed with another");
        assert!(seen.insert((w.to_string(), i)), "{w}-{i} twice");
    }
}

#[cfg(any(target_os = "macos", windows))]
#[test]
fn the_default_index_s_folder_of_this_edition_holds_the_running_file() {
    use arvid_index::mcp::{default_index, APP_ID};
    use std::ffi::OsStr;
    let f = tree();
    write(&f.folder(PILOT), "meeting.json", r#"{"schemaVersion":2,"name":"Pilot med Nordlys"}"#);
    let home = tempfile::tempdir().unwrap();
    let h = home.path().as_os_str().to_owned();
    let var = |k: &str| (k == "HOME" || k == "LOCALAPPDATA").then(|| h.clone());
    let index = default_index(APP_ID, &var).unwrap();
    door::build(&f.events, &index);
    write_running(&index, PILOT, now_ms());
    let other = if APP_ID == "com.meenorah.arvid.staging" { "com.meenorah.arvid.open" } else { "com.meenorah.arvid.staging" };
    write_running(&default_index(other, &var).unwrap(), fixtures::DUAL, now_ms());
    let mut d = Door::spawn(&[OsStr::new("mcp")], &[("HOME", Some(home.path().as_os_str())), ("LOCALAPPDATA", Some(home.path().as_os_str()))]);
    if notes_on() {
        assert_eq!(d.tool(1, "get_running_meeting", json!({})).ok()["meeting_id"], PILOT, "this edition's own folder");
    } else {
        assert_eq!(d.error(1, "tools/call", json!({"name": "get_running_meeting", "arguments": {}})).0, -32602);
    }
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn the_note_tools_answer_exactly_their_fields() {
    let f = running_tree();
    let ask = |name: &str, args: Value| -> Value {
        Answer::new(call(name, &args, Some(&f.index), &Ctx::new(true, Some("codex-mcp-client"), now_ms())).result).ok().clone()
    };
    let mut running = vec![ask("get_running_meeting", json!({}))];
    // Notes over the read bound, so the answer carries notes_cut as well as notes.
    write(&f.folder(PILOT), "notes.txt", "x\n".repeat(7_000));
    running.push(ask("get_running_meeting", json!({})));
    let note = ask("add_assistant_note", json!({"heading": "h", "text": "t", "sources": ["s"]}));
    write_running(&f.index, "nytt-mote_2026-12-17_103000", now_ms());
    running.push(ask("get_running_meeting", json!({})));
    write_running(&f.index, PILOT, now_ms() - 600_000);
    running.push(ask("get_running_meeting", json!({})));
    for (tool, bodies) in [("get_running_meeting", running), ("add_assistant_note", vec![note])] {
        let mut seen = BTreeSet::new();
        for b in &bodies {
            assert_fields(tool, b);
            all_keys(b, &mut seen);
        }
        let want: BTreeSet<String> = FIELDS.iter().find(|(t, _)| *t == tool).unwrap().1.iter().map(|s| s.to_string()).collect();
        assert_eq!(seen, want, "{tool}: every field it may answer, and no other");
    }
}

#[test]
fn through_the_door_each_check_answers_as_the_tool_call_does() {
    let f = running_tree();
    let cases = [
        json!({}),
        json!({"heading": "x".repeat(121), "text": "t"}),
        json!({"heading": "h", "text": " \n "}),
        json!({"heading": "h", "text": "t".repeat(801)}),
        json!({"heading": "h", "text": "t", "sources": ["a", "b", "c", "d"]}),
        json!({"heading": "h", "text": "t", "meeting_id": ""}),
        json!({"heading": "h\u{202E}", "text": "t"}),
        json!({"heading": "h", "text": "t", "zzz": 1}),
        json!({"heading": "h", "text": "t", "meeting_id": "ukjent_2026-01-01_000000"}),
    ];
    let mut d = Door::start(&f.index);
    for (i, args) in cases.iter().enumerate() {
        let id = i as i64 + 1;
        if notes_on() {
            let through = d.tool(id, "add_assistant_note", args.clone());
            let inside = Answer::new(call("add_assistant_note", args, Some(&f.index), &Ctx::new(true, None, now_ms())).result);
            assert!(through.is_error, "{args}");
            assert_eq!(through.body, inside.body, "{args}");
        } else {
            let (code, message, _) = d.error(id, "tools/call", json!({"name": "add_assistant_note", "arguments": args}));
            assert_eq!((code, message.as_str()), (-32602, "invalid_params"), "{args}");
        }
    }
    assert_eq!(d.finish(), Some(0));
    assert!(!notes_file(&f).exists(), "nothing was written");
}
