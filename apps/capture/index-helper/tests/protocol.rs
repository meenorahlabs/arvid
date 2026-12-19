//! The helper's door:JSON-RPC 2.0 lines on stdin and stdout, driven
//! through the built program exactly as Arvid starts it. Answers keep their `id` and may come out of order; notices
//! have no `id` and never land inside an answer; a bad line never ends the loop; the end of stdin ends the program,
//! even in the middle of a scan; only `scan` and `rebuild` touch `--events`, never before the first one, and the
//! page's reads answer from the index; the log carries counts, times and error codes only; nothing is written in a
//! meeting folder.

#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/process.rs"]
mod process;

use std::collections::BTreeSet;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Command, Stdio};

use arvid_index::protocol::{ErrorCode, MAX_ANSWER_BYTES, MAX_REQUEST_BYTES};
use fixtures::*;
use process::{wait_bounded, Helper, BOUND};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

fn scanned(f: &Fixture) -> Helper {
    let mut h = Helper::start(&f.events, &f.index);
    h.result(1, "scan", json!({}));
    h
}

/// Waits for a `progress` notice with `done == total` and then a `changed` notice: first among the notices already
/// read (the caller clears `notices` before it sends the rebuild), then from new lines; an answer on the way fails the
/// test.
fn until_built(h: &mut Helper) {
    let mut done = false;
    let mut pending: Vec<Value> = std::mem::take(&mut h.notices);
    loop {
        for v in pending.drain(..) {
            match v["method"].as_str() {
                Some("progress") if v["params"]["done"] == v["params"]["total"] => done = true,
                Some("changed") if done => return,
                _ => {}
            }
        }
        let v = h.next_line();
        assert!(v.get("id").is_none(), "an unexpected answer {v}");
        pending.push(v);
    }
}

#[test]
fn the_codes_and_the_caps() {
    assert_eq!(MAX_REQUEST_BYTES, 65_536);
    assert_eq!(MAX_ANSWER_BYTES, 16 * 1024 * 1024);
    let table: Vec<(i64, &str)> = ErrorCode::ALL.iter().map(|c| (c.code(), c.message())).collect();
    assert_eq!(
        table,
        vec![
            (-32700, "parse_error"),
            (-32600, "invalid_request"),
            (-32601, "unknown_method"),
            (-32602, "invalid_params"),
            (-32603, "internal"),
            (-32001, "request_too_large"),
            (-32002, "events_unreadable"),
            (-32003, "not_found"),
            (-32004, "busy"),
            (-32005, "unavailable"),
            (-32006, "restarting"),
            (-32007, "not_scanned"),
        ]
    );
}

#[test]
fn nothing_reads_the_events_folder_before_the_first_scan() {
    let f = tree();
    let later = f.events.with_file_name("events-later");
    fs::rename(&f.events, &later).unwrap();
    let mut h = Helper::start(&f.events, &f.index);
    let s = h.result(1, "status", json!({}));
    assert_eq!((s["events_read"].clone(), s["last_scan"].clone(), s["meetings"].clone()), (json!(false), Value::Null, json!(0)));
    assert_eq!(s["state"], "idle");
    fs::rename(&later, &f.events).unwrap();
    assert_eq!(h.result(2, "list_meetings", json!({}))["total"], 0, "the helper read the folder on its own");
    assert_eq!(h.result(3, "search", json!({"q": "pris"}))["hit_count"], 0);
    assert_eq!(h.error(4, "read_lines", json!({"id": NORWEGIAN, "file": "notes.txt"})), (-32003, "not_found".into()), "a new index holds no file yet");
    assert_eq!(h.error(5, "get_meeting", json!({"id": NORWEGIAN})), (-32003, "not_found".into()));
    assert_eq!(h.result(6, "status", json!({}))["last_scan"], Value::Null);
    let r = h.result(7, "scan", json!({}));
    assert_eq!((r["seen"].clone(), r["added"].clone()), (json!(7), json!(7)));
    assert_eq!(h.result(8, "list_meetings", json!({}))["total"], 7);
    let s = h.result(9, "status", json!({}));
    assert_eq!((s["events_read"].clone(), s["meetings"].clone(), s["passages"].clone()), (json!(true), json!(7), json!(PASSAGES)));
    assert_eq!(h.finish(), Some(0));
    fs::rename(&f.events, &later).unwrap();
    let mut h = Helper::start(&f.events, &f.index);
    let r = h.result(1, "read_lines", json!({"id": NORWEGIAN, "file": "notes.txt", "from": 1, "to": 1}));
    assert_eq!(r["lines"], json!(["[09:20:00] Så bra."]), "a kept index answers lines before any scan, with the events folder gone");
    assert_eq!(h.result(2, "get_meeting", json!({"id": NORWEGIAN}))["meeting"]["id"], NORWEGIAN);
    assert_eq!(h.result(3, "status", json!({}))["events_read"], false);
    assert_eq!(h.finish(), Some(0));
    fs::rename(&later, &f.events).unwrap();
}

