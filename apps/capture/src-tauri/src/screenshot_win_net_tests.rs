//! The Windows screenshot's safety net and its steps report, over a fake launcher, a fake clipboard and the fake window
//! controller on tokio's paused clock. The picture is taken from the clipboard whenever it is new and usable: while
//! the tool is open (the launch is then dropped, so its cancel runs), at the answer (checked first, whatever the
//! answer), within a short grace after Esc or the tool's own timeout, and within 5 s after any other answer. A copy
//! that is not a picture is read once; a clipboard held by another program is read again. A launch that fails sooner
//! than 1 s with the clipboard unmoved is tried once more after a 1 s pause, main still aside; two such refusals are
//! `unavailable` at once with nothing read. The 120 s limit bounds the whole press. Every press ends with one report
//! of what happened, numbers and fixed words only. Wired from `lib.rs` as `#[cfg(test)] mod screenshot_win_net_tests;`.

use std::cell::{Cell, RefCell};
use std::future::Future;
use std::rc::Rc;
use std::time::Duration;

use serde_json::json;
use tokio::time::Instant;

use crate::ffi::clipboard::Pixels;
use crate::ffi::launched::{FailedAt, LaunchFailure, LaunchResult, RawNumber};
use crate::screenshot::{
    take_windows, Clipboard, Foreground, Image, ImageError, Launcher, MainAside, MainWindow, Origin, Outcome, ScreenshotState, Seen, Steps,
    TookFrom, AT_ONCE, CANCEL_GRACE, CLIPBOARD_POLL, CLIPBOARD_WINDOW, LIMIT, RETRY_PAUSE, SCREENCLIP_URI, SETTLE,
};
use crate::screenshot_flow_tests::{FakeAside, MAIN_FOCUSED, MAIN_HIDDEN};

const S: Duration = Duration::from_secs(1);
/// What a failed system call answers in these cases (E_FAIL).
const E_FAIL: i32 = 0x8000_4005_u32 as i32;

fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

/// What one launch answers: the tool's result set, or the step that failed.
type Answer = Result<LaunchResult, LaunchFailure>;

/// The tool's answer with an Int32 code (PropertyType 4), as the documented answer comes.
fn coded(code: i32) -> Answer {
    with_code(4, RawNumber::Int(code.into()))
}

/// The tool's answer with a code of the given PropertyType.
fn with_code(kind: i32, raw: RawNumber) -> Answer {
    Ok(LaunchResult { status: 0, code_kind: Some(kind), code: Some(raw), reason: None, keys: vec!["Result".into()] })
}

/// A Success with no code in the result set.
fn no_code() -> Answer {
    Ok(LaunchResult { status: 0, code_kind: None, code: None, reason: None, keys: vec![] })
}

/// A launch status other than Success.
fn status(s: i32) -> Answer {
    Ok(LaunchResult { status: s, code_kind: None, code: None, reason: None, keys: vec![] })
}

/// A system call that failed at the step `at`.
fn error(at: FailedAt) -> Answer {
    Err(LaunchFailure { hresult: E_FAIL, failed_at: at })
}

/// One launch's answer, this long after that launch.
fn after(d: Duration, answer: Answer) -> Option<(Duration, Answer)> {
    Some((d, answer))
}

/// A launch that never answers.
const NEVER: Option<(Duration, Answer)> = None;

/// What both fakes share.
#[derive(Default)]
struct World {
    first_launch: Cell<Option<Instant>>,
    /// Each launch, as the time since the first.
    launches: RefCell<Vec<Duration>>,
    /// Each picture read: when (since the first launch) and the sequence number it read at.
    reads: RefCell<Vec<(Duration, u32)>>,
    format_reads: Cell<u32>,
    /// Launches whose wait was dropped before they answered (the real launch's cancel runs then).
    dropped: Cell<u32>,
    /// `sequence`, `foreground` and `launch`, in the order they were called.
    log: RefCell<Vec<&'static str>>,
}

impl World {
    /// Time since the first launch (zero before it).
    fn since(&self) -> Duration {
        self.first_launch.get().map(|t| Instant::now() - t).unwrap_or_default()
    }
}

/// Answers each launch as its line in `script` says (past the script: never), with a fixed window in front.
struct FakeLauncher {
    world: Rc<World>,
    script: Vec<Option<(Duration, Answer)>>,
    foreground: Foreground,
}

/// Counts a launch whose wait was dropped before its answer.
struct Unanswered<'a>(&'a World, bool);

impl Drop for Unanswered<'_> {
    fn drop(&mut self) {
        if !self.1 {
            self.0.dropped.set(self.0.dropped.get() + 1);
        }
    }
}

impl Launcher for FakeLauncher {
    fn foreground(&self) -> Foreground {
        self.world.log.borrow_mut().push("foreground");
        self.foreground
    }
    async fn launch(&self, uri: &str) -> Answer {
        assert_eq!(uri, SCREENCLIP_URI);
        let n = self.world.launches.borrow().len();
        if self.world.first_launch.get().is_none() {
            self.world.first_launch.set(Some(Instant::now()));
        }
        self.world.launches.borrow_mut().push(self.world.since());
        self.world.log.borrow_mut().push("launch");
        let mut wait = Unanswered(&self.world, false);
        match self.script.get(n).cloned().flatten() {
            Some((d, answer)) => {
                tokio::time::sleep(d).await;
                wait.1 = true;
                answer
            }
            None => std::future::pending().await,
        }
    }
}

