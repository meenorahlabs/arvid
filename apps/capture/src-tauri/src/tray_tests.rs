//! The menu bar icon (Mac) and the tray icon (Windows): the menu's ids and the one table that routes them, the rows
//! per state, the words with the edition's name filled in, the hover text, the icon file per system and edition, the
//! recording dot drawn into a copy of the icon, the one decision whether the menu may be set, Windows' left click, and
//! the source rules that hold each item to the path the window's own button runs. No test makes a real icon: each one
//! calls a pure function or reads source text. Wired from `lib.rs` as `#[cfg(test)] mod tray_tests;`. Its name holds
//! neither `index_` nor `assistant_link`: the Windows job compiles it, and runs neither.

use tauri::image::Image;
use tauri::tray::{MouseButton, MouseButtonState};

use crate::identity::Build;
use crate::tray::{
    action_for, dot_for, fill, icon_for, image, opens_window, picture, refusal, rows, tooltip, with_dot, Action, Dot,
    Icon, Menu, Row, State, IDS, LINE_ID, MAC_DOT, OPEN_ID, QUIT_ID, SETTINGS_ID, START_ID, STOP_ID, WINDOWS_DOT,
};

const TRAY: &str = include_str!("tray.rs");
const LIB: &str = include_str!("lib.rs");

/// The text of the top-level function that starts at `head`, up to its closing line.
fn body<'a>(src: &'a str, head: &str) -> &'a str {
    let at = src.find(head).unwrap_or_else(|| panic!("{head} is not there"));
    let rest = &src[at..];
    &rest[..rest.find("\n}\n").unwrap_or_else(|| panic!("{head} has no end"))]
}

/// The arm of `run`'s match that starts with `name =>`; exactly one.
fn arm<'a>(arms: &[&'a str], name: &str) -> &'a str {
    let found: Vec<&'a str> = arms.iter().copied().filter(|a| a.trim_start().starts_with(&format!("{name} =>"))).collect();
    assert_eq!(found.len(), 1, "one arm for {name}: {arms:?}");
    found[0]
}

fn menu(state: State, line: &str) -> Menu {
    Menu {
        state,
        start: Some("Start meeting".to_string()),
        stop: "Stop meeting".to_string(),
        open: "Open {app}".to_string(),
        settings: "Settings…".to_string(),
        quit: "Quit {app}".to_string(),
        line: line.to_string(),
    }
}

fn item(id: &'static str, text: &str) -> Row {
    Row::Item { id, text: text.to_string(), enabled: true }
}

fn grey(text: &str) -> Row {
    Row::Item { id: LINE_ID, text: text.to_string(), enabled: false }
}

fn sum(i: &Image<'_>) -> u64 {
    i.rgba().iter().map(|&b| u64::from(b)).sum()
}

fn flat(w: u32, h: u32) -> Image<'static> {
    Image::new_owned([10u8, 20, 30, 200].repeat((w * h) as usize), w, h)
}

fn px(i: &Image<'_>, x: u32, y: u32) -> [u8; 4] {
    let o = ((y * i.width() + x) * 4) as usize;
    [i.rgba()[o], i.rgba()[o + 1], i.rgba()[o + 2], i.rgba()[o + 3]]
}

/// The pixels that differ, as (x, y).
fn changed(before: &Image<'_>, after: &Image<'_>) -> Vec<(u32, u32)> {
    assert_eq!((before.width(), before.height()), (after.width(), after.height()), "the same size");
    let w = before.width();
    let (a, b) = (before.rgba(), after.rgba());
    (0..a.len() / 4).filter(|i| a[i * 4..i * 4 + 4] != b[i * 4..i * 4 + 4]).map(|i| (i as u32 % w, i as u32 / w)).collect()
}

fn bounds(p: &[(u32, u32)]) -> (u32, u32, u32, u32) {
    (
        p.iter().map(|q| q.0).min().unwrap(),
        p.iter().map(|q| q.0).max().unwrap(),
        p.iter().map(|q| q.1).min().unwrap(),
        p.iter().map(|q| q.1).max().unwrap(),
    )
}

fn count(i: &Image<'_>, keep: impl Fn(&[u8]) -> bool) -> usize {
    i.rgba().chunks(4).filter(|p| keep(p)).count()
}

