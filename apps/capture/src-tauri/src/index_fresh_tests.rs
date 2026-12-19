//! Arvid keeps its meeting index fresh for the AI tools, with no timer: while "Index my meetings" is on, Arvid asks
//! its helper for one `scan` once after it starts it (`start_with(true)`) and once each time the main window says a
//! meeting ended (`index_fresh_scan`); never two at once, never while the helper is off, not started, restarting,
//! unavailable or stopping, and never waiting for the answer on the caller's thread. An ask that finds a scan or a
//! rebuild already waiting is skipped and remembered, once however many come, and made when that one ends, so a
//! meeting that ends during a scan is still indexed; a stop or an off drops it. Each ask leaves one
//! `index: fresh_scan why=<launch|meeting_end> …` line with counts, milliseconds and codes only. The helper is a
//! fake and the clock a fake one (`index_fake.rs`). Wired from `lib.rs` as `#[cfg(test)] mod index_fresh_tests;`.

use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::index::{fresh_scan_call, Clock, Fresh, SupState, Why, OFF, POLL, SCAN_WAIT, UNAVAILABLE};
use crate::index_fake::{eventually, rig, Behaviour, Rig};

/// What the helper's `scan` answers (aidxa's shape).
fn scan_result() -> Value {
    json!({"seen": 3, "added": 1, "changed": 1, "removed": 0, "unchanged": 1, "failed": 0, "changed_during_read": 0, "ms": 12})
}

fn answering() -> Behaviour {
    Behaviour { result_for: Some(("scan".into(), scan_result())), ..Behaviour::default() }
}

fn silent() -> Behaviour {
    Behaviour { answers: false, ..Behaviour::default() }
}

fn started(b: Behaviour) -> Rig {
    let r = rig(Some(b));
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == SupState::Running);
    r
}

fn fresh_lines(r: &Rig) -> Vec<String> {
    r.logs().into_iter().filter(|l| l.starts_with("index: fresh_scan ")).collect()
}

/// The helper (a silent fake) answers its `n`th request (from 0) with `scan_result()`, as a real helper would.
fn answer(r: &Rig, n: usize) {
    let p = r.spawner.last();
    let id = p.requests.lock().unwrap()[n]["id"].clone();
    let line = json!({"jsonrpc": "2.0", "id": id, "result": scan_result()}).to_string();
    assert!(p.write_line(&line), "the fake helper's stdout is closed");
}

fn polls(r: &Rig, n: usize) {
    for _ in 0..n {
        r.clock.sleep(POLL);
    }
}

fn digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

/// Which of the three forms a fresh-scan line has (`ok` with `scan_result()`'s counts, `error`, `skipped`), or `None`.
fn form(line: &str) -> Option<&'static str> {
    let rest = line.strip_prefix("index: fresh_scan why=")?;
    let (why, rest) = rest.split_once(' ')?;
    if why != "launch" && why != "meeting_end" {
        return None;
    }
    if let Some(word) = rest.strip_prefix("skipped=") {
        let words = ["off", "not_started", "restarting", "unavailable", "stopping", "running"];
        return words.contains(&word).then_some("skipped");
    }
    if let Some(rest) = rest.strip_prefix("error=") {
        let (code, ms) = rest.split_once(" ms=")?;
        let code_ok = digits(code) || code.strip_prefix('-').is_some_and(digits);
        return (code_ok && digits(ms)).then_some("error");
    }
    let (ms, counts) = rest.strip_prefix("ms=")?.split_once(' ')?;
    (digits(ms) && counts == "seen=3 added=1 changed=1 removed=0 failed=0").then_some("ok")
}

#[test]
fn at_launch_with_indexing_on_the_helper_is_asked_for_one_scan_and_nothing_more_on_no_timer() {
    let r = rig(Some(answering()));
    r.sup.start_with(true);
    eventually("the launch scan reached the helper", || r.spawner.last().methods() == vec!["scan".to_string()]);
    eventually("the launch scan's answer was logged", || {
        fresh_lines(&r).iter().any(|l| l.starts_with("index: fresh_scan why=launch ms=") && form(l) == Some("ok"))
    });
    assert_eq!(r.spawner.spawn_count(), 1);
    assert_eq!(r.spawner.last().requests.lock().unwrap()[0].get("params"), None, "the scan carries no params");
    // No timer: an hour on the supervisor's clock, then steps on it, asks nothing more.
    r.clock.set(r.clock.get() + Duration::from_secs(3600));
    for _ in 0..200 {
        r.clock.sleep(POLL);
    }
    assert_eq!(r.spawner.last().methods(), vec!["scan"], "the helper was asked again with no meeting ending");
    assert_eq!(fresh_lines(&r).len(), 1, "{:?}", fresh_lines(&r));
}

