//! The screenshot command's shape and Arvid's windows around it: what `screenshot_take` answers, exactly as the webview
//! reads it (a taken picture as raw bytes, every other outcome as one small JSON object); one screenshot at a time; and
//! the window rules, over a fake window controller that records every move. Every Arvid window on screen steps aside
//! for any press; main is always shown again when it was put aside, whatever happened to the meeting meanwhile, with
//! the keyboard when it had it or the meeting ended, quietly otherwise; the panel only while the meeting still runs;
//! on Windows main is minimised and restored, never hidden. `screenshot_aside_tests.rs` holds the rest of the window
//! cases. Time is tokio's paused clock, so nothing here waits for real. Wired from `lib.rs` as
//! `#[cfg(test)] mod screenshot_flow_tests;`.

use std::cell::{Cell, RefCell};
use std::panic::AssertUnwindSafe;
use std::time::Duration;

use futures_util::FutureExt;
use serde_json::{json, Value};
use tauri::ipc::{InvokeResponseBody, IpcResponse};
use tokio::time::Instant;

use crate::screenshot::{answer, aside_while, Aside, Image, MainWindow, Origin, Outcome, Platform, ScreenshotState, RGBA_MAGIC, SETTLE};

/// Main as the real controller reads it at the press, one value per case. Not on screen: hidden (⌘H, or closed while a
/// meeting runs), minimised (a minimised main still reads as shown on Windows), or, on the Mac, on another Space. On
/// screen: behind the app in front (no keyboard), or focused (it has the keyboard).
pub(crate) const MAIN_HIDDEN: MainWindow = MainWindow { shown: false, minimized: false, on_active_space: true, focused: false };
pub(crate) const MAIN_MINIMISED: MainWindow = MainWindow { shown: true, minimized: true, on_active_space: true, focused: false };
pub(crate) const MAIN_ON_ANOTHER_SPACE: MainWindow = MainWindow { shown: true, minimized: false, on_active_space: false, focused: false };
pub(crate) const MAIN_BEHIND: MainWindow = MainWindow { shown: true, minimized: false, on_active_space: true, focused: false };
pub(crate) const MAIN_FOCUSED: MainWindow = MainWindow { shown: true, minimized: false, on_active_space: true, focused: true };