/// What reading the picture answers.
#[derive(Clone)]
enum Read {
    Picture(u32, u32),
    Fails(ImageError),
    Hangs,
    /// A picture that takes this long to read.
    Slow(Duration, u32, u32),
    /// A picture whose size does not match its pixels.
    Mismatched,
}

/// A copy onto the clipboard: from `at` after the first launch the sequence number is `seq`, and the reads of the
/// picture answer `reads` in turn, the last one again and again.
struct Put {
    at: Duration,
    seq: u32,
    reads: Vec<Read>,
}

fn put(at: Duration, seq: u32, reads: Vec<Read>) -> Put {
    Put { at, seq, reads }
}

fn picture_at(at: Duration) -> Put {
    put(at, 2, vec![Read::Picture(3, 2)])
}

fn pixels(width: u32, height: u32) -> Pixels {
    Pixels { rgba: vec![9; (width * height * 4) as usize], width, height }
}

fn taken(width: u32, height: u32) -> Outcome {
    Outcome::Taken { image: Image::Rgba { data: vec![9; (width * height * 4) as usize], width, height } }
}

/// The clipboard: sequence number 1 with an old 4x4 picture until the first put, then the latest put whose time came.
struct FakeClipboard {
    world: Rc<World>,
    puts: Vec<Put>,
    read_counts: RefCell<Vec<usize>>,
}

/// The formats the fake lists: a registered one with an allowed name, a standard one, a registered one whose name
/// has characters the report leaves out.
fn some_formats() -> Vec<(u32, Option<String>)> {
    vec![(49161, Some("DataObject".into())), (13, None), (0xC0FF, Some("Png: <ok>".into()))]
}

impl FakeClipboard {
    fn new(world: Rc<World>, puts: Vec<Put>) -> Self {
        let read_counts = RefCell::new(vec![0; puts.len()]);
        FakeClipboard { world, puts, read_counts }
    }
    fn current(&self) -> Option<usize> {
        self.world.first_launch.get()?;
        let since = self.world.since();
        self.puts.iter().rposition(|p| p.at <= since)
    }
}

impl Clipboard for FakeClipboard {
    fn sequence(&self) -> u32 {
        self.world.log.borrow_mut().push("sequence");
        self.current().map_or(1, |i| self.puts[i].seq)
    }
    async fn image(&self) -> Result<Pixels, ImageError> {
        let now = self.current();
        self.world.reads.borrow_mut().push((self.world.since(), now.map_or(1, |i| self.puts[i].seq)));
        let Some(i) = now else { return Ok(pixels(4, 4)) };
        let n = {
            let mut counts = self.read_counts.borrow_mut();
            counts[i] += 1;
            counts[i] - 1
        };
        let reads = &self.puts[i].reads;
        match reads[n.min(reads.len() - 1)].clone() {
            Read::Picture(width, height) => Ok(pixels(width, height)),
            Read::Fails(error) => Err(error),
            Read::Hangs => std::future::pending().await,
            Read::Slow(d, width, height) => {
                tokio::time::sleep(d).await;
                Ok(pixels(width, height))
            }
            Read::Mismatched => Ok(Pixels { rgba: vec![0; 7], width: 1, height: 2 }),
        }
    }
    async fn formats(&self) -> Option<Vec<(u32, Option<String>)>> {
        self.world.format_reads.set(self.world.format_reads.get() + 1);
        Some(some_formats())
    }
}

/// One press: from the panel's button with the panel on screen and main away, unless a test changes it.
struct Press {
    origin: Origin,
    panel: bool,
    main: MainWindow,
    foreground: Foreground,
    script: Vec<Option<(Duration, Answer)>>,
    puts: Vec<Put>,
}

fn press(script: Vec<Option<(Duration, Answer)>>, puts: Vec<Put>) -> Press {
    Press { origin: Origin::Panel, panel: true, main: MAIN_HIDDEN, foreground: Foreground::Other, script, puts }
}

struct Run {
    outcome: Outcome,
    steps: Steps,
    /// From the first launch to the answer.
    ended: Duration,
    world: Rc<World>,
    ops: Vec<&'static str>,
}

impl Press {
    async fn run(self) -> Run {
        let world = Rc::new(World::default());
        let launcher = FakeLauncher { world: world.clone(), script: self.script, foreground: self.foreground };
        let clipboard = FakeClipboard::new(world.clone(), self.puts);
        let (state, aside) = (ScreenshotState::default(), FakeAside::with(self.panel, self.main));
        let (outcome, steps) = bounded(take_windows(&state, self.origin, &launcher, &clipboard, &aside)).await;
        let ended = world.since();
        Run { outcome, steps, ended, world, ops: aside.ops() }
    }
}