#[test]
fn every_tray_id_starts_with_tray_is_its_own_and_is_no_app_menu_id() {
    assert_eq!(IDS, [START_ID, STOP_ID, OPEN_ID, SETTINGS_ID, QUIT_ID, LINE_ID]);
    assert_eq!(IDS, ["tray-start", "tray-stop", "tray-open", "tray-settings", "tray-quit", "tray-line"]);
    for (i, id) in IDS.iter().enumerate() {
        assert!(id.starts_with("tray-"), "{id}");
        assert!(!IDS[i + 1..].contains(id), "{id} twice");
        for app_menu in [crate::SETTINGS_MENU_ID, crate::QUIT_MENU_ID, crate::SHOW_MAIN_MENU_ID] {
            assert_ne!(*id, app_menu, "a tray id equal to an app menu id would run the app menu's branch instead");
        }
    }
}

#[test]
fn each_item_s_id_names_one_action_and_anything_else_names_none() {
    assert_eq!(action_for(START_ID), Some(Action::Start));
    assert_eq!(action_for(STOP_ID), Some(Action::Stop));
    assert_eq!(action_for(OPEN_ID), Some(Action::Open));
    assert_eq!(action_for(SETTINGS_ID), Some(Action::Settings));
    assert_eq!(action_for(QUIT_ID), Some(Action::Quit));
    for other in [LINE_ID, "", "tray-", "tray", "settings", "quit", "show-main", "TRAY-START", "tray-start ", " tray-quit", "tray-quit-now"] {
        assert_eq!(action_for(other), None, "{other:?} runs nothing");
    }
}

#[test]
fn each_action_runs_the_path_the_window_s_own_button_runs() {
    let run = body(TRAY, "pub(crate) fn run(");
    let arms: Vec<&str> = run.split("Action::").skip(1).collect();
    assert_eq!(arms.len(), 5, "one match, one arm per action and nothing else: {run}");
    let start = arm(&arms, "Start");
    assert!(start.contains("detect::start_meeting(app, ") && start.contains("detect::START_MEETING_EVENT)"), "Start runs the path of Home's button and the card's: {start}");
    let stop = arm(&arms, "Stop");
    assert!(stop.contains("emit_to(panel::MAIN_LABEL, STOP_MEETING_EVENT, ())"), "Stop asks main to stop, as the strip's button does: {stop}");
    assert!(!stop.contains("show_main"), "Stop leaves the window where it is: {stop}");
    let open = arm(&arms, "Open");
    assert!(open.contains("panel::show_main(app)"), "{open}");
    let settings = arm(&arms, "Settings");
    assert!(settings.contains("open_settings(app)") && !settings.contains("emit"), "Settings goes through the app menu's own function: {settings}");
    let quit = arm(&arms, "Quit");
    assert!(quit.contains("quit_from_menu(app)") && !quit.contains("exit(") && !quit.contains("asks_first"), "Quit goes through the app menu's own function: {quit}");
}

#[test]
fn nothing_running_offers_start_then_open_settings_and_quit() {
    let idle = rows(&menu(State::Idle, ""), "Arvid");
    assert_eq!(
        idle,
        vec![item(START_ID, "Start meeting"), Row::Separator, item(OPEN_ID, "Open Arvid"), item(SETTINGS_ID, "Settings…"), Row::Separator, item(QUIT_ID, "Quit Arvid")]
    );
    let mut none = menu(State::Idle, "");
    none.start = None;
    assert_eq!(
        rows(&none, "Arvid"),
        vec![item(OPEN_ID, "Open Arvid"), item(SETTINGS_ID, "Settings…"), Row::Separator, item(QUIT_ID, "Quit Arvid")],
        "no primary action: no Start and no line under it"
    );
    none.start = Some(String::new());
    assert_eq!(rows(&none, "Arvid").len(), 4, "an empty word is no Start either");
    assert_eq!(rows(&menu(State::Idle, "Recording since 14:05"), "Arvid"), idle, "idle shows no grey line, whatever line it was given");
}