#[test]
fn at_launch_with_indexing_off_nothing_is_started_and_a_meeting_end_asks_nothing() {
    let r = rig(Some(answering()));
    r.sup.start_with(false);
    assert_eq!(r.sup.fresh_scan(Why::MeetingEnd), Fresh::Skipped("off"));
    for _ in 0..100 {
        r.clock.sleep(POLL);
    }
    assert_eq!((r.sup.state(), r.spawner.spawn_count()), (SupState::Off, 0));
    assert_eq!(fresh_lines(&r), vec!["index: fresh_scan why=meeting_end skipped=off".to_string()]);
}

#[test]
fn a_fresh_scan_is_skipped_while_the_helper_is_not_started_stopping_or_unavailable() {
    let r = rig(Some(answering()));
    assert_eq!(r.sup.fresh_scan(Why::MeetingEnd), Fresh::Skipped("not_started"));
    assert_eq!(r.spawner.spawn_count(), 0, "a fresh scan started the helper");
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == SupState::Running);
    r.sup.stop();
    assert_eq!(r.sup.fresh_scan(Why::MeetingEnd), Fresh::Skipped("stopping"));
    assert!(r.spawner.last().methods().is_empty(), "a stopped helper was asked {:?}", r.spawner.last().methods());
    let down = rig(None);
    down.sup.start();
    eventually("the helper is unavailable", || down.sup.state() == SupState::Unavailable);
    assert_eq!(down.sup.fresh_scan(Why::MeetingEnd), Fresh::Skipped("unavailable"));
    // A launch whose helper cannot be started skips its scan, and nothing asks later.
    let failing = rig(None);
    failing.sup.start_with(true);
    eventually("the helper is unavailable", || failing.sup.state() == SupState::Unavailable);
    let lines = fresh_lines(&failing);
    assert!(
        lines == ["index: fresh_scan why=launch skipped=restarting"] || lines == ["index: fresh_scan why=launch skipped=unavailable"],
        "{lines:?}"
    );
    assert!(failing.spawner.procs.lock().unwrap().is_empty());
}

#[test]
fn two_fresh_scans_never_run_at_once_and_a_stop_ends_the_one_that_waits() {
    let r = started(silent());
    assert_eq!(r.sup.fresh_scan(Why::MeetingEnd), Fresh::Asked);
    eventually("the scan reached the helper", || r.spawner.last().methods().len() == 1);
    assert_eq!(r.sup.fresh_scan(Why::MeetingEnd), Fresh::Skipped("running"));
    assert_eq!(r.sup.fresh_scan(Why::Launch), Fresh::Skipped("running"));
    polls(&r, 50);
    assert_eq!(r.spawner.last().methods(), vec!["scan"], "a second scan reached the helper");
    // The first one's answer: the asks it skipped are made up by exactly one more scan, and nothing after that one.
    answer(&r, 0);
    eventually("one follow-up scan reached the helper", || r.spawner.last().methods().len() == 2);
    answer(&r, 1);
    eventually("the follow-up's answer was logged", || fresh_lines(&r).iter().filter(|l| form(l) == Some("ok")).count() == 2);
    polls(&r, 100);
    assert_eq!(r.spawner.last().methods(), vec!["scan", "scan"], "a third scan with no new ask");
    assert_eq!(r.sup.fresh_scan(Why::MeetingEnd), Fresh::Asked);
    eventually("the third ask reached the helper", || r.spawner.last().methods().len() == 3);
    r.sup.stop();
    let ended = format!("index: fresh_scan why=meeting_end error={UNAVAILABLE} ms=");
    eventually("the waiting scan ended with the stop and was logged", || {
        fresh_lines(&r).iter().any(|l| l.starts_with(&ended) && form(l) == Some("error"))
    });
}

