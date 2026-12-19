//! Arvid passes its index helper the team area with `--team` only by the switch rule: "Index my meetings" on and the
//! team state Connected, or lost while the area is kept (sign-in ended, not let in yet, cannot reach); never with team
//! meetings off, not connected, or after access ended. The helper is started with the rule's answer and, when the
//! answer changes, restarted with the new one and asked one scan; the same answer restarts nothing, and an index that
//! is off or stopping starts nothing. A team fetch's scan follows the rule first. The team state reaches the index in
//! one place (`team/status.rs`'s `announce`), and the index reads the team state and the area's path in one file
//! (`index/team_root.rs`); its log lines name no path. Every start with the team folder asks that the index folder,
//! which then holds colleagues' text, be left out of backups, through the team area's own exclusion; a failure is one
//! line and the helper runs on. Arvid's segment rule and the helper's agree on one table.
//! The helper is a fake and the clock a fake one (`index_fake.rs`). Its name starts with `index_`, the Windows job's
//! filter. Wired from `lib.rs` as `#[cfg(test)] mod index_team_tests;`.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::index::{leave_out, team_root_for, Fresh, SupState};
use crate::index_fake::{eventually, rig, Behaviour, Rig, EVENTS, INDEX, LOGS, VERSION};
use crate::team::connection::{Conn, Here};
use crate::team_area::backup::{command_for, Runner};

/// A made-up team area of the shape Arvid passes; its name carries a word no log line may hold.
const TEAM: &str = "/home/kari/app-data/com.example.arvid/zebrafinke-team";

fn here(email: Option<&str>) -> Here {
    Here { account: "acmearvidmeetings".into(), container: "meetings".into(), name: email.map(|_| "Kari Nordmann".to_string()), email: email.map(String::from) }
}

fn answering() -> Behaviour {
    let scan = json!({"seen": 0, "added": 0, "changed": 0, "removed": 0, "unchanged": 0, "failed": 0, "changed_during_read": 0, "ms": 1});
    Behaviour { result_for: Some(("scan".into(), scan)), ..Behaviour::default() }
}

/// The arguments of the `n`th start (from 0).
fn args(r: &Rig, n: usize) -> Vec<String> {
    r.spawner.spawns.lock().unwrap()[n].1.iter().map(|a| a.to_string_lossy().into_owned()).collect()
}

fn plain() -> Vec<String> {
    ["--events", EVENTS, "--index", INDEX, "--logs", LOGS, "--arvid-version", VERSION].iter().map(|s| s.to_string()).collect()
}

fn with_team() -> Vec<String> {
    let mut a = plain();
    a.extend(["--team".to_string(), TEAM.to_string()]);
    a
}

/// A rig whose rule answers the team folder while `on` holds true.
fn ruled(on: &Arc<AtomicBool>) -> Rig {
    let r = rig(Some(answering()));
    let on = on.clone();
    r.sup.set_team_root(Arc::new(move || on.load(Ordering::SeqCst).then(|| PathBuf::from(TEAM))));
    r
}

fn running(r: &Rig) {
    eventually("the helper runs", || r.sup.state() == SupState::Running);
}

/// A backup runner that keeps every program and argument it was asked to run and answers `ok`.
struct Asked {
    ok: bool,
    calls: Mutex<Vec<(String, Vec<String>)>>,
}

impl Runner for Asked {
    fn run(&self, program: &str, args: &[OsString]) -> bool {
        let args = args.iter().map(|a| a.to_string_lossy().into_owned()).collect();
        self.calls.lock().unwrap().push((program.to_string(), args));
        self.ok
    }
}

impl Asked {
    fn calls(&self) -> Vec<(String, Vec<String>)> {
        self.calls.lock().unwrap().clone()
    }
}

/// The index's folder in the rigs: the folder `INDEX` is in.
fn index_folder() -> PathBuf {
    Path::new(INDEX).parent().unwrap().to_path_buf()
}

/// A file's own code, without its tests.
fn prod(text: &str) -> &str {
    text.split_once(concat!("#[cfg(test)]\n", "mod tests {")).map_or(text, |(p, _)| p)
}

/// The body of the top-level `fn <name>(` in `src`, up to its closing brace at the start of a line.
fn body<'a>(src: &'a str, name: &str) -> &'a str {
    let rest = src.split_once(&format!("fn {name}(")).unwrap_or_else(|| panic!("no fn {name}")).1;
    rest.split_once("\n}\n").expect("the function ends at a closing brace").0
}

