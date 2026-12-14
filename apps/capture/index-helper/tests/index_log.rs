//! The index helper's kept log: one JSON line per event in `<logs>/index_<YYYY-MM>.jsonl` (the UTC month), next to
//! Arvid's own logs, only ever added to. A helper started with `--logs` and `--arvid-version` writes a start line
//! before it answers anything, and a line with the reason whenever it makes its index again; started with only
//! `--events` and `--index` it keeps no log. A log it cannot write never stops it: the line is dropped and one line
//! on stderr says so, with the error kind and no path.

#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/process.rs"]
mod process;

use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use arvid_index::args::{parse, LogTo};
use arvid_index::index_log::{file_name, iso, IndexLog};
use serde_json::{json, Value};

use fixtures::*;
use process::Helper;

const VERSION: &str = "0.0.99";

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as i64
}

/// `<tmp>/Documents/Arvid/logs`: beside `events`, where Arvid keeps its own logs.
fn logs_of(f: &Fixture) -> PathBuf {
    f.events.parent().unwrap().join("logs")
}

/// Every line of every file in `logs`, files in name order; each line must be one JSON object, each file must end
/// with a line break. Empty when `logs` does not exist.
fn lines(logs: &Path) -> Vec<Value> {
    let Ok(read) = fs::read_dir(logs) else { return Vec::new() };
    let mut names: Vec<OsString> = read.map(|e| e.unwrap().file_name()).collect();
    names.sort();
    let mut out = Vec::new();
    for name in names {
        let text = fs::read_to_string(logs.join(&name)).unwrap();
        assert!(text.ends_with('\n'), "{name:?} does not end with a line break: {text:?}");
        for line in text.lines() {
            let v: Value = serde_json::from_str(line).unwrap_or_else(|e| panic!("not one JSON object ({e}): {line}"));
            assert!(v.is_object(), "{line}");
            out.push(v);
        }
    }
    out
}

/// Each line's kind and data, its `version` checked and taken out of the data.
fn kinds(lines: &[Value]) -> Vec<(String, Value)> {
    lines
        .iter()
        .map(|l| {
            let mut data = l["data"].clone();
            assert_eq!(data["version"], VERSION, "{l}");
            data.as_object_mut().unwrap().remove("version");
            (l["type"].as_str().unwrap().to_string(), data)
        })
        .collect()
}

fn line(kind: &str, data: Value) -> (String, Value) {
    (kind.to_string(), data)
}

fn start(f: &Fixture, logs: &Path) -> Helper {
    Helper::start_with(&[
        OsStr::new("--events"),
        f.events.as_os_str(),
        OsStr::new("--index"),
        f.index.as_os_str(),
        OsStr::new("--logs"),
        logs.as_os_str(),
        OsStr::new("--arvid-version"),
        OsStr::new(VERSION),
    ])
}

/// One run without a log that reads the fixture tree, so the next start finds its seven meetings.
fn scanned_once(f: &Fixture) {
    let mut h = Helper::start(&f.events, &f.index);
    h.result(1, "scan", json!({}));
    assert_eq!(h.finish(), Some(0));
}

fn os(items: &[&str]) -> Vec<OsString> {
    items.iter().map(OsString::from).collect()
}

/// An absolute path under `dir`, as text (what counts as absolute differs between systems).
fn abs(dir: &Path, rel: &str) -> String {
    dir.join(rel).to_str().unwrap().to_string()
}

/// The lines on stderr about the log.
fn log_warnings(stderr: &str) -> Vec<String> {
    stderr.lines().filter(|l| l.starts_with("arvid-index: log ")).map(str::to_string).collect()
}

/// Reads lines until the `changed` notice a rebuild ends with: its `started` answer comes before it runs, and a
/// helper stopped earlier would leave a half-made index.
fn until_changed(h: &mut Helper) {
    while h.next_line()["method"] != "changed" {}
}

#[test]
fn the_file_is_named_by_the_utc_month_and_each_time_is_utc_to_the_millisecond() {
    for (ms, name) in [
        (0, "index_1970-01.jsonl"),
        (951_782_400_000, "index_2000-02.jsonl"),
        (1_769_903_999_999, "index_2026-01.jsonl"),
        (1_769_904_000_000, "index_2026-02.jsonl"),
        (1_798_761_599_999, "index_2026-12.jsonl"),
        (1_798_761_600_000, "index_2027-01.jsonl"),
    ] {
        assert_eq!(file_name(ms), name, "{ms}");
    }
    for (ms, t) in [
        (0, "1970-01-01T00:00:00.000Z"),
        (951_782_400_000, "2000-02-29T00:00:00.000Z"),
        (1_769_903_999_999, "2026-01-31T23:59:59.999Z"),
        (1_796_475_845_006, "2026-12-05T13:04:05.006Z"),
        (1_835_440_496_789, "2028-02-29T12:34:56.789Z"),
    ] {
        assert_eq!(iso(ms), t, "{ms}");
    }
}