/// Every press is bounded on the paused clock: an implementation that waits forever fails here instead of hanging.
async fn bounded<T>(take: impl Future<Output = T>) -> T {
    tokio::time::timeout(LIMIT + 30 * S, take).await.expect("the press answered within its limit")
}

fn read_seqs(run: &Run) -> Vec<u32> {
    run.world.reads.borrow().iter().map(|(_, seq)| *seq).collect()
}

#[test]
fn the_net_s_constants() {
    assert_eq!(CLIPBOARD_WINDOW, Duration::from_secs(5));
    assert_eq!(CANCEL_GRACE, Duration::from_millis(500));
    assert_eq!(AT_ONCE, Duration::from_secs(1));
    assert_eq!(RETRY_PAUSE, Duration::from_secs(1));
    assert!(RETRY_PAUSE > SETTLE, "the second try waits longer than the windows' settle did");
    assert_eq!(CLIPBOARD_POLL, Duration::from_millis(100));
    assert_eq!(LIMIT, Duration::from_secs(120));
}

// ---- where the picture is taken

#[tokio::test(start_paused = true)]
async fn a_picture_while_the_tool_is_open_is_taken_and_the_launch_is_dropped() {
    let r = press(vec![NEVER], vec![picture_at(7 * S)]).run().await;
    assert_eq!(r.outcome, taken(3, 2));
    assert!(r.ended >= 7 * S && r.ended <= 7 * S + CLIPBOARD_POLL, "{:?}", r.ended);
    assert_eq!(r.world.dropped.get(), 1, "the pending launch was dropped, so its cancel ran");
    assert_eq!(r.world.launches.borrow().len(), 1);
    assert_eq!(r.steps.took_from, TookFrom::ClipboardBeforeAnswer);
    assert_eq!(r.steps.attempts.len(), 1);
    assert_eq!(r.steps.attempts[0].answer_ms, None, "the tool never answered");
    assert!(r.steps.clipboard_moved);
    assert!(matches!(r.steps.clipboard_ms, Some(7000..=7100)), "{:?}", r.steps.clipboard_ms);
    assert_eq!(r.steps.image, Seen::Picture { width: 3, height: 2 });
    assert_eq!(r.steps.outcome, "taken");
}

#[tokio::test(start_paused = true)]
async fn at_the_answer_the_clipboard_is_checked_first_whatever_the_answer() {
    let answers = [coded(499), coded(408), coded(200), coded(500), no_code(), status(2), error(FailedAt::Results)];
    for answer in answers {
        let label = format!("{answer:?}");
        let r = press(vec![after(10 * S + ms(50), answer)], vec![picture_at(10 * S + ms(20))]).run().await;
        assert_eq!(r.outcome, taken(3, 2), "{label}");
        assert_eq!(r.ended, 10 * S + ms(50), "{label}: taken at the answer, with no wait");
        assert_eq!(r.steps.took_from, TookFrom::AfterAnswer, "{label}");
        assert_eq!(r.world.launches.borrow().len(), 1, "{label}");
    }
}

#[tokio::test(start_paused = true)]
async fn after_esc_or_the_tool_s_own_timeout_a_picture_within_the_short_grace_is_taken_and_a_later_one_is_not() {
    for (code, ending) in [(499, Outcome::Cancelled), (408, Outcome::Timeout)] {
        let within = press(vec![after(10 * S, coded(code))], vec![picture_at(10 * S + ms(350))]).run().await;
        assert_eq!(within.outcome, taken(3, 2), "{code}");
        assert_eq!(within.steps.took_from, TookFrom::AfterAnswer, "{code}");
        let later = press(vec![after(10 * S, coded(code))], vec![picture_at(10 * S + ms(650))]).run().await;
        assert_eq!(later.outcome, ending, "{code}");
        assert!(later.ended <= 10 * S + CANCEL_GRACE, "{code}: the grace is all it waits: {:?}", later.ended);
        assert!(later.world.reads.borrow().is_empty(), "{code}: nothing is read after the grace");
        assert_eq!(later.steps.took_from, TookFrom::None, "{code}");
    }
}

#[tokio::test(start_paused = true)]
async fn when_the_tool_may_have_run_a_picture_within_5_seconds_of_the_answer_is_taken_and_a_later_one_is_not() {
    let cases = [
        (coded(200), Outcome::NoImage),
        (coded(500), Outcome::Unavailable),
        (no_code(), Outcome::Unavailable),
        (status(2), Outcome::Unavailable),
        (error(FailedAt::Wait), Outcome::Unavailable),
    ];
    for (answer, ending) in cases {
        let label = format!("{answer:?}");
        let within = press(vec![after(10 * S, answer.clone())], vec![picture_at(10 * S + ms(4900))]).run().await;
        assert_eq!(within.outcome, taken(3, 2), "{label}");
        let late = press(vec![after(10 * S, answer)], vec![picture_at(10 * S + ms(5100))]).run().await;
        assert_eq!(late.outcome, ending, "{label}");
        assert!(late.ended <= 10 * S + CLIPBOARD_WINDOW, "{label}: {:?}", late.ended);
        assert!(late.world.reads.borrow().is_empty(), "{label}");
        assert_eq!(late.world.launches.borrow().len(), 1, "{label}: an answer after 1 s is never tried again");
    }
}

