//! The team area's calls and its place in Arvid: what a call does in each team state, what Settings is told, that
//! every removal holds the pass lock, and which code may reach the team area and which it may reach. That a removal
//! stops a running pass is tried on the real pass in `team_area_fetch_tests.rs`. Wired from `lib.rs` as
//! `#[cfg(test)] mod team_area_wiring_tests;`.

use crate::team::connection::{Conn, Here};
use crate::team_area::area::Fetched;
use crate::team_area::steps::{meetings_due, step_for, view_of, AreaView, Step, MEETINGS_AGAIN_MS};

const KARI: &str = "kari@example.com";

fn here(email: Option<&str>) -> Here {
    Here { account: "acmearvidmeetings".into(), container: "meetings".into(), name: email.map(|_| "Kari Nordmann".to_string()), email: email.map(String::from) }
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

/// Every Rust file under `src/` but the tests and fakes, as (its path under `src/` with `/`, its own code).
fn sources() -> Vec<(String, String)> {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let mut out = vec![];
    let mut dirs = vec![std::path::PathBuf::from(root)];
    while let Some(d) = dirs.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                dirs.push(p);
                continue;
            }
            let rel = p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
            if !rel.ends_with(".rs") || rel.ends_with("_tests.rs") || rel.ends_with("_fake.rs") {
                continue;
            }
            let text = std::fs::read_to_string(&p).unwrap();
            out.push((rel, prod(&text).to_string()));
        }
    }
    assert!(out.len() > 100, "the walk found {} files", out.len());
    out
}

#[test]
fn each_team_state_decides_whether_to_fetch_keep_or_remove() {
    let on = Conn::Connected(here(Some(KARI)));
    let refused = Conn::Lost(here(Some(KARI)));
    let signed_out = Conn::Lost(here(None));
    assert_eq!(step_for(&Conn::Off, true, false), Step::Remove("off"), "team meetings off: an area left by an earlier build goes");
    assert_eq!(step_for(&Conn::Off, false, false), Step::Remove("off"));
    assert_eq!(step_for(&Conn::NotConnected, true, false), Step::Remove("not_connected"));
    for c in [&on, &refused, &signed_out] {
        assert_eq!(step_for(c, false, false), Step::Remove("index_off"), "{c:?}");
    }
    assert_eq!(step_for(&on, true, false), Step::Pass);
    assert_eq!(step_for(&refused, true, false), Step::Pass, "a storage refusal: the pass asks again and fetches nothing until a list works");
    assert_eq!(step_for(&refused, true, true), Step::Pass, "access ended: the pass removes the area first, then asks again");
    assert_eq!(step_for(&signed_out, true, false), Step::Keep, "the team sign-in ended: kept, nothing asked");
    assert_eq!(step_for(&signed_out, true, true), Step::Remove("access_ended"));
}

#[test]
fn settings_is_told_the_area_s_time_and_caps_only_where_team_meetings_are_set_up() {
    let f = Some(Fetched { at: 1_795_170_600_000, full: true });
    let on = Conn::Connected(here(Some(KARI)));
    assert_eq!(view_of(f, true, &on), AreaView { fetched_at: Some(1_795_170_600_000), full: true, index_off: false });
    assert_eq!(view_of(None, true, &on), AreaView { fetched_at: None, full: false, index_off: false }, "not fetched yet");
    assert_eq!(view_of(f, true, &Conn::Lost(here(None))), AreaView { fetched_at: Some(1_795_170_600_000), full: true, index_off: false }, "kept while the sign-in is renewed");
    assert_eq!(view_of(f, false, &on), AreaView { fetched_at: None, full: false, index_off: true }, "index off: Settings says why instead");
    for c in [Conn::Off, Conn::NotConnected] {
        for index_on in [true, false] {
            assert_eq!(view_of(f, index_on, &c), AreaView::default(), "{c:?}");
        }
    }
    let json = serde_json::to_value(view_of(f, true, &on)).unwrap();
    assert_eq!(json, serde_json::json!({ "fetchedAt": 1_795_170_600_000i64, "full": true, "indexOff": false }));
}

