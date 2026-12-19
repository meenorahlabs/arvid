//! Whether team meetings are on. Two things decide together: the build's `TEAM_MEETINGS` line, and, on a computer
//! whose own setup is for its company's own cloud (a vendor other than `arvid`), that setup saying
//! `"teamMeetings": true`, exactly the boolean. For a person on an Arvid account the line alone decides. No setup, a
//! damaged one, or one without a vendor is off. Server mode is off before any file is read. Wired from `lib.rs` as
//! `#[cfg(test)] mod team_switch_tests;`.

use crate::team::switch::{read_setup, team_on, team_on_for};

const ACCOUNT: &str = r#"{"vendor":"arvid","arvid":{"server":"https://app.example.com"}}"#;

/// An own-cloud setup (Azure), with `extra` written into its top level.
fn own(extra: &str) -> String {
    format!(r#"{{"vendor":"azure","azure":{{"endpoint":"https://acme-ai.services.ai.azure.com"}}{extra}}}"#)
}

#[test]
fn the_line_and_the_own_cloud_file_decide_together() {
    assert!(team_on(true, Some(&own(r#","teamMeetings":true"#))), "own cloud: the file says true");
    for v in ["", r#","teamMeetings":false"#, r#","teamMeetings":"true""#, r#","teamMeetings":1"#, r#","teamMeetings":null"#, r#","teamMeetings":{}"#] {
        assert!(!team_on(true, Some(&own(v))), "{v:?} is off: only the boolean true is on");
    }
    assert!(!team_on(true, Some(&own(r#","signIn":{"provider":"microsoft","teamMeetings":true}"#))), "only the top level counts");
    assert!(!team_on(false, Some(&own(r#","teamMeetings":true"#))), "the line off: off, whatever the file says");
    assert!(team_on(true, Some(r#"{"vendor":"google","google":{"project":"acme-ai-1","location":"eu"},"teamMeetings":true}"#)), "own Google too");
    // An Arvid account: the line alone decides, even when the file says false.
    assert!(team_on(true, Some(ACCOUNT)));
    assert!(team_on(true, Some(r#"{"vendor":"arvid","arvid":{"server":"https://app.example.com"},"teamMeetings":false}"#)), "the line alone decides for an account");
    assert!(!team_on(false, Some(ACCOUNT)));
    // No setup, a damaged one, not an object, no vendor or a vendor that is not text: off.
    for s in [None, Some("not json"), Some("[]"), Some("{}"), Some(r#"{"teamMeetings":true}"#), Some(r#"{"vendor":7,"teamMeetings":true}"#)] {
        assert!(!team_on(true, s), "{s:?}");
    }
}

#[test]
fn server_mode_is_off_before_any_file_is_read() {
    assert!(!team_on_for(false, true, || panic!("server mode never reads the setup")));
    assert!(team_on_for(true, true, || Some(ACCOUNT.to_string())));
    assert!(!team_on_for(true, false, || Some(ACCOUNT.to_string())));
    assert!(!team_on_for(true, false, || panic!("the line off never reads the setup")));
    assert!(!team_on_for(true, true, || None), "Direct mode without a setup: off");
    let own_src = include_str!("team/switch.rs");
    assert_eq!(own_src.matches("team_on_for(direct_mode::on(), edition_settings::team_meetings(identity::BUILD), ").count(), 1, "the app asks the mode and its own edition's line");
}

#[test]
fn the_file_on_this_computer_wins_and_a_baked_true_never_turns_on_an_own_cloud_file() {
    let dir = tempfile::tempdir().unwrap();
    let here = || Some(dir.path().to_path_buf());
    let baked_true = r#"{"vendor":"azure","teamMeetings":true}"#;
    assert_eq!(read_setup(here(), Some(ACCOUNT)).as_deref(), Some(ACCOUNT), "no file: the baked document");
    assert_eq!(read_setup(here(), None), None, "neither: nothing");
    assert_eq!(read_setup(None, Some(ACCOUNT)).as_deref(), Some(ACCOUNT), "no app-data folder: the baked document");
    std::fs::write(dir.path().join(crate::ai::config::FILE), own("")).unwrap();
    let text = read_setup(here(), Some(baked_true)).unwrap();
    assert_eq!(text, own(""), "the company's own file, never the baked one");
    assert!(!team_on(true, Some(&text)), "an own-cloud file without the key is off whatever the build bakes in");
    std::fs::write(dir.path().join(crate::ai::config::FILE), "not json").unwrap();
    assert_eq!(read_setup(here(), Some(baked_true)).as_deref(), Some("not json"), "a damaged file is not replaced by the baked one");
}
