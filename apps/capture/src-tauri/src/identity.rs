//! Which names this build uses, chosen in one place. There are three builds:
//! the closed one (the `full` feature), the open one, and the staging edition
//! of the open one, which `ARVID_EDITION=staging` selects at compile time. Each
//! is its own app on the same computer, so each has its own saved sign-in names,
//! meetings folder and About text. This file is the only file of the app's Rust that
//! reads the edition value (the index helper reads it too, for its door's app id), and it stops the build for any value but unset, empty or
//! `staging`. Each choice is a pure function that takes the build as an
//! argument, so the full build's `cargo test` covers the other names too.

/// True in the open build, whatever its edition.
pub(crate) const OPEN: bool = !cfg!(feature = "full");
pub(crate) const DEBUG: bool = cfg!(debug_assertions);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Build {
    Closed,
    Open,
    Staging,
}

const fn same(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    true
}

/// The build for the feature flag and the edition value. Any other value is refused, whichever build it meets;
/// the closed build never takes the edition.
pub(crate) const fn build_of(open: bool, edition: Option<&str>) -> Build {
    let staging = match edition {
        None => false,
        Some(v) if same(v, "") => false,
        Some(v) if same(v, "staging") => true,
        Some(_) => panic!("ARVID_EDITION must be unset, empty or staging"),
    };
    if !open {
        Build::Closed
    } else if staging {
        Build::Staging
    } else {
        Build::Open
    }
}

/// The build this program is. A refused edition value fails the evaluation, so it is a compile error.
pub(crate) const BUILD: Build = build_of(OPEN, option_env!("ARVID_EDITION"));

#[allow(dead_code)] // only the tests compare it with the open config
pub(crate) const OPEN_APP_ID: &str = "com.meenorah.arvid.open";
#[allow(dead_code)] // only the tests compare it with the staging config
pub(crate) const STAGING_APP_ID: &str = "com.meenorah.arvid.staging";
pub(crate) const OPEN_MEETINGS_ROOT: &str = "Arvid";
pub(crate) const STAGING_MEETINGS_ROOT: &str = "Arvid Staging";
pub(crate) const CLOSED_MEETINGS_ROOT: &str = "arvid-capture";
/// The schemes a pasted team link may carry: production Arvid's and Arvid Staging's.
pub(crate) const LINK_SCHEMES: [&str; 2] = ["arvid", "arvid-staging"];
/// The scheme this build's own team links carry; the full build has none.
pub(crate) fn link_scheme(build: Build) -> Option<&'static str> {
    match build {
        Build::Closed => None,
        Build::Open => Some("arvid"),
        Build::Staging => Some("arvid-staging"),
    }
}
pub(crate) const OPEN_RECORDED_BY: &str = "arvid-open";
pub(crate) const STAGING_APP_NAME: &str = "Arvid Staging";

/// The saved sign-in's keychain service. A debug build gets `.dev`, so it never reads the installed app's item.
pub(crate) fn login_service(build: Build, debug: bool) -> &'static str {
    match (build, debug) {
        (Build::Closed, false) => "com.meenorah.arvid.capture.login",
        (Build::Closed, true) => "com.meenorah.arvid.capture.login.dev",
        (Build::Open, false) => "com.meenorah.arvid.open.login",
        (Build::Open, true) => "com.meenorah.arvid.open.login.dev",
        (Build::Staging, false) => "com.meenorah.arvid.staging.login",
        (Build::Staging, true) => "com.meenorah.arvid.staging.login.dev",
    }
}

/// The calendar connection's keychain service, same rule as `login_service`.
pub(crate) fn calendar_service(build: Build, debug: bool) -> &'static str {
    match (build, debug) {
        (Build::Closed, false) => "com.meenorah.arvid.capture.calendar",
        (Build::Closed, true) => "com.meenorah.arvid.capture.calendar.dev",
        (Build::Open, false) => "com.meenorah.arvid.open.calendar",
        (Build::Open, true) => "com.meenorah.arvid.open.calendar.dev",
        (Build::Staging, false) => "com.meenorah.arvid.staging.calendar",
        (Build::Staging, true) => "com.meenorah.arvid.staging.calendar.dev",
    }
}

/// The folder under `~/Documents` that holds the meetings.
pub(crate) fn meetings_root(build: Build) -> &'static str {
    match build {
        Build::Closed => CLOSED_MEETINGS_ROOT,
        Build::Open => OPEN_MEETINGS_ROOT,
        Build::Staging => STAGING_MEETINGS_ROOT,
    }
}