#[test]
fn every_team_area_command_is_admitted_first() {
    let src = prod(include_str!("team_area/mod.rs"));
    let commands: Vec<&str> = src.split("#[tauri::command]").skip(1).collect();
    assert_eq!(commands.len(), 2, "team_fetch and team_area_get");
    for c in &commands {
        let first = c.split_once("{\n").expect("a body").1.lines().next().unwrap_or("");
        assert!(first.contains("connection::allowed(direct_mode::on(), window.label())"), "the first line of {}", c.lines().find(|l| l.contains("fn ")).unwrap_or(""));
    }
    for name in ["pub async fn team_fetch(", "pub async fn team_area_get("] {
        assert!(src.contains(name), "{name}");
    }
    let lib = include_str!("lib.rs");
    for line in ["            team_area::team_fetch,\n", "            team_area::team_area_get,\n", ".manage(team_area::AreaState::default())"] {
        assert_eq!(lib.matches(line).count(), 1, "{line:?}");
    }
}

#[test]
fn the_team_area_names_only_the_shared_storage_pieces_the_team_s_door_and_two_index_calls() {
    let storage = [
        "meeting_storage::StorageState",
        "meeting_storage::list::",
        "meeting_storage::put::list_url",
        "meeting_storage::put::list_headers",
        "meeting_storage::put::name_url",
        "meeting_storage::put::classify",
        "meeting_storage::request::",
        "meeting_storage::http::send_get",
        "meeting_storage::names::",
        "meeting_storage::plan::allowed",
        "meeting_storage::plan::started_at",
        "meeting_storage::plan::MARKER",
        "meeting_storage::safe_code",
        "meeting_storage::own_names_here",
    ];
    let mut seen = 0;
    for (rel, text) in sources().into_iter().filter(|(r, _)| r.starts_with("team_area/")) {
        let first = |at: usize| text[at..].lines().next().unwrap_or("").to_string();
        for (at, _) in text.match_indices("meeting_storage::") {
            assert!(storage.iter().any(|a| text[at..].starts_with(a)), "{rel}: {}", first(at));
        }
        for (at, _) in text.match_indices("team::") {
            assert!(text[at..].starts_with("team::connection::") || text[at..].starts_with("team::refusal::Answer"), "{rel}: {}", first(at));
        }
        for (at, _) in text.match_indices("index::") {
            assert!(text[at..].starts_with("index::stored_enabled(") || text[at..].starts_with("index::team_scan("), "{rel}: {}", first(at));
        }
        seen += 1;
    }
    assert!(seen >= 12, "the walk found {seen} files of the team area");
}

#[test]
fn only_disconnect_the_index_switch_and_the_app_s_wiring_reach_the_team_area() {
    // The picture cache reads the area's records and is held to its own pieces in `team_pictures_wiring_tests.rs`.
    let mut callers: Vec<String> = sources()
        .into_iter()
        .filter(|(rel, text)| !rel.starts_with("team_area/") && !rel.starts_with("team_pictures/") && text.contains("team_area"))
        .map(|(rel, _)| rel)
        .collect();
    callers.sort();
    assert_eq!(
        callers,
        ["index/settings.rs", "index/team_root.rs", "lib.rs", "team/disconnect.rs"],
        "the uploader never calls the team area, the team part only to remove it, and the index for its path and its backup exclusion"
    );
    assert_eq!(include_str!("index/settings.rs").matches("team_area::").count(), 1, "one call: the area goes when the switch goes off");
}

#[test]
fn every_removal_holds_the_pass_lock_and_only_a_change_asks_a_fresh_scan() {
    let at = |b: &str, w: &str| b.find(w).unwrap_or_else(|| panic!("{w} missing"));
    let run = prod(include_str!("team_area/run.rs"));
    let remove = body(run, "remove_now");
    assert!(at(remove, "stop_then_lock(") < at(remove, "remove_area("), "remove_now: the lock first");
    let fetch = body(run, "fetch_now");
    assert!(at(fetch, "one_pass()") < at(fetch, "step_for(") && at(fetch, "one_pass()") < at(fetch, "fetch::pass("), "fetch_now: the lock before anything is decided");
    assert!(fetch.contains("changed") && run.matches("team_scan(").count() == 1, "one fresh scan, asked when something changed");
    assert!(body(run, "hold").contains("stop_then_lock("), "Disconnect's hold tells a running pass to stop");
    let disconnect = body(include_str!("team/commands.rs"), "team_disconnect");
    assert!(at(disconnect, "step(") < at(disconnect, "hold_passes(") && at(disconnect, "hold_passes(") < at(disconnect, "remove_all("), "Disconnect: the question, then the lock, then the removal");
    let removal = body(prod(include_str!("team/disconnect.rs")), "remove_all");
    assert!(at(removal, ".delete()") < at(removal, "team_area::") && at(removal, "team_area::") < at(removal, "join(FILE)"), "the item, then the team area, then the team file");
    let settings = body(include_str!("index/settings.rs"), "index_settings_set");
    let switched = body(prod(include_str!("team_area/run.rs")), "index_switched");
    assert!(settings.contains("index_switched(") && switched.contains("remove_now(") && switched.contains("\"index_off\""), "turning Index my meetings off removes the team area");
    assert!(prod(include_str!("team_area/app_io.rs")).contains("stop.load("), "a pass asks before each file whether a removal waits");
}

