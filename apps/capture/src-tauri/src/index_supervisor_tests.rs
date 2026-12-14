//! The meetings index helper's supervisor (Rulings 7 and 8): Arvid starts `arvid-index` once in `setup` with
//! `--events`, `--index`, `--logs` (the meetings root's `logs` folder, where the helper keeps its log) and
//! `--arvid-version` (the bundle's version); a plain start asks it nothing, and a launch with the switch on asks it
//! for one scan and
//! nothing else (the rules of that scan are in `index_fresh_tests.rs`); stdout is read on its own thread and stderr
//! drained; answers are matched by `id`; a query
//! waits at most 5 s; a helper that exits on its own is started again at most 3 times in 60 s, then the state is
//! `unavailable`; a quit, the exit event and the install step stop it (stdin closed, 2 s, then a kill and a wait
//! until it is gone), a deliberate stop restarts nothing, the second stop returns at once, and a failed install gets
//! the helper back. Every process is a fake over real pipes and every clock a fake one (`index_fake.rs`), except the
//! two tests that run the real helper `build.sh` wrote. The switch in Settings ("Index my meetings", on by
//! default): while it is off the helper is never started, at launch or by any restart, and every request answers
//! `off`; turning it off stops the helper first and then deletes exactly the six index files by name; turning it on
//! again starts the helper over an index made from nothing. Wired from `lib.rs` as
//! `#[cfg(test)] mod index_supervisor_tests;`.

use std::ffi::OsString;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::index::{
    delete_index_files, Clock, IndexError, Launch, Log, ProcessSpawner, SupState, Supervisor, SystemClock,
    CREATE_NO_WINDOW, DELETE_FAILED, GONE_WAIT, INDEX_FILES, MAX_ANSWER_LINE, MAX_REQUEST_BYTES, OFF, POLL,
    QUERY_WAIT, RESTARTING, RESTART_LIMIT, RESTART_WINDOW, STOP_WAIT, TIMEOUT, UNAVAILABLE,
};
use crate::index_fake::{eventually, rig, rig_at, Behaviour, Rig, EVENTS, INDEX, LOGS, PROGRAM, VERSION};

fn started(b: Behaviour) -> Rig {
    let r = rig(Some(b));
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == SupState::Running);
    r
}

fn ask(r: &Rig, method: &str, params: Option<Value>) -> Result<Value, IndexError> {
    r.sup.request(method, params, QUERY_WAIT)
}

#[test]
fn starting_spawns_the_helper_once_with_its_four_arguments_and_asks_it_nothing() {
    let r = started(Behaviour::default());
    let spawns = r.spawner.spawns.lock().unwrap().clone();
    assert_eq!(spawns.len(), 1);
    assert_eq!(spawns[0].0, std::path::PathBuf::from(PROGRAM));
    let want: Vec<OsString> = ["--events", EVENTS, "--index", INDEX, "--logs", LOGS, "--arvid-version", VERSION]
        .iter()
        .map(OsString::from)
        .collect();
    assert_eq!(spawns[0].1, want);
    // Nothing is asked at the start: no `scan`, no `status`. The first line the helper gets is the first request.
    assert!(r.spawner.last().methods().is_empty(), "the start sent {:?}", r.spawner.last().methods());
    assert_eq!(ask(&r, "status", None).unwrap()["method"], "status");
    assert_eq!(r.spawner.last().methods(), vec!["status"]);
    r.sup.start();
    assert_eq!(r.spawner.spawn_count(), 1, "a second start started a second helper");
    // A helper started again after it died gets the same four, so its log goes on in the same folder.
    r.spawner.last().exit();
    eventually("a restart", || r.spawner.spawn_count() == 2 && r.sup.state() == SupState::Running);
    assert_eq!(r.spawner.spawns.lock().unwrap()[1].1, want);
}

#[test]
fn answers_are_matched_by_id_not_by_order() {
    let r = started(Behaviour { batch: 2, ..Behaviour::default() });
    let s2 = r.sup.clone();
    let list = std::thread::spawn(move || s2.request("list_meetings", Some(json!({"limit": 5})), QUERY_WAIT));
    eventually("the first request reached the helper", || r.spawner.last().methods().len() == 1);
    let status = ask(&r, "status", None).unwrap();
    let list = list.join().unwrap().unwrap();
    // The fake answered the second request first.
    assert_eq!(status["method"], "status");
    assert_eq!(list["method"], "list_meetings");
    assert_eq!(list["params"], json!({"limit": 5}));
}

#[test]
fn notices_are_read_on_their_own_thread_while_nothing_is_asked() {
    // About 120 KB of notices: more than a pipe holds, so a reader that only reads while a request waits would leave
    // the helper blocked on its stdout.
    let at_start: Vec<String> = (1..=3000)
        .map(|done| json!({"jsonrpc": "2.0", "method": "progress", "params": {"done": done, "total": 3000}}).to_string())
        .collect();
    let r = started(Behaviour { at_start, ..Behaviour::default() });
    eventually("every notice was passed on", || r.notice_count() == 3000);
    let notices = r.notices.lock().unwrap().clone();
    assert_eq!(notices[0], ("progress".to_string(), json!({"done": 1, "total": 3000})));
    assert_eq!(notices[2999].1, json!({"done": 3000, "total": 3000}));
    assert!(r.spawner.last().methods().is_empty());
}

