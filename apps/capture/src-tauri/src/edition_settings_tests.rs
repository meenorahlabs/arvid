//! The app's settings files, one per edition (`apps/capture/settings/`), as Arvid's own Rust reads them. Both are
//! taken in when Arvid is compiled, and the build's own is picked by `identity::BUILD`: the closed and the open build
//! read production's, Arvid Staging reads Staging's, so this reader never reads the edition value itself and
//! `identity.rs` stays the one file that does. The rule is the index helper's: exactly `on` is on, a missing line is
//! off, and any other value, a key written twice or a line of another shape is an error that these tests turn red, so
//! a typo never decides silently. The helper reads the same files with the same rule (its `tests/settings.rs`), and
//! the two must agree per edition. Wired from `lib.rs` as `#[cfg(test)] mod edition_settings_tests;`.

use std::path::Path;

use crate::edition_settings::{assistant_notes, settings_for, switch, ASSISTANT_NOTES, PRODUCTION, STAGING};
use crate::identity::Build;

const FOLDER: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../settings");
/// Every key the settings files may hold.
const KNOWN: [&str; 1] = ["ASSISTANT_NOTES"];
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
        assert!(switch(text, ASSISTANT_NOTES).is_ok(), "{name}: {:?}", switch(text, ASSISTANT_NOTES));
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
    assert!(!assistant_notes(Build::Open), "production Arvid has them off until the owner's own go");
    assert!(!assistant_notes(Build::Closed), "the team build reads production's file");
    let helper = include_str!("../../index-helper/tests/settings.rs");
    for pick in [
        "assert_eq!(settings_for(None), PRODUCTION, \"unset is production\");",
        "assert_eq!(settings_for(Some(\"\")), PRODUCTION, \"empty is production\");",
        "assert_eq!(settings_for(Some(\"staging\")), STAGING);",
        "assert_eq!(file(\"staging.settings\"), \"ASSISTANT_NOTES=on\\n\"",
        "assert_eq!(file(\"production.settings\"), \"ASSISTANT_NOTES=off\\n\"",
    ] {
        assert!(helper.contains(pick), "the helper's settings test no longer holds: {pick}");
    }
    for bad in BAD {
        assert!(helper.contains(&format!("{bad:?},")), "the helper's list of errors lacks {bad:?}");
    }
}
