//! The app's own name for each program that holds the microphone. A program's path says which app it belongs to (the
//! outermost `.app` folder in it); the app's bundle gives its id and the name the Dock shows. The poller rewrites each
//! tick's microphone users with these before the detector sees them, so a helper becomes its app. A program with no
//! app, or one Arvid cannot read or name, is left out and reported once, by its classifier key and never by a path.
//!
//! Plain functions and one cache, compiled on every system; the Mac calls are `ffi/app_name.rs`. Nothing is looked up
//! while the detection switch is off. Under the person's choice "Only calls" an app that is still "other" after the
//! lookup is left out, with no line, unless it is on `ONLY_CALLS_ALSO`. An app kept in a place where the Mac asks the
//! person before another app reads a file there is never read, so Arvid never makes the Mac ask.

#![cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports))]

use std::collections::HashMap;
use std::path::Path;

use capture_core::meeting_detect::{classify, AppKind, MicUser};

/// One Info.plist value: no such key, a text (as read, maybe empty), or any other kind of value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum InfoText {
    Missing,
    Text(String),
    NotText,
}

/// An app bundle's id and its display name and name, as the system answers them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct BundleRead {
    pub id: String,
    pub display_name: InfoText,
    pub name: InfoText,
}

/// The lookup's four answers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Lookup {
    App { id: String, name: String },
    NoApp,
    Unreadable,
    NoName,
}

/// Why a program was left out.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HeldReason {
    NoApp,
    Unreadable,
    NoName,
}

impl HeldReason {
    pub(crate) fn word(self) -> &'static str {
        match self {
            HeldReason::NoApp => "noApp",
            HeldReason::Unreadable => "unreadable",
            HeldReason::NoName => "noName",
        }
    }
}

/// A program left out: its classifier key, never a path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Held {
    pub key: String,
    pub reason: HeldReason,
}

/// The path up to and including the first component that ends in `.app`; none when there is no such component, or
/// when a `.framework` folder comes before it (an app kept inside a framework is no app).
pub(crate) fn outer_app(path: &str) -> Option<&str> {
    let mut at = 0;
    let mut in_framework = false;
    for part in path.split('/') {
        let end = at + part.len();
        if part.ends_with(".app") {
            return if in_framework { None } else { Some(&path[..end]) };
        }
        if part.ends_with(".framework") {
            in_framework = true;
        }
        at = end + 1;
    }
    None
}

/// Whether `app` lies where the Mac asks the person before another app reads a file: another disk, or the home
/// folder's Desktop, Documents, Downloads, iCloud Drive, cloud folders and app containers. With no home folder known
/// nothing is read.
pub(crate) fn guarded_place(app: &str, home: Option<&Path>) -> bool {
    let Some(home) = home else { return true };
    let app = Path::new(app);
    if app.starts_with("/Volumes") {
        return true;
    }
    [
        "Desktop",
        "Documents",
        "Downloads",
        "Library/Mobile Documents",
        "Library/CloudStorage",
        "Library/Containers",
        "Library/Group Containers",
    ]
    .iter()
    .any(|folder| app.starts_with(home.join(folder)))
}

/// The display name, else the name, else the app folder's name. A key that is there counts only as text that is not
/// empty; any other value is no name, never the next key.
pub(crate) fn app_name(display_name: InfoText, name: InfoText, app: &str) -> Option<String> {
    for value in [display_name, name] {
        match value {
            InfoText::Missing => {}
            InfoText::Text(s) => {
                let s = s.trim();
                return if s.is_empty() { None } else { Some(s.to_string()) };
            }
            InfoText::NotText => return None,
        }
    }
    let folder = app.rsplit('/').next().unwrap_or("");
    let folder = folder.strip_suffix(".app").unwrap_or(folder).trim();
    if folder.is_empty() {
        None
    } else {
        Some(folder.to_string())
    }
}