#[test]
fn a_helper_that_writes_a_lot_on_stderr_never_stalls_an_answer() {
    let r = started(Behaviour { stderr_bytes: 256 * 1024, ..Behaviour::default() });
    assert_eq!(ask(&r, "status", None).unwrap()["method"], "status");
    eventually("the helper's stderr was forwarded", || r.logs().iter().any(|l| l.starts_with("arvid-index: noise")));
}

#[test]
fn a_query_that_gets_no_answer_ends_after_five_seconds_with_timeout() {
    let r = started(Behaviour { answers: false, ..Behaviour::default() });
    let t0 = r.clock.get();
    let err = ask(&r, "search", Some(json!({"q": "pricing"}))).unwrap_err();
    let took = r.clock.get() - t0;
    assert_eq!(err, IndexError { code: TIMEOUT, message: "timeout".into(), data: None });
    assert!(took >= QUERY_WAIT && took <= QUERY_WAIT + 4 * POLL, "waited {took:?}");
    // The helper is still there; a later answer for the old id is dropped, not handed to the next request.
    assert_eq!(r.sup.state(), SupState::Running);
}

#[test]
fn a_request_line_over_64_kb_is_refused_before_it_is_sent() {
    let r = started(Behaviour::default());
    let big = "a".repeat(70_000);
    let err = ask(&r, "search", Some(json!({"q": big}))).unwrap_err();
    assert_eq!((err.code, err.message.as_str()), (-32001, "request_too_large"));
    assert!(r.spawner.last().methods().is_empty(), "the long line reached the helper");
    let fits = "a".repeat(60_000);
    assert_eq!(ask(&r, "search", Some(json!({"q": fits}))).unwrap()["method"], "search");
}

#[test]
fn an_answer_line_over_the_cap_is_skipped_and_the_next_request_is_answered() {
    // One notice line longer than MAX_ANSWER_LINE, valid JSON: a reader that kept and parsed it would pass it on.
    let long = format!(
        "{{\"jsonrpc\":\"2.0\",\"method\":\"progress\",\"params\":{{\"pad\":\"{}\"}}}}",
        "x".repeat(MAX_ANSWER_LINE)
    );
    let r = started(Behaviour { at_start: vec![long], ..Behaviour::default() });
    eventually("the long line was skipped and logged", || r.logs().iter().any(|l| l.starts_with("index: answer_too_large")));
    assert_eq!(r.notice_count(), 0, "a line over the cap reached on_notice");
    assert_eq!(ask(&r, "status", None).unwrap()["method"], "status");
    assert_eq!((r.sup.state(), r.spawner.spawn_count()), (SupState::Running, 1), "the long line ended the helper");
}

#[test]
fn a_helper_that_dies_in_the_middle_of_an_answer_is_restarting_never_an_empty_result() {
    let r = rig(Some(Behaviour::default()));
    r.spawner.plan.lock().unwrap().push_back(Some(Behaviour {
        dies_mid_answer: Some("{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"meetings\":[".into()),
        ..Behaviour::default()
    }));
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == SupState::Running);
    let err = ask(&r, "list_meetings", None).unwrap_err();
    assert_eq!((err.code, err.message.as_str()), (RESTARTING, "restarting"));
    eventually("the helper was started again", || r.spawner.spawn_count() == 2 && r.sup.state() == SupState::Running);
    assert_eq!(ask(&r, "list_meetings", None).unwrap()["method"], "list_meetings");
}

#[test]
fn a_helper_that_exits_on_its_own_is_started_again_at_most_three_times_in_sixty_seconds() {
    let r = started(Behaviour::default());
    for (n, at) in [(0usize, 0u64), (1, 20), (2, 40)] {
        r.clock.set(Duration::from_secs(at));
        r.spawner.proc(n).exit();
        eventually("a restart", || r.spawner.spawn_count() == n + 2 && r.sup.state() == SupState::Running);
    }
    // A fourth exit inside the same 60 s: no fourth restart.
    r.clock.set(Duration::from_secs(45));
    r.spawner.proc(3).exit();
    eventually("the state is unavailable", || r.sup.state() == SupState::Unavailable);
    assert_eq!(r.spawner.spawn_count(), 4);
    let err = ask(&r, "status", None).unwrap_err();
    assert_eq!((err.code, err.message.as_str()), (UNAVAILABLE, "unavailable"));
    assert!(r.logs().iter().any(|l| l.starts_with("index: unavailable")));
}

#[test]
fn after_sixty_seconds_the_window_has_room_again() {
    let r = started(Behaviour::default());
    for (n, at) in [(0usize, 0u64), (1, 20), (2, 40)] {
        r.clock.set(Duration::from_secs(at));
        r.spawner.proc(n).exit();
        eventually("a restart", || r.spawner.spawn_count() == n + 2 && r.sup.state() == SupState::Running);
    }
    // At 61 s the exit at 0 s has left the window: a fourth restart.
    r.clock.set(Duration::from_secs(61));
    r.spawner.proc(3).exit();
    eventually("a restart after the window moved", || r.spawner.spawn_count() == 5 && r.sup.state() == SupState::Running);
    // At 62 s the window holds 20, 40 and 61: no more.
    r.clock.set(Duration::from_secs(62));
    r.spawner.proc(4).exit();
    eventually("the state is unavailable", || r.sup.state() == SupState::Unavailable);
    assert_eq!(r.spawner.spawn_count(), 5);
}