#[test]
fn a_line_is_one_json_object_with_its_time_kind_and_data_and_the_arvid_version() {
    let dir = tempfile::tempdir().unwrap();
    let logs = dir.path().join("logs");
    let log = IndexLog::with_clock(logs.clone(), VERSION.to_string(), Box::new(|| 1_796_475_845_006));
    assert!(log.write("index_start", json!({"meetings": 7, "unreadable_meetings": 1})));
    let names: Vec<OsString> = fs::read_dir(&logs).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(names, [OsString::from("index_2026-12.jsonl")]);
    let text = fs::read_to_string(logs.join("index_2026-12.jsonl")).unwrap();
    assert_eq!(text.matches('\n').count(), 1, "{text:?}");
    assert_eq!(
        lines(&logs),
        [json!({"t": "2026-12-05T13:04:05.006Z", "type": "index_start", "data": {"meetings": 7, "unreadable_meetings": 1, "version": VERSION}})]
    );
}

#[test]
fn lines_are_added_after_what_the_file_holds_and_a_new_month_starts_a_new_file() {
    let dir = tempfile::tempdir().unwrap();
    let logs = dir.path().join("logs");
    fs::create_dir(&logs).unwrap();
    fs::write(logs.join("index_2026-12.jsonl"), "{\"t\":\"earlier\"}\n").unwrap();
    let clock = Arc::new(AtomicI64::new(1_798_761_599_998));
    let c = clock.clone();
    let log = IndexLog::with_clock(logs.clone(), VERSION.to_string(), Box::new(move || c.load(Ordering::SeqCst)));
    assert!(log.write("a", json!({"n": 1})));
    clock.store(1_798_761_599_999, Ordering::SeqCst);
    assert!(log.write("b", json!({"n": 2})));
    clock.store(1_798_761_600_000, Ordering::SeqCst);
    assert!(log.write("c", json!({"n": 3})));
    let seen: Vec<(String, String)> = lines(&logs)
        .iter()
        .map(|l| (l["t"].as_str().unwrap().to_string(), l["type"].as_str().unwrap_or("").to_string()))
        .collect();
    let want: Vec<(String, String)> = [
        ("earlier", ""),
        ("2026-12-31T23:59:59.998Z", "a"),
        ("2026-12-31T23:59:59.999Z", "b"),
        ("2027-01-01T00:00:00.000Z", "c"),
    ]
    .iter()
    .map(|(t, k)| (t.to_string(), k.to_string()))
    .collect();
    assert_eq!(seen, want, "the line already there is kept, and January is a file of its own");
    assert_eq!(fs::read_to_string(logs.join("index_2027-01.jsonl")).unwrap().lines().count(), 1);
}

#[test]
fn the_logs_folder_is_made_only_inside_a_folder_that_exists_and_a_failed_line_is_dropped() {
    let dir = tempfile::tempdir().unwrap();
    let arvid = dir.path().join("Arvid");
    fs::create_dir(&arvid).unwrap();
    let log = IndexLog::new(arvid.join("logs"), VERSION.to_string());
    assert!(log.write("index_start", json!({"meetings": 0, "unreadable_meetings": 0})));
    assert_eq!(lines(&arvid.join("logs")).len(), 1);

    let log = IndexLog::new(dir.path().join("Gone").join("logs"), VERSION.to_string());
    assert!(!log.write("index_start", json!({"meetings": 0, "unreadable_meetings": 0})));
    assert!(!dir.path().join("Gone").exists(), "a missing parent is never made");

    let blocked = dir.path().join("Blocked");
    fs::create_dir(&blocked).unwrap();
    fs::write(blocked.join("logs"), "a file where the folder should be").unwrap();
    let log = IndexLog::new(blocked.join("logs"), VERSION.to_string());
    assert!(!log.write("a", json!({})));
    assert!(!log.write("b", json!({})));
    fs::remove_file(blocked.join("logs")).unwrap();
    assert!(log.write("c", json!({})), "each write tries again on its own");
    let got: Vec<String> = lines(&blocked.join("logs")).iter().map(|l| l["type"].as_str().unwrap().to_string()).collect();
    assert_eq!(got, ["c"], "the lines that failed are dropped, never kept for later");
}

