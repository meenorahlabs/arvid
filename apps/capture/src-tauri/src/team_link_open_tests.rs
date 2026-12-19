//! The team link from outside Arvid. A build claims a link scheme, and registers the two plugins that receive it
//! (single instance first, so a second launch hands its link to the Arvid already running), exactly when its
//! TEAM_MEETINGS line is on and it has a scheme: the installer writes the scheme from the edition's Tauri config, so
//! that config and the settings line change together. The full build claims none. Wired from `lib.rs` as
//! `#[cfg(test)] mod team_link_open_tests;`.

use serde_json::Value;

use crate::edition_settings::team_meetings;
use crate::identity::{link_scheme, Build};
use crate::team::link_open::{keep, put, registers, registers_for, take};

/// One Tauri `--config` file over another, as the CLI merges them: a JSON merge patch (objects merge; arrays and other
/// values are replaced whole; null removes).
fn merge(into: &mut Value, patch: &Value) {
    let Some(fields) = patch.as_object() else {
        *into = patch.clone();
        return;
    };
    if !into.is_object() {
        *into = Value::Object(serde_json::Map::new());
    }
    let base = into.as_object_mut().unwrap();
    for (k, v) in fields {
        if v.is_null() {
            base.remove(k);
        } else {
            merge(base.entry(k.clone()).or_insert(Value::Null), v);
        }
    }
}

/// The schemes the merged config claims on the desktop.
fn schemes(files: &[&str]) -> Vec<String> {
    let mut conf = Value::Null;
    for f in files {
        merge(&mut conf, &serde_json::from_str::<Value>(f).unwrap());
    }
    match &conf["plugins"]["deep-link"]["desktop"]["schemes"] {
        Value::Null => vec![],
        Value::Array(list) => list.iter().map(|s| s.as_str().expect("a scheme is text").to_string()).collect(),
        other => panic!("the schemes are {other}"),
    }
}

const FULL: &str = include_str!("../tauri.conf.json");
const OPEN: &str = include_str!("../../tauri.open.conf.json");
const STAGING: &str = include_str!("../../tauri.staging.conf.json");

#[test]
fn each_edition_claims_its_own_scheme_exactly_when_its_team_line_is_on() {
    let editions: [(Build, &[&str]); 3] = [(Build::Closed, &[FULL]), (Build::Open, &[FULL, OPEN]), (Build::Staging, &[FULL, OPEN, STAGING])];
    for (build, files) in editions {
        let want: Vec<String> = if registers(build) { vec![link_scheme(build).unwrap().to_string()] } else { vec![] };
        assert_eq!(schemes(files), want, "{build:?}: its config claims a scheme exactly when it registers the plugins");
    }
    assert!(registers(Build::Staging), "Arvid Staging's TEAM_MEETINGS line is on, so it claims arvid-staging://");
    assert!(registers(Build::Open), "production Arvid's TEAM_MEETINGS line is on, so it claims arvid://");
    assert_eq!(schemes(&[FULL, OPEN]), ["arvid"], "production's own scheme, in tauri.open.conf.json");
    assert_eq!(schemes(&[FULL, OPEN, STAGING]), ["arvid-staging"], "each edition its own scheme: two editions on one computer never claim the same one");
}

#[test]
fn the_bundler_writes_the_url_type_and_the_repo_s_plist_never_holds_one() {
    let plist = include_str!("../Info.plist");
    assert!(!plist.contains("CFBundleURLTypes"), "the bundler writes the URL type from the merged config; one here would replace it whole");
    for key in ["NSMicrophoneUsageDescription", "NSCameraUsageDescription", "NSAudioCaptureUsageDescription"] {
        assert!(plist.contains(key), "{key} stays beside the generated URL type");
    }
    let full: Value = serde_json::from_str(FULL).unwrap();
    assert!(full["plugins"].get("deep-link").is_none(), "the full build's config names no link plugin at all");
    if !registers(Build::Open) {
        let open: Value = serde_json::from_str(OPEN).unwrap();
        assert!(open["plugins"].get("deep-link").is_none(), "production names no link plugin while its team line is off");
    }
}