#[test]
fn a_helper_that_cannot_be_started_is_tried_three_more_times_then_unavailable() {
    let r = rig(None);
    r.sup.start();
    eventually("the state is unavailable", || r.sup.state() == SupState::Unavailable);
    assert_eq!(r.spawner.spawn_count(), 1 + RESTART_LIMIT);
    assert!(r.logs().iter().any(|l| l.starts_with("index: spawn_failed")));
}

#[test]
fn before_the_start_a_request_answers_restarting_and_nothing_is_spawned() {
    let r = rig(Some(Behaviour::default()));
    assert_eq!(r.sup.state(), SupState::NotStarted);
    let err = ask(&r, "status", None).unwrap_err();
    assert_eq!(err, IndexError { code: RESTARTING, message: "restarting".into(), data: None });
    assert_eq!(r.spawner.spawn_count(), 0);
}

#[test]
fn an_error_answer_reaches_the_caller_with_its_data() {
    let denied = json!({"code": -32002, "message": "events_unreadable", "data": {"reason": "denied"}});
    let r = started(Behaviour { error_for: Some(("scan".into(), denied.clone())), ..Behaviour::default() });
    let err = r.sup.request("scan", None, QUERY_WAIT).unwrap_err();
    assert_eq!(err, IndexError { code: -32002, message: "events_unreadable".into(), data: Some(json!({"reason": "denied"})) });
    assert_eq!(serde_json::to_value(&err).unwrap(), denied);
    assert_eq!(
        serde_json::to_value(IndexError { code: RESTARTING, message: "restarting".into(), data: None }).unwrap(),
        json!({"code": -32006, "message": "restarting"})
    );
}

#[test]
fn a_helper_that_exits_when_its_stdin_closes_is_stopped_without_a_kill() {
    let r = started(Behaviour::default());
    let t0 = r.clock.get();
    r.sup.stop();
    assert!(r.clock.get() - t0 < STOP_WAIT, "the stop waited the whole limit for a helper that had exited");
    assert_eq!(r.spawner.last().kills.load(std::sync::atomic::Ordering::SeqCst), 0);
    assert!(r.spawner.last().exited.load(std::sync::atomic::Ordering::SeqCst));
    assert_eq!(r.sup.state(), SupState::Stopping);
    let err = ask(&r, "status", None).unwrap_err();
    assert_eq!(err.message, "unavailable");
}