/// A window controller that moves nothing and writes down every move, with the moment it was made. Like the real one
/// it does each hide, each quiet come-back and the panel's show only while the meeting still has the epoch it is
/// given, checked in the same step, and answers whether it did; a refused move is written down as "<move> refused".
/// Its two reads are written down apart from the moves. The Mac and Windows capture tests use it too.
pub(crate) struct FakeAside {
    panel: Cell<bool>,
    main: Cell<MainWindow>,
    /// The app's screenshot state as the real controller reads it on the main thread. A test that ends the meeting
    /// through the fake hands `&aside.state` to `aside_while`, so both read one epoch.
    pub(crate) state: ScreenshotState,
    /// The move or read just before which the meeting ends (`panel_hide` ran on the main thread), if any.
    ends_before: Cell<Option<&'static str>>,
    log: RefCell<Vec<(&'static str, Instant)>>,
    /// Each read (`panel_visible`, `main_window`) with the number of moves written down before it.
    reads: RefCell<Vec<(&'static str, usize)>>,
}

impl FakeAside {
    /// The panel as given, main not on screen.
    pub(crate) fn with_panel(visible: bool) -> Self {
        Self::with(visible, MAIN_HIDDEN)
    }
    pub(crate) fn with(panel: bool, main: MainWindow) -> Self {
        Self {
            panel: Cell::new(panel),
            main: Cell::new(main),
            state: ScreenshotState::default(),
            ends_before: Cell::new(None),
            log: RefCell::new(vec![]),
            reads: RefCell::new(vec![]),
        }
    }
    /// Main as the next press finds it.
    pub(crate) fn main_is(&self, main: MainWindow) {
        self.main.set(main);
    }
    /// The meeting ends just before the fake reaches `call` (a move's name, `panel_visible` or `main_window`).
    pub(crate) fn meeting_ends_before(&self, call: &'static str) {
        self.ends_before.set(Some(call));
    }
    pub(crate) fn note(&self, what: &'static str) {
        self.log.borrow_mut().push((what, Instant::now()));
    }
    pub(crate) fn ops(&self) -> Vec<&'static str> {
        self.log.borrow().iter().map(|(w, _)| *w).collect()
    }
    pub(crate) fn at(&self, what: &str) -> Instant {
        self.log.borrow().iter().find(|(w, _)| *w == what).map(|(_, t)| *t).expect(what)
    }
    /// The reads made so far, each with the number of moves written down before it.
    pub(crate) fn reads(&self) -> Vec<(&'static str, usize)> {
        self.reads.borrow().clone()
    }
    fn reach(&self, call: &'static str) {
        if self.ends_before.get() == Some(call) {
            self.state.panel_put_away();
        }
    }
    fn read(&self, what: &'static str) {
        self.reach(what);
        let moved = self.log.borrow().len();
        self.reads.borrow_mut().push((what, moved));
    }
    /// A move done only while the meeting still has `epoch`, checked in the same step: writes down `call` or `refused`.
    fn if_still(&self, call: &'static str, refused: &'static str, epoch: u64) -> bool {
        self.reach(call);
        let still = self.state.panel_epoch() == epoch;
        self.note(if still { call } else { refused });
        still
    }
    fn main_becomes(&self, change: impl FnOnce(&mut MainWindow)) {
        let mut main = self.main.get();
        change(&mut main);
        self.main.set(main);
    }
}

impl Aside for FakeAside {
    async fn panel_visible(&self) -> bool {
        self.read("panel_visible");
        self.panel.get()
    }
    async fn main_window(&self) -> MainWindow {
        self.read("main_window");
        self.main.get()
    }
    async fn hide_panel_if(&self, epoch: u64) -> bool {
        let hid = self.if_still("hide_panel", "hide_panel refused", epoch);
        if hid {
            self.panel.set(false);
        }
        hid
    }
    async fn show_panel_if(&self, epoch: u64) -> bool {
        let shown = self.if_still("show_panel", "show_panel refused", epoch);
        if shown {
            self.panel.set(true);
        }
        shown
    }
    async fn hide_main_if(&self, epoch: u64) -> bool {
        let hid = self.if_still("hide_main", "hide_main refused", epoch);
        if hid {
            self.main_becomes(|m| (m.shown, m.focused) = (false, false));
        }
        hid
    }
    async fn show_main(&self) {
        self.reach("show_main");
        self.note("show_main");
        self.main_becomes(|m| (m.shown, m.focused) = (true, true));
    }
    async fn show_main_quietly_if(&self, epoch: u64) -> bool {
        let shown = self.if_still("show_main_quietly", "show_main_quietly refused", epoch);
        if shown {
            self.main_becomes(|m| m.shown = true);
        }
        shown
    }
    async fn minimize_main_quietly_if(&self, epoch: u64) -> bool {
        let hid = self.if_still("minimize_main_quietly", "minimize_main_quietly refused", epoch);
        if hid {
            self.main_becomes(|m| m.minimized = true);
        }
        hid
    }
    async fn restore_main(&self) {
        self.reach("restore_main");
        self.note("restore_main");
        self.main_becomes(|m| (m.minimized, m.focused) = (false, true));
    }
    async fn restore_main_quietly_if(&self, epoch: u64) -> bool {
        let back = self.if_still("restore_main_quietly", "restore_main_quietly refused", epoch);
        if back {
            self.main_becomes(|m| m.minimized = false);
        }
        back
    }
}

/// One screenshot's window moves around a piece of work that only writes itself down.
async fn moves(platform: Platform, origin: Origin, panel_visible: bool, main: MainWindow) -> Vec<&'static str> {
    let aside = FakeAside::with(panel_visible, main);
    aside_while(platform, origin, &aside.state, &aside, async { aside.note("work") }).await;
    aside.ops()
}