#[test]
fn asks_during_one_scan_are_made_up_by_one_follow_up_and_a_stop_or_an_off_drops_it() {
    // Three meeting ends during one scan: one follow-up, then nothing.
    let r = started(silent());
    assert_eq!(r.sup.fresh_scan(Why::MeetingEnd), Fresh::Asked);
    eventually("the scan reached the helper", || r.spawner.last().methods().len() == 1);
    for _ in 0..3 {
        assert_eq!(r.sup.fresh_scan(Why::MeetingEnd), Fresh::Skipped("running"));
    }
    answer(&r, 0);
    eventually("the follow-up reached the helper", || r.spawner.last().methods().len() == 2);
    answer(&r, 1);
    eventually("the follow-up's answer was logged", || fresh_lines(&r).iter().filter(|l| form(l) == Some("ok")).count() == 2);
    polls(&r, 100);
    assert_eq!(r.spawner.last().methods(), vec!["scan", "scan"], "three asks during one scan made more than one follow-up");
    let skips = fresh_lines(&r).iter().filter(|l| l.as_str() == "index: fresh_scan why=meeting_end skipped=running").count();
    assert_eq!(skips, 3, "{:?}", fresh_lines(&r));
    r.sup.stop();

    // A stop while one is remembered: the waiting scan ends, the follow-up is dropped with one line, nothing is sent.
    let s = started(silent());
    assert_eq!(s.sup.fresh_scan(Why::MeetingEnd), Fresh::Asked);
    eventually("the scan reached the helper", || s.spawner.last().methods().len() == 1);
    assert_eq!(s.sup.fresh_scan(Why::MeetingEnd), Fresh::Skipped("running"));
    s.sup.stop();
    eventually("the dropped follow-up was logged", || fresh_lines(&s).len() == 3);
    polls(&s, 100);
    let lines = fresh_lines(&s);
    assert_eq!(lines.len(), 3, "{lines:?}");
    assert_eq!(lines[0], "index: fresh_scan why=meeting_end skipped=running");
    assert!(lines[1].starts_with(&format!("index: fresh_scan why=meeting_end error={UNAVAILABLE} ms=")), "{lines:?}");
    assert_eq!(lines[2], "index: fresh_scan why=meeting_end skipped=stopping");
    assert_eq!(s.spawner.last().methods(), vec!["scan"]);

    // An off while one is remembered: dropped too, so after on again the screen's next scan is followed by nothing.
    let o = started(silent());
    assert_eq!(o.sup.fresh_scan(Why::MeetingEnd), Fresh::Asked);
    eventually("the scan reached the helper", || o.spawner.last().methods().len() == 1);
    assert_eq!(o.sup.fresh_scan(Why::MeetingEnd), Fresh::Skipped("running"));
    assert_eq!(o.sup.switch_off(), Ok(()));
    eventually("the dropped follow-up was logged", || fresh_lines(&o).len() == 3);
    let lines = fresh_lines(&o);
    assert!(lines[1].starts_with(&format!("index: fresh_scan why=meeting_end error={OFF} ms=")), "{lines:?}");
    assert_eq!(lines[2], "index: fresh_scan why=meeting_end skipped=off");
    o.spawner.plan.lock().unwrap().push_back(Some(answering()));
    o.sup.switch_on();
    eventually("the helper runs again", || o.sup.state() == SupState::Running);
    assert_eq!(o.spawner.spawn_count(), 2);
    o.sup.request("scan", None, SCAN_WAIT).unwrap();
    polls(&o, 100);
    assert_eq!(o.spawner.last().methods(), vec!["scan"], "a follow-up from before the off reached the new helper");
    assert_eq!(fresh_lines(&o).len(), 3, "{:?}", fresh_lines(&o));
    o.sup.stop();
}