#[test]
fn a_helper_that_never_exits_is_killed_after_two_seconds_and_waited_for_until_it_is_gone() {
    let r = started(Behaviour { exits_on_eof: false, gone_after_kill: Some(5), ..Behaviour::default() });
    let t0 = r.clock.get();
    r.sup.stop();
    let took = r.clock.get() - t0;
    let proc = r.spawner.last();
    assert_eq!(proc.kills.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert!(proc.exited.load(std::sync::atomic::Ordering::SeqCst), "the stop returned before the killed helper was gone");
    assert!(took >= STOP_WAIT, "killed after {took:?}, before the 2 s");
    assert!(took <= STOP_WAIT + 8 * POLL, "the stop took {took:?}");
}

#[test]
fn a_killed_helper_that_is_never_gone_still_ends_the_stop_within_its_bound() {
    let r = started(Behaviour { exits_on_eof: false, gone_after_kill: None, ..Behaviour::default() });
    let t0 = r.clock.get();
    r.sup.stop();
    let took = r.clock.get() - t0;
    assert!(took <= STOP_WAIT + GONE_WAIT + 2 * POLL, "the stop took {took:?}");
    assert!(r.logs().iter().any(|l| l.starts_with("index: not_gone")));
}

#[test]
fn a_kill_that_fails_is_logged_and_the_stop_goes_on() {
    let r = started(Behaviour { exits_on_eof: false, kill_fails: true, gone_after_kill: None, ..Behaviour::default() });
    let t0 = r.clock.get();
    r.sup.stop();
    assert!(r.clock.get() - t0 <= STOP_WAIT + GONE_WAIT + 2 * POLL);
    assert!(r.logs().iter().any(|l| l.starts_with("index: kill_failed")));
    assert_eq!(r.sup.state(), SupState::Stopping);
}

#[test]
fn the_second_stop_of_a_quit_returns_at_once_and_so_does_a_stop_of_a_helper_already_gone() {
    let r = started(Behaviour { exits_on_eof: false, gone_after_kill: Some(0), ..Behaviour::default() });
    r.sup.stop();
    let (t1, kills) = (r.clock.get(), r.spawner.last().kills.load(std::sync::atomic::Ordering::SeqCst));
    r.sup.stop();
    assert_eq!(r.clock.get(), t1, "the second stop waited");
    assert_eq!(r.spawner.last().kills.load(std::sync::atomic::Ordering::SeqCst), kills);
    // A helper that could never be started: nothing to stop, nothing waited.
    let gone = rig(None);
    gone.sup.start();
    eventually("the state is unavailable", || gone.sup.state() == SupState::Unavailable);
    let t0 = gone.clock.get();
    gone.sup.stop();
    assert_eq!(gone.clock.get(), t0);
    assert_eq!(gone.sup.state(), SupState::Stopping);
}

#[test]
fn nothing_is_started_between_a_deliberate_stop_and_the_install() {
    let r = started(Behaviour::default());
    let result: Result<(), String> = r.sup.around_install(|| {
        assert_eq!(r.sup.state(), SupState::Stopping);
        assert!(r.spawner.last().exited.load(std::sync::atomic::Ordering::SeqCst), "the install ran beside a live helper");
        // The install takes a while: ten seconds of the fake clock, with real time for the reader thread to see
        // the helper's end and for a wrong supervisor to start it again.
        for _ in 0..1000 {
            r.clock.sleep(Duration::from_millis(10));
        }
        assert_eq!(r.spawner.spawn_count(), 1, "the supervisor restarted the helper during the install");
        Ok(())
    });
    assert_eq!(result, Ok(()));
    assert_eq!(r.spawner.spawn_count(), 1, "a successful install got the helper back");
    assert_eq!(r.sup.state(), SupState::Stopping);
}

#[test]
fn an_install_that_fails_gets_the_helper_back() {
    let r = started(Behaviour::default());
    let result: Result<(), String> = r.sup.around_install(|| Err("the bundle could not be replaced".into()));
    assert_eq!(result, Err("the bundle could not be replaced".to_string()));
    eventually("the helper runs again", || r.sup.state() == SupState::Running);
    assert_eq!(r.spawner.spawn_count(), 2);
    assert_eq!(ask(&r, "status", None).unwrap()["method"], "status");
}

#[test]
fn a_helper_that_cannot_be_stopped_never_holds_the_install_beyond_its_bound() {
    let r = started(Behaviour { exits_on_eof: false, kill_fails: true, gone_after_kill: None, ..Behaviour::default() });
    let t0 = r.clock.get();
    let mut ran_at = None;
    let result: Result<(), String> = r.sup.around_install(|| {
        ran_at = Some(r.clock.get());
        Ok(())
    });
    assert_eq!(result, Ok(()));
    let ran_at = ran_at.expect("the install never ran");
    assert!(ran_at - t0 <= STOP_WAIT + GONE_WAIT + 2 * POLL, "the install waited {:?}", ran_at - t0);
}

#[test]
fn the_install_step_stops_the_helper_only_after_the_second_busy_check() {
    use std::cell::Cell;
    use tauri::async_runtime::block_on;
    let r = started(Behaviour::default());
    // Busy after the download: the install never runs, so the helper is never stopped.
    let reads = Cell::new(0u32);
    let busy_after = || {
        reads.set(reads.get() + 1);
        reads.get() > 1
    };
    let refused = block_on(crate::shell::apply_flow(busy_after, || std::future::ready(Ok(vec![1u8])), |_bytes| {
        r.sup.around_install(|| Ok::<(), crate::shell::ApplyError>(()))
    }));
    assert_eq!(refused, Err(crate::shell::ApplyError::Busy));
    assert_eq!(r.sup.state(), SupState::Running);
    assert_eq!(ask(&r, "status", None).unwrap()["method"], "status");
    // Idle throughout: the install runs inside the stop.
    let done = block_on(crate::shell::apply_flow(|| false, || std::future::ready(Ok(vec![1u8])), |_bytes| {
        r.sup.around_install(|| Ok::<(), crate::shell::ApplyError>(()))
    }));
    assert_eq!(done, Ok(()));
    assert_eq!(r.sup.state(), SupState::Stopping);
}

#[test]
fn the_quit_the_exit_event_and_the_install_step_stop_the_helper_and_setup_starts_it_last() {
    let shell = include_str!("shell.rs");
    let quit = &shell[shell.find("pub fn quit_app(app: AppHandle) {").expect("quit_app")..];
    let quit = &quit[..quit.find("\n}").unwrap()];
    let (stop, exit) = (quit.find("crate::index::stop(&app);").expect("quit_app stops the helper"), quit.find("app.exit(0);").unwrap());
    assert!(stop < exit, "quit_app exits before it stops the helper");
    let apply = &shell[shell.find("pub async fn apply_update(").expect("apply_update")..];
    let apply = &apply[..apply.find("\n}").unwrap()];
    assert_eq!(apply.matches("crate::index::").count(), 1, "apply_update names the helper once, in the install step");
    assert_eq!(
        apply.matches("let install = |bytes: Vec<u8>| crate::index::during_install(&app, || update.install(bytes).map_err(map_install_error));").count(),
        1,
        "the stop sits inside the install closure, never at the top of apply_update"
    );
    let lib = include_str!("lib.rs");
    let sweep = lib.find("screenshot::sweep_temp(app.handle());").unwrap();
    let start = lib.find("index::start(app.handle());").expect("setup starts the helper");
    let setup_end = lib.find(".on_window_event(panel::on_window_event)").unwrap();
    assert!(sweep < start && start < setup_end, "the helper starts in setup, after the existing starts");
    assert_eq!(lib.matches("index::start(").count(), 1);
    assert_eq!(lib.matches(".manage(index::IndexState::default())").count(), 1);
    let run = &lib[lib.find(".run(|app, event| {").expect("the run closure")..];
    assert!(run.contains("tauri::RunEvent::Exit") && run.contains("index::stop(app)"), "the exit event stops the helper");
}

#[test]
fn windows_starts_the_helper_without_a_console_window() {
    assert_eq!(CREATE_NO_WINDOW, 0x0800_0000);
    let src = include_str!("index/process.rs");
    let at = src.find(".creation_flags(CREATE_NO_WINDOW)").expect("the spawn sets CREATE_NO_WINDOW");
    let before = &src[..at];
    let cfg = before.rfind("#[cfg(windows)]").expect("under #[cfg(windows)]");
    assert!(before[cfg..].lines().count() <= 4, "the flag must sit right under its #[cfg(windows)]");
    assert_eq!(src.matches(".creation_flags(").count(), 1);
}

#[test]
fn the_limits() {
    assert_eq!(STOP_WAIT, Duration::from_secs(2));
    assert_eq!(QUERY_WAIT, Duration::from_secs(5));
    assert_eq!(RESTART_LIMIT, 3);
    assert_eq!(RESTART_WINDOW, Duration::from_secs(60));
    assert_eq!(MAX_REQUEST_BYTES, 65_536);
    assert_eq!(MAX_ANSWER_LINE, 16 * 1024 * 1024 + 64 * 1024);
    assert!(GONE_WAIT <= Duration::from_secs(1));
    assert!(POLL <= Duration::from_millis(10));
    assert_eq!((RESTARTING, UNAVAILABLE, TIMEOUT), (-32006, -32005, -32008));
}

#[test]
fn arvid_s_log_lines_carry_codes_and_counts_never_a_path_or_a_word_searched() {
    let r = started(Behaviour::default());
    ask(&r, "search", Some(json!({"q": "Nordmann pricing"}))).unwrap();
    r.spawner.last().exit();
    eventually("a restart", || r.spawner.spawn_count() == 2 && r.sup.state() == SupState::Running);
    r.sup.stop();
    let logs = r.logs();
    assert!(!logs.is_empty(), "nothing was logged");
    for line in &logs {
        assert!(line.starts_with("index: ") || line.starts_with("arvid-index: "), "an unmarked log line: {line}");
        for word in ["/home/kari", "Documents", "meetings.sqlite", "Nordmann", "pricing", "kari"] {
            assert!(!line.contains(word), "a log line carries {word:?}: {line}");
        }
    }
}

#[test]
fn the_real_helper_answers_through_the_real_spawner_and_stops_at_once() {
    let tmp = tempfile::tempdir().unwrap();
    let events = tmp.path().join("Documents").join("Arvid").join("events");
    let index = tmp.path().join("app-data").join("index").join("meetings.sqlite");
    crate::index::prepare_index_dir(index.parent().unwrap()).unwrap();
    // No meetings folder on this computer yet (`Documents/Arvid` is not there), as before a first meeting.
    let logs = tmp.path().join("Documents").join("Arvid").join("logs");
    let launch =
        Launch { program: crate::index::helper_path(), events: events.clone(), index: index.clone(), logs, version: bundle_version() };
    let (lines, log) = kept();
    let sup = Supervisor::new(launch, Arc::new(ProcessSpawner), Arc::new(SystemClock::new()), log, Box::new(|_, _| {}));
    sup.start();
    eventually("the real helper runs", || sup.state() == SupState::Running);
    let status = sup.request("status", None, QUERY_WAIT).unwrap();
    assert_eq!(status["events_read"], json!(false));
    assert_eq!(status["index_version"], json!(3));
    // The helper took the log arguments and could not write its start line: it makes `logs` only inside a meetings
    // folder that is there, and says so once, with the kind and no path.
    let unwritable = || lines.lock().unwrap().iter().filter(|l| l.contains("log unwritable")).cloned().collect::<Vec<_>>();
    eventually("the helper said its log can't be written", || !unwritable().is_empty());
    let started = std::time::Instant::now();
    sup.stop();
    assert!(started.elapsed() < STOP_WAIT, "the real helper did not end when its stdin closed");
    assert!(!tmp.path().join("Documents").exists(), "starting the helper and asking its status touched the meetings");
    assert!(index.is_file());
    assert_eq!(unwritable(), vec!["arvid-index: log unwritable kind=NotFound".to_string()]);
}

/// The bundle's version, which `index::start` hands the helper through `app.package_info()`: `tauri.conf.json`'s.
fn bundle_version() -> String {
    let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    conf["version"].as_str().expect("tauri.conf.json names a version").to_string()
}

/// A log for a real supervisor that keeps every line: the supervisor's own and the helper's stderr lines it forwards.
fn kept() -> (Arc<Mutex<Vec<String>>>, Log) {
    let lines = Arc::new(Mutex::new(Vec::new()));
    let l2 = lines.clone();
    (lines, Box::new(move |line: &str| l2.lock().unwrap().push(line.to_string())))
}

#[test]
fn the_real_helper_keeps_its_log_in_the_meetings_logs_folder_with_the_bundle_s_version() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Documents").join("Arvid");
    std::fs::create_dir_all(&root).unwrap();
    let logs = root.join("logs");
    let index = tmp.path().join("app-data").join("index").join("meetings.sqlite");
    crate::index::prepare_index_dir(index.parent().unwrap()).unwrap();
    let version = bundle_version();
    let launch = Launch {
        program: crate::index::helper_path(),
        events: root.join("events"),
        index,
        logs: logs.clone(),
        version: version.clone(),
    };
    let (lines, log) = kept();
    let month = || chrono::Utc::now().format("index_%Y-%m.jsonl").to_string();
    let before = month();
    let sup = Supervisor::new(launch, Arc::new(ProcessSpawner), Arc::new(SystemClock::new()), log, Box::new(|_, _| {}));
    sup.start();
    eventually("the real helper runs", || sup.state() == SupState::Running);
    let status = sup.request("status", None, QUERY_WAIT).unwrap();
    assert_eq!((status["unreadable_meetings"].clone(), status["unreadable"].clone()), (json!(0), json!([])));
    sup.stop();
    let after = month();
    // The start line is written before the helper reads its first request, so it is in the file once `status` answered.
    assert!(logs.is_dir(), "no logs folder: the helper was not handed the meetings root's logs folder");
    let names: Vec<String> =
        std::fs::read_dir(&logs).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert!(names.len() == 1 && (names[0] == before || names[0] == after), "the logs folder holds {names:?}, not this UTC month's file");
    let text = std::fs::read_to_string(logs.join(&names[0])).unwrap();
    let got: Vec<Value> = text.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    assert_eq!(got.len(), 1, "{text}");
    assert_eq!(
        (got[0]["type"].clone(), got[0]["data"].clone()),
        (json!("index_start"), json!({"meetings": 0, "unreadable_meetings": 0, "version": version}))
    );
    let beside: Vec<String> =
        std::fs::read_dir(&root).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(beside, vec!["logs".to_string()], "the helper made something in the meetings folder besides its log");
    assert!(lines.lock().unwrap().iter().all(|l| !l.contains("log unwritable")), "the log could not be written");
}

