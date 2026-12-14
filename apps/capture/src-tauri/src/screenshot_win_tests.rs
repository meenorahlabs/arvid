//! The Windows screenshot: the snipping protocol launched for its result, and the picture read from the clipboard
//! only when the clipboard's sequence number moved past the one noted at the press; after the answer only within a
//! short grace after a 499 or a 408, and within 5 s after any other answer. A picture that was already on the
//! clipboard is never read, a picture copied later in another app never lands, and a second press is the cancel.
//! Over a fake launcher that gives the same answer at every launch and a fake clipboard on tokio's paused clock (a
//! launcher or a clipboard that never answers ends in a bounded time, never a hang). The net's other cases and the
//! report are `screenshot_win_net_tests.rs`. Also: no webview is given a clipboard-read grant. Wired from `lib.rs` as
//! `#[cfg(test)] mod screenshot_win_tests;`.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Duration;

use tokio::time::Instant;

use crate::ffi::clipboard::Pixels;
use crate::ffi::launched::{LaunchFailure, LaunchResult, RawNumber};
use crate::screenshot::{
    take_windows, Clipboard, Foreground, Image, ImageError, Launcher, Origin, Outcome, ScreenshotState, CANCEL_GRACE, CLIPBOARD_POLL,
    CLIPBOARD_WINDOW, LIMIT, SCREENCLIP_URI, SNIPPING_TOOL_FAMILY,
};

/// What a launch answers: the tool's result set, or the step that failed.
type LaunchAnswer = Result<LaunchResult, LaunchFailure>;
use crate::screenshot_flow_tests::{FakeAside, MAIN_FOCUSED};

const S: Duration = Duration::from_secs(1);

fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

/// What both fakes share: when the tool was launched, what was called in which order, how often the picture was read.
#[derive(Default)]
struct World {
    launched_at: Cell<Option<Instant>>,
    log: RefCell<Vec<String>>,
    image_reads: Cell<u32>,
}

impl World {
    /// Time since the launch (zero before it).
    fn since_launch(&self) -> Duration {
        self.launched_at.get().map(|t| Instant::now() - t).unwrap_or_default()
    }
}

/// Answers `answer` this long after the launch, or never.
struct FakeLauncher {
    world: Rc<World>,
    answer: Option<(Duration, LaunchAnswer)>,
    uris: RefCell<Vec<String>>,
}

impl Launcher for FakeLauncher {
    fn foreground(&self) -> Foreground {
        Foreground::Other
    }
    async fn launch(&self, uri: &str) -> LaunchAnswer {
        self.world.log.borrow_mut().push("launch".into());
        self.world.launched_at.set(Some(Instant::now()));
        self.uris.borrow_mut().push(uri.to_string());
        match &self.answer {
            Some((after, answer)) => {
                tokio::time::sleep(*after).await;
                answer.clone()
            }
            None => std::future::pending().await,
        }
    }
}

/// The clipboard: sequence number 1 with an old picture until `copy` (time after the launch), then `copy`'s number
/// and picture. `hangs`: reading the picture never answers.
struct FakeClipboard {
    world: Rc<World>,
    copy: Option<(Duration, u32, Pixels)>,
    hangs: bool,
}

fn pixels(width: u32, height: u32) -> Pixels {
    Pixels { rgba: vec![9; (width * height * 4) as usize], width, height }
}

impl FakeClipboard {
    fn now(&self) -> (u32, Pixels) {
        match &self.copy {
            Some((at, seq, p)) if self.world.launched_at.get().is_some() && self.world.since_launch() >= *at => (*seq, Pixels { rgba: p.rgba.clone(), width: p.width, height: p.height }),
            _ => (1, pixels(4, 4)),
        }
    }
}

impl Clipboard for FakeClipboard {
    fn sequence(&self) -> u32 {
        self.world.log.borrow_mut().push("sequence".into());
        self.now().0
    }
    async fn image(&self) -> Result<Pixels, ImageError> {
        self.world.image_reads.set(self.world.image_reads.get() + 1);
        if self.hangs {
            return std::future::pending().await;
        }
        Ok(self.now().1)
    }
    async fn formats(&self) -> Option<Vec<(u32, Option<String>)>> {
        None
    }
}

struct Run {
    outcome: Outcome,
    /// From the launch to the answer.
    answered_after: Duration,
    world: Rc<World>,
    uris: Vec<String>,
    ops: Vec<&'static str>,
}

async fn run(origin: Origin, answer: Option<(Duration, LaunchAnswer)>, copy: Option<(Duration, u32, Pixels)>, hangs: bool) -> Run {
    let world = Rc::new(World::default());
    let launcher = FakeLauncher { world: world.clone(), answer, uris: RefCell::new(vec![]) };
    let clipboard = FakeClipboard { world: world.clone(), copy, hangs };
    let (state, aside) = (ScreenshotState::default(), FakeAside::with_panel(true));
    if origin == Origin::Main {
        // A press from main's own button: main is on screen and has the keyboard.
        aside.main_is(MAIN_FOCUSED);
    }
    let (outcome, _steps) = bounded(take_windows(&state, origin, &launcher, &clipboard, &aside)).await;
    let answered_after = world.since_launch();
    let uris = launcher.uris.borrow().clone();
    Run { outcome, answered_after, world, uris, ops: aside.ops() }
}