/// Every Rust file directly in `src/<dir>/`, as (`<dir>/<file>`, its own code), sorted.
fn files_in(dir: &str) -> Vec<(String, String)> {
    let at = format!("{}/src/{dir}", env!("CARGO_MANIFEST_DIR"));
    let mut out = vec![];
    for e in std::fs::read_dir(&at).unwrap() {
        let p = e.unwrap().path();
        if p.extension().is_some_and(|x| x == "rs") {
            let text = std::fs::read_to_string(&p).unwrap();
            out.push((format!("{dir}/{}", p.file_name().unwrap().to_string_lossy()), prod(&text).to_string()));
        }
    }
    out.sort();
    out
}

#[test]
fn the_team_folder_goes_to_the_helper_only_by_the_switch_rule() {
    let area = Some(PathBuf::from(TEAM));
    let on = Conn::Connected(here(Some("kari@example.com")));
    let refused = Conn::Lost(here(Some("kari@example.com")));
    let signed_out = Conn::Lost(here(None));
    assert_eq!(team_root_for(true, &Conn::Off, false, area.clone()), None, "team meetings off");
    assert_eq!(team_root_for(true, &Conn::NotConnected, false, area.clone()), None, "not connected");
    assert_eq!(team_root_for(true, &on, false, area.clone()), area, "connected");
    assert_eq!(team_root_for(true, &refused, false, area.clone()), area, "not let in yet or cannot reach: the area is kept");
    assert_eq!(team_root_for(true, &signed_out, false, area.clone()), area, "the team sign-in ended: the area is kept");
    assert_eq!(team_root_for(true, &refused, true, area.clone()), None, "access ended: the area is gone");
    assert_eq!(team_root_for(true, &on, true, area.clone()), None, "an ended record always wins");
    for conn in [&Conn::Off, &Conn::NotConnected, &on, &refused, &signed_out] {
        assert_eq!(team_root_for(false, conn, false, area.clone()), None, "Index my meetings off: {conn:?}");
        assert_eq!(team_root_for(true, conn, false, None), None, "no area path: {conn:?}");
    }
}

#[test]
fn the_helper_starts_with_the_team_folder_last_and_only_when_given_one() {
    let r = ruled(&Arc::new(AtomicBool::new(true)));
    r.sup.start();
    running(&r);
    assert_eq!(args(&r, 0), with_team());
    r.sup.stop();
    let r = ruled(&Arc::new(AtomicBool::new(false)));
    r.sup.start();
    running(&r);
    assert_eq!(args(&r, 0), plain());
    r.sup.stop();
    let r = rig(Some(answering()));
    r.sup.start();
    running(&r);
    assert_eq!(args(&r, 0), plain(), "no rule: never a team folder");
    r.sup.stop();
}

#[test]
fn a_changed_answer_restarts_the_helper_once_and_asks_one_scan() {
    let on = Arc::new(AtomicBool::new(false));
    let r = ruled(&on);
    r.sup.start();
    running(&r);
    assert!(!r.sup.follow_team(), "the same answer: nothing restarts");
    assert_eq!(r.spawner.spawn_count(), 1);
    on.store(true, Ordering::SeqCst);
    assert!(r.sup.follow_team(), "the answer changed");
    eventually("started again with the team folder and asked one scan", || {
        r.spawner.spawn_count() == 2 && r.sup.state() == SupState::Running && r.spawner.proc(1).methods() == ["scan"]
    });
    assert_eq!(args(&r, 1), with_team());
    assert!(r.spawner.proc(0).exited.load(Ordering::SeqCst), "the helper before was ended");
    assert!(!r.sup.follow_team(), "the same answer again: nothing");
    on.store(false, Ordering::SeqCst);
    assert!(r.sup.follow_team());
    eventually("started again without it and asked one scan", || r.spawner.spawn_count() == 3 && r.spawner.proc(2).methods() == ["scan"]);
    assert_eq!(args(&r, 2), plain());
    r.sup.stop();
    let lines: Vec<String> = r.logs().into_iter().filter(|l| l.starts_with("index: team_root ")).collect();
    assert_eq!(lines, ["index: team_root changed on=true", "index: team_root changed on=false"]);
    for l in r.logs() {
        assert!(!l.contains("zebrafinke") && !l.contains("/home/kari"), "a path in the index's log: {l}");
    }
}