#[test]
fn a_build_registers_the_two_plugins_only_with_a_scheme_and_its_team_line_on() {
    assert!(registers_for(Some("arvid"), true));
    assert!(!registers_for(Some("arvid"), false), "team meetings off: no plugin, a second launch as before");
    assert!(!registers_for(None, true), "no scheme, as the full build");
    assert!(!registers_for(None, false));
    for build in [Build::Closed, Build::Open, Build::Staging] {
        assert_eq!(registers(build), registers_for(link_scheme(build), team_meetings(build)), "{build:?}");
    }
    assert!(!registers(Build::Closed), "the full build registers nothing, whatever production's line says");
}

#[test]
fn the_hand_over_is_registered_before_every_other_plugin_and_only_through_the_gate() {
    let lib = include_str!("lib.rs");
    let at = lib.find("let builder = team::link_open::plugins(builder);").expect("lib.rs registers the link's plugins through link_open");
    for later in ["tauri_nspanel::init()", "tauri_plugin_clipboard_manager::init()", "tauri_plugin_updater::Builder"] {
        assert!(at < lib.find(later).expect(later), "{later} comes after the hand-over");
    }
    let prod = include_str!("team/link_open.rs").split("#[cfg(test)]").next().unwrap();
    let gate = prod.find("if !registers(identity::BUILD)").expect("one gate");
    let single = prod.find("tauri_plugin_single_instance::init(").expect("single instance");
    let deep = prod.find("tauri_plugin_deep_link::init()").expect("the link plugin");
    assert!(gate < single && single < deep, "the gate, then single instance, then the link plugin");
    assert_eq!(prod.matches(".plugin(").count(), 2, "two plugins and no other");
    for never in ["register_all", ".register(", ".unregister("] {
        assert!(!prod.contains(never), "the installer writes the scheme; Arvid never registers one at run time ({never})");
    }
    let second = &prod[prod.find("fn second_launch(").expect("the answer to a second launch")..];
    assert!(second.contains("run_on_main_thread") && second.contains("panel::show_main("), "a second launch brings the running Arvid's main window to the front");
}

#[test]
fn the_lock_holds_the_two_plugins_on_the_tauri_it_already_had() {
    let lock = include_str!("../../../../Cargo.lock");
    for (name, version) in [("tauri-plugin-deep-link", "2.4.10"), ("tauri-plugin-single-instance", "2.4.5"), ("tauri", "2.11.2")] {
        assert_eq!(lock.matches(&format!("name = \"{name}\"\nversion = \"{version}\"\n")).count(), 1, "{name} {version}");
        assert_eq!(lock.matches(&format!("name = \"{name}\"\n")).count(), 1, "one {name}");
    }
}

#[test]
fn a_link_from_outside_is_kept_only_when_team_meetings_are_on_and_it_is_this_build_s_team_link() {
    let good = "arvid-staging://connect-team?vendor=azure&account=acmearvidmeetings&container=meetings&tenantId=22222222-2222-2222-2222-222222222222&clientId=33333333-3333-3333-3333-333333333333&newMeetings=team".to_string();
    assert!(keep(true, true, Some("arvid-staging"), &good));
    assert!(!keep(false, true, Some("arvid-staging"), &good), "server mode");
    assert!(!keep(true, false, Some("arvid-staging"), &good), "team meetings off on this computer: nothing shows");
    assert!(!keep(true, true, None, &good), "a build without a scheme");
    assert!(!keep(true, true, Some("arvid"), &good), "another edition's link is never this build's to open");
    let hostile = [
        String::new(),
        good.replacen("connect-team", "other-host", 1),
        good.replacen("connect-team?", "connect-team/?", 1),
        good.replacen("arvid-staging://", "ARVID-STAGING://", 1),
        good.replacen("arvid-staging://", "https://", 1),
        format!("{good}{}", "a".repeat(261 - good.len())),
        format!("{good} {good}"),
        "a".repeat(10_000),
    ];
    for bad in &hostile {
        assert!(!keep(true, true, Some("arvid-staging"), bad), "{bad:?}");
    }
}

