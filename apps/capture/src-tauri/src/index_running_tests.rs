//! The running meeting's file, `running-meeting.json`, beside the index file, which the plugin's door reads to know
//! which meeting runs. Arvid writes it only when the main window's watcher calls `running_meeting_set` (at each change
//! of the meeting bus's meeting, once when the watcher starts and every 60 s while a meeting is set), never on a timer
//! or a thread of its own, so a dead, hung or reloaded window ends as "not running" once the file is three minutes
//! old. Each call writes the whole file anew with the alive time it is given (a temporary file in the same folder,
//! renamed over it; 0600 on Unix; a failed rename tried five times 100 ms apart), or removes it for "none". The meeting
//! id must be a plain folder name and the start a time in the form the door reads. With `ASSISTANT_NOTES` off nothing
//! is written and a left file goes. The launch removes a left file before the helper starts, and the exit removes it
//! too; after the exit a late call with a meeting writes nothing. Log lines say what happened, never the meeting, its
//! time or a path. The helper is a fake and the clock a fake
//! one (`index_fake.rs`). Wired from `lib.rs` as `#[cfg(test)] mod index_running_tests;`.

use std::cell::{Cell, RefCell};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};

use crate::index::{
    running_set_call, write_whole, Clock, Running, RunningMeeting, BAD_MEETING, INTERNAL, POLL, RENAME_TRIES, RENAME_WAIT,
    RESTARTING, RUNNING_FILE, UNAVAILABLE, WRONG_WINDOW,
};
use crate::index_fake::{rig_at, Behaviour, Rig};

#[test]
fn two_calls_at_once_both_write_the_whole_file() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path());
    let mut failed = 0;
    for i in 0..300u64 {
        let gate = std::sync::Arc::new(std::sync::Barrier::new(2));
        let (s1, s2, g1, g2) = (r.sup.clone(), r.sup.clone(), gate.clone(), gate.clone());
        let a = std::thread::spawn(move || { g1.wait(); s1.running_set(true, Some(&meeting(KUNDE)), NOW + i) });
        let b = std::thread::spawn(move || { g2.wait(); s2.running_set(true, Some(&meeting(KUNDE)), NOW + i) });
        for res in [a.join().unwrap(), b.join().unwrap()] {
            if res.is_err() { failed += 1; }
        }
    }
    assert_eq!(failed, 0, "calls at once failed {failed} times: {:?}", running_lines(&r).iter().filter(|l| l.contains("failed")).take(3).collect::<Vec<_>>());
}

#[test]
fn a_start_that_is_not_a_real_time_or_has_a_malformed_offset_is_refused_and_an_offset_start_is_written() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path());
    for started in ["2026-02-30T09:05:00.000Z", "2026-12-17T24:05:00.000Z", "2026-12-17T09:60:00.000Z", "2026-12-17T09:05:00.000+0100", "2026-12-17T09:05:00.000+01", "2026-12-17T09:05:00.000+01:00x"] {
        let m = RunningMeeting { meeting_id: KUNDE.to_string(), started_at: started.to_string() };
        let err = r.sup.running_set(true, Some(&m), NOW).expect_err(&format!("{started:?} must be refused"));
        assert_eq!((err.code, err.message.as_str()), (BAD_MEETING, "bad_meeting"), "{started:?}");
    }
    assert!(names_of(&tmp.path().join("index")).is_empty());
    let m = RunningMeeting { meeting_id: KUNDE.to_string(), started_at: "2026-12-17T10:05:00+01:00".to_string() };
    assert_eq!(r.sup.running_set(true, Some(&m), NOW), Ok(Running::Set));
}

#[test]
fn the_temporary_file_is_synced_before_the_rename() {
    let src = include_str!("index/running.rs");
    let synced = src.find("file.sync_all()?;").expect("the temporary file is synced");
    let renamed = src.find("rename(&temp, &target)").expect("the rename");
    assert!(synced < renamed);
}

/// 2026-12-17 09:06:00 UTC in ms since 1970: the alive time a call is given.
const NOW: u64 = 1_797_498_360_000;
const KUNDE: &str = "kundemote-fjordlys_2026-12-17_100500";
const STARTED: &str = "2026-12-17T09:05:00.000Z";