/// A rig whose index lives in a temp folder of its own (`<tmp>/index/meetings.sqlite`), for the switch's tests.
fn rig_in_temp(b: Behaviour) -> (tempfile::TempDir, std::path::PathBuf, Rig) {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("index");
    std::fs::create_dir(&dir).unwrap();
    let r = rig_at(Some(b), dir.join("meetings.sqlite"));
    (tmp, dir, r)
}

#[test]
fn a_helper_switched_off_at_launch_is_never_started_and_every_request_answers_off() {
    let r = rig(Some(Behaviour::default()));
    r.sup.start_with(false);
    assert_eq!(r.sup.state(), SupState::Off);
    let err = ask(&r, "status", None).unwrap_err();
    assert_eq!(err, IndexError { code: OFF, message: "off".into(), data: None });
    assert_eq!(serde_json::to_value(&err).unwrap(), json!({"code": -32010, "message": "off"}));
    assert_eq!(ask(&r, "scan", None).unwrap_err().code, OFF);
    // A plain start (the one setup made before the switch) does not override the switch.
    r.sup.start();
    for _ in 0..100 {
        r.clock.sleep(POLL);
    }
    assert_eq!(r.spawner.spawn_count(), 0, "a helper that is off was started");
    assert_eq!(r.sup.state(), SupState::Off);
    // Switched on at launch: the helper starts and is asked for one scan and nothing else, on no timer. "Asks it
    // nothing" holds only while the switch is off.
    let on = rig(Some(Behaviour::default()));
    on.sup.start_with(true);
    eventually("the helper runs", || on.sup.state() == SupState::Running);
    assert_eq!(on.spawner.spawn_count(), 1);
    eventually("the launch scan reached the helper", || on.spawner.last().methods() == vec!["scan".to_string()]);
    for _ in 0..100 {
        on.clock.sleep(POLL);
    }
    assert_eq!(on.spawner.last().methods(), vec!["scan"], "the launch asked the helper more than one scan");
}