/// The same, with the meeting ending (`panel_hide`) while the tool is open.
async fn moves_when_the_meeting_ends_meanwhile(platform: Platform, origin: Origin, main: MainWindow) -> Vec<&'static str> {
    let aside = FakeAside::with(true, main);
    aside_while(platform, origin, &aside.state, &aside, async {
        aside.note("work");
        aside.state.panel_put_away();
    })
    .await;
    aside.ops()
}

// ---- what the command answers

/// The body Tauri hands the webview for this outcome.
fn body(outcome: Outcome) -> InvokeResponseBody {
    answer(outcome).body().expect("every answer has a body")
}

/// Every outcome but `taken` is one small JSON object, which `invoke` resolves to the parsed object.
#[test]
fn every_outcome_but_taken_answers_one_small_json_object() {
    let cases = [
        (Outcome::Cancelled, "cancelled"),
        (Outcome::Denied, "denied"),
        (Outcome::Unavailable, "unavailable"),
        (Outcome::NoImage, "noImage"),
        (Outcome::Timeout, "timeout"),
    ];
    for (outcome, word) in cases {
        match body(outcome) {
            InvokeResponseBody::Json(text) => assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), json!({"outcome": word})),
            InvokeResponseBody::Raw(_) => panic!("{word}: answered raw"),
        }
    }
}