fn meeting(id: &str) -> RunningMeeting {
    RunningMeeting { meeting_id: id.to_string(), started_at: STARTED.to_string() }
}

/// A supervisor over fakes whose index file is in `dir/index`, made here; the helper is never started.
fn rig_in(dir: &Path) -> Rig {
    fs::create_dir_all(dir.join("index")).unwrap();
    rig_at(Some(Behaviour::default()), dir.join("index").join("meetings.sqlite"))
}

fn file(dir: &Path) -> PathBuf {
    dir.join("index").join(RUNNING_FILE)
}

fn names_of(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    v.sort();
    v
}

fn read(dir: &Path) -> Value {
    serde_json::from_slice(&fs::read(file(dir)).unwrap()).unwrap()
}

fn running_lines(r: &Rig) -> Vec<String> {
    r.logs().into_iter().filter(|l| l.starts_with("index: running_meeting")).collect()
}

#[test]
fn a_call_writes_the_whole_file_beside_the_index_with_its_four_fields_and_the_alive_time_it_was_given() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path());
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW), Ok(Running::Set));
    let v = read(tmp.path());
    assert_eq!(v, json!({"version": 1, "meeting_id": KUNDE, "started_at": STARTED, "alive_at": NOW}));
    assert!(v["alive_at"].is_u64(), "alive_at is a whole number of milliseconds");
    assert_eq!(names_of(&tmp.path().join("index")), vec![RUNNING_FILE.to_string()], "no temporary file is left beside it");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(file(tmp.path())).unwrap().permissions().mode() & 0o777, 0o600, "the file is the person's own");
    }
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW + 60_000), Ok(Running::Set));
    assert_eq!(read(tmp.path())["alive_at"], NOW + 60_000, "each renewal stamps the time it is given");
    assert_eq!(names_of(&tmp.path().join("index")), vec![RUNNING_FILE.to_string()]);
}

#[test]
fn a_new_meeting_replaces_a_file_left_by_a_crash_and_none_removes_it() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path());
    fs::write(file(tmp.path()), b"{\"version\": 1, \"meeting_id\": \"old\", \"started_at\": \"x\", \"alive_at\": 1}").unwrap();
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW), Ok(Running::Set));
    assert_eq!(read(tmp.path())["meeting_id"], KUNDE);
    assert_eq!(r.sup.running_set(true, None, NOW + 1_000), Ok(Running::Cleared));
    assert!(!file(tmp.path()).exists(), "none removes the file");
    assert_eq!(r.sup.running_set(true, None, NOW + 2_000), Ok(Running::Cleared), "none with no file is fine");
    assert!(names_of(&tmp.path().join("index")).is_empty(), "{:?}", names_of(&tmp.path().join("index")));
}

#[test]
fn a_file_another_start_of_arvid_removed_is_back_whole_at_the_next_renewal() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path());
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW), Ok(Running::Set));
    fs::remove_file(file(tmp.path())).unwrap();
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW + 60_000), Ok(Running::Set));
    assert_eq!(read(tmp.path()), json!({"version": 1, "meeting_id": KUNDE, "started_at": STARTED, "alive_at": NOW + 60_000}));
}

#[test]
fn with_assistant_notes_off_nothing_is_written_and_a_left_file_goes() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path());
    assert_eq!(r.sup.running_set(false, Some(&meeting(KUNDE)), NOW), Ok(Running::Off));
    assert!(names_of(&tmp.path().join("index")).is_empty(), "the switch is off: nothing is written");
    fs::write(file(tmp.path()), b"{}").unwrap();
    assert_eq!(r.sup.running_set(false, Some(&meeting(KUNDE)), NOW + 60_000), Ok(Running::Off));
    assert!(!file(tmp.path()).exists(), "a file an earlier build left goes");
    assert_eq!(r.sup.running_set(false, None, NOW + 120_000), Ok(Running::Off));
    assert!(names_of(&tmp.path().join("index")).is_empty());
    assert!(!running_lines(&r).contains(&"index: running_meeting set".to_string()), "{:?}", running_lines(&r));
}