#[test]
fn the_log_arguments_come_as_a_pair_with_the_others_in_any_order() {
    let d = tempfile::tempdir().unwrap();
    let (events, index, logs) = (abs(d.path(), "Arvid/events"), abs(d.path(), "index/meetings.sqlite"), abs(d.path(), "Arvid/logs"));
    let a = parse(os(&["--events", &events, "--index", &index, "--logs", &logs, "--arvid-version", VERSION])).unwrap();
    assert_eq!((a.events, a.index), (PathBuf::from(&events), PathBuf::from(&index)));
    assert_eq!(a.log, Some(LogTo { folder: PathBuf::from(&logs), version: VERSION.to_string() }));
    let mixed = parse(os(&["--arvid-version", "1.2.3-beta+7", "--index", &index, "--logs", &logs, "--events", &events])).unwrap();
    assert_eq!(mixed.log, Some(LogTo { folder: PathBuf::from(&logs), version: "1.2.3-beta+7".to_string() }));
    assert_eq!(parse(os(&["--index", &index, "--events", &events])).unwrap().log, None, "the old start still runs, without a log");
}

#[test]
fn log_arguments_alone_repeated_relative_inside_events_or_with_an_odd_version_are_refused() {
    let d = tempfile::tempdir().unwrap();
    let (events, index, logs) = (abs(d.path(), "Arvid/events"), abs(d.path(), "index/meetings.sqlite"), abs(d.path(), "Arvid/logs"));
    let inside = abs(d.path(), "Arvid/events/logs");
    let (longest, too_long) = ("9".repeat(32), "9".repeat(33));
    let with = |more: &[&str]| {
        let mut items = vec!["--events", events.as_str(), "--index", index.as_str()];
        items.extend_from_slice(more);
        parse(os(&items))
    };
    assert!(with(&["--logs", &logs, "--arvid-version", &longest]).is_some());
    assert!(with(&["--logs", &abs(d.path(), "Arvid/events-logs"), "--arvid-version", VERSION]).is_some(), "a name that only begins like events");
    let refused: [&[&str]; 14] = [
        &["--logs", &logs],
        &["--arvid-version", VERSION],
        &["--logs", &logs, "--arvid-version"],
        &["--logs", &logs, "--logs", &logs],
        &["--logs", &logs, "--arvid-version", VERSION, "--arvid-version", VERSION],
        &["--logs", "Arvid/logs", "--arvid-version", VERSION],
        &["--logs", &events, "--arvid-version", VERSION],
        &["--logs", &inside, "--arvid-version", VERSION],
        &["--logs", &logs, "--arvid-version", ""],
        &["--logs", &logs, "--arvid-version", "0.0.99 beta"],
        &["--logs", &logs, "--arvid-version", "0.0.99\n"],
        &["--logs", &logs, "--arvid-version", "v/1"],
        &["--logs", &logs, "--arvid-version", &too_long],
        &["--logs", &logs, "--version", VERSION],
    ];
    for more in refused {
        assert_eq!(with(more), None, "{more:?}");
    }
}

#[test]
fn a_start_with_a_log_writes_its_start_line_before_it_answers_and_nothing_when_it_stops() {
    let f = tree();
    scanned_once(&f);
    let logs = logs_of(&f);
    assert!(!logs.exists());
    let before = now_ms();
    let mut h = start(&f, &logs);
    assert_eq!(h.result(1, "status", json!({}))["meetings"], 7);
    let after = now_ms();
    let got = lines(&logs);
    assert_eq!(kinds(&got), [line("index_start", json!({"meetings": 7, "unreadable_meetings": 0}))]);
    let t = got[0]["t"].as_str().unwrap().to_string();
    assert!((iso(before)..=iso(after)).contains(&t), "{t} is not between {before} and {after}");
    let name = fs::read_dir(&logs).unwrap().next().unwrap().unwrap().file_name();
    assert!([file_name(before), file_name(after)].iter().any(|n| OsStr::new(n) == name), "{name:?}");
    assert_eq!(h.finish(), Some(0));
    assert_eq!(lines(&logs).len(), 1, "stopping writes no line");
    assert_eq!(log_warnings(&h.stderr()), Vec::<String>::new());
}

