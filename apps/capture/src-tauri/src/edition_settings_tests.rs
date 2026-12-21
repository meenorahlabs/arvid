//! The app's settings files, one per edition (`apps/capture/settings/`), as Arvid's own Rust reads them. Both are
//! taken in when Arvid is compiled, and the build's own is picked by `identity::BUILD`: the closed and the open build
//! read production's, Arvid Staging reads Staging's, so this reader never reads the edition value itself and
//! `identity.rs` stays the one file that does. The rule is the index helper's: exactly `on` is on, a missing line is
//! off, and any other value, a key written twice or a line of another shape is an error that these tests turn red, so
//! a typo never decides silently. The helper reads the same files with the same rule (its `tests/settings.rs`), and
//! the two must agree per edition. Wired from `lib.rs` as `#[cfg(test)] mod edition_settings_tests;`.

use std::path::Path;

use crate::edition_settings::{
    assistant_notes, copy_from_arvid, menu_bar_icon, open_in_assistant, plugin_update_notice, settings_for, switch,
    team_meetings, ASSISTANT_NOTES, COPY_FROM_ARVID, MENU_BAR_ICON, OPEN_IN_ASSISTANT, PLUGIN_UPDATE_NOTICE, PRODUCTION,
    STAGING, TEAM_MEETINGS,
};
use crate::identity::Build;

const FOLDER: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../settings");
/// Every key the settings files may hold.
const KNOWN: [&str; 6] = ["ASSISTANT_NOTES", "OPEN_IN_ASSISTANT", "TEAM_MEETINGS", "COPY_FROM_ARVID", "MENU_BAR_ICON", "PLUGIN_UPDATE_NOTICE"];
/// Lines that must be an error, never a silent on or off: the helper's own list.
const BAD: [&str; 15] = [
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
];
/// The same wrong forms for `OPEN_IN_ASSISTANT`: the helper's list holds them too.
const BAD_OPEN: [&str; 15] = [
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
];

fn file(name: &str) -> String {
    std::fs::read_to_string(Path::new(FOLDER).join(name)).unwrap_or_else(|e| panic!("{name}: {e}"))
}

/// Every `.rs` file under `dir`, as (its path under `src/` with `/`, its text).
fn sources(dir: &Path, under: &str, out: &mut Vec<(String, String)>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        let shown = if under.is_empty() { name.clone() } else { format!("{under}/{name}") };
        if path.is_dir() {
            sources(&path, &shown, out);
        } else if name.ends_with(".rs") {
            out.push((shown, std::fs::read_to_string(&path).unwrap()));
        }
    }
}

#[test]
fn arvid_takes_both_files_in_and_picks_its_own_by_the_build() {
    assert_eq!(STAGING, file("staging.settings"));
    assert_eq!(PRODUCTION, file("production.settings"));
    assert_eq!(settings_for(Build::Closed), PRODUCTION, "the team build reads production's file");
    assert_eq!(settings_for(Build::Open), PRODUCTION, "production Arvid reads production's file");
    assert_eq!(settings_for(Build::Staging), STAGING, "Arvid Staging reads its own");
    let own = include_str!("edition_settings.rs");
    for name in ["staging", "production"] {
        let line = format!("include_str!(\"../../settings/{name}.settings\")");
        assert_eq!(own.matches(&line).count(), 1, "edition_settings.rs takes {name}.settings in once");
    }
}