#[tokio::test(start_paused = true)]
async fn a_copy_that_is_not_a_picture_is_read_once_and_a_clipboard_held_by_another_program_is_read_again() {
    let once = press(vec![after(3 * S, coded(200))], vec![put(S, 2, vec![Read::Fails(ImageError::NotAvailable)])]).run().await;
    assert_eq!(once.outcome, Outcome::NoImage);
    assert_eq!(read_seqs(&once), [2], "read once over 2 s of polling and the 5 s wait");
    assert_eq!((once.steps.image, once.steps.image_error), (Seen::Unreadable, Some(ImageError::NotAvailable)));
    let held = vec![Read::Fails(ImageError::Occupied), Read::Fails(ImageError::Occupied), Read::Picture(3, 2)];
    let busy = press(vec![after(3 * S, coded(200))], vec![put(S, 2, held)]).run().await;
    assert_eq!(busy.outcome, taken(3, 2));
    assert_eq!(read_seqs(&busy), [2, 2, 2]);
    assert_eq!(busy.steps.took_from, TookFrom::ClipboardBeforeAnswer);
    let puts = vec![put(3 * S + ms(300), 2, vec![Read::Fails(ImageError::Conversion)]), put(4 * S, 3, vec![Read::Picture(3, 2)])];
    let moved = press(vec![after(3 * S, coded(200))], puts).run().await;
    assert_eq!(moved.outcome, taken(3, 2));
    assert_eq!(read_seqs(&moved), [2, 3], "read again once the sequence moved again");
}

#[tokio::test(start_paused = true)]
async fn a_picture_that_was_already_on_the_clipboard_is_never_read_whatever_the_answer() {
    let scripts = [
        vec![after(10 * S, coded(200))],
        vec![after(10 * S, coded(499))],
        vec![after(ms(100), no_code()), after(ms(100), no_code())],
        vec![NEVER],
    ];
    for script in scripts {
        let r = press(script, vec![]).run().await;
        assert!(r.world.reads.borrow().is_empty(), "{:?}", r.outcome);
        assert_eq!(r.world.format_reads.get(), 0, "{:?}: an unmoved clipboard's formats are not read", r.outcome);
        assert_eq!((r.steps.clipboard_moved, r.steps.clipboard_ms), (false, None));
        assert_eq!((r.steps.image, r.steps.image_error, r.steps.formats), (Seen::Nothing, None, None));
    }
}

#[tokio::test(start_paused = true)]
async fn a_read_that_never_answers_does_not_hold_up_the_answer() {
    let r = press(vec![after(10 * S, coded(499))], vec![put(5 * S, 2, vec![Read::Hangs])]).run().await;
    assert_eq!(r.outcome, Outcome::Cancelled);
    assert!(r.ended <= 10 * S + CANCEL_GRACE, "{:?}", r.ended);
    assert_eq!(read_seqs(&r), [2], "the hung read is not started again");
    assert_eq!((r.steps.image, r.steps.image_error), (Seen::Unreadable, Some(ImageError::Unknown)));
}

#[tokio::test(start_paused = true)]
async fn a_picture_still_being_read_when_the_tool_answers_is_taken() {
    for answer in [coded(200), no_code()] {
        let label = format!("{answer:?}");
        let r = press(vec![after(ms(250), answer)], vec![put(ms(150), 2, vec![Read::Slow(ms(300), 3, 2)])]).run().await;
        assert_eq!(r.outcome, taken(3, 2), "{label}: the snip landed before the answer and its read was cut by it");
        assert!(r.ended < S, "{label}: {:?}", r.ended);
        assert_eq!(r.steps.image, Seen::Picture { width: 3, height: 2 }, "{label}");
    }
}

#[tokio::test(start_paused = true)]
async fn the_report_says_when_the_clipboard_first_moved() {
    let r = press(vec![after(3 * S, coded(200))], vec![put(S, 2, vec![Read::Fails(ImageError::NotAvailable)])]).run().await;
    assert_eq!(r.outcome, Outcome::NoImage);
    assert!(matches!(r.steps.clipboard_ms, Some(1000..=1100)), "the first poll that saw the move: {:?}", r.steps.clipboard_ms);
}

#[tokio::test(start_paused = true)]
async fn main_is_reported_aside_only_when_it_really_stepped_aside() {
    let world = Rc::new(World::default());
    let launcher = FakeLauncher { world: world.clone(), script: vec![after(10 * S, coded(499))], foreground: Foreground::Main };
    let clipboard = FakeClipboard::new(world.clone(), vec![]);
    let aside = FakeAside::with(false, MAIN_FOCUSED);
    aside.meeting_ends_before("minimize_main_quietly");
    let (_, steps) = bounded(take_windows(&aside.state, Origin::Main, &launcher, &clipboard, &aside)).await;
    assert!(aside.ops().contains(&"minimize_main_quietly refused"), "{:?}", aside.ops());
    assert_eq!(steps.main_aside, MainAside::None, "the meeting ended at the press, so main did not move");
}