#[test]
fn switching_off_stops_the_helper_first_then_deletes_exactly_the_six_files() {
    assert_eq!(
        INDEX_FILES,
        ["meetings.sqlite", "meetings.sqlite-wal", "meetings.sqlite-shm", "vectors.sqlite", "vectors.sqlite-wal", "vectors.sqlite-shm"]
    );
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("index");
    std::fs::create_dir(&dir).unwrap();
    for name in INDEX_FILES {
        std::fs::write(dir.join(name), b"x").unwrap();
    }
    std::fs::write(dir.join("meetings.sqlite.bak"), b"keep").unwrap();
    std::fs::create_dir(dir.join("old")).unwrap();
    std::fs::write(dir.join("old").join("meetings.sqlite"), b"keep").unwrap();
    let index = dir.join("meetings.sqlite");
    let r = rig_at(Some(Behaviour { watch: Some(index.clone()), ..Behaviour::default() }), index.clone());
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == SupState::Running);
    assert_eq!(r.sup.switch_off(), Ok(()));
    let proc = r.spawner.last();
    assert!(proc.exited.load(Ordering::SeqCst), "the helper was not stopped");
    assert_eq!(proc.kills.load(Ordering::SeqCst), 0, "a helper that ends when its stdin closes was killed");
    assert_eq!(*proc.file_at_eof.lock().unwrap(), Some(true), "the files were deleted before the helper was stopped");
    for name in INDEX_FILES {
        assert!(!dir.join(name).exists(), "{name} was left");
    }
    let mut left: Vec<String> =
        std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    left.sort();
    assert_eq!(left, vec!["meetings.sqlite.bak".to_string(), "old".to_string()], "only the six named files go");
    assert!(dir.join("old").join("meetings.sqlite").is_file(), "a file in a sub-folder was deleted");
    assert_eq!(r.sup.state(), SupState::Off);
    // Off again: the files are already gone, which is fine; nothing is started.
    assert_eq!(r.sup.switch_off(), Ok(()));
    assert_eq!(r.spawner.spawn_count(), 1);
    assert_eq!(delete_index_files(&dir), Ok(()));
}