#[test]
fn after_its_answer_or_its_error_the_next_fresh_scan_goes_to_the_helper() {
    let r = started(answering());
    assert_eq!(r.sup.fresh_scan(Why::MeetingEnd), Fresh::Asked);
    eventually("the first answer was logged", || fresh_lines(&r).iter().any(|l| form(l) == Some("ok")));
    assert_eq!(r.sup.fresh_scan(Why::MeetingEnd), Fresh::Asked, "the mark outlived the answer");
    eventually("both answers were logged", || fresh_lines(&r).iter().filter(|l| form(l) == Some("ok")).count() == 2);
    assert_eq!(r.spawner.last().methods(), vec!["scan", "scan"]);
    let busy = json!({"code": -32004, "message": "busy"});
    let b = started(Behaviour { error_for: Some(("scan".into(), busy)), ..Behaviour::default() });
    assert_eq!(b.sup.fresh_scan(Why::MeetingEnd), Fresh::Asked);
    eventually("the error was logged", || {
        fresh_lines(&b).iter().any(|l| l.starts_with("index: fresh_scan why=meeting_end error=-32004 ms=") && form(l) == Some("error"))
    });
    assert_eq!(b.sup.fresh_scan(Why::MeetingEnd), Fresh::Asked, "the mark outlived the error");
    eventually("the helper got both", || b.spawner.last().methods().len() == 2);
    assert!(fresh_lines(&b).iter().all(|l| !l.contains("skipped=")), "{:?}", fresh_lines(&b));
}

#[test]
fn a_fresh_scan_is_skipped_while_the_meetings_screen_s_scan_or_a_rebuild_waits() {
    for method in ["scan", "rebuild"] {
        let r = started(silent());
        let sup = r.sup.clone();
        let waiting = std::thread::spawn(move || sup.request(method, None, SCAN_WAIT));
        eventually("the screen's request reached the helper", || r.spawner.last().methods() == vec![method.to_string()]);
        assert_eq!(r.sup.fresh_scan(Why::MeetingEnd), Fresh::Skipped("running"), "while a {method} waits");
        polls(&r, 50);
        assert_eq!(r.spawner.last().methods(), vec![method.to_string()], "a fresh scan reached the helper beside a {method}");
        // The screen's answer: exactly one follow-up scan, and nothing after its answer.
        answer(&r, 0);
        assert!(waiting.join().unwrap().is_ok(), "the screen's {method} was not answered");
        eventually("one follow-up after the screen's request", || r.spawner.last().methods().len() == 2);
        answer(&r, 1);
        eventually("the follow-up's answer was logged", || fresh_lines(&r).iter().any(|l| form(l) == Some("ok")));
        polls(&r, 100);
        assert_eq!(r.spawner.last().methods(), vec![method.to_string(), "scan".to_string()], "after the screen's {method}");
        r.sup.stop();
    }
    // Once the screen's scan is answered, the next meeting end goes again.
    let r = started(answering());
    r.sup.request("scan", None, SCAN_WAIT).unwrap();
    assert_eq!(r.sup.fresh_scan(Why::MeetingEnd), Fresh::Asked);
    eventually("the helper got the screen's scan and the fresh one", || r.spawner.last().methods() == vec!["scan", "scan"]);
}

#[test]
fn neither_the_launch_nor_a_meeting_end_waits_for_the_helper_s_answer() {
    let r = rig(Some(silent()));
    let t0 = Instant::now();
    r.sup.start_with(true);
    assert!(t0.elapsed() < Duration::from_secs(1), "the launch waited for its scan");
    eventually("the launch scan reached the helper", || r.spawner.last().methods() == vec!["scan".to_string()]);
    r.sup.stop();
    let m = started(silent());
    let t1 = Instant::now();
    assert_eq!(m.sup.fresh_scan(Why::MeetingEnd), Fresh::Asked);
    assert!(t1.elapsed() < Duration::from_secs(1), "a meeting end waited for its scan");
    m.sup.stop();
}

#[test]
fn fresh_scan_lines_carry_the_reason_counts_milliseconds_and_codes_never_a_path() {
    let r = rig(Some(answering()));
    r.sup.start_with(true);
    eventually("the launch answer", || fresh_lines(&r).iter().any(|l| form(l) == Some("ok")));
    assert_eq!(r.sup.fresh_scan(Why::MeetingEnd), Fresh::Asked);
    eventually("its answer", || fresh_lines(&r).iter().filter(|l| form(l) == Some("ok")).count() == 2);
    r.sup.stop();
    assert_eq!(r.sup.fresh_scan(Why::MeetingEnd), Fresh::Skipped("stopping"));
    let lines = fresh_lines(&r);
    assert!(lines.iter().any(|l| l.starts_with("index: fresh_scan why=launch ms=")), "{lines:?}");
    assert!(lines.iter().any(|l| l.starts_with("index: fresh_scan why=meeting_end ms=")), "{lines:?}");
    assert!(lines.contains(&"index: fresh_scan why=meeting_end skipped=stopping".to_string()), "{lines:?}");
    for line in &lines {
        assert!(form(line).is_some(), "a fresh-scan line in another form: {line}");
    }
    for line in r.logs() {
        for word in ["/home/kari", "Documents", "meetings.sqlite", "kari", "events"] {
            assert!(!line.contains(word), "a log line carries {word:?}: {line}");
        }
    }
}

