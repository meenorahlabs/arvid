//! The door's start record: a door started by a plugin (no `--index`) in an Arvid whose `PLUGIN_UPDATE_NOTICE` is on
//! writes `plugin-start.json` in the folder above its index's folder, holding exactly `{"old": true}` or
//! `{"old": false}`, once a run, at the first `initialize`, `server/discover` or tool call. Arvid's Settings reads it.
//! It is the door's one write besides a note: never with `--index`, never with the line off, never a folder, never
//! through a link or into a pipe, and a failed write reaches the log as one code only. The record is written on a Mac
//! only (the plugin is a Mac plugin), so the process tests run on a Mac, in both editions' runs
//! (`ARVID_EDITION=staging`: the line on; unset: off).
#![cfg_attr(not(target_os = "macos"), allow(unused_imports, dead_code))]

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/door.rs"]
mod door;

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use arvid_index::mcp::{default_index, APP_ID};
use arvid_index::plugin_seen::{record_path, record_text, RECORD_FILE};
use door::{build, every_tool, modern, plugin_notice_on, sha256, tree_hash, Door, LEGACY};
use fixtures::{tree, DUAL};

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

/// The names in `dir`, sorted.
fn names(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    v.sort();
    v
}

#[test]
fn the_record_sits_in_the_folder_above_the_index_s_folder_and_holds_one_of_two_texts() {
    assert_eq!(RECORD_FILE, "plugin-start.json");
    let index = Path::new("/Users/kari/Library/Application Support/com.meenorah.arvid.staging/index/meetings.sqlite");
    assert_eq!(
        record_path(index),
        Some(PathBuf::from("/Users/kari/Library/Application Support/com.meenorah.arvid.staging/plugin-start.json")),
        "beside the index folder, never inside it"
    );
    assert_eq!(record_path(Path::new("meetings.sqlite")), None, "no folder above the index's folder: no record");
    assert_eq!(record_text(true), br#"{"old": true}"#);
    assert_eq!(record_text(false), br#"{"old": false}"#);
}

#[test]
fn the_start_record_is_the_door_s_one_other_write_alone_in_plugin_seen_rs() {
    let src = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let seen = fs::read_to_string(format!("{src}/plugin_seen.rs")).unwrap();
    assert!(seen.contains("pub const RECORD_FILE: &str = \"plugin-start.json\";"), "the name Arvid reads");
    assert_eq!(seen.matches("OpenOptions::new(").count(), 1, "one open");
    assert_eq!(seen.matches(".write(true)").count(), 1, "the one open asks to write");
    assert_eq!(
        seen.matches(".write(").count() - seen.matches(".write(true)").count(),
        1,
        "one write call: the record is written whole"
    );
    for word in [
        "create_dir", "rename(", "remove_file", "remove_dir", "File::create", "fs::write", "write_all", "BufWriter", "set_permissions",
        "tempfile", ".tmp", "canonicalize", "read_link", "eprintln!", "println!",
    ] {
        assert!(!seen.contains(word), "plugin_seen.rs holds {word:?}");
    }
    for word in ["std::os::windows", "windows_sys", "FILE_FLAG_OPEN_REPARSE_POINT"] {
        assert!(!seen.contains(word), "the record is written on a Mac only, so plugin_seen.rs has no Windows arm: {word:?}");
    }
    assert_eq!(seen.matches("#[cfg(target_os = \"macos\")]\npub fn write(").count(), 1, "the write exists on a Mac only");
    let mut callers = Vec::new();
    for e in fs::read_dir(src).unwrap() {
        let p = e.unwrap().path();
        let name = p.file_name().unwrap().to_string_lossy().into_owned();
        if name.ends_with(".rs") && name != "plugin_seen.rs" && fs::read_to_string(&p).unwrap().contains("plugin_seen::") {
            callers.push(name);
        }
    }
    assert_eq!(callers, ["mcp.rs"], "only the door's start writes the record");
    let mcp = fs::read_to_string(format!("{src}/mcp.rs")).unwrap();
    assert_eq!(mcp.matches("plugin_seen::write(").count(), 1, "written in one place");
    assert_eq!(mcp.matches("\"plugin_start=not_written\"").count(), 1, "a failed write is logged as one fixed code");
}

#[cfg(target_os = "macos")]
#[test]
fn a_plugin_start_writes_its_record_once_at_its_first_initialize_discover_or_tool_call() {
    for first in ["initialize", "server/discover", "tools/call"] {
        let (home, _f, index) = home_with_index();
        let at = record_path(&index).unwrap();
        let mut d = plugin_door(home.path(), None);
        d.result(1, "ping", json!({}));
        d.result(2, "tools/list", json!({}));
        assert!(!at.exists(), "{first}: a ping and the list write nothing");
        match first {
            "initialize" => drop(d.result(3, "initialize", init())),
            "server/discover" => drop(d.result(3, "server/discover", modern(json!({})))),
            _ => drop(d.tool(3, "read_meeting", json!({"meeting_id": DUAL, "file": "transcript.txt"}))),
        }
        if !plugin_notice_on() {
            assert!(!at.exists(), "{first}: with the line off there is no record");
            assert_eq!(d.finish(), Some(0));
            continue;
        }
        assert_eq!(fs::read(&at).unwrap(), record_text(true), "{first}: no value is old, and the record is exactly that text");
        fs::write(&at, "kept").unwrap();
        assert!(!d.tool(4, "list_meetings", json!({})).is_error);
        d.result(5, "initialize", init());
        assert_eq!(fs::read_to_string(&at).unwrap(), "kept", "{first}: written once a run, never again");
        assert_eq!(d.finish(), Some(0));
    }
}

#[cfg(target_os = "macos")]
#[test]
fn the_record_says_old_only_for_a_version_below_the_wanted_one() {
    for (value, old) in [(Some("1.4.1"), true), (Some("kvasir"), true), (Some("1.5.0"), false), (Some("1.10.0"), false)] {
        let (home, _f, index) = home_with_index();
        let mut d = plugin_door(home.path(), value);
        assert!(!d.tool(1, "list_meetings", json!({})).is_error);
        assert_eq!(d.finish(), Some(0));
        let at = record_path(&index).unwrap();
        if plugin_notice_on() {
            assert_eq!(fs::read(&at).unwrap(), record_text(old), "{value:?}");
        } else {
            assert!(!at.exists(), "{value:?}: with the line off there is no record");
        }
    }
}

#[cfg(target_os = "macos")]
#[test]
fn with_index_or_the_line_off_no_record_is_written_and_an_older_one_stays() {
    let (home, _f, index) = home_with_index();
    let at = record_path(&index).unwrap();
    let mut d = plugin_door(home.path(), Some("1.4.1"));
    assert!(!d.tool(1, "list_meetings", json!({})).is_error);
    assert_eq!(d.finish(), Some(0));
    assert_eq!(at.exists(), plugin_notice_on(), "a plugin's start writes the record exactly when the line is on");
    fs::write(&at, "from an earlier start").unwrap();
    for value in [None, Some("1.4.1"), Some("1.5.0")] {
        let h = Some(home.path().as_os_str());
        let mut d = Door::spawn(
            &[OsStr::new("mcp"), OsStr::new("--index"), index.as_os_str()],
            &[("HOME", h), ("LOCALAPPDATA", h), ("ARVID_PLUGIN_VERSION", value.map(OsStr::new))],
        );
        d.result(1, "initialize", init());
        assert!(!d.tool(2, "list_meetings", json!({})).is_error);
        assert_eq!(d.finish(), Some(0));
        assert_eq!(fs::read_to_string(&at).unwrap(), "from an earlier start", "--index {value:?}: the record is left alone");
    }
    if !plugin_notice_on() {
        let mut d = plugin_door(home.path(), Some("1.4.1"));
        assert!(!d.tool(1, "list_meetings", json!({})).is_error);
        assert_eq!(d.finish(), Some(0));
        assert_eq!(fs::read_to_string(&at).unwrap(), "from an earlier start", "with the line off an older record stays as it is");
    }
}

#[cfg(target_os = "macos")]
#[test]
fn a_plugin_s_door_changes_nothing_in_the_index_folder_and_adds_only_its_record_beside_it() {
    let (home, f, index) = home_with_index();
    let folder = index.parent().unwrap().to_path_buf();
    let app = folder.parent().unwrap().to_path_buf();
    let (index_before, events_before, app_before) = (sha256(&index), tree_hash(&f.events), names(&app));
    let mut d = plugin_door(home.path(), Some("1.4.1"));
    for (i, (tool, args)) in every_tool().into_iter().enumerate() {
        let _ = d.tool(i as i64 + 1, tool, args);
    }
    assert_eq!(d.finish(), Some(0));
    assert_eq!(sha256(&index), index_before, "the index changed");
    assert_eq!(tree_hash(&f.events), events_before, "the meeting folders changed");
    let allowed = ["meetings.sqlite", "meetings.sqlite-shm", "meetings.sqlite-wal", "vectors.sqlite"];
    for n in names(&folder) {
        assert!(allowed.contains(&n.as_str()), "the door left {n} in the index folder");
    }
    let mut want = app_before;
    if plugin_notice_on() {
        want.push(RECORD_FILE.to_string());
        want.sort();
    }
    assert_eq!(names(&app), want, "the app data folder gains the record and nothing else");
}

#[cfg(target_os = "macos")]
#[test]
fn a_link_or_a_folder_at_the_record_s_place_is_never_followed_or_replaced_and_the_client_hears_nothing() {
    use std::os::unix::fs::{symlink, FileTypeExt};
    let (home, f, index) = home_with_index();
    let home_text = home.path().to_string_lossy().into_owned();
    let at = record_path(&index).unwrap();
    let outside = f.dir.path().join("elsewhere.json");
    fs::write(&outside, "kvasir").unwrap();
    symlink(&outside, &at).unwrap();
    let mut d = plugin_door(home.path(), None);
    let a = d.tool(1, "list_meetings", json!({}));
    assert!(!a.is_error, "a failed write reaches the client as nothing: {}", a.body);
    assert_eq!(d.finish(), Some(0));
    assert!(fs::symlink_metadata(&at).unwrap().file_type().is_symlink(), "the link is still a link");
    assert_eq!(fs::read_to_string(&outside).unwrap(), "kvasir", "the link was not followed");
    let log = d.stderr();
    if plugin_notice_on() {
        assert!(log.lines().any(|l| l == "arvid-index: mcp plugin_start=not_written"), "the one code: {log}");
    }
    for word in [home_text.as_str(), "plugin-start", "elsewhere", "kvasir", "\"old\"", "true"] {
        assert!(!log.contains(word), "the log holds {word:?}: {log}");
    }
    fs::remove_file(&at).unwrap();
    let gone = f.dir.path().join("not-there.json");
    symlink(&gone, &at).unwrap();
    let mut d = plugin_door(home.path(), None);
    assert!(!d.tool(1, "list_meetings", json!({})).is_error);
    assert_eq!(d.finish(), Some(0));
    assert!(!gone.exists(), "a link to nothing is not followed to make a file");
    assert!(fs::symlink_metadata(&at).unwrap().file_type().is_symlink());
    fs::remove_file(&at).unwrap();
    fs::create_dir(&at).unwrap();
    let mut d = plugin_door(home.path(), None);
    assert!(!d.tool(1, "list_meetings", json!({})).is_error);
    assert_eq!(d.finish(), Some(0));
    assert!(at.is_dir() && names(&at).is_empty(), "a folder at the record's place stays an empty folder");
    fs::remove_dir(&at).unwrap();
    let not_written = |log: &str| log.lines().any(|l| l == "arvid-index: mcp plugin_start=not_written");
    // A named pipe nobody reads: an open that waited for a reader would hold the door's answer past the bound.
    assert!(std::process::Command::new("mkfifo").arg(&at).status().unwrap().success());
    let mut d = plugin_door(home.path(), None);
    assert!(!d.tool(1, "list_meetings", json!({})).is_error, "a pipe nobody reads never holds the door");
    assert_eq!(d.finish(), Some(0));
    if plugin_notice_on() {
        assert!(not_written(&d.stderr()), "a pipe nobody reads: {}", d.stderr());
    }
    // The same pipe, held open here for reading and writing: the open succeeds, and only the plain-file check keeps
    // the record out of it.
    let held = fs::OpenOptions::new().read(true).write(true).open(&at).unwrap();
    let mut d = plugin_door(home.path(), None);
    assert!(!d.tool(1, "list_meetings", json!({})).is_error, "a pipe someone reads");
    assert_eq!(d.finish(), Some(0));
    if plugin_notice_on() {
        assert!(not_written(&d.stderr()), "a pipe is not a plain file: {}", d.stderr());
    }
    drop(held);
    assert!(fs::symlink_metadata(&at).unwrap().file_type().is_fifo(), "the pipe is still a pipe");
}
