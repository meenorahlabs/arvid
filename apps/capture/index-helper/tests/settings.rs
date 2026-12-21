//! The app's settings files, one per edition, in `apps/capture/settings/`: plain `KEY=value` lines that say what is
//! switched on in that edition, such as `ASSISTANT_NOTES=on`, or `ASSISTANT_NOTES=off` in an edition that does not
//! have it. The helper reads `ASSISTANT_NOTES` only; these tests list every key the files hold, because they pin
//! the files' text. The
//! helper takes both in when it is compiled and reads its own edition's, picked by the same one `ARVID_EDITION` value
//! its app id comes from. Exactly `on` is on, a missing line is off, and any other value, a key written twice or a line
//! of another shape is an error that these tests turn red, so a typo never decides silently. A missing file stops the
//! build, because `include_str!` needs it. When the owner switches a feature in an edition, the file and the line of
//! `the_settings_folder_holds_one_file_per_edition_with_its_lines` change together.

use std::fs;
use std::path::Path;

use arvid_index::mcp;
use arvid_index::settings::{settings_for, switch, ASSISTANT_NOTES, PRODUCTION, STAGING};

const FOLDER: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../settings");
/// Every key the settings files may hold.
const KNOWN: [&str; 6] = ["ASSISTANT_NOTES", "OPEN_IN_ASSISTANT", "TEAM_MEETINGS", "COPY_FROM_ARVID", "MENU_BAR_ICON", "PLUGIN_UPDATE_NOTICE"];

fn file(name: &str) -> String {
    fs::read_to_string(Path::new(FOLDER).join(name)).unwrap_or_else(|e| panic!("{name}: {e}"))
}

#[test]
fn the_settings_folder_holds_one_file_per_edition_with_its_lines() {
    let mut names: Vec<String> = fs::read_dir(FOLDER).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    assert_eq!(names, ["production.settings", "staging.settings"]);
    assert_eq!(file("staging.settings"), "ASSISTANT_NOTES=on\nOPEN_IN_ASSISTANT=on\nTEAM_MEETINGS=on\nCOPY_FROM_ARVID=on\nMENU_BAR_ICON=on\nPLUGIN_UPDATE_NOTICE=on\n", "Arvid Staging has assistant notes, Open in…, team meetings, the copy from Arvid, the menu bar icon and the plugin update notice");
    assert_eq!(file("production.settings"), "ASSISTANT_NOTES=on\nOPEN_IN_ASSISTANT=on\nTEAM_MEETINGS=on\nCOPY_FROM_ARVID=off\nMENU_BAR_ICON=on\nPLUGIN_UPDATE_NOTICE=on\n", "production Arvid has assistant notes, Open in…, team meetings, the menu bar icon and the plugin update notice, and no copy from Arvid");
    assert_eq!(switch(&file("staging.settings"), "TEAM_MEETINGS"), Ok(true));
    assert_eq!(switch(&file("production.settings"), "TEAM_MEETINGS"), Ok(true));
    assert_eq!(switch(&file("staging.settings"), "COPY_FROM_ARVID"), Ok(true));
    assert_eq!(switch(&file("production.settings"), "COPY_FROM_ARVID"), Ok(false));
    assert_eq!(switch(&file("staging.settings"), "MENU_BAR_ICON"), Ok(true));
    assert_eq!(switch(&file("production.settings"), "MENU_BAR_ICON"), Ok(true));
    assert_eq!(switch(&file("staging.settings"), "PLUGIN_UPDATE_NOTICE"), Ok(true));
    assert_eq!(switch(&file("production.settings"), "PLUGIN_UPDATE_NOTICE"), Ok(true));
}

#[test]
fn the_helper_takes_both_files_in_and_picks_by_its_edition() {
    assert_eq!(STAGING, file("staging.settings"));
    assert_eq!(PRODUCTION, file("production.settings"));
    assert_eq!(settings_for(None), PRODUCTION, "unset is production");
    assert_eq!(settings_for(Some("")), PRODUCTION, "empty is production");
    assert_eq!(settings_for(Some("staging")), STAGING);
    assert_eq!(mcp::SETTINGS, settings_for(option_env!("ARVID_EDITION")), "the build reads its own edition's file");
    let src_dir = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let own = fs::read_to_string(format!("{src_dir}/settings.rs")).unwrap();
    for name in ["staging", "production"] {
        let line = format!("include_str!(\"../../settings/{name}.settings\")");
        assert_eq!(own.matches(&line).count(), 1, "settings.rs takes {name}.settings in once");
    }
    for e in fs::read_dir(src_dir).unwrap() {
        let p = e.unwrap().path();
        let name = p.file_name().unwrap().to_string_lossy().into_owned();
        if name.ends_with(".rs") && name != "settings.rs" {
            assert!(!fs::read_to_string(&p).unwrap().contains(".settings\""), "{name} names a settings file: settings.rs is the one place");
        }
    }
}

