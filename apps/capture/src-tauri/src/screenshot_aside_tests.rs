//! Arvid's windows around a screenshot, case by case. At the press every Arvid window on screen steps aside, whatever
//! started it (the panel's button, main's button, the key); a window that is not on screen (hidden, minimised, or on
//! the Mac on another Space) is never touched, before or after. After the tool, main comes back first, whenever Arvid
//! put it aside: with the keyboard when it had it at the press or when the meeting ended meanwhile, otherwise quietly;
//! then the panel, while the meeting still runs. Every hide checks the meeting's epoch in the same step as the hide and
//! answers whether it hid, and a window whose hide answered no is never brought back; a quiet come-back checks it too,
//! and when it answers no main comes back with the keyboard. Over `FakeAside` on tokio's paused clock, every take
//! bounded. The last three tests read the quiet calls in the two real panel arms and the real controller from their
//! source: what those calls do to the window stack only a real machine shows. Wired from `lib.rs` as
//! `#[cfg(test)] mod screenshot_aside_tests;`.

use std::panic::AssertUnwindSafe;
use std::time::Duration;

use futures_util::FutureExt;
use tokio::time::Instant;

use crate::screenshot::{aside_while, MainWindow, Origin, Platform, SETTLE};
use crate::screenshot_flow_tests::{FakeAside, MAIN_BEHIND, MAIN_FOCUSED, MAIN_HIDDEN, MAIN_MINIMISED, MAIN_ON_ANOTHER_SPACE};

/// The three ways a screenshot starts. None of them picks the windows any more.
const ORIGINS: [Origin; 3] = [Origin::Panel, Origin::Main, Origin::Shortcut];

/// One screenshot's moves over `aside`, the work only writing itself down; with `end_during_the_snip` the meeting ends
/// (`panel_hide`) while the tool is open. `aside.state` is the app's state, so the fake's hides and `aside_while` read
/// one epoch. Bounded: a controller that never answers fails here instead of hanging.
async fn run(platform: Platform, origin: Origin, aside: &FakeAside, end_during_the_snip: bool) -> Vec<&'static str> {
    let work = async {
        aside.note("work");
        if end_during_the_snip {
            aside.state.panel_put_away();
        }
    };
    tokio::time::timeout(Duration::from_secs(30), aside_while(platform, origin, &aside.state, aside, work))
        .await
        .expect("the windows came back within the bound");
    aside.ops()
}

async fn moves(platform: Platform, origin: Origin, aside: &FakeAside) -> Vec<&'static str> {
    run(platform, origin, aside, false).await
}

async fn moves_ending_during_the_snip(platform: Platform, origin: Origin, aside: &FakeAside) -> Vec<&'static str> {
    run(platform, origin, aside, true).await
}

// ---- which windows step aside, and that exactly those come back

#[tokio::test(start_paused = true)]
async fn every_trigger_steps_every_arvid_window_on_screen_aside_and_brings_back_exactly_those() {
    let mac: [(bool, MainWindow, &[&str]); 4] = [
        (true, MAIN_BEHIND, &["hide_panel", "hide_main", "work", "show_main_quietly", "show_panel"]),
        (false, MAIN_BEHIND, &["hide_main", "work", "show_main_quietly"]),
        (true, MAIN_HIDDEN, &["hide_panel", "work", "show_panel"]),
        (false, MAIN_HIDDEN, &["work"]),
    ];
    let windows: [(bool, MainWindow, &[&str]); 4] = [
        (true, MAIN_BEHIND, &["hide_panel", "minimize_main_quietly", "work", "restore_main_quietly", "show_panel"]),
        (false, MAIN_BEHIND, &["minimize_main_quietly", "work", "restore_main_quietly"]),
        (true, MAIN_HIDDEN, &["hide_panel", "work", "show_panel"]),
        (false, MAIN_HIDDEN, &["work"]),
    ];
    for (platform, rows) in [(Platform::Mac, mac), (Platform::Windows, windows)] {
        for (panel, main, want) in rows {
            for origin in ORIGINS {
                assert_eq!(moves(platform, origin, &FakeAside::with(panel, main)).await, want, "{platform:?} {origin:?}, panel {panel}, main {main:?}");
            }
        }
    }
}