#[test]
fn nothing_follows_while_the_index_is_off_or_stopping() {
    let on = Arc::new(AtomicBool::new(true));
    let r = ruled(&on);
    r.sup.start_with(false);
    assert_eq!(r.sup.state(), SupState::Off);
    assert!(!r.sup.follow_team(), "the index is off");
    assert_eq!(r.spawner.spawn_count(), 0);
    r.sup.switch_on();
    running(&r);
    assert_eq!(args(&r, 0), with_team(), "on again: started by the rule");
    r.sup.stop();
    on.store(false, Ordering::SeqCst);
    assert!(!r.sup.follow_team(), "stopping: nothing starts");
    assert_eq!(r.spawner.spawn_count(), 1);
}

#[test]
fn a_team_change_asks_one_scan_whether_or_not_the_helper_restarted() {
    let on = Arc::new(AtomicBool::new(true));
    let r = ruled(&on);
    r.sup.start();
    running(&r);
    assert_eq!(r.sup.team_changed(), Fresh::Asked);
    eventually("one scan of the same helper", || r.spawner.proc(0).methods() == ["scan"]);
    assert_eq!(r.spawner.spawn_count(), 1, "the same answer: no restart");
    on.store(false, Ordering::SeqCst);
    assert_eq!(r.sup.team_changed(), Fresh::Asked);
    eventually("restarted without the folder and asked one scan", || r.spawner.spawn_count() == 2 && r.spawner.proc(1).methods() == ["scan"]);
    assert_eq!(r.spawner.proc(0).methods(), ["scan"], "nothing more was asked of the helper before");
    r.sup.stop();
}

#[test]
fn the_index_folder_is_left_out_of_backups_whenever_the_helper_starts_with_the_team_folder() {
    let folder = index_folder();
    let one: Vec<(String, Vec<String>)> = command_for(&folder, std::env::consts::OS)
        .map(|(p, a)| vec![(p.to_string(), a.iter().map(|x| x.to_string_lossy().into_owned()).collect())])
        .unwrap_or_default();
    if std::env::consts::OS == "macos" {
        let want = vec![("tmutil".to_string(), vec!["addexclusion".to_string(), folder.to_string_lossy().into_owned()])];
        assert_eq!(one, want, "the index's folder, not its file, and no -p");
    }
    let on = Arc::new(AtomicBool::new(true));
    let r = ruled(&on);
    let asked = Arc::new(Asked { ok: true, calls: Mutex::new(vec![]) });
    let seen = asked.clone();
    r.sup.set_leave_out(Arc::new(move |dir: &Path| leave_out(&*seen, dir)));
    r.sup.start();
    running(&r);
    eventually("the exclusion asked once at a start with the team folder", || asked.calls() == one);
    on.store(false, Ordering::SeqCst);
    assert!(r.sup.follow_team());
    eventually("started again without it", || r.spawner.spawn_count() == 2 && r.sup.state() == SupState::Running);
    assert_eq!(asked.calls(), one, "a start without the team folder asks nothing");
    on.store(true, Ordering::SeqCst);
    assert!(r.sup.follow_team());
    let twice: Vec<(String, Vec<String>)> = one.iter().chain(one.iter()).cloned().collect();
    eventually("asked again at the next start with the team folder", || r.spawner.spawn_count() == 3 && asked.calls() == twice);
    r.sup.stop();
    assert!(r.logs().iter().all(|l| !l.contains("backup_exclusion")), "an exclusion that worked writes nothing");
}

#[test]
fn a_failed_backup_exclusion_is_one_line_and_the_helper_runs_on() {
    let r = ruled(&Arc::new(AtomicBool::new(true)));
    let dirs = Arc::new(Mutex::new(Vec::<PathBuf>::new()));
    let seen = dirs.clone();
    r.sup.set_leave_out(Arc::new(move |dir: &Path| {
        seen.lock().unwrap().push(dir.to_path_buf());
        false
    }));
    r.sup.start();
    running(&r);
    eventually("the failure is written", || r.logs().iter().any(|l| l == "index: team_root backup_exclusion=failed"));
    assert_eq!(*dirs.lock().unwrap(), [index_folder()], "asked once, for the index's folder");
    assert_eq!(args(&r, 0), with_team(), "the helper started with the team folder all the same");
    assert_eq!(r.sup.team_changed(), Fresh::Asked, "and answers");
    eventually("one scan of the running helper", || r.spawner.proc(0).methods() == ["scan"]);
    r.sup.stop();
    let failed: Vec<String> = r.logs().into_iter().filter(|l| l.contains("backup_exclusion")).collect();
    assert_eq!(failed, ["index: team_root backup_exclusion=failed"]);
    for l in r.logs() {
        assert!(!l.contains("zebrafinke") && !l.contains("/home/kari"), "a path in the index's log: {l}");
    }
}