#[test]
fn an_index_made_again_says_why_at_start_and_when_a_rebuild_is_asked() {
    let f = tree();
    scanned_once(&f);
    let c = rusqlite::Connection::open(&f.index).unwrap();
    c.execute_batch("PRAGMA user_version = 2").unwrap();
    drop(c);
    let logs = logs_of(&f);
    let mut h = start(&f, &logs);
    h.result(1, "status", json!({}));
    let at_start = [line("index_start", json!({"meetings": 0, "unreadable_meetings": 0})), line("index_remade", json!({"reason": "wrong_version"}))];
    assert_eq!(kinds(&lines(&logs)), at_start, "an index of the version before is made again at start");
    assert_eq!(h.result(2, "rebuild", json!({})), json!({"started": true}));
    let now = kinds(&lines(&logs));
    assert_eq!(now.get(2), Some(&line("index_remade", json!({"reason": "asked"}))), "written before the answer: {now:?}");
    assert_eq!(&now[..2], &at_start);
    until_changed(&mut h);
    assert_eq!(h.finish(), Some(0));

    let g = empty();
    fs::create_dir_all(g.index.parent().unwrap()).unwrap();
    fs::write(&g.index, "hello, this is text").unwrap();
    let logs = logs_of(&g);
    let mut h = start(&g, &logs);
    h.result(1, "status", json!({}));
    assert_eq!(
        kinds(&lines(&logs)),
        [line("index_start", json!({"meetings": 0, "unreadable_meetings": 0})), line("index_remade", json!({"reason": "not_a_database"}))]
    );
    assert_eq!(h.finish(), Some(0));
}

#[test]
fn without_the_log_arguments_nothing_is_written_and_an_unwritable_log_is_one_stderr_line_without_a_path() {
    let f = tree();
    let logs = logs_of(&f);
    let mut h = Helper::start(&f.events, &f.index);
    h.result(1, "scan", json!({}));
    assert_eq!(h.result(2, "rebuild", json!({})), json!({"started": true}));
    until_changed(&mut h);
    assert_eq!(h.finish(), Some(0));
    let arvid: Vec<OsString> = fs::read_dir(f.events.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(arvid, [OsString::from("events")], "the old start keeps no log");

    fs::write(&logs, "a file where the folder should be").unwrap();
    let mut h = start(&f, &logs);
    assert_eq!(h.result(1, "status", json!({}))["meetings"], 7);
    assert_eq!(h.result(2, "rebuild", json!({})), json!({"started": true}), "the start line and this one both failed");
    until_changed(&mut h);
    assert_eq!(h.finish(), Some(0));
    let stderr = h.stderr();
    let warned = log_warnings(&stderr);
    assert_eq!(warned.len(), 1, "one line however many writes failed: {stderr}");
    let kind = warned[0].strip_prefix("arvid-index: log unwritable kind=").unwrap_or_else(|| panic!("{stderr}"));
    assert!(!kind.is_empty() && kind.chars().all(|c| c.is_ascii_alphabetic()), "{kind:?}");
    assert!(!stderr.contains("logs") && !stderr.contains("Documents"), "stderr names a path: {stderr}");
    assert_eq!(fs::read_to_string(&logs).unwrap(), "a file where the folder should be");
}

#[cfg(unix)]
#[test]
fn a_logs_folder_the_user_may_not_write_to_is_one_stderr_line_and_the_helper_goes_on() {
    use std::os::unix::fs::PermissionsExt;
    let f = tree();
    let logs = logs_of(&f);
    fs::create_dir(&logs).unwrap();
    fs::set_permissions(&logs, fs::Permissions::from_mode(0o555)).unwrap();
    let probe = logs.join("probe");
    let blocked = fs::File::create(&probe).is_err();
    let mut h = start(&f, &logs);
    let scanned = h.result(1, "scan", json!({}));
    let code = h.finish();
    fs::set_permissions(&logs, fs::Permissions::from_mode(0o755)).unwrap();
    if !blocked {
        eprintln!("this runner writes into a 555 folder (root): the denied case is not observable here");
        return;
    }
    assert_eq!((scanned["added"].clone(), code), (json!(7), Some(0)));
    assert_eq!(log_warnings(&h.stderr()), ["arvid-index: log unwritable kind=PermissionDenied"]);
    assert_eq!(fs::read_dir(&logs).unwrap().count(), 0);
}