#[test]
fn a_meeting_id_that_is_not_a_plain_folder_name_or_a_start_that_is_not_a_time_is_refused_and_nothing_is_written() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path());
    for id in ["", "../x", "/abs", "a\\b", "a/b", ".thumbnails", "..", "a..b", "x:y", "C:x", "nul\0x"] {
        let err = r.sup.running_set(true, Some(&meeting(id)), NOW).unwrap_err();
        assert_eq!((err.code, err.message.as_str()), (BAD_MEETING, "bad_meeting"), "{id:?}");
    }
    // The start must be in the one form the door reads back: a lower-case `t` or `z`, or a space for the `T`, would be
    // written and then read by the door as "not running".
    for started in ["", "yesterday", "2026-12-17 09:05", "2026-12-17T09:05:00", "17.12.2026 10:05", "2026-12-17t09:05:00z", "2026-12-17 09:05:00Z"] {
        let m = RunningMeeting { meeting_id: KUNDE.to_string(), started_at: started.to_string() };
        let err = r.sup.running_set(true, Some(&m), NOW).expect_err(&format!("{started:?} must be refused"));
        assert_eq!((err.code, err.message.as_str()), (BAD_MEETING, "bad_meeting"), "{started:?}");
    }
    assert!(names_of(&tmp.path().join("index")).is_empty(), "{:?}", names_of(&tmp.path().join("index")));
    assert_eq!(names_of(tmp.path()), vec!["index".to_string()], "nothing was made beside the index folder");
}

#[test]
fn only_the_main_window_may_set_it_and_before_setup_the_call_answers_restarting() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path());
    for label in ["panel", "detect", "Main", ""] {
        let err = running_set_call(Some(&r.sup), label, true, Some(meeting(KUNDE)), NOW).unwrap_err();
        assert_eq!((err.code, err.message.as_str()), (WRONG_WINDOW, "wrong_window"), "{label:?}");
    }
    assert!(names_of(&tmp.path().join("index")).is_empty(), "another window's call wrote a file");
    let early = running_set_call(None, "main", true, Some(meeting(KUNDE)), NOW).unwrap_err();
    assert_eq!((early.code, early.message.as_str()), (RESTARTING, "restarting"));
    assert_eq!(running_set_call(Some(&r.sup), "main", true, Some(meeting(KUNDE)), NOW), Ok(Running::Set));
    assert_eq!(read(tmp.path())["meeting_id"], KUNDE);
}

#[test]
fn without_an_index_folder_nothing_is_written_anywhere() {
    let r = rig_at(Some(Behaviour::default()), PathBuf::new());
    let err = r.sup.running_set(true, Some(&meeting(KUNDE)), NOW).unwrap_err();
    assert_eq!((err.code, err.message.as_str()), (UNAVAILABLE, "unavailable"));
    r.sup.running_clear_left();
    r.sup.running_clear_at_exit();
    assert!(!Path::new(RUNNING_FILE).exists(), "a file was written in the working folder");
    assert!(running_lines(&r).is_empty(), "{:?}", running_lines(&r));
}

#[test]
fn a_write_that_fails_answers_failed_with_one_line_naming_only_the_kind() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_at(Some(Behaviour::default()), tmp.path().join("gone").join("meetings.sqlite"));
    let err = r.sup.running_set(true, Some(&meeting(KUNDE)), NOW).unwrap_err();
    assert_eq!((err.code, err.message.as_str()), (INTERNAL, "failed"));
    assert_eq!(running_lines(&r), vec!["index: running_meeting failed kind=NotFound".to_string()]);
    assert!(!tmp.path().join("gone").exists(), "the index folder was made: only the launch makes it");
}

#[test]
fn the_launch_removes_a_left_file_before_the_helper_starts_and_the_exit_removes_it_too() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path());
    r.sup.running_clear_left();
    assert!(running_lines(&r).is_empty(), "no file, no line: {:?}", running_lines(&r));
    fs::write(file(tmp.path()), b"{\"version\": 1}").unwrap();
    r.sup.running_clear_left();
    assert!(!file(tmp.path()).exists(), "the launch removes a file a crash left");
    assert_eq!(running_lines(&r), vec!["index: running_meeting left_removed".to_string()]);
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW), Ok(Running::Set));
    r.sup.running_clear_at_exit();
    assert!(!file(tmp.path()).exists(), "the exit removes it");
    assert_eq!(running_lines(&r).last().map(String::as_str), Some("index: running_meeting cleared"));
    let module = include_str!("index/mod.rs");
    let start = module.split("pub fn start(").nth(1).unwrap().split("pub fn stop(").next().unwrap();
    let clear = start.find("running_clear_left()").expect("the launch removes a left file");
    let helper = start.find(".start_with(").expect("the launch starts the helper");
    assert!(clear < helper, "the left file goes before the helper starts");
    assert_eq!(module.matches("running_clear_at_exit()").count(), 1, "running_exit removes it");
    let exit = include_str!("lib.rs").split("RunEvent::Exit").nth(1).unwrap().split("});").next().unwrap();
    assert!(exit.contains("index::running_exit(app);") && exit.contains("index::stop(app);"), "{exit}");
}