#[test]
fn starting_and_recording_show_the_grey_line_first_then_stop_and_never_start() {
    for (state, line) in [(State::Starting, "Starting the meeting…"), (State::Recording, "Recording since 14:05")] {
        assert_eq!(
            rows(&menu(state, line), "Arvid"),
            vec![
                grey(line),
                item(STOP_ID, "Stop meeting"),
                Row::Separator,
                item(OPEN_ID, "Open Arvid"),
                item(SETTINGS_ID, "Settings…"),
                Row::Separator,
                item(QUIT_ID, "Quit Arvid"),
            ],
            "{state:?}"
        );
    }
}

#[test]
fn finishing_shows_the_grey_line_and_offers_neither_start_nor_stop() {
    let got = rows(&menu(State::Finishing, "Finishing the meeting…"), "Arvid");
    assert_eq!(
        got,
        vec![grey("Finishing the meeting…"), Row::Separator, item(OPEN_ID, "Open Arvid"), item(SETTINGS_ID, "Settings…"), Row::Separator, item(QUIT_ID, "Quit Arvid")]
    );
    assert!(got.iter().any(|r| matches!(r, Row::Item { id, enabled: false, .. } if *id == LINE_ID)), "the grey line is there, so the check below looks at a real menu");
    for id in [START_ID, STOP_ID] {
        assert!(!got.iter().any(|r| matches!(r, Row::Item { id: i, .. } if *i == id)), "{id} while finishing");
    }
}

#[test]
fn the_edition_s_name_fills_app_in_every_word_in_both_languages() {
    assert_eq!(fill("Open {app}", "Arvid Staging"), "Open Arvid Staging");
    assert_eq!(fill("Quit {app}", "Arvid"), "Quit Arvid");
    assert_eq!(fill("Settings…", "Arvid Staging"), "Settings…", "a word without {{app}} is left as it is");
    assert_eq!(fill("{app} · {app}", "Arvid"), "Arvid · Arvid", "every {{app}}");
    assert_eq!(fill("Open {apps} {App}", "Arvid"), "Open {apps} {App}", "only {{app}} itself");
    let nb = Menu {
        state: State::Recording,
        start: Some("Start møte".to_string()),
        stop: "Stopp møte".to_string(),
        open: "Åpne {app}".to_string(),
        settings: "Innstillinger…".to_string(),
        quit: "Avslutt {app}".to_string(),
        line: "Tar opp siden 09:05".to_string(),
    };
    assert_eq!(
        rows(&nb, "Arvid Staging"),
        vec![
            grey("Tar opp siden 09:05"),
            item(STOP_ID, "Stopp møte"),
            Row::Separator,
            item(OPEN_ID, "Åpne Arvid Staging"),
            item(SETTINGS_ID, "Innstillinger…"),
            Row::Separator,
            item(QUIT_ID, "Avslutt Arvid Staging"),
        ]
    );
    assert_eq!(TRAY.matches("identity::app_name(").count(), 1, "one source of the name");
    assert_eq!(TRAY.matches("identity::app_name(identity::BUILD)").count(), 1, "and it is this build's own");
}

#[test]
fn the_hover_text_is_the_name_and_while_recording_also_the_grey_line() {
    assert_eq!(tooltip(&menu(State::Idle, ""), "Arvid"), "Arvid");
    assert_eq!(tooltip(&menu(State::Starting, "Starting the meeting…"), "Arvid Staging"), "Arvid Staging");
    assert_eq!(tooltip(&menu(State::Finishing, "Finishing the meeting…"), "Arvid"), "Arvid");
    assert_eq!(tooltip(&menu(State::Recording, "Recording since 14:05"), "Arvid"), "Arvid · Recording since 14:05");
    assert_eq!(tooltip(&menu(State::Recording, "Tar opp siden 14:05"), "Arvid Staging"), "Arvid Staging · Tar opp siden 14:05");
}