#[test]
fn the_segment_rule_agrees_with_the_index_helper_s() {
    let table: Value = serde_json::from_str(include_str!("../../index-helper/tests/golden/segment_rule.json")).unwrap();
    let cases = table.as_array().unwrap();
    assert!(cases.len() >= 40, "the table holds {} cases", cases.len());
    for c in cases {
        let times = c.get("times").and_then(Value::as_u64).unwrap_or(1) as usize;
        let name = c["name"].as_str().unwrap().repeat(times);
        assert_eq!(crate::meeting_storage::names::segment_ok(&name), c["ok"].as_bool().unwrap(), "{name:?}");
    }
}

#[test]
fn the_team_state_reaches_the_index_in_one_place_each_way() {
    let announce = body(prod(include_str!("team/status.rs")), "announce");
    assert!(announce.contains("crate::index::team_follow(app)"), "every change of the team state asks the index to follow");
    let team_to_index: Vec<String> = files_in("team").into_iter().filter(|(_, t)| t.contains("index::")).map(|(n, _)| n).collect();
    assert_eq!(team_to_index, ["team/status.rs"], "the team part reaches the index in one file");
    assert_eq!(prod(include_str!("team/status.rs")).matches("index::").count(), 1, "and once");
    let index = files_in("index");
    let to_team: Vec<&str> = index.iter().filter(|(_, t)| t.contains("team::")).map(|(n, _)| n.as_str()).collect();
    assert_eq!(to_team, ["index/team_root.rs"], "one file of the index reads the team state");
    let to_area: Vec<&str> = index.iter().filter(|(_, t)| t.contains("team_area::")).map(|(n, _)| n.as_str()).collect();
    assert_eq!(to_area, ["index/settings.rs", "index/team_root.rs"]);
    let root = prod(include_str!("index/team_root.rs"));
    for (at, _) in root.match_indices("team::") {
        assert!(root[at..].starts_with("team::connection::"), "index/team_root.rs reaches inside the team part: {}", root[at..].lines().next().unwrap_or(""));
    }
    for (at, _) in root.match_indices("team_area::") {
        let rest = &root[at..];
        assert!(
            rest.starts_with("team_area::app_io::area_dir(") || rest.starts_with("team_area::backup::"),
            "of the team area, only its path and its backup exclusion: {}",
            rest.lines().next().unwrap_or("")
        );
    }
    assert!(root.contains("team_area::backup::exclude("), "the index folder's exclusion is the team area's own, not a copy");
    assert_eq!(prod(include_str!("index/supervisor.rs")).matches("leave_out_index(").count(), 1, "every start goes through spawn_locked, which asks it");
    assert!(body(include_str!("index/fresh.rs"), "team_scan").contains("team_changed("), "a team fetch's scan follows the rule first");
}

#[test]
fn a_team_change_while_the_helper_restarts_asks_one_scan_once_it_runs_again() {
    let on = Arc::new(AtomicBool::new(false));
    let r = ruled(&on);
    r.sup.start();
    running(&r);
    assert_eq!(args(&r, 0), plain());
    // The team state changes while the helper has just died: the follow finds it restarting and does nothing.
    on.store(true, Ordering::SeqCst);
    r.spawner.proc(0).exit();
    eventually("started again with the team folder and asked one scan", || {
        r.spawner.spawn_count() == 2 && r.sup.state() == SupState::Running && r.spawner.proc(1).methods() == ["scan"]
    });
    assert_eq!(args(&r, 1), with_team());
    eventually("the scan answered and was written down", || {
        r.logs().iter().any(|l| l.starts_with("index: fresh_scan why=team ms="))
    });
    r.sup.stop();
    for l in r.logs() {
        assert!(!l.contains("zebrafinke") && !l.contains("/home/kari"), "a path in the index's log: {l}");
    }
}