#[test]
fn nothing_in_rust_renews_the_file_on_its_own() {
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path());
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW), Ok(Running::Set));
    let before = fs::read(file(tmp.path())).unwrap();
    r.clock.set(r.clock.get() + Duration::from_secs(3600));
    for _ in 0..200 {
        r.clock.sleep(POLL);
    }
    assert_eq!(fs::read(file(tmp.path())).unwrap(), before, "the file changed with no call from the window");
    let src = include_str!("index/running.rs");
    for word in ["thread::", "Instant::now", "tokio::time", "println!", "dbg!"] {
        assert!(!src.contains(word), "index/running.rs holds {word}");
    }
    assert_eq!(src.matches("#[tauri::command]").count(), 1);
    assert_eq!(src.matches("pub async fn running_meeting_set(").count(), 1, "running_meeting_set is an async command");
    assert!(src.contains("tauri::async_runtime::spawn_blocking"), "the command never runs on an async worker");
    assert_eq!(src.matches("SystemTime::now()").count(), 1, "only the command reads the clock, and passes the time on");
    assert_eq!(src.matches("edition_settings::assistant_notes(identity::BUILD)").count(), 1, "the switch is the build's own");
    let lib = include_str!("lib.rs");
    assert_eq!(lib.matches("            index::running_meeting_set,\n").count(), 1, "generate_handler! lists it once");
}

#[test]
fn the_log_says_set_once_per_meeting_and_never_names_the_meeting_its_time_or_a_path() {
    let tmp = tempfile::Builder::new().prefix("zqxmappe").tempdir().unwrap();
    let r = rig_in(tmp.path());
    let marked = "zqxmerke-moete_2026-12-17_090500";
    for i in 0..3 {
        assert_eq!(r.sup.running_set(true, Some(&meeting(marked)), NOW + i * 60_000), Ok(Running::Set));
    }
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW + 200_000), Ok(Running::Set));
    assert_eq!(r.sup.running_set(true, None, NOW + 260_000), Ok(Running::Cleared));
    fs::write(file(tmp.path()), b"{}").unwrap();
    r.sup.running_clear_left();
    assert_eq!(r.sup.running_set(true, Some(&meeting(marked)), NOW + 300_000), Ok(Running::Set));
    r.sup.running_clear_at_exit();
    assert!(r.sup.running_set(true, Some(&meeting("../zqxmerke")), NOW).is_err());
    let want: Vec<String> = ["set", "set", "cleared", "left_removed", "set", "cleared"].iter().map(|w| format!("index: running_meeting {w}")).collect();
    assert_eq!(running_lines(&r), want);
    for line in r.logs() {
        for word in ["zqxmerke", "zqxmappe", "2026-12-17", "09:05", "running-meeting.json", "kundemote", "index/"] {
            assert!(!line.contains(word), "a log line carries {word:?}: {line}");
        }
    }
}