/// A taken picture is never put into JSON (a 4K Windows snip is about 33 MB): it travels as raw bytes, which `invoke`
/// resolves to an `ArrayBuffer`. A PNG goes as it is (its first byte is 0x89); pixels go after a 12-byte header, the
/// four letters `RGBA`, then width and height as little-endian `u32`s, so the webview tells the two forms apart by
/// their first bytes.
#[test]
fn a_taken_picture_travels_as_raw_bytes_a_png_as_it_is_and_pixels_after_a_12_byte_header() {
    // The command answers through Tauri's raw response, never a serialized value.
    fn answers_raw<F: std::future::Future<Output = tauri::ipc::Response>>(_: fn(tauri::AppHandle, Origin) -> F) {}
    answers_raw(crate::screenshot::screenshot_take);
    assert_eq!(RGBA_MAGIC, b"RGBA");

    let png = vec![0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', 1, 2, 3];
    match body(Outcome::Taken { image: Image::Png { data: png.clone() } }) {
        InvokeResponseBody::Raw(bytes) => assert_eq!(bytes, png),
        InvokeResponseBody::Json(text) => panic!("a PNG put into JSON: {} characters", text.len()),
    }

    match body(Outcome::Taken { image: Image::Rgba { data: vec![1, 2, 3, 4, 5, 6, 7, 8], width: 2, height: 1 } }) {
        InvokeResponseBody::Raw(bytes) => assert_eq!(bytes, b"RGBA\x02\x00\x00\x00\x01\x00\x00\x00\x01\x02\x03\x04\x05\x06\x07\x08"),
        InvokeResponseBody::Json(text) => panic!("pixels put into JSON: {} characters", text.len()),
    }

    // Width and height past one byte, to pin the byte order: 258 = 0x0102, 3 = 0x03.
    match body(Outcome::Taken { image: Image::Rgba { data: vec![9; 258 * 3 * 4], width: 258, height: 3 } }) {
        InvokeResponseBody::Raw(bytes) => {
            assert_eq!(bytes[..12], *b"RGBA\x02\x01\x00\x00\x03\x00\x00\x00");
            assert_eq!(bytes.len(), 12 + 258 * 3 * 4);
            assert!(bytes[12..].iter().all(|b| *b == 9));
        }
        InvokeResponseBody::Json(text) => panic!("pixels put into JSON: {} characters", text.len()),
    }
}

#[test]
fn each_outcome_has_the_one_word_a_trace_may_carry() {
    let png = Outcome::Taken { image: Image::Png { data: vec![1] } };
    let words: Vec<&str> = [png, Outcome::Cancelled, Outcome::Denied, Outcome::Unavailable, Outcome::NoImage, Outcome::Timeout].iter().map(Outcome::word).collect();
    assert_eq!(words, ["taken", "cancelled", "denied", "unavailable", "noImage", "timeout"]);
}

/// A picture never reaches a log line by accident: its debug form is its size, never its bytes.
#[test]
fn a_taken_picture_prints_its_size_and_never_its_bytes() {
    let png = Outcome::Taken { image: Image::Png { data: vec![0x89, b'P', b'N', b'G'] } };
    assert_eq!(format!("{png:?}"), "Taken { image: Png(4 bytes) }");
    let rgba = Image::Rgba { data: vec![7; 8], width: 2, height: 1 };
    assert_eq!(format!("{rgba:?}"), "Rgba(2x1, 8 bytes)");
}

#[test]
fn the_press_says_where_it_came_from_in_one_of_three_words() {
    for (word, origin) in [("panel", Origin::Panel), ("main", Origin::Main), ("shortcut", Origin::Shortcut)] {
        assert_eq!(serde_json::from_value::<Origin>(json!(word)).unwrap(), origin);
    }
    for odd in [json!("Panel"), json!("camera"), json!(""), json!(null), json!(1)] {
        assert!(serde_json::from_value::<Origin>(odd.clone()).is_err(), "{odd}");
    }
}

#[cfg(target_os = "macos")]
#[test]
fn this_mac_build_takes_the_mac_way() {
    assert_eq!(Platform::current(), Some(Platform::Mac));
}

// ---- one at a time

#[test]
fn one_screenshot_at_a_time_and_the_slot_is_free_again_when_it_ends() {
    let state = ScreenshotState::default();
    let first = state.begin().expect("the first starts");
    assert!(state.begin().is_none(), "a second is refused while one runs");
    drop(first);
    assert!(state.begin().is_some(), "the slot is free again");
}

#[tokio::test(start_paused = true)]
async fn a_cancel_reaches_the_running_screenshot_and_never_a_later_one() {
    let state = ScreenshotState::default();
    assert!(!state.cancel_running(), "nothing runs, nothing to cancel");
    let running = state.begin().unwrap();
    assert!(state.cancel_running());
    tokio::time::timeout(Duration::from_secs(1), running.cancelled()).await.expect("the running one hears the cancel");
    drop(running);
    let next = state.begin().unwrap();
    assert!(tokio::time::timeout(Duration::from_secs(5), next.cancelled()).await.is_err(), "an old cancel is not carried over");
}

#[test]
fn putting_the_panel_away_is_seen_by_a_screenshot_that_runs() {
    let state = ScreenshotState::default();
    let before = state.panel_epoch();
    state.panel_put_away();
    assert_ne!(state.panel_epoch(), before);
}

// ---- the window rules (screenshot_aside_tests.rs has every case)

#[tokio::test(start_paused = true)]
async fn a_press_from_the_panel_or_the_shortcut_moves_main_too_when_main_is_on_screen() {
    for origin in [Origin::Panel, Origin::Shortcut] {
        let mac = moves(Platform::Mac, origin, true, MAIN_BEHIND).await;
        assert_eq!(mac, ["hide_panel", "hide_main", "work", "show_main_quietly", "show_panel"], "{origin:?}");
        let windows = moves(Platform::Windows, origin, true, MAIN_BEHIND).await;
        assert_eq!(windows, ["hide_panel", "minimize_main_quietly", "work", "restore_main_quietly", "show_panel"], "{origin:?}");
        for platform in [Platform::Mac, Platform::Windows] {
            assert_eq!(moves(platform, origin, true, MAIN_HIDDEN).await, ["hide_panel", "work", "show_panel"], "{platform:?} {origin:?}: main not on screen");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_press_from_main_on_the_mac_puts_main_and_the_panel_aside_and_shows_both_again() {
    assert_eq!(moves(Platform::Mac, Origin::Main, true, MAIN_FOCUSED).await, ["hide_panel", "hide_main", "work", "show_main", "show_panel"]);
}

#[tokio::test(start_paused = true)]
async fn on_windows_main_is_minimised_quietly_and_restored_never_hidden() {
    let ops = moves(Platform::Windows, Origin::Main, true, MAIN_FOCUSED).await;
    assert_eq!(ops, ["hide_panel", "minimize_main_quietly", "work", "restore_main", "show_panel"]);
    let ended = moves_when_the_meeting_ends_meanwhile(Platform::Windows, Origin::Main, MAIN_FOCUSED).await;
    assert_eq!(ended, ["hide_panel", "minimize_main_quietly", "work", "restore_main"]);
}

#[tokio::test(start_paused = true)]
async fn main_comes_back_and_the_panel_stays_away_when_the_meeting_ended_meanwhile() {
    assert_eq!(moves_when_the_meeting_ends_meanwhile(Platform::Mac, Origin::Main, MAIN_FOCUSED).await, ["hide_panel", "hide_main", "work", "show_main"]);
    for origin in [Origin::Panel, Origin::Shortcut] {
        assert_eq!(moves_when_the_meeting_ends_meanwhile(Platform::Mac, origin, MAIN_HIDDEN).await, ["hide_panel", "work"], "{origin:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_panel_that_was_not_on_screen_is_neither_hidden_nor_shown() {
    assert_eq!(moves(Platform::Mac, Origin::Panel, false, MAIN_HIDDEN).await, ["work"]);
    assert_eq!(moves(Platform::Mac, Origin::Main, false, MAIN_FOCUSED).await, ["hide_main", "work", "show_main"]);
    assert_eq!(moves(Platform::Windows, Origin::Main, false, MAIN_FOCUSED).await, ["minimize_main_quietly", "work", "restore_main"]);
}

#[tokio::test(start_paused = true)]
async fn the_windows_come_back_even_when_the_work_panics_and_the_panic_goes_on() {
    let (state, aside) = (ScreenshotState::default(), FakeAside::with(true, MAIN_FOCUSED));
    let r = AssertUnwindSafe(aside_while(Platform::Mac, Origin::Main, &state, &aside, async {
        aside.note("work");
        panic!("the tool broke");
    }))
    .catch_unwind()
    .await;
    assert!(r.is_err(), "the panic is not swallowed");
    assert_eq!(aside.ops(), ["hide_panel", "hide_main", "work", "show_main", "show_panel"]);
}

#[tokio::test(start_paused = true)]
async fn the_tool_starts_only_once_arvid_s_windows_are_off_the_screen_and_its_answer_is_handed_back() {
    assert_eq!(SETTLE, Duration::from_millis(200));
    let (state, aside) = (ScreenshotState::default(), FakeAside::with(true, MAIN_FOCUSED));
    let answer = aside_while(Platform::Windows, Origin::Main, &state, &aside, async {
        aside.note("work");
        7
    })
    .await;
    assert_eq!(answer, 7);
    assert!(aside.at("work") - aside.at("minimize_main_quietly") >= SETTLE, "the work waited for the windows to go");
}

// ---- the wiring no unit test can run (source pins)

/// `panel_hide` is how Rust learns that a meeting ended; both real panel arms tell the screenshot.
#[test]
fn both_real_panel_arms_tell_the_screenshot_when_the_panel_is_put_away() {
    for (arm, src) in [("panel.rs", include_str!("panel.rs")), ("panel_win.rs", include_str!("panel_win.rs"))] {
        let start = src.find("pub fn panel_hide(").unwrap_or_else(|| panic!("{arm}: panel_hide"));
        let body = &src[start..start + src[start..].find("\n}\n").unwrap()];
        assert!(body.contains("crate::screenshot::panel_put_away(&app)"), "{arm}: panel_hide must call crate::screenshot::panel_put_away(&app)");
    }
}

#[test]
fn the_command_is_registered_and_its_state_managed() {
    let lib = include_str!("lib.rs");
    assert!(lib.contains(".manage(screenshot::ScreenshotState::default())"), "lib.rs manages the screenshot state");
    assert!(lib.contains("            screenshot::screenshot_take,\n"), "lib.rs registers screenshot_take");
}