/// The Tauri command's future must be `Send` and only Windows compiles that command, so the flow's future is checked here.
#[test]
fn the_windows_flow_s_future_can_be_sent_between_threads() {
    use crate::screenshot::Aside;

    struct Launch;
    impl Launcher for Launch {
        fn foreground(&self) -> Foreground {
            Foreground::Main
        }
        async fn launch(&self, _uri: &str) -> Result<LaunchResult, LaunchFailure> {
            std::future::pending().await
        }
    }
    struct Board;
    impl Clipboard for Board {
        fn sequence(&self) -> u32 {
            1
        }
        async fn image(&self) -> Result<Pixels, ImageError> {
            Err(ImageError::NotAvailable)
        }
        async fn formats(&self) -> Option<Vec<(u32, Option<String>)>> {
            None
        }
    }
    struct Windows;
    impl Aside for Windows {
        async fn panel_visible(&self) -> bool {
            false
        }
        async fn main_window(&self) -> MainWindow {
            MainWindow::AWAY
        }
        async fn hide_panel_if(&self, _epoch: u64) -> bool {
            false
        }
        async fn show_panel_if(&self, _epoch: u64) -> bool {
            false
        }
        async fn hide_main_if(&self, _epoch: u64) -> bool {
            false
        }
        async fn show_main(&self) {}
        async fn show_main_quietly_if(&self, _epoch: u64) -> bool {
            false
        }
        async fn minimize_main_quietly_if(&self, _epoch: u64) -> bool {
            false
        }
        async fn restore_main(&self) {}
        async fn restore_main_quietly_if(&self, _epoch: u64) -> bool {
            false
        }
    }
    fn assert_send<T: Send>(_: &T) {}

    let state = ScreenshotState::default();
    let (launcher, clipboard, aside) = (Launch, Board, Windows);
    let future = take_windows(&state, Origin::Main, &launcher, &clipboard, &aside);
    assert_send(&future);
}

#[tokio::test(start_paused = true)]
async fn esc_in_any_number_form_is_cancelled_and_the_form_is_reported() {
    let forms = [(5, RawNumber::UInt(499)), (6, RawNumber::Int(499)), (9, RawNumber::Float(499.0)), (12, RawNumber::Text(" 499 ".into()))];
    for (kind, raw) in forms {
        let r = press(vec![after(10 * S, with_code(kind, raw))], vec![]).run().await;
        assert_eq!(r.outcome, Outcome::Cancelled, "kind {kind}");
        assert_eq!((r.steps.attempts[0].code, r.steps.attempts[0].code_kind), (Some(499), Some(kind)));
    }
    let half = press(vec![after(10 * S, with_code(9, RawNumber::Float(499.5)))], vec![]).run().await;
    assert_eq!(half.outcome, Outcome::Unavailable, "499.5 is no code");
    assert_eq!((half.steps.attempts[0].code, half.steps.attempts[0].code_kind), (None, Some(9)));
}

// ---- one more try after a failure at once

#[tokio::test(start_paused = true)]
async fn a_launch_that_fails_at_once_is_tried_once_more_after_the_pause_with_main_still_aside() {
    let mut p = press(vec![after(ms(100), error(FailedAt::Launch)), after(10 * S, coded(200))], vec![picture_at(ms(11_400))]);
    (p.origin, p.main) = (Origin::Main, MAIN_FOCUSED);
    let r = p.run().await;
    assert_eq!(r.outcome, taken(3, 2));
    assert_eq!(*r.world.launches.borrow(), [Duration::ZERO, ms(100) + RETRY_PAUSE]);
    assert_eq!(r.ops, ["hide_panel", "minimize_main_quietly", "restore_main", "show_panel"], "main stays aside over both tries and comes back once");
    assert_eq!(r.steps.attempts.len(), 2);
}

#[tokio::test(start_paused = true)]
async fn the_window_in_front_is_read_just_before_each_launch_and_the_sequence_number_before_both() {
    let r = press(vec![after(ms(100), no_code()), after(10 * S, coded(499))], vec![]).run().await;
    let log = r.world.log.borrow();
    assert_eq!(log[0], "sequence", "the sequence number is noted at the press");
    let calls: Vec<&str> = log.iter().filter(|c| **c != "sequence").copied().collect();
    assert_eq!(calls, ["foreground", "launch", "foreground", "launch"]);
}

#[tokio::test(start_paused = true)]
async fn two_refusals_at_once_are_unavailable_at_once_with_nothing_read_and_no_wait() {
    let r = press(vec![after(ms(100), error(FailedAt::Window)), after(ms(100), status(5))], vec![picture_at(ms(1_500))]).run().await;
    assert_eq!(r.outcome, Outcome::Unavailable);
    assert_eq!(r.ended, ms(100) + RETRY_PAUSE + ms(100), "no clipboard wait after the second refusal");
    assert!(r.world.reads.borrow().is_empty());
    assert_eq!(r.world.format_reads.get(), 0);
    assert_eq!(r.steps.attempts.len(), 2);
    assert!(!r.steps.clipboard_moved);
}