/// The mark written into every open-build meeting (both editions); the closed build writes none.
#[allow(dead_code)] // the open writer is in JS (`storage.open.ts`); this is the Rust side of the same pair, pinned by the tests
pub(crate) fn recorded_by(build: Build) -> Option<&'static str> {
    match build {
        Build::Closed => None,
        Build::Open | Build::Staging => Some(OPEN_RECORDED_BY),
    }
}

/// The About dialog's text.
pub(crate) fn about_comments(build: Build) -> &'static str {
    match build {
        Build::Closed => CLOSED_ABOUT,
        Build::Open => {
            "Meeting capture for your company. \
         Captures both sides of an online meeting, transcribes and summarises it with your \
         company's own cloud AI, and saves a transcript, notes, summaries and audio per \
         meeting to ~/Documents/Arvid."
        }
        Build::Staging => {
            "Meeting capture for your company. \
         Captures both sides of an online meeting, transcribes and summarises it with your \
         company's own cloud AI, and saves a transcript, notes, summaries and audio per \
         meeting to ~/Documents/Arvid Staging."
        }
    }
}

/// The name a person reads for the app: window titles, the About and Quit items, the app menu.
pub(crate) fn app_name(build: Build) -> &'static str {
    match build {
        Build::Closed | Build::Open => "Arvid",
        Build::Staging => STAGING_APP_NAME,
    }
}

