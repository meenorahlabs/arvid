//! The index's part of Settings: the switch "Index my meetings", on by default, and the index's folder and size. The switch is stored with the store plugin in `index.json` (`index.dev.json` in a debug
//! build) under the key `settings` as `{"enabled": <bool>}`; only a stored `false` is off, and a missing file, key or
//! field or any malformed value means on. It is saved first, then the helper is stopped and its six files deleted
//! (off) or started again over an empty index (on; the Meetings screen's next scan reads every meeting). The view
//! shows the index folder and, while on, the size and the time of the last read from the helper's one `status` answer (`bytes`, `last_read_at`); while off no size and the helper
//! is asked nothing, and every index command answers `off`. Only the main window may read or change it, or open the
//! folder. The helper is a fake (`index_fake.rs`). Wired from `lib.rs` as `#[cfg(test)] mod index_settings_tests;`.

use std::path::Path;
use std::sync::atomic::Ordering;

use serde_json::{json, Value};

use crate::index::{
    call, enabled_from, folder_to_open, settings_get, settings_set, store_file, IndexCommand, IndexError,
    IndexSettings, SupState, OFF, SETTINGS_KEY,
};
use crate::index_fake::{eventually, rig_at, Behaviour, Rig};

fn started_in(dir: &Path, b: Behaviour) -> Rig {
    let r = rig_at(Some(b), dir.join("meetings.sqlite"));
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == SupState::Running);
    r
}

fn folder(dir: &Path) -> String {
    dir.to_string_lossy().into_owned()
}

#[test]
fn the_switch_is_on_unless_the_store_holds_false_and_a_missing_or_malformed_value_means_on() {
    assert_eq!((store_file(false), store_file(true), SETTINGS_KEY), ("index.json", "index.dev.json", "settings"));
    assert!(!enabled_from(Some(&json!({"enabled": false}))));
    assert!(enabled_from(Some(&json!({"enabled": true}))));
    for stored in [
        None,
        Some(json!({})),
        Some(json!({"enabled": "false"})),
        Some(json!({"enabled": 0})),
        Some(json!({"enabled": null})),
        Some(json!(false)),
        Some(json!("off")),
        Some(json!([false])),
    ] {
        assert!(enabled_from(stored.as_ref()), "{stored:?} must mean on");
    }
}

#[test]
fn while_on_the_settings_show_the_index_folder_and_the_size_from_status() {
    let tmp = tempfile::tempdir().unwrap();
    let status = json!({"state": "idle", "meetings": 3, "passages": 40, "bytes": 12345, "last_read_at": 1764000000000_i64});
    let r = started_in(tmp.path(), Behaviour { result_for: Some(("status".into(), status)), ..Behaviour::default() });
    let view = settings_get(Some(&r.sup), "main").unwrap();
    assert_eq!(view, IndexSettings { enabled: true, folder: folder(tmp.path()), bytes: Some(12345), last_read_at: Some(1764000000000) });
    assert_eq!(
        serde_json::to_value(&view).unwrap(),
        json!({"enabled": true, "folder": folder(tmp.path()), "bytes": 12345, "last_read_at": 1764000000000_i64})
    );
    assert_eq!(r.spawner.last().methods(), vec!["status"], "the size comes from one status request");
    // A helper that does not answer: the folder still shows, the size is unknown (null), never an error.
    let silent = started_in(tmp.path(), Behaviour { answers: false, ..Behaviour::default() });
    let view = settings_get(Some(&silent.sup), "main").unwrap();
    assert_eq!((view.enabled, view.bytes, view.last_read_at), (true, None, None));
    // An index never read: no time.
    let never = started_in(tmp.path(), Behaviour { result_for: Some(("status".into(), json!({"bytes": 1, "last_read_at": null}))), ..Behaviour::default() });
    assert_eq!(settings_get(Some(&never.sup), "main").unwrap().last_read_at, None);
}

#[test]
fn while_off_the_settings_show_no_size_the_helper_is_asked_nothing_and_every_index_command_answers_off() {
    let tmp = tempfile::tempdir().unwrap();
    let r = started_in(tmp.path(), Behaviour::default());
    let view = settings_set(Some(&r.sup), "main", false, |_| Ok(())).unwrap();
    assert_eq!(view, IndexSettings { enabled: false, folder: folder(tmp.path()), bytes: None, last_read_at: None });
    assert_eq!(serde_json::to_value(&view).unwrap()["bytes"], Value::Null);
    assert_eq!(settings_get(Some(&r.sup), "main").unwrap(), view);
    assert!(r.spawner.last().methods().is_empty(), "the helper was asked something while off");
    let off = IndexError { code: OFF, message: "off".into(), data: None };
    for cmd in IndexCommand::ALL {
        let params = match cmd {
            IndexCommand::Status | IndexCommand::Scan | IndexCommand::Rebuild => None,
            _ => Some(json!({"q": "x", "id": "m1", "file": "notes.txt"})),
        };
        // Rebuild from Settings is `index_rebuild`: while off it answers `off` like the rest.
        assert_eq!(call(Some(&r.sup), "main", cmd, params).unwrap_err(), off, "{cmd:?}");
    }
    assert_eq!(r.spawner.spawn_count(), 1);
}