#[tokio::test(start_paused = true)]
async fn a_success_without_a_code_in_either_try_sends_the_second_answer_to_the_5_second_wait() {
    let pairs = [(no_code(), no_code()), (no_code(), error(FailedAt::Wait)), (error(FailedAt::Uri), no_code())];
    let second_answer = ms(100) + RETRY_PAUSE + ms(100);
    for (first, second) in pairs {
        let label = format!("{first:?} then {second:?}");
        let script = || vec![after(ms(100), first.clone()), after(ms(100), second.clone())];
        let within = press(script(), vec![picture_at(second_answer + ms(4000))]).run().await;
        assert_eq!(within.outcome, taken(3, 2), "{label}");
        assert_eq!(within.world.launches.borrow().len(), 2, "{label}");
        let late = press(script(), vec![picture_at(second_answer + ms(5200))]).run().await;
        assert_eq!(late.outcome, Outcome::Unavailable, "{label}");
        assert!(late.ended <= second_answer + CLIPBOARD_WINDOW, "{label}: {:?}", late.ended);
    }
}

#[tokio::test(start_paused = true)]
async fn a_picture_during_the_pause_is_taken_with_one_try() {
    let r = press(vec![after(ms(100), no_code()), after(10 * S, coded(200))], vec![picture_at(ms(600))]).run().await;
    assert_eq!(r.outcome, taken(3, 2));
    assert_eq!(r.world.launches.borrow().len(), 1);
    assert!(r.ended <= ms(600) + CLIPBOARD_POLL, "{:?}", r.ended);
    assert_eq!(r.steps.took_from, TookFrom::AfterAnswer);
}

#[tokio::test(start_paused = true)]
async fn a_move_during_the_pause_means_no_second_try_and_the_first_answer_waits_5_seconds() {
    let not_a_picture = || put(ms(600), 2, vec![Read::Fails(ImageError::NotAvailable)]);
    let script = || vec![after(ms(100), error(FailedAt::Launch)), after(10 * S, coded(200))];
    let later = press(script(), vec![not_a_picture(), put(3 * S, 3, vec![Read::Picture(3, 2)])]).run().await;
    assert_eq!(later.outcome, taken(3, 2));
    assert_eq!(later.world.launches.borrow().len(), 1);
    let none = press(script(), vec![not_a_picture()]).run().await;
    assert_eq!(none.outcome, Outcome::Unavailable);
    assert_eq!(none.world.launches.borrow().len(), 1);
    assert!(none.ended <= ms(100) + CLIPBOARD_WINDOW, "{:?}", none.ended);
}

/// A copy seen before an answer that came sooner than 1 s means the tool may have run: that answer is not "at once",
/// so it waits the 5 s for a picture, on the first try with no second launch and on the second try instead of ending
/// unavailable at once.
#[tokio::test(start_paused = true)]
async fn a_move_before_an_answer_sooner_than_1_second_means_the_tool_may_have_run_on_either_try() {
    let not_a_picture = |at: Duration| put(at, 2, vec![Read::Fails(ImageError::NotAvailable)]);
    let picture = || put(3 * S, 3, vec![Read::Picture(3, 2)]);
    let first = press(vec![after(ms(100), error(FailedAt::Launch)), after(10 * S, coded(200))], vec![not_a_picture(ms(50)), picture()]);
    let first = first.run().await;
    assert_eq!(first.outcome, taken(3, 2), "first try");
    assert_eq!(first.world.launches.borrow().len(), 1, "a move before the first answer: no second try");
    let second = press(vec![after(ms(100), error(FailedAt::Launch)), after(ms(100), status(1))], vec![not_a_picture(ms(1_150)), picture()]);
    let second = second.run().await;
    assert_eq!(second.outcome, taken(3, 2), "second try: not unavailable at once");
    assert_eq!(second.world.launches.borrow().len(), 2);
    assert!(second.ended >= 3 * S && second.ended <= 3 * S + CLIPBOARD_POLL, "taken when the picture came: {:?}", second.ended);
}

#[tokio::test(start_paused = true)]
async fn only_a_failure_sooner_than_1_second_is_tried_again_and_an_answer_with_a_code_never_is() {
    let just = press(vec![after(AT_ONCE - ms(1), no_code()), after(10 * S, coded(499))], vec![]).run().await;
    assert_eq!(just.world.launches.borrow().len(), 2, "999 ms is at once");
    assert_eq!(just.outcome, Outcome::Cancelled);
    let not = press(vec![after(AT_ONCE, no_code()), after(10 * S, coded(499))], vec![]).run().await;
    assert_eq!(not.world.launches.borrow().len(), 1, "1 s is not at once");
    assert_eq!(not.outcome, Outcome::Unavailable);
    for code in [499, 408, 200, 500] {
        let r = press(vec![after(ms(100), coded(code)), after(ms(100), coded(200))], vec![]).run().await;
        assert_eq!(r.world.launches.borrow().len(), 1, "{code}: an answer with a code is never tried again");
    }
}