/// Every take is bounded on the paused clock: an implementation that waits forever fails here instead of hanging.
async fn bounded<T>(take: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(LIMIT + 30 * S, take).await.expect("the screenshot answered within its limit")
}

/// The tool's answer with an Int32 code, 10 s after the launch.
fn code(c: i32) -> Option<(Duration, LaunchAnswer)> {
    Some((10 * S, Ok(LaunchResult { status: 0, code_kind: Some(4), code: Some(RawNumber::Int(c.into())), reason: None, keys: vec![] })))
}

/// A launch status other than Success, with no code.
fn refused() -> LaunchAnswer {
    Ok(LaunchResult { status: 1, code_kind: None, code: None, reason: None, keys: vec![] })
}

#[test]
fn the_protocol_the_package_and_the_two_limits() {
    assert_eq!(SCREENCLIP_URI, "ms-screenclip://capture/image?rectangle");
    assert_eq!(SNIPPING_TOOL_FAMILY, "Microsoft.ScreenSketch_8wekyb3d8bbwe");
    assert_eq!(CLIPBOARD_WINDOW, Duration::from_secs(5));
    assert_eq!(CLIPBOARD_POLL, Duration::from_millis(100));
    assert_eq!(LIMIT, Duration::from_secs(120));
}

#[tokio::test(start_paused = true)]
async fn a_200_and_a_new_picture_gives_the_pixels_for_the_webview_to_encode() {
    let r = run(Origin::Panel, code(200), Some((10 * S + ms(300), 2, pixels(3, 2))), false).await;
    assert_eq!(r.outcome, Outcome::Taken { image: Image::Rgba { data: vec![9; 24], width: 3, height: 2 } });
    assert_eq!(r.uris, [SCREENCLIP_URI]);
    assert_eq!(r.world.log.borrow()[..2], ["sequence".to_string(), "launch".into()], "the sequence number is noted before the launch");
    assert_eq!(r.ops, ["hide_panel", "show_panel"]);
}

#[tokio::test(start_paused = true)]
async fn the_picture_counts_only_within_5_seconds_of_the_200() {
    let inside = run(Origin::Panel, code(200), Some((10 * S + ms(4900), 2, pixels(1, 1))), false).await;
    assert!(matches!(inside.outcome, Outcome::Taken { .. }), "{:?}", inside.outcome);
    let late = run(Origin::Panel, code(200), Some((10 * S + ms(5100), 2, pixels(1, 1))), false).await;
    assert_eq!(late.outcome, Outcome::NoImage);
    assert!(late.answered_after <= 10 * S + CLIPBOARD_WINDOW + ms(200), "{:?}", late.answered_after);
}

#[tokio::test(start_paused = true)]
async fn a_picture_that_was_already_on_the_clipboard_is_never_taken() {
    let r = run(Origin::Panel, code(200), None, false).await;
    assert_eq!(r.outcome, Outcome::NoImage);
    assert_eq!(r.world.image_reads.get(), 0, "the sequence number never moved, so nothing was read");
}

#[tokio::test(start_paused = true)]
async fn a_200_without_a_new_picture_ends_the_wait_and_a_later_copy_never_lands() {
    let r = run(Origin::Panel, code(200), Some((20 * S, 2, pixels(1, 1))), false).await;
    assert_eq!(r.outcome, Outcome::NoImage);
    assert!(r.answered_after < 20 * S, "answered before the later copy: {:?}", r.answered_after);
    assert_eq!(r.world.image_reads.get(), 0);
}

#[tokio::test(start_paused = true)]
async fn esc_or_a_click_away_is_499_cancelled_after_a_short_grace_and_a_picture_copied_afterwards_never_lands() {
    let r = run(Origin::Panel, code(499), Some((10 * S + CANCEL_GRACE + ms(100), 2, pixels(1, 1))), false).await;
    assert_eq!(r.outcome, Outcome::Cancelled);
    assert!(r.answered_after <= 10 * S + CANCEL_GRACE, "no wait after the grace: {:?}", r.answered_after);
    assert_eq!(r.world.image_reads.get(), 0);
}

#[tokio::test(start_paused = true)]
async fn the_tool_s_own_408_is_timeout_and_nothing_is_read() {
    let r = run(Origin::Panel, code(408), Some((10 * S + CANCEL_GRACE + ms(100), 2, pixels(1, 1))), false).await;
    assert_eq!(r.outcome, Outcome::Timeout);
    assert_eq!(r.world.image_reads.get(), 0);
}