#[test]
fn any_other_edition_value_stops_the_build_here_too() {
    for value in ["Staging", "STAGING", " staging", "staging ", "astg", "open", "prod", "production"] {
        let why = std::panic::catch_unwind(|| settings_for(Some(value))).expect_err(value);
        let text = why.downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| why.downcast_ref::<String>().cloned()).unwrap_or_default();
        assert!(text.contains("ARVID_EDITION must be unset, empty or staging"), "{value:?}: {text}");
    }
}

#[test]
fn exactly_on_is_on_a_missing_line_is_off_and_any_other_value_is_an_error() {
    let k = ASSISTANT_NOTES;
    assert_eq!(k, "ASSISTANT_NOTES");
    assert_eq!(switch("ASSISTANT_NOTES=on\n", k), Ok(true));
    assert_eq!(switch("ASSISTANT_NOTES=off\n", k), Ok(false));
    assert_eq!(switch("", k), Ok(false), "an empty file: the line is missing, so off");
    assert_eq!(switch("OTHER_FEATURE=on\n", k), Ok(false), "a missing line is off");
    assert_eq!(switch("# What Arvid Staging has\n\nASSISTANT_NOTES=on\n", k), Ok(true), "a comment and a blank line");
    assert_eq!(switch("ASSISTANT_NOTES=on\r\n", k), Ok(true), "a Windows line end");
    assert_eq!(switch("ASSISTANT_NOTES=on", k), Ok(true), "no final line break");
    assert_eq!(switch("OTHER_FEATURE=whatever it says\nASSISTANT_NOTES=off\n", k), Ok(false), "another key's value is not this reader's");
    for bad in [
        "ASSISTANT_NOTES=On\n",
        "ASSISTANT_NOTES=ON\n",
        "ASSISTANT_NOTES=yes\n",
        "ASSISTANT_NOTES=true\n",
        "ASSISTANT_NOTES=1\n",
        "ASSISTANT_NOTES=\n",
        "ASSISTANT_NOTES= on\n",
        "ASSISTANT_NOTES=on \n",
        "ASSISTANT_NOTES =on\n",
        " ASSISTANT_NOTES=on\n",
        "ASSISTANT_NOTES\n",
        "assistant_notes=on\n",
        "ASSISTANT_NOTES=on\nASSISTANT_NOTES=off\n",
        "ASSISTANT_NOTES=on\nASSISTANT_NOTES=on\n",
        "ASSISTANT_NOTES=on\nnot a setting\n",
    ] {
        assert!(switch(bad, k).is_err(), "{bad:?} must be an error, never a silent on or off");
    }
}

/// `OPEN_IN_ASSISTANT` is Arvid's own line (the helper does not read it); its files follow the same rule, and Arvid's
/// `edition_settings_tests.rs` holds that this list and its own are the same.
#[test]
fn open_in_assistant_is_read_by_the_same_rule() {
    let k = "OPEN_IN_ASSISTANT";
    assert_eq!(switch("OPEN_IN_ASSISTANT=on\n", k), Ok(true));
    assert_eq!(switch("OPEN_IN_ASSISTANT=off\n", k), Ok(false));
    assert_eq!(switch("ASSISTANT_NOTES=on\n", k), Ok(false), "a missing line is off");
    for bad in [
        "OPEN_IN_ASSISTANT=On\n",
        "OPEN_IN_ASSISTANT=ON\n",
        "OPEN_IN_ASSISTANT=yes\n",
        "OPEN_IN_ASSISTANT=true\n",
        "OPEN_IN_ASSISTANT=1\n",
        "OPEN_IN_ASSISTANT=\n",
        "OPEN_IN_ASSISTANT= on\n",
        "OPEN_IN_ASSISTANT=on \n",
        "OPEN_IN_ASSISTANT =on\n",
        " OPEN_IN_ASSISTANT=on\n",
        "OPEN_IN_ASSISTANT\n",
        "open_in_assistant=on\n",
        "OPEN_IN_ASSISTANT=on\nOPEN_IN_ASSISTANT=off\n",
        "OPEN_IN_ASSISTANT=on\nOPEN_IN_ASSISTANT=on\n",
        "OPEN_IN_ASSISTANT=on\nnot a setting\n",
    ] {
        assert!(switch(bad, k).is_err(), "{bad:?} must be an error, never a silent on or off");
    }
}

/// `COPY_FROM_ARVID` ("Copy my meetings from Arvid" in Arvid Staging's Settings) is Arvid's own line (the helper does
/// not read it); its files follow the same rule, and Arvid's `edition_settings_tests.rs` holds this file's pins.
#[test]
fn copy_from_arvid_is_read_by_the_same_rule() {
    let k = "COPY_FROM_ARVID";
    assert_eq!(switch("COPY_FROM_ARVID=on\n", k), Ok(true));
    assert_eq!(switch("COPY_FROM_ARVID=off\n", k), Ok(false));
    assert_eq!(switch("ASSISTANT_NOTES=on\n", k), Ok(false), "a missing line is off");
    for bad in ["COPY_FROM_ARVID=On\n", "COPY_FROM_ARVID=yes\n", "COPY_FROM_ARVID=\n", "COPY_FROM_ARVID=on \n", "COPY_FROM_ARVID=on\nCOPY_FROM_ARVID=off\n"] {
        assert!(switch(bad, k).is_err(), "{bad:?} must be an error, never a silent on or off");
    }
}