#[tokio::test(start_paused = true)]
async fn a_second_press_during_the_pause_is_the_cancel_and_nothing_is_launched_again() {
    let world = Rc::new(World::default());
    let script = vec![after(ms(100), error(FailedAt::Launch)), after(10 * S, coded(200))];
    let launcher = FakeLauncher { world: world.clone(), script, foreground: Foreground::Other };
    let clipboard = FakeClipboard::new(world.clone(), vec![]);
    let (state, aside) = (ScreenshotState::default(), FakeAside::with_panel(true));
    let ((first, first_steps), (second, second_steps)) =
        tokio::join!(bounded(take_windows(&state, Origin::Panel, &launcher, &clipboard, &aside)), async {
            tokio::time::sleep(SETTLE + ms(500)).await;
            bounded(take_windows(&state, Origin::Shortcut, &launcher, &clipboard, &aside)).await
        });
    assert_eq!((first, second), (Outcome::Cancelled, Outcome::Cancelled));
    assert_eq!(world.launches.borrow().len(), 1, "the pause ended at the second press, with no second launch");
    assert_eq!((first_steps.outcome, first_steps.attempts.len()), ("cancelled", 1));
    let nothing = Steps {
        origin: Origin::Shortcut,
        panel_on_screen: false,
        main_shown: false,
        main_minimized: false,
        main_focused: false,
        panel_hidden: false,
        main_aside: MainAside::None,
        attempts: vec![],
        clipboard_moved: false,
        clipboard_ms: None,
        image: Seen::Nothing,
        image_error: None,
        formats: None,
        took_from: TookFrom::None,
        outcome: "cancelled",
    };
    assert_eq!(second_steps, nothing, "the cancelling press reports only that it cancelled");
    assert_eq!(aside.ops(), ["hide_panel", "show_panel"], "the second press moved no window");
    assert!(state.begin().is_some(), "the slot is free again");
}

#[tokio::test(start_paused = true)]
async fn the_120_second_limit_bounds_the_whole_press() {
    let late = press(vec![after(118 * S, coded(200))], vec![]).run().await;
    assert_eq!(late.outcome, Outcome::Timeout, "the 5 s wait after a 200 at 118 s ends at the limit");
    assert!(late.ended >= LIMIT - CLIPBOARD_POLL && late.ended <= LIMIT, "{:?}", late.ended);
    let second = press(vec![after(ms(100), no_code()), NEVER], vec![]).run().await;
    assert_eq!(second.outcome, Outcome::Timeout);
    assert!(second.ended >= LIMIT - CLIPBOARD_POLL && second.ended <= LIMIT, "both tries and the pause count: {:?}", second.ended);
    assert_eq!(second.world.dropped.get(), 1);
    assert_eq!(second.steps.outcome, "timeout");
    let answers: Vec<Option<u64>> = second.steps.attempts.iter().map(|a| a.answer_ms).collect();
    assert_eq!(answers, [Some(100), None], "the report keeps both tries; the second never answered");
}

// ---- the report

#[tokio::test(start_paused = true)]
async fn the_format_list_is_read_once_at_the_end_only_when_the_clipboard_moved_and_nothing_was_taken() {
    let failed = press(vec![after(3 * S, coded(200))], vec![put(S, 2, vec![Read::Fails(ImageError::Conversion)])]).run().await;
    assert_eq!(failed.world.format_reads.get(), 1);
    assert_eq!(failed.steps.formats, Some(vec!["49161:DataObject".to_string(), "13".into(), "49407:Png ok".into()]));
    let unusable = press(vec![after(3 * S, coded(200))], vec![put(S, 2, vec![Read::Mismatched])]).run().await;
    assert_eq!(unusable.outcome, Outcome::NoImage);
    assert_eq!(read_seqs(&unusable), [2], "a picture that cannot be used is read once, like any failed read");
    assert_eq!(unusable.world.format_reads.get(), 1, "a picture that cannot be used is no picture");
    let took = press(vec![after(3 * S, coded(200))], vec![picture_at(S)]).run().await;
    assert_eq!((took.world.format_reads.get(), took.steps.formats), (0, None));
}

