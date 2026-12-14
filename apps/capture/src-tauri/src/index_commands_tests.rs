//! The seven Tauri commands the Meetings screen calls (Ruling 7): `index_status`, `index_scan`, `index_rebuild`,
//! `index_list`, `index_search`, `index_meeting` and `index_lines` map one to one onto the helper's methods; only the
//! main window may call them; the helper's result and error reach the screen unchanged; a query waits at most 5 s and
//! a scan longer; the helper's `progress` notices reach the main window as `index:progress`. The helper is a fake
//! (`index_fake.rs`). Wired from `lib.rs` as `#[cfg(test)] mod index_commands_tests;`.

use serde_json::{json, Value};

use crate::index::{call, forward_notice, IndexCommand, IndexError, PROGRESS_EVENT, QUERY_WAIT, SCAN_WAIT};
use crate::index_fake::{eventually, rig, Behaviour, Rig};

fn started(b: Behaviour) -> Rig {
    let r = rig(Some(b));
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == crate::index::SupState::Running);
    r
}

#[test]
fn the_seven_commands_map_one_to_one_onto_the_helper_s_methods() {
    let table: Vec<(IndexCommand, &str, std::time::Duration)> =
        IndexCommand::ALL.iter().map(|c| (*c, c.method(), c.wait())).collect();
    assert_eq!(
        table,
        vec![
            (IndexCommand::Status, "status", QUERY_WAIT),
            (IndexCommand::Scan, "scan", SCAN_WAIT),
            (IndexCommand::Rebuild, "rebuild", QUERY_WAIT),
            (IndexCommand::List, "list_meetings", QUERY_WAIT),
            (IndexCommand::Search, "search", QUERY_WAIT),
            (IndexCommand::Meeting, "get_meeting", QUERY_WAIT),
            (IndexCommand::Lines, "read_lines", QUERY_WAIT),
        ]
    );
    assert!(SCAN_WAIT > QUERY_WAIT && SCAN_WAIT <= std::time::Duration::from_secs(600), "a scan's wait is bounded");
}

#[test]
fn every_command_sends_its_method_and_the_screen_s_params_unchanged() {
    let r = started(Behaviour::default());
    let search = json!({"q": "pricing", "filters": {"has_photos": true}, "limit": 20});
    let got = call(Some(&r.sup), "main", IndexCommand::Search, Some(search.clone())).unwrap();
    assert_eq!(got, json!({"method": "search", "params": search}));
    let got = call(Some(&r.sup), "main", IndexCommand::Lines, Some(json!({"id": "m1", "file": "notes.txt", "from": 1, "to": 4}))).unwrap();
    assert_eq!(got["method"], "read_lines");
    assert_eq!(call(Some(&r.sup), "main", IndexCommand::List, None).unwrap()["method"], "list_meetings");
    for cmd in [IndexCommand::Status, IndexCommand::Scan, IndexCommand::Rebuild] {
        assert_eq!(call(Some(&r.sup), "main", cmd, None).unwrap()["method"], cmd.method());
    }
    // Status, scan and rebuild take no params: the line carries none.
    let reqs = r.spawner.last().requests.lock().unwrap().clone();
    for req in reqs.iter().filter(|q| ["status", "scan", "rebuild"].contains(&q["method"].as_str().unwrap())) {
        assert!(req.get("params").is_none(), "{req}");
    }
    assert_eq!(r.spawner.last().methods(), vec!["search", "read_lines", "list_meetings", "status", "scan", "rebuild"]);
}

#[test]
fn only_the_main_window_may_ask() {
    let r = started(Behaviour::default());
    for label in ["panel", "detect", "", "Main"] {
        let err = call(Some(&r.sup), label, IndexCommand::Search, Some(json!({"q": "pricing"}))).unwrap_err();
        assert_eq!(err, IndexError { code: -32009, message: "wrong_window".into(), data: None }, "{label:?}");
    }
    assert!(r.spawner.last().methods().is_empty(), "a refused window's request reached the helper");
    assert!(call(Some(&r.sup), "main", IndexCommand::Status, None).is_ok());
}