#[test]
fn the_switch_is_saved_before_the_helper_is_stopped_or_started_and_a_failed_save_changes_nothing() {
    let tmp = tempfile::tempdir().unwrap();
    let r = started_in(tmp.path(), Behaviour::default());
    std::fs::write(tmp.path().join("meetings.sqlite"), b"x").unwrap();
    // A save that fails: the helper runs on and nothing is deleted.
    let err = settings_set(Some(&r.sup), "main", false, |_| Err("the store could not be written".into())).unwrap_err();
    assert_eq!((err.code, err.message.as_str()), (-32603, "internal"));
    assert_eq!((r.sup.state(), r.spawner.spawn_count()), (SupState::Running, 1));
    assert!(tmp.path().join("meetings.sqlite").is_file(), "a failed save deleted the index");
    // Off: saved while the helper still runs, then stopped and deleted.
    let proc = r.spawner.last();
    let mut saved = Vec::new();
    settings_set(Some(&r.sup), "main", false, |on| {
        saved.push((on, proc.exited.load(Ordering::SeqCst)));
        Ok(())
    })
    .unwrap();
    assert_eq!(saved, vec![(false, false)], "the switch must be saved first, while the helper still runs");
    assert!(proc.exited.load(Ordering::SeqCst));
    assert!(!tmp.path().join("meetings.sqlite").exists());
    // On: saved while still off, then started.
    let mut saved = Vec::new();
    let view = settings_set(Some(&r.sup), "main", true, |on| {
        saved.push((on, r.sup.state()));
        Ok(())
    })
    .unwrap();
    assert_eq!(saved, vec![(true, SupState::Off)]);
    eventually("the helper runs again", || r.sup.state() == SupState::Running);
    assert_eq!((view.enabled, r.spawner.spawn_count()), (true, 2));
}

#[test]
fn only_the_main_window_may_read_or_change_the_switch_or_open_the_folder() {
    let tmp = tempfile::tempdir().unwrap();
    let r = started_in(tmp.path(), Behaviour::default());
    let wrong = IndexError { code: -32009, message: "wrong_window".into(), data: None };
    for label in ["panel", "detect", "", "Main"] {
        assert_eq!(settings_get(Some(&r.sup), label).unwrap_err(), wrong, "{label:?}");
        let mut saved = false;
        let refused = settings_set(Some(&r.sup), label, false, |_| {
            saved = true;
            Ok(())
        });
        assert_eq!(refused.unwrap_err(), wrong, "{label:?}");
        assert!(!saved, "a refused window's switch was saved");
        assert_eq!(folder_to_open(Some(&r.sup), label).unwrap_err(), wrong, "{label:?}");
    }
    assert!(r.spawner.last().methods().is_empty(), "a refused window reached the helper");
    assert_eq!(r.sup.state(), SupState::Running);
    assert_eq!(folder_to_open(Some(&r.sup), "main").unwrap(), tmp.path().to_path_buf());
    // Before setup: `restarting`, as every index command, and nothing is saved.
    assert_eq!(settings_get(None, "main").unwrap_err().code, -32006);
    let mut saved = false;
    let early = settings_set(None, "main", false, |_| {
        saved = true;
        Ok(())
    });
    assert_eq!((early.unwrap_err().code, saved), (-32006, false));
}

#[test]
fn the_settings_commands_are_registered_once_each_and_the_launch_reads_the_switch() {
    let lib = include_str!("lib.rs");
    let settings = include_str!("index/settings.rs");
    for name in ["index_settings_get", "index_settings_set", "index_open_folder"] {
        assert_eq!(lib.matches(&format!("            index::{name},\n")).count(), 1, "generate_handler! lists {name} once");
        assert_eq!(settings.matches(&format!("pub async fn {name}(")).count(), 1, "{name} is an async command");
    }
    assert_eq!(settings.matches("#[tauri::command]").count(), 3);
    assert!(settings.contains("tauri::async_runtime::spawn_blocking"), "the wait runs on the blocking pool");
    // The folder opens through the opener's Rust side, so no capability file gains an app-data path.
    assert!(settings.contains("app.opener().open_path("), "Open folder goes through the opener from Rust");
    let start = include_str!("index/mod.rs");
    assert_eq!(
        start.matches("sup.start_with(settings::stored_enabled(app));").count(),
        1,
        "the launch reads the stored switch and starts the helper only when it is on"
    );
    assert!(!start.contains(".start();"), "index::start starts the helper without asking the switch");
}

#[test]
fn while_the_helper_is_down_with_the_switch_on_the_settings_still_show_it_on_with_no_size() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_at(None, tmp.path().join("meetings.sqlite"));
    r.sup.start();
    eventually("the state is unavailable", || r.sup.state() == SupState::Unavailable);
    let view = settings_get(Some(&r.sup), "main").unwrap();
    assert_eq!(view, IndexSettings { enabled: true, folder: folder(tmp.path()), bytes: None, last_read_at: None });
}