#[test]
fn the_command_asks_for_the_main_window_only_and_before_setup_answers_restarting() {
    let r = started(answering());
    for label in ["panel", "detect", "Main", ""] {
        let err = fresh_scan_call(Some(&r.sup), label).unwrap_err();
        assert_eq!((err.code, err.message.as_str()), (-32009, "wrong_window"), "{label:?}");
    }
    for _ in 0..50 {
        r.clock.sleep(POLL);
    }
    assert!(r.spawner.last().methods().is_empty(), "a refused window reached the helper");
    let early = fresh_scan_call(None, "main").unwrap_err();
    assert_eq!((early.code, early.message.as_str()), (-32006, "restarting"));
    assert_eq!(fresh_scan_call(Some(&r.sup), "main"), Ok(Fresh::Asked));
    eventually("the meeting end's scan was answered and logged", || {
        fresh_lines(&r).iter().any(|l| l.starts_with("index: fresh_scan why=meeting_end ms=") && form(l) == Some("ok"))
    });
}

#[test]
fn the_command_is_registered_once_and_the_fresh_scan_waits_only_on_the_supervisor_s_clock() {
    let lib = include_str!("lib.rs");
    assert_eq!(lib.matches("            index::index_fresh_scan,\n").count(), 1, "generate_handler! lists index_fresh_scan once");
    let fresh = include_str!("index/fresh.rs");
    assert_eq!(fresh.matches("pub async fn index_fresh_scan(").count(), 1, "index_fresh_scan is an async command");
    assert_eq!(fresh.matches("#[tauri::command]").count(), 1);
    assert!(fresh.contains("tauri::async_runtime::spawn_blocking"), "the command never runs on an async worker");
    for word in ["thread::sleep", "recv_timeout", "Instant::now", "println!", "dbg!"] {
        assert!(!fresh.contains(word), "index/fresh.rs holds {word}");
    }
}

#[test]
fn after_the_meetings_screen_s_scan_or_rebuild_fails_or_times_out_the_next_fresh_scan_goes_to_the_helper() {
    for method in ["scan", "rebuild"] {
        // The helper's error answer.
        let busy = json!({"code": -32004, "message": "busy"});
        let e = started(Behaviour { error_for: Some((method.into(), busy)), ..Behaviour::default() });
        assert!(e.sup.request(method, None, SCAN_WAIT).is_err(), "the screen's {method} was not refused");
        assert_eq!(e.sup.fresh_scan(Why::MeetingEnd), Fresh::Asked, "the count outlived the screen's failed {method}");
        e.sup.stop();
        // The screen's own wait running out.
        let t = started(silent());
        let err = t.sup.request(method, None, POLL).unwrap_err();
        assert_eq!(err.message, "timeout", "the screen's {method}");
        assert_eq!(t.sup.fresh_scan(Why::MeetingEnd), Fresh::Asked, "the count outlived the screen's timed-out {method}");
        eventually("the fresh scan reached the helper", || t.spawner.last().methods() == vec![method.to_string(), "scan".to_string()]);
        t.sup.stop();
    }
}

/// A team fetch that changed the team area asks for one scan with its own word; with the switch off it is skipped like
/// any other ask.
#[test]
fn a_team_fetch_asks_one_scan_with_its_own_word() {
    let r = started(answering());
    assert_eq!(r.sup.fresh_scan(Why::Team), Fresh::Asked);
    eventually("the team's scan was answered and logged", || fresh_lines(&r).iter().any(|l| l.starts_with("index: fresh_scan why=team ms=")));
    r.sup.stop();
    let off = rig(Some(answering()));
    off.sup.start_with(false);
    assert_eq!(off.sup.fresh_scan(Why::Team), Fresh::Skipped("off"));
    assert_eq!(fresh_lines(&off), vec!["index: fresh_scan why=team skipped=off".to_string()]);
    assert!(include_str!("index/fresh.rs").contains("pub(crate) fn team_scan("), "the team area asks through one function");
}