#[test]
fn after_the_exit_a_late_call_with_a_meeting_writes_nothing_and_answers_off_and_a_clear_or_a_bad_meeting_answer_as_before() {
    // The window may still send its minute call while Arvid quits: the exit is the one moment its order cannot help.
    let tmp = tempfile::tempdir().unwrap();
    let r = rig_in(tmp.path());
    let index = tmp.path().join("index");
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW), Ok(Running::Set));
    r.sup.running_clear_at_exit();
    assert!(!file(tmp.path()).exists(), "the exit removes the file");
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW + 60_000), Ok(Running::Off), "a minute call after the exit");
    assert!(names_of(&index).is_empty(), "nothing is written after the exit: {:?}", names_of(&index));
    assert_eq!(r.sup.running_set(true, Some(&meeting(KUNDE)), NOW + 120_000), Ok(Running::Off), "and it stays so");
    assert!(names_of(&index).is_empty(), "{:?}", names_of(&index));
    fs::write(file(tmp.path()), b"{}").unwrap();
    assert_eq!(r.sup.running_set(true, None, NOW + 180_000), Ok(Running::Cleared), "a clear answers as before");
    assert!(!file(tmp.path()).exists(), "and removes a file that is there");
    let err = r.sup.running_set(true, Some(&meeting("../x")), NOW + 240_000).unwrap_err();
    assert_eq!((err.code, err.message.as_str()), (BAD_MEETING, "bad_meeting"), "a bad meeting answers its error as before");
    assert_eq!(r.sup.running_set(false, Some(&meeting(KUNDE)), NOW + 300_000), Ok(Running::Off), "the switch off answers as before");
    assert!(names_of(&index).is_empty(), "{:?}", names_of(&index));
    let want: Vec<String> = ["set", "cleared", "cleared"].iter().map(|w| format!("index: running_meeting {w}")).collect();
    assert_eq!(running_lines(&r), want, "no line of its own, and no set after the exit");
}

#[test]
fn the_exit_mark_lives_under_the_running_file_lock_that_every_set_and_clear_takes() {
    // A late call and the exit can meet. Under one lock the call either writes before the exit removes the file, or
    // sees the mark and writes nothing; a mark outside that lock would let a call that read it before the exit write
    // after the exit's removal. A test cannot force that moment without a hook in the code, so this reads the source.
    let sup = include_str!("index/supervisor.rs");
    assert_eq!(sup.matches("running_file: Mutex<bool>,").count(), 1, "the mark is the running file lock's own value");
    let src = include_str!("index/running.rs");
    assert_eq!(src.matches("lock(&self.running_file)").count(), 3, "the set, the launch clear and the exit clear each take it once");
    for (name, text) in [("index/supervisor.rs", sup), ("index/running.rs", src)] {
        assert!(!text.contains("AtomicBool"), "{name} keeps a mark outside the lock");
    }
}

#[test]
fn a_rename_that_fails_is_tried_five_times_100_ms_apart_and_then_leaves_the_old_file_and_no_temporary_one() {
    assert_eq!((RENAME_TRIES, RENAME_WAIT), (5, Duration::from_millis(100)), "as the rename of meeting.json");
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    fs::write(dir.join(RUNNING_FILE), b"old").unwrap();
    let tries = Cell::new(0usize);
    let pauses = RefCell::new(Vec::new());
    let pause = |d: Duration| pauses.borrow_mut().push(d);
    let held = |_: &Path, _: &Path| -> io::Result<()> {
        tries.set(tries.get() + 1);
        Err(io::Error::from(io::ErrorKind::PermissionDenied))
    };
    assert!(write_whole(dir, b"new", &held, &pause).is_err());
    assert_eq!(tries.get(), 5, "five tries");
    assert_eq!(*pauses.borrow(), vec![Duration::from_millis(100); 4], "100 ms between tries, none after the last");
    assert_eq!(fs::read(dir.join(RUNNING_FILE)).unwrap(), b"old", "the old file is as it was");
    assert_eq!(names_of(dir), vec![RUNNING_FILE.to_string()], "the temporary file is removed");
    // Free on the third try: done, whole, from a temporary file in the same folder that already held the whole text.
    tries.set(0);
    pauses.borrow_mut().clear();
    let third = |from: &Path, to: &Path| -> io::Result<()> {
        tries.set(tries.get() + 1);
        assert_eq!(fs::read(from).unwrap(), b"new", "the temporary file holds the whole text before the rename");
        assert_eq!(from.parent(), to.parent(), "the temporary file is in the same folder");
        if tries.get() < 3 { Err(io::Error::from(io::ErrorKind::PermissionDenied)) } else { fs::rename(from, to) }
    };
    assert!(write_whole(dir, b"new", &third, &pause).is_ok());
    assert_eq!((tries.get(), pauses.borrow().len()), (3, 2));
    assert_eq!(fs::read(dir.join(RUNNING_FILE)).unwrap(), b"new");
    assert_eq!(names_of(dir), vec![RUNNING_FILE.to_string()]);
}