#[test]
fn a_named_file_that_cannot_be_deleted_is_reported_and_the_others_still_go() {
    let (tmp, dir, r) = rig_in_temp(Behaviour::default());
    for name in INDEX_FILES.iter().filter(|n| **n != "meetings.sqlite-shm") {
        std::fs::write(dir.join(name), b"x").unwrap();
    }
    // A folder where that file should be: removing it as a file fails on every system.
    std::fs::create_dir(dir.join("meetings.sqlite-shm")).unwrap();
    std::fs::write(dir.join("meetings.sqlite-shm").join("x"), b"keep").unwrap();
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == SupState::Running);
    let err = r.sup.switch_off().unwrap_err();
    assert_eq!((err.code, err.message.as_str()), (DELETE_FAILED, "delete_failed"));
    assert_eq!(DELETE_FAILED, -32011);
    let data = err.data.expect("the error names the file");
    assert_eq!(data["file"], json!("meetings.sqlite-shm"));
    assert!(data["kind"].is_string(), "{data}");
    for name in INDEX_FILES.iter().filter(|n| **n != "meetings.sqlite-shm") {
        assert!(!dir.join(name).exists(), "{name} was left because another file failed");
    }
    assert!(dir.join("meetings.sqlite-shm").join("x").is_file(), "the folder in the file's place was emptied");
    assert_eq!(r.sup.state(), SupState::Off, "a failed delete turned the helper back on");
    assert_eq!(r.spawner.spawn_count(), 1);
    assert!(r.logs().iter().any(|l| l.starts_with("index: delete_failed")), "{:?}", r.logs());
    let folder = tmp.path().to_string_lossy().into_owned();
    for line in r.logs() {
        assert!(!line.contains(&folder) && !line.contains("sqlite"), "a log line names the path or a file: {line}");
    }
    assert_eq!(delete_index_files(&dir).unwrap_err().data.unwrap()["file"], json!("meetings.sqlite-shm"));
}

#[test]
fn a_helper_switched_off_is_not_started_again_when_its_process_ends_or_an_install_fails() {
    let (_tmp, _dir, r) = rig_in_temp(Behaviour::default());
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == SupState::Running);
    assert_eq!(r.sup.switch_off(), Ok(()));
    // Ten seconds of the fake clock, with real time for the reader thread to see the helper's end.
    for _ in 0..1000 {
        r.clock.sleep(Duration::from_millis(10));
    }
    assert_eq!(r.spawner.spawn_count(), 1, "the restart rule started a helper that is off");
    let failed: Result<(), String> = r.sup.around_install(|| Err("the bundle could not be replaced".into()));
    assert_eq!(failed, Err("the bundle could not be replaced".to_string()));
    for _ in 0..100 {
        r.clock.sleep(POLL);
    }
    assert_eq!((r.sup.state(), r.spawner.spawn_count()), (SupState::Off, 1), "a failed install started a helper that is off");
    assert_eq!(ask(&r, "status", None).unwrap_err().code, OFF);
}

#[test]
fn switching_on_again_starts_the_helper_asks_it_nothing_and_the_next_scan_goes_to_it() {
    let (_tmp, _dir, r) = rig_in_temp(Behaviour::default());
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == SupState::Running);
    assert_eq!(r.sup.switch_off(), Ok(()));
    r.sup.switch_on();
    eventually("the helper runs again", || r.sup.state() == SupState::Running);
    let spawns = r.spawner.spawns.lock().unwrap().clone();
    assert_eq!(spawns.len(), 2);
    assert_eq!(spawns[1], spawns[0], "on again starts the helper with the same two arguments");
    assert!(r.spawner.last().methods().is_empty(), "turning it on asked the helper something");
    assert_eq!(ask(&r, "scan", None).unwrap()["method"], "scan");
    assert_eq!(r.spawner.proc(1).methods(), vec!["scan"]);
    r.sup.switch_on();
    assert_eq!(r.spawner.spawn_count(), 2, "on while on started a second helper");
}

#[test]
fn switching_off_deletes_the_real_helper_s_files_and_on_again_starts_from_an_empty_index() {
    let tmp = tempfile::tempdir().unwrap();
    let events = tmp.path().join("Documents").join("Arvid").join("events");
    let dir = tmp.path().join("app-data").join("index");
    crate::index::prepare_index_dir(&dir).unwrap();
    let index = dir.join("meetings.sqlite");
    let logs = tmp.path().join("Documents").join("Arvid").join("logs");
    let launch = Launch { program: crate::index::helper_path(), events, index: index.clone(), logs, version: bundle_version() };
    let sup = Supervisor::new(launch, Arc::new(ProcessSpawner), Arc::new(SystemClock::new()), Box::new(|_| {}), Box::new(|_, _| {}));
    sup.start();
    eventually("the real helper runs", || sup.state() == SupState::Running);
    assert_eq!(sup.request("status", None, QUERY_WAIT).unwrap()["opened"], json!("created"));
    assert!(index.is_file() && dir.join("vectors.sqlite").is_file());
    assert_eq!(sup.switch_off(), Ok(()));
    for name in INDEX_FILES {
        assert!(!dir.join(name).exists(), "{name} is still there");
    }
    assert!(dir.is_dir(), "the index folder itself was deleted");
    sup.switch_on();
    eventually("the real helper runs again", || sup.state() == SupState::Running);
    let status = sup.request("status", None, QUERY_WAIT).unwrap();
    assert_eq!(
        (status["opened"].clone(), status["meetings"].clone(), status["events_read"].clone()),
        (json!("created"), json!(0), json!(false)),
        "on again: a new, empty index and nothing read yet (the next scan reads every meeting)"
    );
    assert!(index.is_file() && dir.join("vectors.sqlite").is_file(), "on again made both files again");
    sup.stop();
    assert!(!tmp.path().join("Documents").exists(), "turning the index off and on touched the meetings");
}