#[test]
fn turning_index_my_meetings_on_again_tells_settings_at_once() {
    let settings = body(include_str!("index/settings.rs"), "index_settings_set");
    assert!(settings.contains("team_area::run::index_switched("), "the switch reaches the team area on either answer");
    assert!(!settings.contains("!enabled"), "the call is made whichever way the switch went");
    let switched = body(prod(include_str!("team_area/run.rs")), "index_switched");
    let at = |w: &str| switched.find(w).unwrap_or_else(|| panic!("index_switched lacks {w}"));
    assert!(at("remove_now(") > 0 && at("announce(") > 0, "off removes the area; on tells the main window, so Settings stops saying the switch is off");
}

#[test]
fn access_ended_is_read_only_where_team_meetings_are_on() {
    let b = body(include_str!("team/connection.rs"), "ended");
    let at = |w: &str| b.find(w).unwrap_or_else(|| panic!("ended does not ask {w}"));
    assert!(at("direct_mode::on()") < at("record::load(") && at("switch::on(") < at("record::load("), "server mode and team meetings off answer false before the state file is read");
    assert!(b.contains("Case::AccessEnded"));
}

#[test]
fn the_fetch_reaches_the_storage_only_through_the_uploader_s_client() {
    for (rel, text) in sources().into_iter().filter(|(r, _)| r.starts_with("team_area/")) {
        for word in ["reqwest", "Client::", "tauri_plugin_http", ".bearer_auth("] {
            assert!(!text.contains(word), "{rel} sends on its own: {word}");
        }
    }
    let io = prod(include_str!("team_area/app_io.rs"));
    assert!(io.contains("meeting_storage::http::send_get("), "every request goes through client_for: no proxy on loopback, no redirect");
    assert!(io.contains("team::connection::token(") && io.contains("team::connection::report("), "the token and the refusal record are the team's");
}

#[test]
fn the_meetings_screen_s_ask_lists_again_only_more_than_a_minute_after_the_last_pass() {
    let end = 1_795_170_600_000_i64;
    assert_eq!(MEETINGS_AGAIN_MS, 60_000, "a minute");
    assert!(meetings_due(0, end), "no pass has ended since Arvid started");
    assert!(!meetings_due(end, end), "right after a pass");
    assert!(!meetings_due(end, end + MEETINGS_AGAIN_MS - 1), "just under a minute after");
    assert!(!meetings_due(end, end + MEETINGS_AGAIN_MS), "a minute after: still held back");
    assert!(meetings_due(end, end + MEETINGS_AGAIN_MS + 1), "just over a minute after");
    assert!(!meetings_due(end, end - 1), "a clock that went back holds the ask back");
}

#[test]
fn the_meetings_screen_s_ask_is_decided_after_a_running_pass_and_every_pass_records_its_end() {
    let run = prod(include_str!("team_area/run.rs"));
    let fetch = body(run, "fetch_now");
    let at = |w: &str| fetch.find(w).unwrap_or_else(|| panic!("fetch_now lacks {w}"));
    assert!(at("one_pass()") < at("meetings_due("), "the ask waits for a running pass first, so that pass's end holds it back");
    assert!(at("meetings_due(") < at("step_for("), "held back before anything is decided, removed or listed");
    assert!(fetch.contains("Why::Meetings"), "only the Meetings screen's ask is held back");
    assert!(at("fetch::pass(") < at("last_pass_end_ms.store("), "a pass records when it ended");
    assert_eq!(run.matches("last_pass_end_ms.store(").count(), 1, "nothing else records it");
    assert!(prod(include_str!("team_area/mod.rs")).contains("last_pass_end_ms"), "kept in the area's shared state");
    assert!(!body(prod(include_str!("team_area/steps.rs")), "meetings_due").contains("eprintln!"), "the rule writes nothing");
}