#[test]
fn the_menu_reads_exactly_the_shape_the_shell_sends() {
    let sent = r#"{"state":"recording","start":"Start meeting","stop":"Stop meeting","open":"Open {app}","settings":"Settings…","quit":"Quit {app}","line":"Recording since 14:05"}"#;
    let m: Menu = serde_json::from_str(sent).unwrap();
    assert_eq!(m.state, State::Recording);
    assert_eq!(rows(&m, "Arvid"), rows(&menu(State::Recording, "Recording since 14:05"), "Arvid"));
    let idle: Menu = serde_json::from_str(r#"{"state":"idle","start":null,"stop":"Stop meeting","open":"Open {app}","settings":"Settings…","quit":"Quit {app}","line":""}"#).unwrap();
    assert_eq!((idle.state, idle.start), (State::Idle, None));
    for (word, state) in [("idle", State::Idle), ("starting", State::Starting), ("recording", State::Recording), ("finishing", State::Finishing)] {
        let m: Menu = serde_json::from_str(&sent.replace("\"recording\"", &format!("\"{word}\""))).unwrap();
        assert_eq!(m.state, state, "{word}");
    }
    for bad in ["\"live\"", "\"Recording\"", "\"\"", "null"] {
        assert!(serde_json::from_str::<Menu>(&sent.replace("\"recording\"", bad)).is_err(), "{bad} is no state");
    }
    assert!(serde_json::from_str::<Menu>(&sent.replace(",\"line\":\"Recording since 14:05\"", "")).is_err(), "a menu without its line is refused");
}

#[test]
fn the_icon_follows_the_system_and_on_windows_the_edition() {
    for build in [Build::Closed, Build::Open, Build::Staging] {
        assert_eq!(icon_for(build, true), Icon::MenuBar, "{build:?}: a menu bar icon is one colour, the same mark for every edition");
    }
    assert_eq!(icon_for(Build::Closed, false), Icon::Tray);
    assert_eq!(icon_for(Build::Open, false), Icon::Tray, "production's tile is slate");
    assert_eq!(icon_for(Build::Staging, false), Icon::TrayStaging, "Arvid Staging's tile is orange");
    for (icon, w, h, total) in [(Icon::MenuBar, 31, 36, 91_429), (Icon::Tray, 32, 32, 550_243), (Icon::TrayStaging, 32, 32, 637_414)] {
        let i = image(icon);
        assert_eq!((i.width(), i.height()), (w, h), "{icon:?}");
        assert_eq!(i.rgba().len(), (w * h * 4) as usize, "{icon:?}");
        assert_eq!(sum(&i), total, "{icon:?}: the committed file, whose bytes tray-icons.test.ts pins");
    }
    assert_eq!(TRAY.matches("icon_for(identity::BUILD, cfg!(target_os = \"macos\"))").count(), 1, "the icon is picked by this build and this system");
    assert_eq!(TRAY.matches("tauri::include_image!(").count(), 3, "the three files are taken in when Arvid is compiled");
    for never in ["from_bytes(", "from_path(", "image-png", "image-ico", "load_from_memory"] {
        assert!(!TRAY.contains(never), "{never}: never read at run time, and never through a tauri feature that changes the lock");
    }
}

#[test]
fn the_mac_dot_is_black_solid_inside_clear_in_its_ring_and_leaves_every_other_pixel_alone() {
    assert_eq!(MAC_DOT, Dot { cx: 25.0, cy: 30.0, r: 5.5, ring: 7.5, rgb: [0, 0, 0] });
    assert_eq!(dot_for(Icon::MenuBar), MAC_DOT);
    let before = flat(31, 36);
    let after = with_dot(&before, &MAC_DOT);
    assert_eq!((after.width(), after.height()), (31, 36));
    // The centre row, from the left: the first pixel outside, the ring's soft outer edge, the clear ring, the dot's
    // soft edge, the solid dot, and its edge in the image's last column.
    assert_eq!(px(&after, 16, 30), [10, 20, 30, 200], "the first pixel outside the ring is unchanged");
    assert_eq!(px(&after, 17, 30), [10, 20, 30, 100], "the ring's outer edge: half its samples in the ring");
    assert_eq!(px(&after, 18, 30), [10, 20, 30, 0], "in the ring: fully clear");
    assert_eq!(px(&after, 19, 30), [0, 0, 0, 128], "the dot's edge: 8 of 16 samples");
    for x in 20..=29 {
        assert_eq!(px(&after, x, 30), [0, 0, 0, 255], "the dot at ({x}, 30) is solid");
    }
    assert_eq!(px(&after, 30, 30), [0, 0, 0, 128]);
    // The centre column, from the top, down to the image's last row.
    assert_eq!(px(&after, 25, 21), [10, 20, 30, 200]);
    assert_eq!(px(&after, 25, 22), [10, 20, 30, 100]);
    assert_eq!(px(&after, 25, 23), [10, 20, 30, 0]);
    assert_eq!(px(&after, 25, 24), [0, 0, 0, 128]);
    assert_eq!(px(&after, 25, 25), [0, 0, 0, 255]);
    assert_eq!(px(&after, 25, 35), [0, 0, 0, 128]);
    let moved = changed(&before, &after);
    assert_eq!(moved.len(), 176);
    assert_eq!(bounds(&moved), (17, 30, 22, 35), "nothing outside the ring's box changes");
    assert_eq!(count(&after, |p| p == [0, 0, 0, 255]), 80, "solid dot pixels");
    assert_eq!(count(&after, |p| p[3] == 0), 32, "fully clear ring pixels");
}

#[test]
fn the_windows_dot_is_the_app_s_recording_red_and_larger() {
    assert_eq!(WINDOWS_DOT, Dot { cx: 25.0, cy: 25.0, r: 6.5, ring: 8.5, rgb: [215, 40, 40] });
    assert_eq!(dot_for(Icon::Tray), WINDOWS_DOT);
    assert_eq!(dot_for(Icon::TrayStaging), WINDOWS_DOT);
    let before = flat(32, 32);
    let after = with_dot(&before, &WINDOWS_DOT);
    assert_eq!(px(&after, 15, 25), [10, 20, 30, 200], "the first pixel outside the ring is unchanged");
    assert_eq!(px(&after, 16, 25), [10, 20, 30, 100]);
    assert_eq!(px(&after, 17, 25), [10, 20, 30, 0]);
    assert_eq!(px(&after, 18, 25), [215, 40, 40, 128]);
    for x in 19..=30 {
        assert_eq!(px(&after, x, 25), [215, 40, 40, 255], "the dot at ({x}, 25) is solid");
    }
    assert_eq!(px(&after, 31, 25), [215, 40, 40, 128], "it ends at 31.5 of 32");
    assert_eq!(px(&after, 25, 15), [10, 20, 30, 200]);
    assert_eq!(px(&after, 25, 17), [10, 20, 30, 0]);
    assert_eq!(px(&after, 25, 31), [215, 40, 40, 128]);
    let moved = changed(&before, &after);
    assert_eq!(moved.len(), 224);
    assert_eq!(bounds(&moved), (16, 31, 16, 31));
    assert_eq!(count(&after, |p| p == [215, 40, 40, 255]), 112, "solid dot pixels");
    assert_eq!(count(&after, |p| p[3] == 0), 40, "fully clear ring pixels");
}

#[test]
fn the_dot_on_each_icon_file_is_drawn_byte_for_byte_by_the_one_rule() {
    // The sum of all RGBA bytes with the dot, and how many pixels the dot changes, on each icon file.
    for (icon, total, moved) in [(Icon::MenuBar, 104_103, 141), (Icon::Tray, 535_077, 219), (Icon::TrayStaging, 608_690, 219)] {
        let plain = image(icon);
        let dotted = with_dot(&plain, &dot_for(icon));
        assert_eq!(sum(&dotted), total, "{icon:?}");
        assert_eq!(changed(&plain, &dotted).len(), moved, "{icon:?}");
    }
    let mac = with_dot(&image(Icon::MenuBar), &MAC_DOT);
    assert_eq!(count(&mac, |p| p[..3] != [0, 0, 0]), 0, "the Mac icon stays one colour with its dot, so macOS can paint it as a template");
}

#[test]
fn the_dot_shows_only_while_recording() {
    for icon in [Icon::MenuBar, Icon::Tray, Icon::TrayStaging] {
        let plain = image(icon);
        let dotted = with_dot(&plain, &dot_for(icon));
        assert_ne!(plain.rgba(), dotted.rgba(), "{icon:?}: the check needs a dot to see");
        assert_eq!(picture(icon, State::Recording).rgba(), dotted.rgba(), "{icon:?}");
        for state in [State::Idle, State::Starting, State::Finishing] {
            assert_eq!(picture(icon, state).rgba(), plain.rgba(), "{icon:?} {state:?}");
        }
    }
}

#[test]
fn only_main_may_set_the_menu_and_with_the_line_off_nothing_is_made() {
    assert_eq!(refusal("main", true), None);
    assert_eq!(refusal("main", false), Some("off"));
    for other in ["panel", "detect", "", "Main"] {
        assert_eq!(refusal(other, true), Some("wrong_window"), "{other:?}");
        assert_eq!(refusal(other, false), Some("wrong_window"), "{other:?}: the window is asked first");
    }
    assert!(crate::edition_settings::menu_bar_icon(Build::Staging), "Arvid Staging has the icon");
    assert!(crate::edition_settings::menu_bar_icon(Build::Open), "production Arvid has the icon");
    assert!(crate::edition_settings::menu_bar_icon(Build::Closed), "and the team build, which reads production's file");
}

#[test]
fn on_windows_a_left_click_s_release_opens_the_window_and_nothing_else_does() {
    for b in [MouseButton::Left, MouseButton::Right, MouseButton::Middle] {
        for s in [MouseButtonState::Up, MouseButtonState::Down] {
            assert_eq!(opens_window(b, s), b == MouseButton::Left && s == MouseButtonState::Up, "{b:?} {s:?}");
        }
    }
    assert_eq!(TRAY.matches("show_menu_on_left_click(").count(), 1);
    let call = TRAY.find("if opens_window(").expect("the click handler asks opens_window");
    let head = &TRAY[..call];
    let cfg = &head[head.rfind("#[cfg(").expect("a cfg above the handler")..];
    assert!(cfg.starts_with("#[cfg(target_os = \"windows\")]"), "the click handler is compiled on Windows only: {cfg}");
    assert!(cfg.contains("show_menu_on_left_click(false)"), "the same statement keeps the menu to the right click: {cfg}");
    let handler = TRAY[call..].split("\n\n").next().unwrap();
    assert!(handler.contains("panel::show_main("), "a left click brings the window forward: {handler}");
}

#[test]
fn the_icon_is_made_in_one_place_behind_the_line_and_every_change_keeps_the_mac_template() {
    // The builder first, so that none of the absence checks below can pass on an empty file.
    assert_eq!(TRAY.matches("TrayIconBuilder::with_id(").count(), 1, "one place makes the icon");
    assert!(!TRAY.contains("TrayIconBuilder::new("));
    let show = body(TRAY, "fn show(");
    assert!(show.contains("TrayIconBuilder::with_id("), "the builder is in show: {show}");
    assert!(show.contains(".icon_as_template(true)"), "the first image is a template on the Mac: {show}");
    let bare = TRAY.match_indices("show(").filter(|(i, _)| !TRAY[..*i].ends_with(|c: char| c.is_alphanumeric() || c == '_')).count();
    assert_eq!(bare, 2, "show is written once and called once");
    assert!(!LIB.contains("tray::show"), "nothing outside the command makes the icon");
    let cmd = body(TRAY, "pub fn tray_set(");
    let line = cmd.find("edition_settings::menu_bar_icon(identity::BUILD)").expect("the command reads the line");
    let asked = cmd.find("refusal(").expect("and asks the one decision");
    let made = cmd.find("show(&app, &menu)").expect("then shows the menu");
    assert!(line < made && asked < made, "nothing is made before the window and the line are asked: {cmd}");
    assert!(cmd.contains("return Ok("), "a refusal returns before anything is made: {cmd}");
    assert!(cmd.contains("refusal(window.label(), "), "the window asked is the one that called: {cmd}");
    // The native menu is the tested rows, hover text and picture, and its ids are the constants' own.
    for part in ["rows(", "tooltip(menu, ", "picture("] {
        assert!(show.contains(part), "{part}: {show}");
    }
    assert_eq!(TRAY.matches("\"tray-").count(), 6, "each id is written once, in its constant");
    // Every later change of the icon keeps it a template on the Mac: the plain call draws the mark plain black.
    assert_eq!(TRAY.matches("set_icon_with_as_template(Some(").count(), 1, "{show}");
    assert!(show.contains("set_icon_with_as_template(Some(") && show.contains(", true)"), "{show}");
    assert!(!TRAY.contains(".set_icon("), "a bare set_icon turns the template off");
    assert!(!TRAY.contains("set_icon_as_template("), "a second call to set the template flickers");
    // The app's one menu listener routes the tray's clicks; another one here would run each click twice.
    assert!(!TRAY.contains("on_menu_event"));
    // Nothing is logged: no meeting's name, no time, no person's words.
    for never in ["eprintln!", "println!", "log::", "dbg!"] {
        assert!(!TRAY.contains(never), "{never}");
    }
    // A sync command runs on the main thread, where the menu bar and the tray must be touched.
    assert!(TRAY.contains("#[tauri::command]\npub fn tray_set("), "a sync command");
    assert!(!TRAY.contains("async fn tray_set") && !TRAY.contains("command(async)"));
    assert_eq!(LIB.matches("tray::tray_set,").count(), 1, "registered once");
}

#[test]
fn the_app_menu_and_the_tray_share_one_settings_and_one_quit() {
    let open = body(LIB, "fn open_settings(");
    let shown = open.find("panel::show_main(app)").expect("Settings needs main on screen first");
    let asked = open.find("emit(SETTINGS_MENU_EVENT").expect("then main is asked for Settings");
    assert!(shown < asked, "{open}");
    let quit = body(LIB, "fn quit_from_menu(");
    for part in [".asks_first()", "panel::show_main(app)", "emit(QUIT_MENU_EVENT", "app.exit(0)"] {
        assert!(quit.contains(part), "the quit branch moved whole: {part} in {quit}");
    }
    assert_eq!(LIB.matches(".asks_first()").count(), 1, "asked in one place, quit_from_menu");
    assert_eq!(LIB.matches("emit(SETTINGS_MENU_EVENT").count(), 1);
    assert_eq!(LIB.matches("emit(QUIT_MENU_EVENT").count(), 1);
    let at = LIB.find("app.on_menu_event(").expect("the one dispatcher");
    let routes = &LIB[at..at + LIB[at..].find("panel::create(").expect("the dispatcher ends before the panel is made")];
    for part in ["open_settings(app_handle)", "quit_from_menu(app_handle)", "panel::show_main(app_handle)", "tray::action_for(", "tray::run(app_handle, "] {
        assert!(routes.contains(part), "{part}: {routes}");
    }
    assert!(!routes.contains("emit("), "the dispatcher emits nothing itself: {routes}");
    assert!(TRAY.contains("quit_from_menu(app)"), "the tray's Quit is there, so the checks below look at a real file");
    for never in ["asks_first", "QUIT_MENU_EVENT", "SETTINGS_MENU_EVENT", "menu:quit", "menu:settings", ".exit("] {
        assert!(!TRAY.contains(never), "tray.rs runs the app menu's functions, never a copy: {never}");
    }
}

#[test]
fn start_meeting_sends_the_event_the_shell_listens_for() {
    assert_eq!(crate::detect::START_MEETING_EVENT, "shell:start-meeting");
    assert_ne!(crate::detect::START_MEETING_EVENT, crate::detect::RECORD_MEETING_EVENT, "Start opens the box; the card's asks it to record");
    let shell = include_str!("../../src/shell/Shell.tsx");
    assert!(shell.contains(&format!("const START_MEETING_EVENT = \"{}\";", crate::detect::START_MEETING_EVENT)), "the shell's name for it");
    assert!(shell.contains("listen(START_MEETING_EVENT,"), "and the shell listens for it");
    assert_eq!(crate::tray::STOP_MEETING_EVENT, "shell:stop-meeting");
}

#[test]
fn open_arvid_brings_back_a_minimised_window_on_the_mac_as_on_windows() {
    for (name, src) in [("panel.rs", include_str!("panel.rs")), ("panel_win.rs", include_str!("panel_win.rs"))] {
        let show = body(src, "pub fn show_main(");
        let asked = show.find("is_minimized()").unwrap_or_else(|| panic!("{name}: {show}"));
        let back = show.find(".unminimize()").unwrap_or_else(|| panic!("{name}: {show}"));
        let focus = show.find(".set_focus()").unwrap_or_else(|| panic!("{name}: {show}"));
        assert!(asked < back && back < focus, "{name}: unminimise before set_focus, which does nothing for a minimised window: {show}");
    }
}