#[tokio::test(start_paused = true)]
async fn main_that_had_the_keyboard_gets_it_back_and_main_that_had_none_comes_back_quietly() {
    for origin in ORIGINS {
        let mac_focused = moves(Platform::Mac, origin, &FakeAside::with(true, MAIN_FOCUSED)).await;
        assert_eq!(mac_focused, ["hide_panel", "hide_main", "work", "show_main", "show_panel"], "{origin:?}");
        let mac_behind = moves(Platform::Mac, origin, &FakeAside::with(true, MAIN_BEHIND)).await;
        assert_eq!(mac_behind, ["hide_panel", "hide_main", "work", "show_main_quietly", "show_panel"], "{origin:?}");
        let win_focused = moves(Platform::Windows, origin, &FakeAside::with(true, MAIN_FOCUSED)).await;
        assert_eq!(win_focused, ["hide_panel", "minimize_main_quietly", "work", "restore_main", "show_panel"], "{origin:?}");
        let win_behind = moves(Platform::Windows, origin, &FakeAside::with(true, MAIN_BEHIND)).await;
        assert_eq!(win_behind, ["hide_panel", "minimize_main_quietly", "work", "restore_main_quietly", "show_panel"], "{origin:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_main_that_is_not_on_screen_is_never_touched_before_or_after() {
    let away = [
        (Platform::Mac, MAIN_HIDDEN),
        (Platform::Mac, MAIN_MINIMISED),
        (Platform::Mac, MAIN_ON_ANOTHER_SPACE),
        (Platform::Windows, MAIN_HIDDEN),
        (Platform::Windows, MAIN_MINIMISED),
    ];
    for (platform, main) in away {
        for origin in ORIGINS {
            assert_eq!(moves(platform, origin, &FakeAside::with(true, main)).await, ["hide_panel", "work", "show_panel"], "{platform:?} {origin:?} {main:?}");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn the_panel_and_main_are_each_read_once_before_anything_moves() {
    for platform in [Platform::Mac, Platform::Windows] {
        for main in [MAIN_BEHIND, MAIN_FOCUSED] {
            for origin in ORIGINS {
                let aside = FakeAside::with(true, main);
                moves(platform, origin, &aside).await;
                let mut reads = aside.reads();
                reads.sort();
                assert_eq!(reads, [("main_window", 0), ("panel_visible", 0)], "{platform:?} {origin:?} {main:?}: each read once, with no move before it");
            }
        }
    }
}

// ---- the meeting's end around a screenshot

#[tokio::test(start_paused = true)]
async fn a_meeting_that_ends_before_a_hide_makes_that_hide_answer_no_and_nothing_comes_back_that_was_not_hidden() {
    let cases: [(Platform, MainWindow, &'static str, &[&str]); 4] = [
        (Platform::Mac, MAIN_BEHIND, "hide_main", &["hide_panel", "hide_main refused", "work"]),
        (Platform::Mac, MAIN_FOCUSED, "hide_panel", &["hide_panel refused", "hide_main refused", "work"]),
        (Platform::Windows, MAIN_BEHIND, "minimize_main_quietly", &["hide_panel", "minimize_main_quietly refused", "work"]),
        (Platform::Windows, MAIN_FOCUSED, "minimize_main_quietly", &["hide_panel", "minimize_main_quietly refused", "work"]),
    ];
    for (platform, main, ends_before, want) in cases {
        for origin in ORIGINS {
            let aside = FakeAside::with(true, main);
            aside.meeting_ends_before(ends_before);
            assert_eq!(moves(platform, origin, &aside).await, want, "{platform:?} {origin:?}: the meeting ended just before {ends_before}");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_meeting_that_ends_during_the_snip_brings_main_back_with_the_keyboard_even_when_it_had_none() {
    for origin in ORIGINS {
        let mac = moves_ending_during_the_snip(Platform::Mac, origin, &FakeAside::with(true, MAIN_BEHIND)).await;
        assert_eq!(mac, ["hide_panel", "hide_main", "work", "show_main"], "{origin:?}");
        let windows = moves_ending_during_the_snip(Platform::Windows, origin, &FakeAside::with(true, MAIN_BEHIND)).await;
        assert_eq!(windows, ["hide_panel", "minimize_main_quietly", "work", "restore_main"], "{origin:?}");
        let mac_focused = moves_ending_during_the_snip(Platform::Mac, origin, &FakeAside::with(true, MAIN_FOCUSED)).await;
        assert_eq!(mac_focused, ["hide_panel", "hide_main", "work", "show_main"], "{origin:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_panel_the_person_hides_during_the_snip_stays_hidden_when_the_snip_ends() {
    for platform in [Platform::Mac, Platform::Windows] {
        let aside = FakeAside::with(true, MAIN_BEHIND);
        let work = async {
            aside.note("work");
            // The person presses the panel key (or its Hide button) while the tool is open.
            aside.state.set_panel_by_hand(true);
        };
        tokio::time::timeout(Duration::from_secs(30), aside_while(platform, Origin::Shortcut, &aside.state, &aside, work))
            .await
            .expect("the windows came back within the bound");
        assert!(!aside.ops().contains(&"show_panel"), "{platform:?}: the person's hide is not undone: {:?}", aside.ops());
        assert!(aside.ops().contains(&"hide_panel"), "{platform:?}: the panel did step aside at the press");
    }
}

#[tokio::test(start_paused = true)]
async fn a_panel_the_person_showed_again_or_a_new_meeting_comes_back_after_the_snip_as_before() {
    let aside = FakeAside::with(true, MAIN_BEHIND);
    aside.state.set_panel_by_hand(true);
    aside.state.set_panel_by_hand(false);
    assert!(moves(Platform::Mac, Origin::Panel, &aside).await.contains(&"show_panel"));
}

#[test]
fn the_person_s_hide_is_set_by_conceal_and_cleared_by_reveal_show_and_the_meeting_s_end_in_both_real_arms() {
    for (file, src) in [("panel.rs", include_str!("panel.rs")), ("panel_win.rs", include_str!("panel_win.rs"))] {
        assert!(body(file, src, "panel_conceal").contains("panel_by_hand(&app, true)"), "{file}: conceal sets it");
        for f in ["panel_reveal", "panel_show", "panel_hide"] {
            assert!(body(file, src, f).contains("panel_by_hand(&app, false)"), "{file}: {f} clears it");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_meeting_that_ends_as_main_comes_back_keeps_the_panel_away() {
    let cases: [(Platform, &'static str, &[&str]); 2] = [
        (Platform::Mac, "show_main", &["hide_panel", "hide_main", "work", "show_main", "show_panel refused"]),
        (Platform::Windows, "restore_main", &["hide_panel", "minimize_main_quietly", "work", "restore_main", "show_panel refused"]),
    ];
    for (platform, back, want) in cases {
        let aside = FakeAside::with(true, MAIN_FOCUSED);
        aside.meeting_ends_before(back);
        assert_eq!(moves(platform, Origin::Shortcut, &aside).await, want, "{platform:?}: main is back, and the panel stays away once the meeting ended");
    }
}

#[tokio::test(start_paused = true)]
async fn a_meeting_that_ends_just_before_main_comes_back_quietly_brings_main_back_with_the_keyboard() {
    let cases: [(Platform, &'static str, &[&str]); 2] = [
        (Platform::Mac, "show_main_quietly", &["hide_panel", "hide_main", "work", "show_main_quietly refused", "show_main", "show_panel refused"]),
        (Platform::Windows, "restore_main_quietly", &["hide_panel", "minimize_main_quietly", "work", "restore_main_quietly refused", "restore_main", "show_panel refused"]),
    ];
    for (platform, quiet, want) in cases {
        for origin in ORIGINS {
            let aside = FakeAside::with(true, MAIN_BEHIND);
            aside.meeting_ends_before(quiet);
            assert_eq!(moves(platform, origin, &aside).await, want, "{platform:?} {origin:?}: the recap needs main in front with the keyboard");
        }
    }
}

// ---- the settle, and a panic

#[tokio::test(start_paused = true)]
async fn the_tool_waits_for_the_windows_to_settle_only_when_one_of_them_moved() {
    assert_eq!(SETTLE, Duration::from_millis(200));
    let only_main = FakeAside::with(false, MAIN_BEHIND);
    moves(Platform::Mac, Origin::Shortcut, &only_main).await;
    assert!(only_main.at("work") - only_main.at("hide_main") >= SETTLE, "main alone stepping aside settles");
    let only_main = FakeAside::with(false, MAIN_BEHIND);
    moves(Platform::Windows, Origin::Panel, &only_main).await;
    assert!(only_main.at("work") - only_main.at("minimize_main_quietly") >= SETTLE, "a quiet minimise settles");
    let only_panel = FakeAside::with(true, MAIN_HIDDEN);
    moves(Platform::Mac, Origin::Panel, &only_panel).await;
    assert!(only_panel.at("work") - only_panel.at("hide_panel") >= SETTLE, "the panel alone stepping aside settles");

    let refused = FakeAside::with(true, MAIN_BEHIND);
    refused.meeting_ends_before("hide_panel");
    for (what, aside) in [("nothing on screen", FakeAside::with(false, MAIN_HIDDEN)), ("every hide answered no", refused)] {
        let t0 = Instant::now();
        moves(Platform::Mac, Origin::Main, &aside).await;
        assert_eq!(aside.at("work"), t0, "{what}: the tool starts at once: {:?}", aside.ops());
    }
}

#[tokio::test(start_paused = true)]
async fn a_panic_brings_back_quietly_what_was_put_aside_and_the_panic_goes_on() {
    let cases = [
        (Platform::Mac, ["hide_panel", "hide_main", "work", "show_main_quietly", "show_panel"]),
        (Platform::Windows, ["hide_panel", "minimize_main_quietly", "work", "restore_main_quietly", "show_panel"]),
    ];
    for (platform, want) in cases {
        let aside = FakeAside::with(true, MAIN_BEHIND);
        let r = AssertUnwindSafe(aside_while(platform, Origin::Shortcut, &aside.state, &aside, async {
            aside.note("work");
            panic!("the tool broke");
        }))
        .catch_unwind()
        .await;
        assert!(r.is_err(), "{platform:?}: the panic is not swallowed");
        assert_eq!(aside.ops(), want, "{platform:?}");
    }
}

// ---- the quiet calls in the real arms and the real controller (source pins: only a real machine runs them)

/// The text of `pub fn <name>(` in `src`, up to the closing brace at the start of a line.
fn body<'a>(file: &str, src: &'a str, name: &str) -> &'a str {
    let start = src.find(&format!("pub fn {name}(")).unwrap_or_else(|| panic!("{file}: pub fn {name}"));
    let len = src[start..].find("\n}\n").unwrap_or_else(|| panic!("{file}: the end of {name}"));
    &src[start..start + len]
}

#[test]
fn on_the_mac_main_comes_back_quietly_by_a_plain_order_front_and_its_space_is_read_by_hand() {
    let panel = include_str!("panel.rs");
    let quiet = body("panel.rs", panel, "show_main_quietly");
    assert!(quiet.contains("appkit::order_front("), "panel.rs: show_main_quietly sends orderFront: by hand");
    for never in [".set_focus(", ".show()", ".unminimize()", "orderFrontRegardless", "makeKeyAndOrderFront"] {
        assert!(!quiet.contains(never), "panel.rs: show_main_quietly must not use {never}: it would take the keyboard or land above the app in front");
    }
    let space = body("panel.rs", panel, "main_on_active_space");
    assert!(space.contains("appkit::is_on_active_space("), "panel.rs: main's Space is read by hand");
    // The two messages ffi/appkit.rs sends by hand, and no other (never moveToActiveSpace, never a key or activate call).
    let appkit = include_str!("ffi/appkit.rs");
    let mut selectors: Vec<&str> = appkit
        .match_indices("= c\"")
        .map(|(i, _)| {
            let rest = &appkit[i + 4..];
            &rest[..rest.find('"').unwrap()]
        })
        .collect();
    selectors.sort();
    assert_eq!(selectors, ["isOnActiveSpace", "orderFront:"]);
}

#[test]
fn on_windows_main_steps_aside_and_comes_back_without_activation_through_show_window() {
    let win = include_str!("panel_win.rs");
    let aside = body("panel_win.rs", win, "minimize_main_quietly");
    assert!(aside.contains("ShowWindow(") && aside.contains("SW_SHOWMINNOACTIVE"), "panel_win.rs: minimize_main_quietly is ShowWindow(SW_SHOWMINNOACTIVE)");
    for never in [".minimize()", ".hide()", ".set_focus("] {
        assert!(!aside.contains(never), "panel_win.rs: minimize_main_quietly must not use {never}");
    }
    let back = body("panel_win.rs", win, "restore_main_quietly");
    assert!(back.contains("ShowWindow(") && back.contains("SW_SHOWNOACTIVATE"), "panel_win.rs: restore_main_quietly is ShowWindow(SW_SHOWNOACTIVATE)");
    for never in [".set_focus(", ".unminimize()", ".show()", "SW_RESTORE", "set_minimized"] {
        assert!(!back.contains(never), "panel_win.rs: restore_main_quietly must not use {never}: it activates");
    }
}

/// The text of `async fn <name>(` in `screenshot_aside.rs`, up to the method's closing brace (four spaces in).
fn method<'a>(src: &'a str, name: &str) -> &'a str {
    let start = src.find(&format!("async fn {name}(")).unwrap_or_else(|| panic!("screenshot_aside.rs: async fn {name}"));
    let len = src[start..].find("\n    }\n").unwrap_or_else(|| panic!("screenshot_aside.rs: the end of {name}"));
    &src[start..start + len]
}

/// The real controller (`AppAside`) runs on a real app only, so its shape is read from its source, as the arms' are:
/// the epoch is read in one place, inside the one main-thread step that also moves, and every move calls its own arm.
#[test]
fn the_real_controller_checks_the_epoch_in_the_step_that_moves_and_each_move_calls_its_own_arm() {
    let src = include_str!("screenshot_aside.rs");
    assert_eq!(src.matches("panel_epoch()").count(), 1, "screenshot_aside.rs reads the epoch in on_main_if only (not in a comment either)");
    let helper = method(src, "on_main_if");
    assert_eq!(helper.matches("self.on_main(").count(), 1, "on_main_if: one main-thread step");
    let hop = helper.find("self.on_main(").unwrap();
    let read = helper.find("panel_epoch()").expect("on_main_if reads the epoch");
    let step = helper[read..].find("step(").map(|at| read + at).expect("on_main_if moves after the read");
    assert!(hop < read && read < step, "on_main_if: the epoch is read, compared and the move made inside its one closure");
    assert!(helper.contains(".unwrap_or(false)"), "on_main_if: no answer from the main thread is a no");
    let checked: [(&str, &str, &[&str]); 6] = [
        ("hide_panel_if", "panel::hide_for_screenshot(", &[]),
        ("show_panel_if", "panel::show_after_screenshot(", &[]),
        ("hide_main_if", ".hide()", &[".minimize()"]),
        ("minimize_main_quietly_if", "panel::minimize_main_quietly(", &[".minimize()", ".hide()"]),
        ("show_main_quietly_if", "panel::show_main_quietly(", &["panel::show_main(", ".show()", ".set_focus("]),
        ("restore_main_quietly_if", "panel::restore_main_quietly(", &["panel::show_main(", ".unminimize()", ".set_focus("]),
    ];
    for (name, arm, never) in checked {
        let body = method(src, name);
        assert!(body.contains("self.on_main_if(epoch"), "{name}: one call to on_main_if with its epoch");
        assert!(!body.contains("self.on_main("), "{name}: no main-thread step of its own beside on_main_if's");
        assert!(body.contains(arm), "{name}: calls {arm}");
        for never in never {
            assert!(!body.contains(never), "{name} must not use {never}");
        }
    }
    for name in ["show_main", "restore_main"] {
        assert!(method(src, name).contains("panel::show_main("), "{name}: today's come-back with the keyboard");
    }
    let main = method(src, "main_window");
    assert_eq!(main.matches("self.on_main(").count(), 1, "main_window: main's four facts in one main-thread step");
    for read in ["is_visible()", "is_minimized()", "is_focused()", "panel::main_on_active_space("] {
        assert!(main.contains(read), "main_window reads {read}");
    }
    assert!(main.contains("MainWindow::AWAY"), "main_window: no main or no answer is MainWindow::AWAY");
}