#[test]
fn index_files_left_behind_are_deleted_when_the_switch_is_found_off_at_launch() {
    let (_tmp, dir, r) = rig_in_temp(Behaviour::default());
    for name in INDEX_FILES {
        std::fs::write(dir.join(name), b"x").unwrap();
    }
    std::fs::write(dir.join("meetings.sqlite.bak"), b"keep").unwrap();
    r.sup.start_with(false);
    assert_eq!(r.sup.state(), SupState::Off);
    for name in INDEX_FILES {
        assert!(!dir.join(name).exists(), "{name} was left with the switch off");
    }
    assert!(dir.join("meetings.sqlite.bak").is_file(), "a file that is not one of the six was deleted");
    assert_eq!(r.spawner.spawn_count(), 0);
}

#[test]
fn two_switch_changes_close_together_run_one_after_the_other() {
    let (_tmp, _dir, r) =
        rig_in_temp(Behaviour { exits_on_eof: false, gone_after_kill: Some(0), ..Behaviour::default() });
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == SupState::Running);
    let sup = r.sup.clone();
    let on = std::thread::spawn(move || {
        eventually("the off has begun", || sup.state() == SupState::Off);
        crate::index::settings_set(Some(&sup), crate::panel::MAIN_LABEL, true, |_| Ok(()))
    });
    let off = crate::index::settings_set(Some(&r.sup), crate::panel::MAIN_LABEL, false, |_| Ok(()));
    let on = on.join().unwrap();
    assert!(off.is_ok() && on.is_ok(), "{off:?} {on:?}");
    let logs = r.logs();
    let deleted = logs.iter().position(|l| l.starts_with("index: deleted")).expect("no delete line");
    let started = logs.iter().rposition(|l| l == "index: started").unwrap();
    assert!(started > deleted, "the on started a helper while the off was still stopping and deleting: {logs:?}");
    assert_eq!(r.sup.state(), SupState::Running);
}

/// A fake clock whose first back-off sleep (500 ms or more) first runs a hook on the sleeping thread.
#[derive(Default)]
struct HookClock {
    now: std::sync::Mutex<Duration>,
    hook: std::sync::Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl Clock for HookClock {
    fn now(&self) -> Duration {
        *self.now.lock().unwrap()
    }
    fn sleep(&self, d: Duration) {
        if d >= crate::index::RESTART_DELAYS[0] {
            let hook = self.hook.lock().unwrap().take();
            if let Some(hook) = hook {
                hook();
            }
        }
        *self.now.lock().unwrap() += d;
        std::thread::sleep(Duration::from_micros(500));
    }
}

#[test]
fn a_stop_or_a_switch_off_during_the_restart_back_off_starts_nothing() {
    for off in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let clock = Arc::new(HookClock::default());
        let spawner = Arc::new(crate::index_fake::FakeSpawner::new(Some(Behaviour::default())));
        let launch = Launch {
            program: PROGRAM.into(),
            events: EVENTS.into(),
            index: tmp.path().join("meetings.sqlite"),
            logs: LOGS.into(),
            version: VERSION.into(),
        };
        let sup = Supervisor::new(launch, spawner.clone(), clock.clone(), Box::new(|_| {}), Box::new(|_, _| {}));
        let s = sup.clone();
        *clock.hook.lock().unwrap() = Some(Box::new(move || {
            if off {
                let _ = s.switch_off();
            } else {
                s.stop();
            }
        }));
        sup.start();
        eventually("the helper runs", || sup.state() == SupState::Running);
        spawner.proc(0).exit();
        let want = if off { SupState::Off } else { SupState::Stopping };
        eventually("the stop landed inside the back-off", || clock.hook.lock().unwrap().is_none());
        for _ in 0..50 {
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(spawner.spawn_count(), 1, "the restart rule started a helper after a deliberate stop (off={off})");
        assert_eq!(sup.state(), want);
    }
}

#[test]
fn a_request_waiting_when_the_switch_goes_off_answers_off() {
    let (_tmp, _dir, r) = rig_in_temp(Behaviour { answers: false, ..Behaviour::default() });
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == SupState::Running);
    let sup = r.sup.clone();
    let waiting = std::thread::spawn(move || sup.request("scan", None, Duration::from_secs(300)));
    eventually("the helper got the scan", || r.spawner.last().methods() == vec!["scan".to_string()]);
    assert_eq!(r.sup.switch_off(), Ok(()));
    let err = waiting.join().unwrap().unwrap_err();
    assert_eq!(err, IndexError { code: OFF, message: "off".into(), data: None });
}

#[test]
fn the_64_kb_limit_counts_the_whole_line_with_its_line_break() {
    let r = started(Behaviour::default());
    let envelope = json!({"jsonrpc": "2.0", "id": 1, "method": "search", "params": {"q": ""}}).to_string().len() + 1;
    let fits = MAX_REQUEST_BYTES - envelope;
    let over = ask(&r, "search", Some(json!({"q": "a".repeat(fits + 1)}))).err().map(|e| (e.code, e.message));
    assert_eq!(over, Some((-32001, "request_too_large".to_string())), "a line one byte over the limit");
    assert!(r.spawner.last().methods().is_empty(), "a line one byte over the limit reached the helper");
    let sent = ask(&r, "search", Some(json!({"q": "a".repeat(fits)})));
    assert_eq!(sent.unwrap()["method"], "search", "a line of exactly 64 KiB with its line break was refused");
}