const CLOSED_ABOUT: &str = "Meeting capture for the meeting server.\n\n\
                     Captures both sides of an online meeting (your mic and the other \
                     side's system audio), streams to the meeting pipeline where transcription \
                     and translation happen server-side, and saves a transcript, notes, \
                     summaries and audio per meeting to ~/Documents/arvid-capture.";

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    #[test]
    #[cfg(feature = "full")]
    fn the_full_build_is_closed_arvid() {
        assert!(!OPEN);
        assert_eq!(BUILD, Build::Closed, "the full build never takes the edition");
    }

    fn hex_sha256(s: &str) -> String {
        format!("{:x}", Sha256::digest(s.as_bytes()))
    }

    #[test]
    fn the_edition_value_picks_the_build_and_the_closed_build_ignores_it() {
        assert_eq!(build_of(false, None), Build::Closed);
        assert_eq!(build_of(false, Some("")), Build::Closed);
        assert_eq!(build_of(false, Some("staging")), Build::Closed, "the closed names come first, even with the value forced");
        assert_eq!(build_of(true, None), Build::Open);
        assert_eq!(build_of(true, Some("")), Build::Open, "an empty value is today's app");
        assert_eq!(build_of(true, Some("staging")), Build::Staging);
    }

    #[test]
    fn any_other_edition_value_stops_the_build() {
        for open in [true, false] {
            for value in ["Staging", " staging", "staging ", "astg", "prod"] {
                let refused = std::panic::catch_unwind(|| build_of(open, Some(value))).expect_err(value);
                let why = refused
                    .downcast_ref::<&str>()
                    .map(|s| s.to_string())
                    .or_else(|| refused.downcast_ref::<String>().cloned())
                    .unwrap_or_default();
                assert!(why.contains("ARVID_EDITION must be unset, empty or staging"), "{value:?} (open {open}): {why}");
            }
        }
    }

    #[test]
    fn closed_names_are_todays_byte_for_byte() {
        let b = Build::Closed;
        assert_eq!(login_service(b, false), "com.meenorah.arvid.capture.login");
        assert_eq!(login_service(b, true), "com.meenorah.arvid.capture.login.dev");
        assert_eq!(calendar_service(b, false), "com.meenorah.arvid.capture.calendar");
        assert_eq!(calendar_service(b, true), "com.meenorah.arvid.capture.calendar.dev");
        assert_eq!(meetings_root(b), "arvid-capture");
        assert_eq!(recorded_by(b), None);
        assert_eq!(app_name(b), "Arvid");
    }

    #[test]
    fn production_names_are_todays_byte_for_byte() {
        let b = Build::Open;
        assert_eq!(OPEN_APP_ID, "com.meenorah.arvid.open");
        assert_eq!(login_service(b, false), "com.meenorah.arvid.open.login");
        assert_eq!(login_service(b, true), "com.meenorah.arvid.open.login.dev");
        assert_eq!(calendar_service(b, false), "com.meenorah.arvid.open.calendar");
        assert_eq!(calendar_service(b, true), "com.meenorah.arvid.open.calendar.dev");
        assert_eq!(OPEN_MEETINGS_ROOT, "Arvid");
        assert_eq!(meetings_root(b), "Arvid");
        assert_eq!(recorded_by(b), Some("arvid-open"));
        assert_eq!(app_name(b), "Arvid");
        // A hash, never a second copy of the text.
        assert_eq!(hex_sha256(about_comments(b)), "65c4691c3628985699f48e3b46212d2bca8ca40c5ffddbf728ab557d2c1f3b2c");
    }

    #[test]
    fn staging_names_are_its_own() {
        let b = Build::Staging;
        assert_eq!(STAGING_APP_ID, "com.meenorah.arvid.staging");
        assert_eq!(login_service(b, false), "com.meenorah.arvid.staging.login");
        assert_eq!(login_service(b, true), "com.meenorah.arvid.staging.login.dev");
        assert_eq!(calendar_service(b, false), "com.meenorah.arvid.staging.calendar");
        assert_eq!(calendar_service(b, true), "com.meenorah.arvid.staging.calendar.dev");
        assert_eq!(STAGING_MEETINGS_ROOT, "Arvid Staging");
        assert_eq!(meetings_root(b), "Arvid Staging");
        assert_eq!(recorded_by(b), Some("arvid-open"), "the uploader's mark is the open build's in both editions");
        assert_eq!(STAGING_APP_NAME, "Arvid Staging");
        assert_eq!(app_name(b), "Arvid Staging");
        assert_eq!(hex_sha256(about_comments(b)), "799c3830225a2b557f26e18e6d674dddf69b35cb66e4c80fae9fa216f56d2973");
        assert_eq!(about_comments(b), about_comments(Build::Open).replace("~/Documents/Arvid.", "~/Documents/Arvid Staging."));
    }

    #[test]
    fn the_closed_about_text_is_unchanged() {
        // A hash, never a second copy of the text.
        assert_eq!(hex_sha256(about_comments(Build::Closed)), "2438434a29f8a05882a28804a8d01a72ad5363aa1ca29c744bd412098cf3f4b7");
    }

    #[test]
    fn the_open_about_texts_name_their_own_folder_and_no_server() {
        for (b, folder) in [(Build::Open, "~/Documents/Arvid."), (Build::Staging, "~/Documents/Arvid Staging.")] {
            let t = about_comments(b);
            assert!(t.ends_with(folder) && !t.contains("arvid-capture") && !t.contains("server-side"), "{b:?}");
        }
    }

    #[test]
    fn the_open_app_id_is_the_one_in_tauri_open_conf() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../../tauri.open.conf.json")).unwrap();
        assert_eq!(conf["identifier"], OPEN_APP_ID);
        assert!(login_service(Build::Open, false).starts_with(OPEN_APP_ID));
    }

    /// The About name, "About …", "Quit …", the app menu and the three window titles come from `app_name`, so the
    /// staging build says "Arvid Staging" wherever a person reads the app's name. A literal left behind would say
    /// "Arvid" in both apps; nothing else would notice. The same holds for the About text and for the two places
    /// that pick the meetings folder: a fixed build there compiles, and Arvid Staging would read production's folder.
    #[test]
    fn every_window_and_menu_name_comes_from_app_name() {
        for (file, src) in [
            ("lib.rs", include_str!("lib.rs")),
            ("panel.rs", include_str!("panel.rs")),
            ("panel_win.rs", include_str!("panel_win.rs")),
            ("detect_card.rs", include_str!("detect_card.rs")),
        ] {
            assert!(src.contains("identity::app_name(identity::BUILD)"), "{file} names the app through app_name");
            for literal in [".title(\"Arvid\")", "Some(\"Arvid\")", "\"About Arvid\"", "\"Quit Arvid\"", "(app, \"Arvid\")"] {
                assert!(!src.contains(literal), "{file} still holds {literal}");
            }
        }
        assert!(include_str!("lib.rs").contains("identity::about_comments(identity::BUILD)"), "the About text is the build's own");
        assert!(include_str!("index/mod.rs").contains("events_dir(&docs, identity::BUILD)"), "the index reads the build's own folder");
        assert!(
            include_str!("meeting_storage/app_io.rs").contains("identity::meetings_root(identity::BUILD)"),
            "meeting storage writes into the build's own folder"
        );
    }

    /// Run by the release job for the staging folder only (`--ignored --exact`, with `EXPECT_EDITION`): the program
    /// it compiles took the edition from the job's environment. The full build is never the edition it names.
    #[test]
    #[ignore = "the release job runs it with EXPECT_EDITION"]
    fn baked_edition_is_expected() {
        let want = std::env::var("EXPECT_EDITION").expect("EXPECT_EDITION names the edition this build must be");
        assert_eq!(BUILD, build_of(true, Some(&want)), "compiled with ARVID_EDITION={:?}", option_env!("ARVID_EDITION"));
    }
}