#[test]
fn params_the_helper_cannot_take_are_refused_before_they_are_sent() {
    let r = started(Behaviour::default());
    let invalid = IndexError { code: -32602, message: "invalid_params".into(), data: None };
    for (cmd, params) in [
        (IndexCommand::Search, Some(json!("pricing"))),
        (IndexCommand::Search, None),
        (IndexCommand::Meeting, None),
        (IndexCommand::Lines, Some(json!([1, 2]))),
        (IndexCommand::List, Some(json!(null))),
        (IndexCommand::Status, Some(json!({"x": 1}))),
    ] {
        assert_eq!(call(Some(&r.sup), "main", cmd, params.clone()).unwrap_err(), invalid, "{cmd:?} {params:?}");
    }
    assert!(r.spawner.last().methods().is_empty());
}

#[test]
fn the_helper_s_error_reaches_the_screen_unchanged() {
    let denied = json!({"code": -32002, "message": "events_unreadable", "data": {"reason": "denied"}});
    let r = started(Behaviour { error_for: Some(("scan".into(), denied.clone())), ..Behaviour::default() });
    let err = call(Some(&r.sup), "main", IndexCommand::Scan, None).unwrap_err();
    assert_eq!(serde_json::to_value(&err).unwrap(), denied);
}

#[test]
fn before_the_helper_is_set_up_every_command_answers_restarting() {
    for cmd in IndexCommand::ALL {
        let err = call(None, "main", cmd, Some(json!({"q": "x", "id": "m1", "file": "notes.txt"}))).unwrap_err();
        assert_eq!(serde_json::to_value(&err).unwrap(), json!({"code": -32006, "message": "restarting"}), "{cmd:?}");
    }
}

#[test]
fn progress_notices_reach_the_main_window_as_index_progress_and_nothing_else_does() {
    assert_eq!(PROGRESS_EVENT, "index:progress");
    assert_eq!(forward_notice("progress", &json!({"done": 4, "total": 11})), Some(json!({"done": 4, "total": 11})));
    assert_eq!(forward_notice("progress", &json!({"done": 0, "total": 0})), Some(json!({"done": 0, "total": 0})));
    for (method, params) in [
        ("changed", json!({"meetings": 11})),
        ("progress", json!({"done": -1, "total": 11})),
        ("progress", json!({"done": 12, "total": 11})),
        ("progress", json!({"done": "4", "total": 11})),
        ("progress", json!({"done": 4})),
        ("progress", Value::Null),
        ("other", json!({"done": 1, "total": 1})),
    ] {
        assert_eq!(forward_notice(method, &params), None, "{method} {params}");
    }
}

#[test]
fn the_commands_are_registered_once_each_and_none_runs_on_the_main_thread() {
    let lib = include_str!("lib.rs");
    let commands = include_str!("index/commands.rs");
    for name in ["index_status", "index_scan", "index_rebuild", "index_list", "index_search", "index_meeting", "index_lines"] {
        assert_eq!(lib.matches(&format!("            index::{name},\n")).count(), 1, "generate_handler! lists {name} once");
        assert_eq!(commands.matches(&format!("pub async fn {name}(")).count(), 1, "{name} is an async command");
    }
    assert_eq!(commands.matches("#[tauri::command]").count(), 7);
    assert_eq!(commands.matches("pub(crate) const PROGRESS_EVENT: &str = \"index:progress\";").count(), 1);
    assert!(commands.contains("tauri::async_runtime::spawn_blocking"), "the wait runs on the blocking pool, never on an async worker");
    assert!(commands.contains("emit_to(crate::panel::MAIN_LABEL, PROGRESS_EVENT"), "progress goes to the main window only");
}