pub(crate) fn lookup_with(
    pid: u32,
    home: Option<&Path>,
    path_of: impl Fn(u32) -> Option<String>,
    bundle_of: impl Fn(&str) -> Option<BundleRead>,
) -> Lookup {
    let Some(path) = path_of(pid) else { return Lookup::Unreadable };
    let Some(app) = outer_app(&path) else { return Lookup::NoApp };
    if guarded_place(app, home) {
        return Lookup::Unreadable;
    }
    let Some(read) = bundle_of(app) else { return Lookup::Unreadable };
    if read.id.is_empty() {
        return Lookup::Unreadable;
    }
    match app_name(read.display_name, read.name, app) {
        Some(name) => Lookup::App { id: read.id, name },
        None => Lookup::NoName,
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn app_of(pid: u32, home: Option<&Path>) -> Lookup {
    lookup_with(pid, home, crate::ffi::app_name::program_path, crate::ffi::app_name::read_bundle)
}

/// What the poller asks for: nothing (the detection switch is off), only calls, or every app.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Asking {
    Off,
    OnlyCalls,
    EveryApp,
}

/// The switch and the person's choice, as the rewrite's three ways. The switch off asks for nothing.
pub(crate) fn asking(enabled: bool, every_app: bool) -> Asking {
    if !enabled {
        Asking::Off
    } else if every_app {
        Asking::EveryApp
    } else {
        Asking::OnlyCalls
    }
}

/// Apps Only calls asks for besides the meeting apps, browsers and Apple's processes: the Claude desktop app, which its
/// voice mode's helper becomes through the lookup.
pub(crate) const ONLY_CALLS_ALSO: [&str; 1] = ["com.anthropic.claudefordesktop"];

/// The answer kept for each process while it holds the microphone.
pub(crate) struct AppNames {
    kept: HashMap<u32, Lookup>,
}

impl AppNames {
    pub(crate) fn new() -> Self {
        AppNames { kept: HashMap::new() }
    }

    /// The tick's users with each "other" program named by its app, and the programs left out this time. With the
    /// switch off the other programs are left out without a lookup and nothing is reported.
    pub(crate) fn rewrite(&mut self, users: &[MicUser], asking: Asking, mut lookup: impl FnMut(u32) -> Lookup) -> (Vec<MicUser>, Vec<Held>) {
        self.kept.retain(|pid, _| users.iter().any(|u| u.pid == *pid));
        let mut seen = Vec::new();
        let mut held = Vec::new();
        for user in users {
            let info = classify(user.bundle_id.as_deref(), user.name.as_deref());
            if info.kind != AppKind::Other {
                seen.push(user.clone());
                continue;
            }
            if asking == Asking::Off {
                continue;
            }
            let (answer, fresh) = match self.kept.get(&user.pid) {
                Some(kept) => (kept.clone(), false),
                None => {
                    let found = lookup(user.pid);
                    self.kept.insert(user.pid, found.clone());
                    (found, true)
                }
            };
            let reason = match answer {
                Lookup::App { id, name } => {
                    if asking == Asking::OnlyCalls
                        && classify(Some(&id), Some(&name)).kind == AppKind::Other
                        && !ONLY_CALLS_ALSO.contains(&id.as_str())
                    {
                        continue;
                    }
                    seen.push(MicUser { pid: user.pid, bundle_id: Some(id), name: Some(name) });
                    continue;
                }
                Lookup::NoApp => HeldReason::NoApp,
                Lookup::Unreadable => HeldReason::Unreadable,
                Lookup::NoName => HeldReason::NoName,
            };
            if fresh {
                held.push(Held { key: info.key, reason });
            }
        }
        (seen, held)
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::path::Path;
    use std::time::{Duration, Instant};

    use capture_core::meeting_detect::{classify, AppInfo, AppKind, DetectSettings, Detector, MicUser, Prompt};

    use super::*;

    const CLAUDE_HELPER: &str = "/Applications/Claude.app/Contents/Frameworks/Claude Helper (Renderer).app/Contents/MacOS/Claude Helper (Renderer)";
    const CLAUDE_ID: &str = "com.anthropic.claudefordesktop";
    /// The person's home folder in these tests.
    const HOME: &str = "/Users/me";

    fn user(pid: u32, bundle: Option<&str>, name: Option<&str>) -> MicUser {
        MicUser { pid, bundle_id: bundle.map(String::from), name: name.map(String::from) }
    }
    fn claude_helper(pid: u32) -> MicUser {
        user(pid, Some("com.anthropic.claudefordesktop.helper"), Some("Claude Helper ("))
    }
    fn app(id: &str, name: &str) -> Lookup {
        Lookup::App { id: id.into(), name: name.into() }
    }
    fn text(s: &str) -> InfoText {
        InfoText::Text(s.into())
    }
    fn left_out(key: &str, reason: HeldReason) -> Held {
        Held { key: key.into(), reason }
    }
    fn bundle(id: &str, display_name: InfoText, name: InfoText) -> BundleRead {
        BundleRead { id: id.into(), display_name, name }
    }

    #[test]
    fn a_program_s_app_is_the_outermost_app_folder_in_its_path() {
        assert_eq!(outer_app(CLAUDE_HELPER), Some("/Applications/Claude.app"), "a helper app inside an app is that app");
        assert_eq!(
            outer_app("/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/131.0.6778.86/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)"),
            Some("/Applications/Google Chrome.app")
        );
        assert_eq!(outer_app("/Applications/Discord.app/Contents/MacOS/Discord"), Some("/Applications/Discord.app"));
        assert_eq!(
            outer_app("/Users/me/Applications/zoom.us.app/Contents/Frameworks/ZoomCefHelper.app/Contents/MacOS/ZoomCefHelper"),
            Some("/Users/me/Applications/zoom.us.app")
        );
        assert_eq!(
            outer_app("/Applications/Utilities/Remote Desktop [Beta] (2).app/Contents/MacOS/Remote Desktop"),
            Some("/Applications/Utilities/Remote Desktop [Beta] (2).app"),
            "spaces and brackets in a name"
        );
        assert_eq!(outer_app("/Applications/Claude.app"), Some("/Applications/Claude.app"), "the app folder itself");
    }

    #[test]
    fn a_path_with_no_app_folder_in_it_is_a_command_line_program() {
        for path in [
            "/usr/local/bin/node",
            "/opt/homebrew/bin/ffmpeg",
            "/opt/homebrew/Cellar/sox/14.4.2_6/bin/sox",
            "/usr/bin/python3",
            "/Users/me/whatsapp/bin/recorder",
            "/opt/tools.apps/bin/listen",
            "/Users/me/.app-cache/bin/listen",
            "/Applications/Notes.application/bin/listen",
            "",
            "/",
        ] {
            assert_eq!(outer_app(path), None, "{path:?}");
        }
    }

    /// Python on the Mac runs from a small `Python.app` inside its own framework folder: that is no app, so Python is
    /// a command-line program like `node`, and no bundle is read for it.
    #[test]
    fn an_app_inside_a_framework_folder_is_not_an_app() {
        let python = || bundle("org.python.python", InfoText::Missing, text("Python"));
        for path in [
            "/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework/Versions/3.9/Resources/Python.app/Contents/MacOS/Python",
            "/Library/Frameworks/Python.framework/Versions/3.13/Resources/Python.app/Contents/MacOS/Python",
            "/opt/homebrew/Cellar/python@3.13/3.13.1/Frameworks/Python.framework/Versions/3.13/Resources/Python.app/Contents/MacOS/Python",
        ] {
            assert_eq!(outer_app(path), None, "{path}");
            assert_eq!(look(Some(path), Some(python())), (Lookup::NoApp, vec![]), "{path}");
        }
    }

    #[test]
    fn an_app_s_name_is_its_display_name_then_its_name_then_its_folder() {
        assert_eq!(app_name(text("Google Chrome"), text("Chrome"), "/Applications/Google Chrome.app"), Some("Google Chrome".to_string()));
        assert_eq!(app_name(InfoText::Missing, text("Claude"), "/Applications/Claude.app"), Some("Claude".to_string()));
        assert_eq!(
            app_name(InfoText::Missing, InfoText::Missing, "/Applications/Microsoft Remote Desktop.app"),
            Some("Microsoft Remote Desktop".to_string())
        );
        assert_eq!(app_name(text(" Discord "), InfoText::Missing, "/Applications/Discord.app"), Some("Discord".to_string()), "the outer spaces go");
    }

    #[test]
    fn a_name_that_is_not_text_or_is_empty_is_no_name_and_never_a_fallback() {
        let app = "/Applications/Claude.app";
        assert_eq!(app_name(InfoText::NotText, text("Claude"), app), None, "a number or a list where the display name should be");
        assert_eq!(app_name(InfoText::Missing, InfoText::NotText, app), None, "a number or a list where the name should be");
        assert_eq!(app_name(text(""), text("Claude"), app), None, "an empty display name");
        assert_eq!(app_name(text("   "), text("Claude"), app), None, "a display name of spaces");
        assert_eq!(app_name(InfoText::Missing, text(""), app), None, "an empty name");
        assert_eq!(app_name(InfoText::Missing, InfoText::Missing, "/Applications/.app"), None, "a folder with no name");
    }

    /// `lookup_with` for a person whose home is `HOME`, over a made-up path and bundle; the folders the bundle read was
    /// asked for.
    fn look(path: Option<&str>, answer: Option<BundleRead>) -> (Lookup, Vec<String>) {
        look_in(Some(Path::new(HOME)), path, answer)
    }
    fn look_in(home: Option<&Path>, path: Option<&str>, answer: Option<BundleRead>) -> (Lookup, Vec<String>) {
        let asked = RefCell::new(Vec::new());
        let found = lookup_with(
            501,
            home,
            |pid| {
                assert_eq!(pid, 501);
                path.map(String::from)
            },
            |folder| {
                asked.borrow_mut().push(folder.to_string());
                answer.clone()
            },
        );
        (found, asked.into_inner())
    }

    #[test]
    fn the_lookup_answers_the_app_or_says_why_there_is_none() {
        let claude = || bundle(CLAUDE_ID, InfoText::Missing, text("Claude"));
        assert_eq!(look(None, Some(claude())), (Lookup::Unreadable, vec![]), "a process that ended, or a path the system refused");
        assert_eq!(look(Some("/opt/homebrew/bin/sox"), Some(claude())), (Lookup::NoApp, vec![]), "a command-line program: no bundle is read");
        let outer = vec!["/Applications/Claude.app".to_string()];
        assert_eq!(look(Some(CLAUDE_HELPER), None), (Lookup::Unreadable, outer.clone()), "no bundle there, or one with no id");
        assert_eq!(look(Some(CLAUDE_HELPER), Some(bundle("", InfoText::Missing, text("Claude")))), (Lookup::Unreadable, outer.clone()), "an empty id");
        assert_eq!(look(Some(CLAUDE_HELPER), Some(bundle(CLAUDE_ID, InfoText::NotText, text("Claude")))), (Lookup::NoName, outer.clone()));
        assert_eq!(look(Some(CLAUDE_HELPER), Some(claude())), (app(CLAUDE_ID, "Claude"), outer), "the outer app's id and name");
    }

    /// The Mac asks the person before another app reads a file in these places; Arvid never reads a bundle there, so
    /// it never makes the Mac ask. Every other place is read.
    #[test]
    fn an_app_in_a_place_the_mac_guards_is_unreadable_and_its_bundle_is_never_read() {
        let me = Some(Path::new(HOME));
        let claude = || bundle(CLAUDE_ID, InfoText::Missing, text("Claude"));
        for folder in [
            "/Users/me/Desktop/Claude.app",
            "/Users/me/Documents/Tools/Claude.app",
            "/Users/me/Downloads/Claude.app",
            "/Users/me/Library/Mobile Documents/com~apple~CloudDocs/Claude.app",
            "/Users/me/Library/CloudStorage/Dropbox/Claude.app",
            "/Users/me/Library/Containers/com.example.tools/Data/Claude.app",
            "/Users/me/Library/Group Containers/group.com.example.tools/Claude.app",
            "/Volumes/Claude/Claude.app",
        ] {
            assert!(guarded_place(folder, me), "{folder}");
            let program = format!("{folder}/Contents/MacOS/Claude");
            assert_eq!(look_in(me, Some(program.as_str()), Some(claude())), (Lookup::Unreadable, vec![]), "{folder}: no bundle is read");
        }
        for folder in [
            "/Applications/Claude.app",
            "/System/Applications/Calculator.app",
            "/Users/me/Applications/Claude.app",
            "/opt/homebrew/Caskroom/claude/1.0/Claude.app",
            "/Users/me/Desktop Apps/Claude.app",
        ] {
            assert!(!guarded_place(folder, me), "{folder}");
            let program = format!("{folder}/Contents/MacOS/Claude");
            assert_eq!(
                look_in(me, Some(program.as_str()), Some(claude())),
                (app(CLAUDE_ID, "Claude"), vec![folder.to_string()]),
                "{folder}: read and named"
            );
        }
        assert!(guarded_place("/Applications/Claude.app", None), "no home folder known: nothing is read");
    }

    #[test]
    fn a_helper_becomes_its_app_with_the_app_s_id_and_name_and_the_card_names_the_app() {
        let mut known = AppNames::new();
        let (users, held) = known.rewrite(&[claude_helper(501), claude_helper(502)], Asking::EveryApp, |_| app(CLAUDE_ID, "Claude"));
        assert_eq!(held, vec![]);
        assert_eq!(users, vec![user(501, Some(CLAUDE_ID), Some("Claude")), user(502, Some(CLAUDE_ID), Some("Claude"))]);
        assert_eq!(
            classify(users[0].bundle_id.as_deref(), users[0].name.as_deref()),
            AppInfo { kind: AppKind::Other, key: CLAUDE_ID.into(), name: "Claude".into() }
        );
        // The detector sees one app, Claude, and asks about it by that name.
        let b = Instant::now();
        let mut d = Detector::new(DetectSettings { enabled: true, ask_other_apps: true, muted: vec![] });
        assert_eq!(d.observe(&[], b, false, true), None);
        assert_eq!(d.observe(&users, b + Duration::from_secs(1), false, true), None);
        assert_eq!(
            d.observe(&users, b + Duration::from_secs(6), false, true),
            Some(Prompt { kind: AppKind::Other, key: CLAUDE_ID.into(), name: "Claude".into() })
        );
    }

    #[test]
    fn zoom_s_helper_becomes_zoom_the_meeting_app() {
        let helper = user(700, Some("us.zoom.ZoomCefHelper.renderer"), Some("ZoomCefHelper ("));
        assert_eq!(classify(helper.bundle_id.as_deref(), helper.name.as_deref()).kind, AppKind::Other, "on its own the helper is an other app");
        let mut known = AppNames::new();
        let (users, held) = known.rewrite(&[helper], Asking::EveryApp, |_| app("us.zoom.xos", "zoom.us"));
        assert!(held.is_empty());
        assert_eq!(
            classify(users[0].bundle_id.as_deref(), users[0].name.as_deref()),
            AppInfo { kind: AppKind::Meeting, key: "us.zoom.xos".into(), name: "Zoom".into() }
        );
    }

    #[test]
    fn meeting_apps_browsers_and_apple_s_own_processes_are_never_looked_up() {
        let users = vec![
            user(100, Some("us.zoom.xos"), Some("zoom.us")),
            user(101, Some("com.microsoft.teams2.helper"), Some("Microsoft Teams")),
            user(102, Some("com.google.Chrome.helper"), Some("Google Chrome H")),
            user(103, Some("com.apple.WebKit.GPU"), Some("com.apple.WebKit")),
            user(104, None, Some("avconferenced")),
            user(105, Some(""), Some("corespeechd")),
            user(106, Some("com.apple.VoiceMemos"), Some("VoiceMemos")),
            user(107, Some("com.meenorah.arvid.staging"), Some("Arvid Staging")),
        ];
        let mut asked: Vec<u32> = Vec::new();
        let mut known = AppNames::new();
        let (seen, held) = known.rewrite(&users, Asking::EveryApp, |pid| {
            asked.push(pid);
            Lookup::Unreadable
        });
        assert_eq!(asked, Vec::<u32>::new(), "nothing here is looked up: Safari's and FaceTime's processes have no app around them");
        assert_eq!(seen, users);
        assert!(held.is_empty());
    }

    #[test]
    fn a_command_line_program_and_an_app_that_cannot_be_read_or_named_are_left_out() {
        let users = vec![
            user(801, None, Some("node")),
            user(802, Some("com.example.recorder"), Some("recorder")),
            user(803, Some("com.example.gone"), Some("gone")),
            user(804, Some("com.example.blank"), Some("blank")),
            user(805, Some("com.hnc.Discord.helper.Renderer"), Some("Discord Helper (")),
        ];
        let mut known = AppNames::new();
        let (seen, held) = known.rewrite(&users, Asking::EveryApp, |pid| match pid {
            801 | 802 => Lookup::NoApp,
            803 => Lookup::Unreadable,
            804 => Lookup::NoName,
            _ => app("com.hnc.Discord", "Discord"),
        });
        assert_eq!(seen, vec![user(805, Some("com.hnc.Discord"), Some("Discord"))], "only the app Arvid can name; never a program's short name");
        assert_eq!(
            held,
            vec![
                left_out("node", HeldReason::NoApp),
                left_out("com.example.recorder", HeldReason::NoApp),
                left_out("com.example.gone", HeldReason::Unreadable),
                left_out("com.example.blank", HeldReason::NoName),
            ]
        );
        assert_eq!(
            [HeldReason::NoApp, HeldReason::Unreadable, HeldReason::NoName].map(HeldReason::word),
            ["noApp", "unreadable", "noName"]
        );
    }

    /// One tick with the switch on and a lookup that counts its calls: process 801 is a command-line program, every
    /// other is Claude.
    fn tick(known: &mut AppNames, users: &[MicUser], asked: &mut Vec<u32>) -> (Vec<MicUser>, Vec<Held>) {
        known.rewrite(users, Asking::EveryApp, |pid| {
            asked.push(pid);
            if pid == 801 {
                Lookup::NoApp
            } else {
                app(CLAUDE_ID, "Claude")
            }
        })
    }

    #[test]
    fn the_lookup_runs_once_per_process_while_it_holds_the_microphone_and_again_for_an_id_that_comes_back() {
        let (mut known, mut asked) = (AppNames::new(), Vec::new());
        let claude = user(501, Some(CLAUDE_ID), Some("Claude"));
        assert_eq!(tick(&mut known, &[claude_helper(501)], &mut asked).0, vec![claude.clone()]);
        assert_eq!(tick(&mut known, &[claude_helper(501)], &mut asked).0, vec![claude.clone()], "the kept answer");
        assert_eq!(asked, vec![501], "one bundle read for the process across ticks");
        tick(&mut known, &[claude_helper(501), claude_helper(502)], &mut asked);
        assert_eq!(asked, vec![501, 502]);
        tick(&mut known, &[claude_helper(502)], &mut asked);
        assert_eq!(asked, vec![501, 502], "502 is kept; 501 left the list and its answer is dropped");
        assert_eq!(tick(&mut known, &[claude_helper(501)], &mut asked).0, vec![claude], "an id that comes back is asked again");
        assert_eq!(asked, vec![501, 502, 501]);
    }

    #[test]
    fn a_program_left_out_is_reported_once_per_process_and_again_for_an_id_that_comes_back() {
        let (mut known, mut asked) = (AppNames::new(), Vec::new());
        let node = user(801, None, Some("node"));
        assert_eq!(tick(&mut known, &[node.clone()], &mut asked), (vec![], vec![left_out("node", HeldReason::NoApp)]));
        assert_eq!(tick(&mut known, &[node.clone()], &mut asked), (vec![], vec![]), "at most once per process");
        assert_eq!(tick(&mut known, &[], &mut asked), (vec![], vec![]));
        assert_eq!(tick(&mut known, &[node], &mut asked), (vec![], vec![left_out("node", HeldReason::NoApp)]), "a process that came back");
        assert_eq!(asked, vec![801, 801]);
    }

    /// With the switch off, Arvid does not watch which programs use the microphone: no lookup, nothing to log, and the
    /// other apps are left out. Meeting apps, browsers and Apple's processes pass as they are, so switching on during a
    /// call still asks; the other apps are then looked up and asked for as new.
    #[test]
    fn with_detection_switched_off_nothing_is_looked_up_or_reported_and_other_apps_are_left_out() {
        let zoom = user(100, Some("us.zoom.xos"), Some("zoom.us"));
        let webkit = user(103, Some("com.apple.WebKit.GPU"), Some("com.apple.WebKit"));
        let daemon = user(105, Some(""), Some("corespeechd"));
        let users = vec![zoom.clone(), webkit.clone(), daemon.clone(), claude_helper(502), user(801, None, Some("node"))];
        let (mut known, mut asked) = (AppNames::new(), Vec::new());
        let off = known.rewrite(&users, Asking::Off, |pid| {
            asked.push(pid);
            app(CLAUDE_ID, "Claude")
        });
        assert_eq!(off, (vec![zoom.clone(), webkit.clone(), daemon.clone()], vec![]), "the other apps left out, nothing reported");
        assert_eq!(asked, Vec::<u32>::new(), "nothing is looked up while the switch is off");
        assert_eq!(
            tick(&mut known, &users, &mut asked),
            (vec![zoom, webkit, daemon, user(502, Some(CLAUDE_ID), Some("Claude"))], vec![left_out("node", HeldReason::NoApp)]),
            "switched on: the other apps are named, and a program left out is reported"
        );
        assert_eq!(asked, vec![502, 801]);
    }

    #[test]
    fn the_switch_and_the_person_s_choice_make_the_rewrite_s_three_ways() {
        assert_eq!(asking(false, true), Asking::Off, "the switch off: nothing is looked up, whatever the choice");
        assert_eq!(asking(false, false), Asking::Off);
        assert_eq!(asking(true, true), Asking::EveryApp);
        assert_eq!(asking(true, false), Asking::OnlyCalls);
        assert_eq!(ONLY_CALLS_ALSO, [CLAUDE_ID], "Only calls adds the Claude desktop app, by its id, and nothing else");
    }

    /// Only calls: every other program is still looked up (only the lookup can tell what it is); Claude's helper comes
    /// out as Claude; another named app is left out with no line; a program the name rule leaves out is reported as
    /// before. Every app, the same tick: every named app comes out.
    #[test]
    fn only_calls_keeps_claude_by_its_id_and_leaves_another_named_app_out_with_no_line() {
        let users = vec![
            claude_helper(501),
            user(601, Some("com.example.dictate.helper"), Some("Dictate Helper")),
            user(805, Some("com.hnc.Discord.helper.Renderer"), Some("Discord Helper (")),
            user(801, None, Some("node")),
        ];
        let named = |pid: u32| match pid {
            501 => app(CLAUDE_ID, "Claude"),
            601 => app("com.example.dictate", "Dictate"),
            801 => Lookup::NoApp,
            _ => app("com.hnc.Discord", "Discord"),
        };
        let mut asked = Vec::new();
        let mut known = AppNames::new();
        let first = known.rewrite(&users, Asking::OnlyCalls, |pid| {
            asked.push(pid);
            named(pid)
        });
        assert_eq!(asked, vec![501, 601, 805, 801], "the lookup still runs for every other program");
        assert_eq!(
            first,
            (vec![user(501, Some(CLAUDE_ID), Some("Claude"))], vec![left_out("node", HeldReason::NoApp)]),
            "Claude kept; the dictation app and Discord left out with no line; node reported as before"
        );
        assert_eq!(
            known.rewrite(&users, Asking::OnlyCalls, named),
            (vec![user(501, Some(CLAUDE_ID), Some("Claude"))], vec![]),
            "the next tick: the kept answers, nothing reported again"
        );
        let mut every = AppNames::new();
        assert_eq!(
            every.rewrite(&users, Asking::EveryApp, named).0,
            vec![
                user(501, Some(CLAUDE_ID), Some("Claude")),
                user(601, Some("com.example.dictate"), Some("Dictate")),
                user(805, Some("com.hnc.Discord"), Some("Discord")),
            ],
            "Every app: every named app asks, as before"
        );
    }

    /// Only calls leaves meeting apps, browsers and Apple's processes as they are, none looked up, and Zoom's helper
    /// still becomes Zoom, the meeting app: the filter runs after the lookup.
    #[test]
    fn only_calls_leaves_meeting_apps_browsers_and_apple_s_processes_as_they_are_and_zoom_s_helper_is_zoom() {
        let users = vec![
            user(100, Some("us.zoom.xos"), Some("zoom.us")),
            user(101, Some("com.microsoft.teams2.helper"), Some("Microsoft Teams")),
            user(102, Some("com.google.Chrome.helper"), Some("Google Chrome H")),
            user(103, Some("com.apple.WebKit.GPU"), Some("com.apple.WebKit")),
            user(104, None, Some("avconferenced")),
            user(105, Some(""), Some("corespeechd")),
            user(700, Some("us.zoom.ZoomCefHelper.renderer"), Some("ZoomCefHelper (")),
        ];
        let mut asked: Vec<u32> = Vec::new();
        let mut known = AppNames::new();
        let (seen, held) = known.rewrite(&users, Asking::OnlyCalls, |pid| {
            asked.push(pid);
            app("us.zoom.xos", "zoom.us")
        });
        assert_eq!(asked, vec![700], "only the helper, an other program on its own, is looked up");
        let mut want = users[..6].to_vec();
        want.push(user(700, Some("us.zoom.xos"), Some("zoom.us")));
        assert_eq!(seen, want);
        assert!(held.is_empty());
        assert_eq!(classify(seen[6].bundle_id.as_deref(), seen[6].name.as_deref()).kind, AppKind::Meeting, "Zoom's helper is Zoom, a meeting app");
    }

    /// Only calls keeps a browser the lookup names: a program with no id of its own, other to the detector, that the
    /// lookup finds inside Chrome is Chrome, a browser, and still asks.
    #[test]
    fn only_calls_keeps_a_browser_found_by_the_lookup() {
        let helper = user(900, None, Some("Google Chrome Helper (Renderer)"));
        assert_eq!(classify(helper.bundle_id.as_deref(), helper.name.as_deref()).kind, AppKind::Other, "other before the lookup");
        let mut known = AppNames::new();
        let (seen, held) = known.rewrite(&[helper], Asking::OnlyCalls, |_| app("com.google.Chrome", "Google Chrome"));
        assert_eq!(seen, vec![user(900, Some("com.google.Chrome"), Some("Google Chrome"))], "Chrome, a browser, asks under Only calls");
        assert!(held.is_empty());
    }
}