/// `MENU_BAR_ICON` (the Arvid mark in the Mac menu bar and the Windows tray) is Arvid's own line (the helper does not
/// read it); its files follow the same rule, and Arvid's `edition_settings_tests.rs` holds this file's pins.
#[test]
fn menu_bar_icon_is_read_by_the_same_rule() {
    let k = "MENU_BAR_ICON";
    assert_eq!(switch("MENU_BAR_ICON=on\n", k), Ok(true));
    assert_eq!(switch("MENU_BAR_ICON=off\n", k), Ok(false));
    assert_eq!(switch("ASSISTANT_NOTES=on\n", k), Ok(false), "a missing line is off");
    for bad in ["MENU_BAR_ICON=On\n", "MENU_BAR_ICON=yes\n", "MENU_BAR_ICON=\n", "MENU_BAR_ICON=on \n", "MENU_BAR_ICON=on\nMENU_BAR_ICON=off\n"] {
        assert!(switch(bad, k).is_err(), "{bad:?} must be an error, never a silent on or off");
    }
}

/// `PLUGIN_UPDATE_NOTICE` (the door tells an assistant started by an older plugin to have the person update it, and
/// writes its start record for Arvid's Settings) is read by the door and by Arvid with the same rule; Arvid's
/// `edition_settings_tests.rs` holds this file's pins.
#[test]
fn plugin_update_notice_is_read_by_the_same_rule() {
    let k = arvid_index::settings::PLUGIN_UPDATE_NOTICE;
    assert_eq!(k, "PLUGIN_UPDATE_NOTICE");
    assert_eq!(switch("PLUGIN_UPDATE_NOTICE=on\n", k), Ok(true));
    assert_eq!(switch("PLUGIN_UPDATE_NOTICE=off\n", k), Ok(false));
    assert_eq!(switch("ASSISTANT_NOTES=on\n", k), Ok(false), "a missing line is off");
    for bad in [
        "PLUGIN_UPDATE_NOTICE=On\n",
        "PLUGIN_UPDATE_NOTICE=yes\n",
        "PLUGIN_UPDATE_NOTICE=\n",
        "PLUGIN_UPDATE_NOTICE=on \n",
        "PLUGIN_UPDATE_NOTICE=on\nPLUGIN_UPDATE_NOTICE=off\n",
    ] {
        assert!(switch(bad, k).is_err(), "{bad:?} must be an error, never a silent on or off");
    }
}

#[test]
fn both_files_read_without_error_and_hold_only_known_keys() {
    for (name, text) in [("staging.settings", STAGING), ("production.settings", PRODUCTION)] {
        for key in KNOWN {
            assert!(switch(text, key).is_ok(), "{name} {key}: {:?}", switch(text, key));
        }
        for line in text.lines().filter(|l| !l.trim().is_empty() && !l.starts_with('#')) {
            let key = line.split('=').next().unwrap();
            assert!(KNOWN.contains(&key), "{name} holds the key {key:?}, which no reader knows");
        }
    }
}

#[test]
fn the_build_s_switch_is_its_edition_s_line() {
    let own = if option_env!("ARVID_EDITION") == Some("staging") { STAGING } else { PRODUCTION };
    assert_eq!(mcp::assistant_notes(), switch(own, ASSISTANT_NOTES).unwrap(), "the door's switch is its own edition's line");
    // At run time an error in the file reads as off. No test reaches that branch while both files read without error,
    // so the one line that decides it is pinned here.
    let src = fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/mcp.rs")).unwrap();
    assert_eq!(src.matches("switch(SETTINGS, ASSISTANT_NOTES) == Ok(true)").count(), 1, "an error in the settings file reads as off");
    assert_eq!(src.matches("switch(SETTINGS, TEAM_MEETINGS) == Ok(true)").count(), 1, "the team line: an error reads as off");
    assert_eq!(src.matches("switch(SETTINGS, PLUGIN_UPDATE_NOTICE) == Ok(true)").count(), 1, "the plugin update line: an error reads as off");
    assert_eq!(src.matches("switch(").count(), 3, "the door asks the settings reader in three places, one per line");
    assert_eq!(
        mcp::plugin_update_notice(),
        switch(own, arvid_index::settings::PLUGIN_UPDATE_NOTICE).unwrap(),
        "the door's plugin update switch is its own edition's line"
    );
    assert_eq!(
        mcp::team_meetings(),
        switch(own, arvid_index::settings::TEAM_MEETINGS).unwrap(),
        "the door's team switch is its own edition's line"
    );
}