#[test]
fn status_answers_the_state_counts_bytes_version_last_scan_and_settings() {
    let f = tree();
    let mut h = scanned(&f);
    let s = h.result(2, "status", json!({}));
    assert_eq!(s["state"], "idle");
    assert_eq!(s["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(s["index_version"], 4);
    assert!(s["sqlite"].as_str().unwrap().starts_with("3."), "{}", s["sqlite"]);
    assert!(s["bytes"].as_u64().unwrap() > 0);
    assert_eq!(s["opened"], "created");
    assert_eq!(s["progress"], Value::Null);
    assert_eq!(
        s["settings"],
        json!({"near_share": 0.5, "near_min_pieces": 2, "near_max": 10, "common_floor": 2000, "common_share": 0.05})
    );
    let last = &s["last_scan"];
    assert_eq!((last["ok"].clone(), last["error"].clone(), last["seen"].clone(), last["added"].clone()), (json!(true), Value::Null, json!(7), json!(7)));
    assert!(last["at"].as_i64().unwrap() > 1_600_000_000_000 && last["ms"].as_u64().is_some());
    assert_eq!(s["last_read_at"], last["at"]);
}

#[test]
fn a_scan_sends_progress_only_for_the_folders_it_reads_and_one_changed_notice_before_its_answer() {
    let f = tree();
    let mut h = Helper::start(&f.events, &f.index);
    h.result(1, "scan", json!({}));
    let progress: Vec<(u64, u64)> = h
        .notices
        .iter()
        .filter(|n| n["method"] == "progress")
        .map(|n| (n["params"]["done"].as_u64().unwrap(), n["params"]["total"].as_u64().unwrap()))
        .collect();
    assert_eq!(progress.len(), FOLDERS);
    assert_eq!(progress.last(), Some(&(FOLDERS as u64, FOLDERS as u64)));
    let changed: Vec<&Value> = h.notices.iter().filter(|n| n["method"] == "changed").collect();
    assert_eq!(changed, vec![&json!({"jsonrpc": "2.0", "method": "changed", "params": {"meetings": 7}})]);
    for n in &h.notices {
        assert!(n.get("id").is_none(), "a notice with an id: {n}");
    }
    h.notices.clear();
    h.result(2, "scan", json!({}));
    assert_eq!(h.notices, Vec::<Value>::new(), "nothing to read: no progress and no changed notice");
    let notes = f.folder(NORWEGIAN).join("notes.txt");
    let mut text = fs::read_to_string(&notes).unwrap();
    text.push_str("[09:26:00] Nyttord her.\n");
    fs::write(&notes, text).unwrap();
    h.result(3, "scan", json!({}));
    assert_eq!(
        h.notices,
        vec![
            json!({"jsonrpc": "2.0", "method": "progress", "params": {"done": 1, "total": 1}}),
            json!({"jsonrpc": "2.0", "method": "changed", "params": {"meetings": 7}}),
        ],
        "one folder to read: one progress, 1 of 1, then the changed notice"
    );
}

#[test]
fn rebuild_answers_at_once_and_reports_through_progress() {
    let f = tree();
    let mut h = scanned(&f);
    let before = h.result(2, "list_meetings", json!({}));
    h.notices.clear();
    assert_eq!(h.result(3, "rebuild", json!({})), json!({"started": true}));
    until_built(&mut h);
    assert_eq!(h.result(4, "list_meetings", json!({})), before);
    assert!(f.index.with_file_name("vectors.sqlite").exists());
    let none = empty();
    let mut h = Helper::start(&none.events, &none.index);
    assert_eq!(h.result(1, "rebuild", json!({})), json!({"started": true}));
    until_built(&mut h);
    assert_eq!(h.result(2, "status", json!({}))["meetings"], 0, "a rebuild over no folder ends with one progress of 0 of 0");
}

#[test]
fn a_scan_while_a_rebuild_runs_is_busy_and_a_status_is_answered_meanwhile() {
    let f = many(1500);
    let mut h = scanned(&f);
    h.notices.clear();
    h.send(r#"{"jsonrpc":"2.0","id":10,"method":"rebuild","params":{}}"#);
    h.send(r#"{"jsonrpc":"2.0","id":11,"method":"scan","params":{}}"#);
    h.send(r#"{"jsonrpc":"2.0","id":12,"method":"status","params":{}}"#);
    let mut by_id = std::collections::BTreeMap::new();
    for _ in 0..3 {
        let a = h.answer_any();
        by_id.insert(a["id"].as_i64().unwrap(), a);
    }
    assert_eq!(by_id[&10]["result"], json!({"started": true}));
    assert_eq!(by_id[&11]["error"], json!({"code": -32004, "message": "busy"}), "a second scan never starts beside a rebuild");
    assert_eq!(by_id[&12]["result"]["state"], "rebuilding");
    until_built(&mut h);
    h.send(r#"{"jsonrpc":"2.0","id":20,"method":"scan","params":{}}"#);
    h.send(r#"{"jsonrpc":"2.0","id":21,"method":"status","params":{}}"#);
    let mut later = std::collections::BTreeMap::new();
    for _ in 0..2 {
        let a = h.answer_any();
        later.insert(a["id"].as_i64().unwrap(), a);
    }
    assert_eq!(later[&20]["result"]["unchanged"], 1500, "the scan after the rebuild reads nothing again");
    let state = later[&21]["result"]["state"].as_str().unwrap().to_string();
    assert!(state == "scanning" || state == "idle", "either order is right here: {state}");
}

#[test]
fn answers_keep_the_id_they_were_asked_with() {
    let f = tree();
    let mut h = Helper::start(&f.events, &f.index);
    let ids = [json!(7), json!("abc"), json!(0), json!(-3), json!("a b \u{e6}"), json!(9_007_199_254_740_991u64)];
    for id in &ids {
        h.send(&json!({"jsonrpc": "2.0", "id": id, "method": "status"}).to_string());
    }
    let mut got = Vec::new();
    for _ in &ids {
        got.push(h.answer_any()["id"].clone());
    }
    let want: BTreeSet<String> = ids.iter().map(Value::to_string).collect();
    assert_eq!(got.iter().map(Value::to_string).collect::<BTreeSet<_>>(), want);
}

#[test]
fn a_bad_line_is_answered_and_the_loop_goes_on() {
    let f = tree();
    let mut h = Helper::start(&f.events, &f.index);
    let err = |h: &mut Helper, line: &str| -> Value {
        h.send(line);
        let a = h.answer_any();
        assert!(a.get("result").is_none(), "{line} got a result");
        a
    };
    let a = err(&mut h, "{not json");
    assert_eq!((a["id"].clone(), a["error"]["code"].clone(), a["error"]["message"].clone()), (Value::Null, json!(-32700), json!("parse_error")));
    let a = err(&mut h, "[1,2]");
    assert_eq!((a["id"].clone(), a["error"]["code"].clone()), (Value::Null, json!(-32600)));
    let a = err(&mut h, r#"{"jsonrpc":"1.0","id":4,"method":"status"}"#);
    assert_eq!((a["id"].clone(), a["error"]["message"].clone()), (json!(4), json!("invalid_request")));
    let a = err(&mut h, r#"{"jsonrpc":"2.0","id":{"x":1},"method":"status"}"#);
    assert_eq!((a["id"].clone(), a["error"]["code"].clone()), (Value::Null, json!(-32600)));
    let a = err(&mut h, r#"{"jsonrpc":"2.0","id":5,"method":"nope"}"#);
    assert_eq!((a["id"].clone(), a["error"]["code"].clone(), a["error"]["message"].clone()), (json!(5), json!(-32601), json!("unknown_method")));
    let a = err(&mut h, r#"{"jsonrpc":"2.0","id":6,"method":"search","params":{"q":5}}"#);
    assert_eq!((a["id"].clone(), a["error"]["message"].clone()), (json!(6), json!("invalid_params")));
    let a = err(&mut h, r#"{"jsonrpc":"2.0","id":7}"#);
    assert_eq!((a["id"].clone(), a["error"]["code"].clone()), (json!(7), json!(-32600)));
    h.send("");
    h.send(r#"{"jsonrpc":"2.0","method":"status"}"#);
    assert_eq!(h.call(8, "status", json!({}))["id"], 8, "a blank line and a notice to the helper get no answer");
    assert_eq!(h.finish(), Some(0));
}

fn padded_search(len: usize) -> String {
    let head = r#"{"jsonrpc":"2.0","id":1,"method":"search","params":{"q":""#;
    let tail = r#""}}"#;
    format!("{head}{}{tail}", " ".repeat(len - head.len() - tail.len()))
}

#[test]
fn a_request_line_over_64_kb_is_refused_and_the_loop_goes_on() {
    let f = tree();
    let mut h = Helper::start(&f.events, &f.index);
    let exact = padded_search(MAX_REQUEST_BYTES);
    assert_eq!(exact.len(), 65_536);
    h.send(&exact);
    assert_eq!(h.answer(&json!(1))["result"]["hit_count"], 0, "a line of exactly 64 KB is a request");
    for len in [MAX_REQUEST_BYTES + 1, 1 << 20] {
        h.send(&padded_search(len));
        let a = h.answer_any();
        assert_eq!((a["id"].clone(), a["error"]["code"].clone(), a["error"]["message"].clone()), (Value::Null, json!(-32001), json!("request_too_large")), "{len}");
    }
    assert_eq!(h.result(2, "status", json!({}))["state"], "idle");
    assert_eq!(h.finish(), Some(0));
}

#[test]
fn the_methods_over_the_wire() {
    let f = tree();
    let mut h = scanned(&f);
    let l = h.result(2, "list_meetings", json!({"sort": "length", "limit": 2}));
    assert_eq!(l["meetings"].as_array().unwrap().iter().map(|m| m["id"].clone()).collect::<Vec<_>>(), vec![json!(NORWEGIAN), json!(DUAL)]);
    let s = h.result(3, "search", json!({"q": "tiers"}));
    let hit = s["hits"][0]["passages"][0].clone();
    let g = h.result(4, "get_meeting", json!({"id": DUAL}));
    assert_eq!(g["meeting"]["title"], "Weekly with Acme");
    let r = h.result(5, "read_lines", json!({"id": DUAL, "file": "visual.txt", "from": 1, "to": 1}));
    assert_eq!(r["lines"], json!(["[14:05:00] photo_01.png: Slide: Pricing tiers ¶ Basic 49 ¶ Pro 99"]));
    assert_eq!(r["fp"], hit["fp"], "the hit and the indexed text carry the same fingerprint");
    let visual = f.folder(DUAL).join("visual.txt");
    let mut text = fs::read_to_string(&visual).unwrap();
    text.push_str("[14:07:00] photo_03.jpg: Later.\n");
    fs::write(&visual, text).unwrap();
    let r = h.result(6, "read_lines", json!({"id": DUAL, "file": "visual.txt"}));
    assert_eq!((r["fp"].clone(), r["total"].clone()), (hit["fp"].clone(), json!(2)), "no scan since: the indexed text and the hit's fp");
    h.result(7, "scan", json!({}));
    let r = h.result(8, "read_lines", json!({"id": DUAL, "file": "visual.txt"}));
    assert_ne!(r["fp"], hit["fp"], "a scan read the file again: changed since the search");
    assert_eq!(r["lines"][2], "[14:07:00] photo_03.jpg: Later.");
    assert_eq!(h.error(9, "get_meeting", json!({"id": "nope"})), (-32003, "not_found".into()));
    assert_eq!(h.error(10, "read_lines", json!({"id": DUAL, "file": "assist.txt"})), (-32003, "not_found".into()));
    assert_eq!(h.error(11, "read_lines", json!({"id": DUAL, "file": "notes.txt", "from": 0})), (-32602, "invalid_params".into()));
    assert_eq!(h.error(12, "list_meetings", json!({"sort": "bogus"})), (-32602, "invalid_params".into()));
    let floor = h.result(13, "search", json!({"q": "pricing Fjordlys", "common_floor": 0}));
    assert_eq!(floor["dropped"], json!(["pricing"]), "the floor is reachable from a request");
    let share = h.result(14, "search", json!({"q": "Jakobsen", "near_share": 0.75}));
    assert_eq!(share["near"], json!([]), "the share is reachable from a request");
    assert_eq!(h.result(15, "search", json!({"q": "Jakobsen", "near_share": "high"}))["near"].as_array().unwrap().len(), 1, "a bad value falls back");
}

#[test]
fn an_unreadable_events_folder_answers_events_unreadable_and_keeps_every_row() {
    let f = tree();
    let mut h = scanned(&f);
    let read_at = h.result(2, "status", json!({}))["last_read_at"].clone();
    h.finish();
    let gone = f.events.with_file_name("events-gone");
    fs::rename(&f.events, &gone).unwrap();
    let mut h = Helper::start(&f.events, &f.index);
    let a = h.call(1, "scan", json!({}));
    assert_eq!(a["error"], json!({"code": -32002, "message": "events_unreadable", "data": {"reason": "missing"}}));
    let a = h.call(2, "rebuild", json!({}));
    assert_eq!(a["error"]["message"], "events_unreadable", "a rebuild checks the folder before it empties anything");
    assert_eq!(h.result(3, "list_meetings", json!({}))["total"], 7);
    let s = h.result(4, "status", json!({}));
    assert_eq!((s["last_scan"]["ok"].clone(), s["last_scan"]["error"].clone(), s["last_scan"]["reason"].clone()), (json!(false), json!("events_unreadable"), json!("missing")));
    assert_eq!(s["meetings"], 7);
    assert_eq!(s["last_read_at"], read_at, "the time of the last good read is kept across runs");
    let r = h.result(5, "read_lines", json!({"id": DUAL, "file": "notes.txt"}));
    assert_eq!(r["lines"][0], "[14:10:00] The price of the thing went up.", "the old rows' text answers with the folder gone, never not_found");
    fs::rename(&gone, &f.events).unwrap();
}

#[test]
fn an_index_from_another_version_is_made_again_at_start_and_vectors_stay() {
    let f = tree();
    drop(scanned(&f));
    rusqlite::Connection::open(&f.index).unwrap().execute_batch("PRAGMA user_version = 99").unwrap();
    let mut h = Helper::start(&f.events, &f.index);
    let s = h.result(1, "status", json!({}));
    assert_eq!((s["opened"].clone(), s["meetings"].clone()), (json!("wrong_version"), json!(0)));
    assert_eq!(h.result(2, "scan", json!({}))["added"], 7);
    assert!(f.index.with_file_name("vectors.sqlite").exists());
}

#[test]
fn an_index_that_cannot_be_opened_answers_unavailable() {
    let f = tree();
    let blocker = f.dir.path().join("not-a-folder");
    fs::write(&blocker, b"a file").unwrap();
    let mut h = Helper::start(&f.events, &blocker.join("meetings.sqlite"));
    assert_eq!(h.result(1, "status", json!({}))["state"], "unavailable");
    for (i, m) in ["scan", "rebuild", "list_meetings"].into_iter().enumerate() {
        assert_eq!(h.error(2 + i as i64, m, json!({})), (-32005, "unavailable".into()), "{m}");
    }
    assert_eq!(h.finish(), Some(0));
}

#[test]
fn the_end_of_stdin_ends_the_helper_in_the_middle_of_a_scan() {
    let f = many(1500);
    let mut child = Command::new(process::bin())
        .arg("--events")
        .arg(&f.events)
        .arg("--index")
        .arg(&f.index)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"scan\"}\n").unwrap();
    stdin.flush().unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let _ = out.read_line(&mut line);
        let _ = tx.send((line, out));
    });
    let (first, _out_unread) = rx.recv_timeout(BOUND).expect("no first progress notice");
    assert!(first.contains("\"progress\""), "{first}");
    drop(stdin);
    let status = wait_bounded(&mut child, BOUND).expect("the helper kept running after stdin closed during a scan");
    assert_eq!(status.code(), Some(0));
}

#[test]
fn the_log_carries_counts_times_and_codes_only() {
    let f = tree();
    let mut h = scanned(&f);
    h.result(2, "search", json!({"q": "Jakobsen pricing"}));
    h.result(3, "get_meeting", json!({"id": NORWEGIAN}));
    h.result(4, "read_lines", json!({"id": NORWEGIAN, "file": "transcript.txt"}));
    h.call(5, "read_lines", json!({"id": "kundemote-hemmelig", "file": "x.txt"}));
    h.send("{not json Fjordlys");
    h.answer_any();
    h.notices.clear();
    h.result(6, "rebuild", json!({}));
    until_built(&mut h);
    assert_eq!(h.finish(), Some(0));
    let log = h.stderr();
    assert!(!log.is_empty(), "a scan writes a log line");
    for line in log.lines() {
        assert!(line.starts_with("arvid-index: "), "{line:?}");
    }
    let dir = f.dir.path().to_string_lossy().into_owned();
    for word in [
        "Kari", "Nordmann", "Jacobsen", "Jakobsen", "Sørensen", "pricing", "Fjordlys", "Kundemøte", "Acme", "kundemote",
        "hemmelig", "weekly", "transcript", "notes.txt", "Documents", &dir,
    ] {
        assert!(!log.contains(word), "the log holds {word:?}:\n{log}");
    }
}

fn tree_hash(root: &Path) -> Vec<(String, String, u64, std::time::SystemTime)> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(d) = stack.pop() {
        let dm = fs::symlink_metadata(&d).unwrap();
        out.push((d.display().to_string(), "dir".into(), 0, dm.modified().unwrap()));
        for e in fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            let m = fs::symlink_metadata(&p).unwrap();
            if m.is_dir() {
                stack.push(p);
            } else {
                let sha: String = Sha256::digest(fs::read(&p).unwrap()).iter().map(|b| format!("{b:02x}")).collect();
                out.push((p.display().to_string(), sha, m.len(), m.modified().unwrap()));
            }
        }
    }
    out.sort();
    out
}

#[test]
fn nothing_is_written_in_a_meeting_folder() {
    let f = tree();
    let before = tree_hash(&f.events);
    let mut h = scanned(&f);
    h.notices.clear();
    h.result(2, "rebuild", json!({}));
    until_built(&mut h);
    h.result(3, "scan", json!({}));
    h.result(4, "search", json!({"q": "pris Jakobsen cafe"}));
    h.result(5, "list_meetings", json!({}));
    let mut id = 6;
    for m in MEETINGS {
        let g = h.result(id, "get_meeting", json!({"id": m}));
        id += 1;
        for file in g["files"].as_array().unwrap() {
            h.result(id, "read_lines", json!({"id": m, "file": file["name"]}));
            id += 1;
        }
    }
    assert_eq!(h.finish(), Some(0));
    assert_eq!(tree_hash(&f.events), before, "a meeting folder changed");
}

#[test]
fn a_file_of_a_long_meeting_is_searched_to_its_last_line_and_read_whole_over_the_wire() {
    let f = empty();
    let id = "langt-mote_2026-01-04_100000";
    let dir = f.folder(id);
    write(&dir, "meeting.json", r#"{"schemaVersion":2,"name":"Langt","startedAt":"2026-01-04T09:00:00.000Z"}"#);
    let mut text = String::new();
    for i in 0..2000 {
        let last = if i == 1999 { " Sluttord." } else { "" };
        text.push_str(&format!("[{:02}:{:02}:{:02}] YOU: {}{last}\n", i / 3600, i / 60 % 60, i % 60, words("ord", 24)));
    }
    assert!(text.len() > 200_000, "{} bytes", text.len());
    write(&dir, "transcript.txt", &text);
    let mut h = scanned(&f);
    let s = h.result(2, "search", json!({"q": "Sluttord"}));
    assert_eq!(s["hits"][0]["passages"][0]["line_end"], 2000, "the last line of a 200 KB file is searched");
    let r = h.result(3, "read_lines", json!({"id": id, "file": "transcript.txt"}));
    assert_eq!((r["truncated"].clone(), r["total"].clone()), (json!(false), json!(2000)), "a 200 KB file is answered whole");
    assert_eq!(r["lines"].as_array().unwrap().len(), 2000);
    assert!(r["lines"][1999].as_str().unwrap().ends_with("Sluttord."));
    assert_eq!(h.finish(), Some(0));
}

#[test]
fn read_lines_and_search_see_a_last_line_without_a_final_line_break() {
    let sentence = "Dette var en meget kort optagelse uden reelt indhold, hvor der blot blev talt til tre.";
    let id = "kort_2026-01-08_100000";
    let f = empty();
    write(&f.folder(id), "meeting.json", r#"{"schemaVersion":2,"name":"Kort","startedAt":"2026-01-08T09:00:00.000Z"}"#);
    write(&f.folder(id), "summary_da.txt", sentence);
    let mut h = scanned(&f);
    let r = h.result(2, "read_lines", json!({"id": id, "file": "summary_da.txt"}));
    assert_eq!((r["total"].clone(), r["lines"].clone()), (json!(1), json!([sentence])));
    let s = h.result(3, "search", json!({"q": "optagelse"}));
    assert_eq!(s["hit_count"], 1);
}