#[tokio::test(start_paused = true)]
async fn the_report_of_a_main_press_that_needed_a_second_try_reads_exactly_so() {
    let keys = vec!["Result".to_string(), "file/access:x".into(), "k".repeat(40)];
    let answered = Ok(LaunchResult { status: 0, code_kind: Some(4), code: Some(RawNumber::Int(200)), reason: Some("Snip taken: <ok>".into()), keys });
    let mut p = press(vec![after(ms(100), error(FailedAt::Launch)), after(10 * S, answered)], vec![picture_at(ms(11_400))]);
    (p.origin, p.main, p.foreground) = (Origin::Main, MAIN_FOCUSED, Foreground::Main);
    let r = p.run().await;
    assert_eq!(
        serde_json::to_value(&r.steps).unwrap(),
        json!({
            "origin": "main", "panelOnScreen": true, "mainShown": true, "mainMinimized": false, "mainFocused": true,
            "panelHidden": true, "mainAside": "quiet",
            "attempts": [
                {"answerMs": 100, "foreground": "main", "status": null, "code": null, "codeKind": null, "reason": null, "keys": [],
                 "hresult": "0x80004005", "failedAt": "launch"},
                {"answerMs": 10000, "foreground": "main", "status": 0, "code": 200, "codeKind": 4, "reason": "Snip taken ok",
                 "keys": ["Result", "fileaccessx", "k".repeat(32)], "hresult": null, "failedAt": null}
            ],
            "clipboardMoved": true, "clipboardMs": 11400, "image": "3x2", "imageError": null, "formats": null,
            "tookFrom": "after-answer", "outcome": "taken"
        })
    );
}

#[tokio::test(start_paused = true)]
async fn the_report_of_a_panel_press_ended_by_esc_reads_exactly_so() {
    let r = press(vec![after(10 * S, coded(499))], vec![]).run().await;
    assert_eq!(
        serde_json::to_value(&r.steps).unwrap(),
        json!({
            "origin": "panel", "panelOnScreen": true, "mainShown": false, "mainMinimized": false, "mainFocused": false,
            "panelHidden": true, "mainAside": "none",
            "attempts": [
                {"answerMs": 10000, "foreground": "other", "status": 0, "code": 499, "codeKind": 4, "reason": null,
                 "keys": ["Result"], "hresult": null, "failedAt": null}
            ],
            "clipboardMoved": false, "clipboardMs": null, "image": "none", "imageError": null, "formats": null,
            "tookFrom": "none", "outcome": "cancelled"
        })
    );
}

// ---- the wiring no unit test can run (source pins)

#[test]
fn the_windows_arm_of_the_command_sends_the_report_to_main_before_it_answers_and_the_mac_arm_sends_none() {
    let src = include_str!("screenshot/command.rs");
    let mac_at = src.find("#[cfg(target_os = \"macos\")]").expect("the Mac arm");
    let win_at = src.find("#[cfg(windows)]").expect("the Windows arm");
    let end = win_at + src[win_at..].find("#[cfg(not(any(").expect("the other systems' arm");
    let win = &src[win_at..end];
    let emit = win.find(".emit_to(crate::panel::MAIN_LABEL, STEPS_EVENT, &steps)").expect("the report goes to main only, as STEPS_EVENT");
    let answer = win.rfind("outcome").expect("the arm answers its outcome last");
    assert!(emit < answer, "the report is sent before the command answers");
    assert!(!src[mac_at..win_at].contains("emit"), "the Mac sends no report");
}

#[test]
fn on_windows_main_steps_aside_only_quietly_and_the_mac_arms_are_as_they_were() {
    let aside = include_str!("screenshot/aside.rs");
    let controller = include_str!("screenshot_aside.rs");
    assert!(aside.contains("Platform::Windows => aside.minimize_main_quietly_if(epoch).await,"));
    for gone in ["minimize_main_if", "Platform::Windows if main.focused"] {
        assert!(!aside.contains(gone), "aside.rs: {gone} is gone");
        assert!(!controller.contains(gone), "screenshot_aside.rs: {gone} is gone");
    }
    assert!(!controller.contains(".minimize()"), "no plain minimise, which hands the activation to another window");
    let mac = [
        "Platform::Mac => aside.hide_main_if(epoch).await,",
        "Platform::Mac => aside.show_main_quietly_if(epoch).await,",
        "Platform::Mac => aside.show_main().await,",
    ];
    for arm in mac {
        assert!(aside.contains(arm), "aside.rs keeps the Mac arm {arm}");
    }
}

#[test]
fn the_windows_seams_only_call_and_nothing_in_the_flow_logs() {
    let os = include_str!("screenshot/win_os.rs");
    for call in ["clipboard::formats()", "ImageError::from_text(", "Foreground::of(", "GetForegroundWindow("] {
        assert!(os.contains(call), "win_os.rs calls {call}");
    }
    for rule in ["499", "408", "AT_ONCE", "CLIPBOARD_WINDOW", "fit_i32("] {
        assert!(!os.contains(rule), "win_os.rs decides nothing: {rule} belongs in win.rs");
    }
    assert!(!os.contains("GetWindowText"), "win_os.rs reads the window in front's handle, never its title");
    let files = [
        ("screenshot/win.rs", include_str!("screenshot/win.rs")),
        ("screenshot/win_steps.rs", include_str!("screenshot/win_steps.rs")),
        ("screenshot/win_os.rs", os),
        ("screenshot/aside.rs", include_str!("screenshot/aside.rs")),
        ("screenshot/command.rs", include_str!("screenshot/command.rs")),
    ];
    for (file, src) in files {
        for never in ["println!", "eprintln!", "dbg!", "log::", "tracing::", "std::fs"] {
            assert!(!src.contains(never), "{file} must not log or write a file ({never})");
        }
    }
}