#[test]
fn a_damaged_link_or_one_for_an_unknown_kind_at_this_build_s_address_is_kept_so_settings_can_say_why() {
    let good = "arvid-staging://connect-team?vendor=azure&account=acmearvidmeetings&container=meetings&tenantId=22222222-2222-2222-2222-222222222222&clientId=33333333-3333-3333-3333-333333333333&newMeetings=team".to_string();
    let kept = [
        good[..good.len() - 40].to_string(),
        good.replacen("acmearvidmeetings", "acme%00", 1),
        format!("{good}&extra=1"),
        good.replacen("vendor=azure", "vendor=google", 1),
        "arvid-staging://connect-team?".to_string(),
        format!("{good}{}", "a".repeat(260 - good.len())),
    ];
    for l in &kept {
        assert!(keep(true, true, Some("arvid-staging"), l), "{l:?}");
        assert!(crate::team::link::file_text(l, &["arvid", "arvid-staging"]).is_err(), "kept only so that Settings can say why: {l:?}");
    }
    assert!(!keep(true, false, Some("arvid-staging"), &kept[0]), "team meetings off: nothing");
    assert!(!keep(false, true, Some("arvid-staging"), &kept[0]), "server mode: nothing");
    assert!(!keep(true, true, Some("arvid"), &kept[0]), "another edition's address: nothing");
}

#[test]
fn the_newest_link_waits_and_is_taken_once() {
    let slot = std::sync::Mutex::new(None);
    assert_eq!(take(&slot), None);
    put(&slot, "first".to_string());
    put(&slot, "second".to_string());
    assert_eq!(take(&slot), Some("second".to_string()), "a burst of links keeps the newest");
    assert_eq!(take(&slot), None, "taken once");
}

#[test]
fn both_orders_at_start_are_covered_and_the_link_reaches_the_main_window_only() {
    let lib = include_str!("lib.rs");
    assert!(lib.contains("team::link_open::listen(app.handle());"), "setup starts listening");
    assert!(lib.contains("team::commands::team_link_take"), "the window can take the link");
    let commands = include_str!("team/commands.rs");
    let at = commands.find("fn team_link_take(").expect("the window takes the link with a team command");
    assert!(commands[at..].contains("link_open::take("), "through the one slot");
    let prod = include_str!("team/link_open.rs").split("#[cfg(test)]").next().unwrap();
    let body = &prod[prod.find("pub(crate) fn listen(").expect("listen")..];
    let on = body.find(".on_open_url(").expect("listens for links while Arvid runs");
    let current = body.find(".get_current()").expect("asks for the link that started Arvid");
    assert!(on < current, "listen first, then ask: a link that came before the listener is still the current one");
    assert!(prod.contains("emit_to(crate::panel::MAIN_LABEL, EVENT"), "only main hears that a link waits");
    assert!(!prod.contains(".emit(EVENT") && !prod.contains(".emit(\"team:link\""), "never to every window");
    assert_eq!(crate::team::link_open::EVENT, "team:link");
}

#[test]
fn nothing_about_a_link_is_written_to_a_log() {
    for (name, src) in [("team/link.rs", include_str!("team/link.rs")), ("team/link_open.rs", include_str!("team/link_open.rs"))] {
        let prod = src.split("#[cfg(test)]").next().unwrap();
        for word in ["println!", "eprintln!", "log::", "tracing::", "trace(", "dbg!"] {
            assert!(!prod.contains(word), "{name} holds {word}");
        }
    }
}

#[test]
fn a_link_from_outside_is_kept_before_anything_is_held_announced_or_shown() {
    let prod = include_str!("team/link_open.rs").split("#[cfg(test)]").next().unwrap();
    let body = &prod[prod.find("fn received(").expect("received")..];
    let body = &body[..body.find("\n}\n").expect("received ends")];
    let gate = body
        .find("if !keep(direct_mode::on(), switch::on(app), identity::link_scheme(identity::BUILD), link)")
        .expect("server mode, the computer's own switch and this build's own scheme, each asked where the link arrives");
    for later in ["put(", "emit_to(", "show_main("] {
        assert!(gate < body.find(later).expect(later), "{later} comes after the link is kept");
    }
}

#[test]
fn no_window_may_call_the_link_plugins_commands() {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities");
    let mut files: Vec<(String, String)> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .map(|p| (p.display().to_string(), std::fs::read_to_string(&p).unwrap()))
        .collect();
    assert!(files.len() >= 3, "the capability files are read");
    for (name, text) in [("tauri.conf.json", FULL), ("tauri.open.conf.json", OPEN), ("tauri.staging.conf.json", STAGING)] {
        files.push((name.to_string(), text.to_string()));
    }
    for (name, text) in &files {
        for never in ["deep-link:", "single-instance:"] {
            assert!(!text.contains(never), "{name} grants {never}: Rust takes the link, no window calls the plugins");
        }
    }
}