#[test]
fn only_this_reader_names_a_settings_file_and_only_identity_rs_reads_the_edition() {
    let mut all = Vec::new();
    sources(Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/src")), "", &mut all);
    assert!(all.len() > 100, "the walk found {} files", all.len());
    assert!(all.iter().any(|(name, _)| name == "index/running.rs"), "the walk goes into folders");
    for (name, text) in &all {
        if name != "edition_settings.rs" && name != "edition_settings_tests.rs" {
            assert!(!text.contains(".settings\")"), "{name} names a settings file: edition_settings.rs is the one place");
        }
        if name != "identity.rs" {
            assert!(!text.contains("option_env!(\"ARVID_EDITION\")"), "{name} reads the edition: only identity.rs does");
        }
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
    for bad in BAD {
        assert!(switch(bad, k).is_err(), "{bad:?} must be an error, never a silent on or off");
    }
    // At run time an error reads as off: the build's switch is on only when the rule answers exactly `Ok(true)`.
    let own = include_str!("edition_settings.rs");
    assert_eq!(own.matches("switch(settings_for(build), ASSISTANT_NOTES) == Ok(true)").count(), 1, "an error must read as off");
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

/// The helper picks its file by `ARVID_EDITION` (unset or empty: production's; `staging`: Staging's) and Arvid by its
/// build; both builds of one edition come from the same value, so they read the same file. The helper's own tests pin
/// its pick and its list of errors; this test holds that both are the ones above, so a change to one reader's rule
/// without the other turns red here or there.
#[test]
fn the_helper_and_arvid_read_the_same_line_per_edition() {
    assert!(assistant_notes(Build::Staging), "Arvid Staging has assistant notes");
    assert!(assistant_notes(Build::Open), "production Arvid has assistant notes");
    assert!(assistant_notes(Build::Closed), "the team build reads production's file");
    assert!(open_in_assistant(Build::Staging), "Arvid Staging has Open in…");
    assert!(open_in_assistant(Build::Open), "production Arvid has Open in…");
    assert!(open_in_assistant(Build::Closed), "the team build reads production's file");
    let helper = include_str!("../../index-helper/tests/settings.rs");
    for pick in [
        "assert_eq!(settings_for(None), PRODUCTION, \"unset is production\");",
        "assert_eq!(settings_for(Some(\"\")), PRODUCTION, \"empty is production\");",
        "assert_eq!(settings_for(Some(\"staging\")), STAGING);",
        "assert_eq!(file(\"staging.settings\"), \"ASSISTANT_NOTES=on\\nOPEN_IN_ASSISTANT=on\\nTEAM_MEETINGS=on\\nCOPY_FROM_ARVID=on\\nMENU_BAR_ICON=on\\nPLUGIN_UPDATE_NOTICE=on\\n\"",
        "assert_eq!(file(\"production.settings\"), \"ASSISTANT_NOTES=on\\nOPEN_IN_ASSISTANT=on\\nTEAM_MEETINGS=on\\nCOPY_FROM_ARVID=off\\nMENU_BAR_ICON=on\\nPLUGIN_UPDATE_NOTICE=on\\n\"",
        "const KNOWN: [&str; 6] = [\"ASSISTANT_NOTES\", \"OPEN_IN_ASSISTANT\", \"TEAM_MEETINGS\", \"COPY_FROM_ARVID\", \"MENU_BAR_ICON\", \"PLUGIN_UPDATE_NOTICE\"];",
        "assert_eq!(switch(&file(\"staging.settings\"), \"PLUGIN_UPDATE_NOTICE\"), Ok(true));",
        "assert_eq!(switch(&file(\"production.settings\"), \"PLUGIN_UPDATE_NOTICE\"), Ok(true));",
        "assert_eq!(switch(&file(\"staging.settings\"), \"COPY_FROM_ARVID\"), Ok(true));",
        "assert_eq!(switch(&file(\"production.settings\"), \"COPY_FROM_ARVID\"), Ok(false));",
        "assert_eq!(switch(&file(\"staging.settings\"), \"MENU_BAR_ICON\"), Ok(true));",
        "assert_eq!(switch(&file(\"production.settings\"), \"MENU_BAR_ICON\"), Ok(true));",
    ] {
        assert!(helper.contains(pick), "the helper's settings test no longer holds: {pick}");
    }
    for bad in BAD.iter().chain(BAD_OPEN.iter()) {
        assert!(helper.contains(&format!("{bad:?},")), "the helper's list of errors lacks {bad:?}");
    }
    assert_eq!(team_meetings(Build::Staging), switch(STAGING, TEAM_MEETINGS) == Ok(true), "Arvid reads the line the helper pins");
}

/// Team meetings: on in Arvid Staging and in production Arvid, and so in the team build (which reads production's
/// file). The rule is the same as for every line: exactly `on` is on, a missing line is off, any other value is an
/// error, and at run time an error reads as off.
#[test]
fn the_team_line_is_on_in_both_files_and_an_error_reads_as_off() {
    assert_eq!(TEAM_MEETINGS, "TEAM_MEETINGS");
    assert!(team_meetings(Build::Staging), "Arvid Staging has team meetings");
    assert!(team_meetings(Build::Open), "production Arvid has team meetings");
    assert!(team_meetings(Build::Closed), "the team build reads production's file");
    assert_eq!(switch("ASSISTANT_NOTES=on\nTEAM_MEETINGS=on\n", TEAM_MEETINGS), Ok(true));
    assert_eq!(switch("ASSISTANT_NOTES=on\n", TEAM_MEETINGS), Ok(false), "not set is off");
    assert_eq!(switch("TEAM_MEETINGS=off\n", TEAM_MEETINGS), Ok(false));
    for bad in ["TEAM_MEETINGS=On\n", "TEAM_MEETINGS=yes\n", "TEAM_MEETINGS=\n", "TEAM_MEETINGS=on \n", "TEAM_MEETINGS=on\nTEAM_MEETINGS=on\n"] {
        assert!(switch(bad, TEAM_MEETINGS).is_err(), "{bad:?} must be an error, never a silent on or off");
    }
    let own = include_str!("edition_settings.rs");
    assert_eq!(own.matches("switch(settings_for(build), TEAM_MEETINGS) == Ok(true)").count(), 1, "an error must read as off");
}

/// Copy my meetings from Arvid: on in Arvid Staging, off in production Arvid, and so off in the team build (which
/// reads production's file). Both files write the line. The rule is the same as for every line, and at run time an
/// error reads as off. This reader answers the line only; that only Arvid Staging ever copies, whatever a file says,
/// is the copy's own rule (`arvid_copy::copy_on`).
#[test]
fn the_copy_line_is_on_in_staging_and_off_in_production_and_an_error_reads_as_off() {
    assert_eq!(COPY_FROM_ARVID, "COPY_FROM_ARVID");
    assert!(copy_from_arvid(Build::Staging), "Arvid Staging copies meetings from Arvid");
    assert!(!copy_from_arvid(Build::Open), "production Arvid does not");
    assert!(!copy_from_arvid(Build::Closed), "the team build reads production's file");
    assert_eq!(switch(STAGING, COPY_FROM_ARVID), Ok(true));
    assert_eq!(switch(PRODUCTION, COPY_FROM_ARVID), Ok(false));
    assert!(PRODUCTION.contains("\nCOPY_FROM_ARVID=off\n"), "production's file writes the line, it does not leave it out");
    assert_eq!(switch("COPY_FROM_ARVID=on\n", COPY_FROM_ARVID), Ok(true));
    assert_eq!(switch("ASSISTANT_NOTES=on\n", COPY_FROM_ARVID), Ok(false), "not set is off");
    assert_eq!(switch("COPY_FROM_ARVID=off\n", COPY_FROM_ARVID), Ok(false));
    for bad in ["COPY_FROM_ARVID=On\n", "COPY_FROM_ARVID=yes\n", "COPY_FROM_ARVID=\n", "COPY_FROM_ARVID=on \n", "COPY_FROM_ARVID=on\nCOPY_FROM_ARVID=off\n"] {
        assert!(switch(bad, COPY_FROM_ARVID).is_err(), "{bad:?} must be an error, never a silent on or off");
    }
    let own = include_str!("edition_settings.rs");
    assert_eq!(own.matches("switch(settings_for(build), COPY_FROM_ARVID) == Ok(true)").count(), 1, "an error must read as off");
}

/// The menu bar icon (Mac) and the tray icon (Windows): on in Arvid Staging and in production Arvid, and so in the
/// team build (which reads production's file). Both files write the line, as their last. The rule is the same as
/// for every line, and at run time an error reads as off, so no icon is made (`tray::refusal`).
#[test]
fn the_menu_bar_icon_line_is_on_in_both_files_and_an_error_reads_as_off() {
    assert_eq!(MENU_BAR_ICON, "MENU_BAR_ICON");
    assert!(menu_bar_icon(Build::Staging), "Arvid Staging shows the icon");
    assert!(menu_bar_icon(Build::Open), "production Arvid shows the icon");
    assert!(menu_bar_icon(Build::Closed), "the team build reads production's file");
    assert_eq!(switch(STAGING, MENU_BAR_ICON), Ok(true));
    assert_eq!(switch(PRODUCTION, MENU_BAR_ICON), Ok(true));
    assert!(PRODUCTION.contains("\nMENU_BAR_ICON=on\n"), "production's file writes the line, it does not leave it out");
    assert!(STAGING.contains("\nMENU_BAR_ICON=on\n"), "Arvid Staging's file writes it");
    assert_eq!(switch("MENU_BAR_ICON=on\n", MENU_BAR_ICON), Ok(true));
    assert_eq!(switch("ASSISTANT_NOTES=on\n", MENU_BAR_ICON), Ok(false), "not set is off");
    assert_eq!(switch("MENU_BAR_ICON=off\n", MENU_BAR_ICON), Ok(false));
    for bad in ["MENU_BAR_ICON=On\n", "MENU_BAR_ICON=yes\n", "MENU_BAR_ICON=\n", "MENU_BAR_ICON=on \n", "MENU_BAR_ICON=on\nMENU_BAR_ICON=off\n"] {
        assert!(switch(bad, MENU_BAR_ICON).is_err(), "{bad:?} must be an error, never a silent on or off");
    }
    let own = include_str!("edition_settings.rs");
    assert_eq!(own.matches("switch(settings_for(build), MENU_BAR_ICON) == Ok(true)").count(), 1, "an error must read as off");
}

/// The plugin update notice: on in Arvid Staging and in production Arvid, and so in the team build (which reads
/// production's file). Both files write the line, as their last. With it on, the helper tells an assistant started by
/// an older plugin to have the person update it and writes its start record, and Settings shows the same advice while
/// that record says old; at run time an error reads as off, so neither happens.
#[test]
fn the_plugin_update_notice_line_is_on_in_both_files_and_an_error_reads_as_off() {
    assert_eq!(PLUGIN_UPDATE_NOTICE, "PLUGIN_UPDATE_NOTICE");
    assert!(plugin_update_notice(Build::Staging), "Arvid Staging gives the notice");
    assert!(plugin_update_notice(Build::Open), "production Arvid gives the notice");
    assert!(plugin_update_notice(Build::Closed), "the team build reads production's file");
    assert_eq!(switch(STAGING, PLUGIN_UPDATE_NOTICE), Ok(true));
    assert_eq!(switch(PRODUCTION, PLUGIN_UPDATE_NOTICE), Ok(true));
    assert!(PRODUCTION.ends_with("\nPLUGIN_UPDATE_NOTICE=on\n"), "production's file writes the line, as its last");
    assert!(STAGING.ends_with("\nPLUGIN_UPDATE_NOTICE=on\n"), "Arvid Staging's file writes it, as its last");
    assert_eq!(switch("PLUGIN_UPDATE_NOTICE=on\n", PLUGIN_UPDATE_NOTICE), Ok(true));
    assert_eq!(switch("ASSISTANT_NOTES=on\n", PLUGIN_UPDATE_NOTICE), Ok(false), "not set is off");
    assert_eq!(switch("PLUGIN_UPDATE_NOTICE=off\n", PLUGIN_UPDATE_NOTICE), Ok(false));
    for bad in [
        "PLUGIN_UPDATE_NOTICE=On\n",
        "PLUGIN_UPDATE_NOTICE=yes\n",
        "PLUGIN_UPDATE_NOTICE=\n",
        "PLUGIN_UPDATE_NOTICE=on \n",
        "PLUGIN_UPDATE_NOTICE=on\nPLUGIN_UPDATE_NOTICE=off\n",
    ] {
        assert!(switch(bad, PLUGIN_UPDATE_NOTICE).is_err(), "{bad:?} must be an error, never a silent on or off");
    }
    let own = include_str!("edition_settings.rs");
    assert_eq!(own.matches("switch(settings_for(build), PLUGIN_UPDATE_NOTICE) == Ok(true)").count(), 1, "an error must read as off");
}

/// `OPEN_IN_ASSISTANT` ("Open in…": a button that opens Claude, Cowork or Codex with a first message) is
/// read by the same rule as every key, from its own line only: the reader never answers off because of another line.
/// Its tie to `ASSISTANT_NOTES` lives in the next test, never in the reader.
#[test]
fn open_in_assistant_is_read_by_the_same_rule_from_its_own_line_only() {
    let k = OPEN_IN_ASSISTANT;
    assert_eq!(k, "OPEN_IN_ASSISTANT");
    assert_eq!(switch("OPEN_IN_ASSISTANT=on\n", k), Ok(true));
    assert_eq!(switch("OPEN_IN_ASSISTANT=off\n", k), Ok(false));
    assert_eq!(switch("ASSISTANT_NOTES=on\n", k), Ok(false), "a missing line is off");
    assert_eq!(switch("ASSISTANT_NOTES=off\nOPEN_IN_ASSISTANT=on\n", k), Ok(true), "the reader looks at its own line only");
    assert_eq!(switch("ASSISTANT_NOTES=on\nOPEN_IN_ASSISTANT=off\n", k), Ok(false));
    for bad in BAD_OPEN {
        assert!(switch(bad, k).is_err(), "{bad:?} must be an error, never a silent on or off");
    }
    // At run time an error reads as off, and the build's switch asks its own line and nothing else.
    let own = include_str!("edition_settings.rs");
    assert_eq!(own.matches("switch(settings_for(build), OPEN_IN_ASSISTANT) == Ok(true)").count(), 1, "an error must read as off");
    assert_eq!(own.matches("assistant_notes(").count(), 1, "open_in_assistant never asks assistant_notes");
    assert_eq!(own.matches(", ASSISTANT_NOTES)").count(), 1, "only assistant_notes reads the ASSISTANT_NOTES line");
}

/// The first message asks the assistant to find the running meeting and save notes in it, which needs the two note
/// tools; an Arvid with `ASSISTANT_NOTES` off does not list them. So, per file, `OPEN_IN_ASSISTANT=on` comes only with
/// `ASSISTANT_NOTES=on`: a file that switches the button on alone is a red line here, never a quiet off at run time.
fn tie(text: &str) -> Result<(), String> {
    if switch(text, OPEN_IN_ASSISTANT) == Ok(true) && switch(text, ASSISTANT_NOTES) != Ok(true) {
        return Err("OPEN_IN_ASSISTANT=on needs ASSISTANT_NOTES=on in the same file: the first message asks the \
                    assistant to save notes in the meeting, which only an Arvid with assistant notes can do"
            .to_string());
    }
    Ok(())
}

#[test]
fn open_in_assistant_on_comes_only_with_assistant_notes_on_in_each_file() {
    for (name, text) in [("staging.settings", STAGING), ("production.settings", PRODUCTION)] {
        if let Err(why) = tie(text) {
            panic!("{name}: {why}");
        }
    }
    assert!(tie("ASSISTANT_NOTES=off\nOPEN_IN_ASSISTANT=on\n").is_err(), "notes off, the button on");
    assert!(tie("OPEN_IN_ASSISTANT=on\n").is_err(), "a missing ASSISTANT_NOTES line is off");
    assert!(tie("ASSISTANT_NOTES=on\nOPEN_IN_ASSISTANT=on\n").is_ok());
    assert!(tie("ASSISTANT_NOTES=on\nOPEN_IN_ASSISTANT=off\n").is_ok());
    assert!(tie("ASSISTANT_NOTES=off\nOPEN_IN_ASSISTANT=off\n").is_ok());
    assert!(tie("ASSISTANT_NOTES=off\n").is_ok(), "a missing OPEN_IN_ASSISTANT line is off");
}