#[tokio::test(start_paused = true)]
async fn any_other_code_or_a_missing_tool_is_unavailable() {
    for c in [0, 201, 400, 500, 501] {
        let r = run(Origin::Panel, code(c), None, false).await;
        assert_eq!(r.outcome, Outcome::Unavailable, "code {c}");
        assert_eq!(r.world.image_reads.get(), 0, "code {c}");
    }
    let r = run(Origin::Main, Some((ms(50), refused())), None, false).await;
    assert_eq!(r.outcome, Outcome::Unavailable);
    assert_eq!(r.uris.len(), 2, "a refusal at once is tried once more");
    assert_eq!(r.ops, ["hide_panel", "minimize_main_quietly", "restore_main", "show_panel"]);
}

#[tokio::test(start_paused = true)]
async fn a_tool_that_never_answers_is_timeout_at_120_seconds_and_not_before() {
    let r = run(Origin::Main, None, None, false).await;
    assert_eq!(r.outcome, Outcome::Timeout);
    assert!(r.answered_after >= LIMIT && r.answered_after <= LIMIT + S, "{:?}", r.answered_after);
    assert_eq!(r.world.image_reads.get(), 0);
    assert_eq!(r.ops, ["hide_panel", "minimize_main_quietly", "restore_main", "show_panel"], "main is restored, never hidden");
}

#[tokio::test(start_paused = true)]
async fn a_clipboard_that_never_answers_ends_as_no_image_within_the_window() {
    let r = run(Origin::Panel, code(200), Some((10 * S + ms(100), 2, pixels(1, 1))), true).await;
    assert_eq!(r.outcome, Outcome::NoImage);
    assert!(r.answered_after <= 10 * S + CLIPBOARD_WINDOW + ms(200), "{:?}", r.answered_after);
}

#[tokio::test(start_paused = true)]
async fn a_picture_whose_size_does_not_match_its_pixels_is_not_taken() {
    for bad in [Pixels { rgba: vec![0; 7], width: 1, height: 2 }, Pixels { rgba: vec![], width: 0, height: 0 }] {
        let r = run(Origin::Panel, code(200), Some((10 * S + ms(100), 2, bad)), false).await;
        assert_eq!(r.outcome, Outcome::NoImage);
    }
}

/// A picture is at least one pixel wide and one pixel high (the Contract: "Rust sends width and height of at least
/// 1"): an empty picture with one side zero is not taken, whichever side it is.
#[tokio::test(start_paused = true)]
async fn a_picture_with_no_width_or_no_height_is_not_taken() {
    for (width, height) in [(0, 3), (3, 0)] {
        let empty = Pixels { rgba: vec![], width, height };
        let r = run(Origin::Panel, code(200), Some((10 * S + ms(100), 2, empty)), false).await;
        assert_eq!(r.outcome, Outcome::NoImage, "{width}x{height}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_second_press_is_the_cancel_both_answer_cancelled_and_nothing_is_read() {
    let world = Rc::new(World::default());
    let launcher = FakeLauncher { world: world.clone(), answer: None, uris: RefCell::new(vec![]) };
    let clipboard = FakeClipboard { world: world.clone(), copy: Some((30 * S, 2, pixels(1, 1))), hangs: false };
    let (state, aside) = (ScreenshotState::default(), FakeAside::with_panel(true));
    let ((first, _), (second, _)) = tokio::join!(bounded(take_windows(&state, Origin::Panel, &launcher, &clipboard, &aside)), async {
        tokio::time::sleep(5 * S).await;
        bounded(take_windows(&state, Origin::Shortcut, &launcher, &clipboard, &aside)).await
    });
    assert_eq!((first, second), (Outcome::Cancelled, Outcome::Cancelled));
    assert!(world.since_launch() < 6 * S, "the first ended at the second press: {:?}", world.since_launch());
    assert_eq!(launcher.uris.borrow().len(), 1, "one snipping bar, never two");
    assert_eq!(world.image_reads.get(), 0);
    assert_eq!(aside.ops(), ["hide_panel", "show_panel"], "the second press moved no window");
    assert!(state.begin().is_some(), "the slot is free again");
}

/// The clipboard picture is read in Rust only. No window's capability, and not the open build's inline one, grants
/// the webview a clipboard read: the one clipboard permission anywhere is main's text write.
#[test]
fn no_webview_is_granted_a_clipboard_read() {
    let files = [
        ("capabilities/default.json", include_str!("../capabilities/default.json")),
        ("capabilities/panel.json", include_str!("../capabilities/panel.json")),
        ("capabilities/detect.json", include_str!("../capabilities/detect.json")),
        ("tauri.open.conf.json", include_str!("../../tauri.open.conf.json")),
    ];
    for (name, text) in files {
        for (i, _) in text.match_indices("clipboard-manager:") {
            let rest = &text[i..];
            let grant = &rest[..rest.find('"').unwrap()];
            assert_eq!(grant, "clipboard-manager:allow-write-text", "{name} grants {grant}");
        }
    }
}
