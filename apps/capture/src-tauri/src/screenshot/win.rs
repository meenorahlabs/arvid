//! The Windows screenshot: the Snipping Tool is launched through its `ms-screenclip` protocol for its result code, and
//! the picture is taken from the clipboard whenever it is new and usable: while the tool is open (the launch is then
//! dropped, which cancels it), at the answer (checked first, whatever the answer), within `CANCEL_GRACE` after an Esc
//! (499) or the tool's own timeout (408), and within `CLIPBOARD_WINDOW` after any other answer. A picture counts only
//! when the clipboard's sequence number moved past the one noted at the press; a copy that is not a picture is read
//! once, a clipboard held by another program again. A launch that fails sooner than `AT_ONCE` with the clipboard
//! unmoved is tried once more after `RETRY_PAUSE`, main still aside; two such refusals are `unavailable` at once.
//! `LIMIT` bounds the whole press. Every press ends with one report of what happened (`steps.rs`). Compiled on every
//! system so the rules run as unit tests; the launch and the clipboard are traits.
#![allow(dead_code)] // only the Windows build calls the flow

use std::future::Future;
use std::pin::{pin, Pin};
use std::time::Duration;

use tokio::time::{sleep, timeout, Instant};

use super::aside::{aside_while, Aside};
use super::outcome::{Image, Origin, Outcome, Platform};
use super::slot::ScreenshotState;
use super::steps::{fit_i32, Foreground, ImageError, Steps, TookFrom};
use super::win_steps::{Book, Recording};
use super::LIMIT;
use crate::ffi::clipboard::Pixels;
use crate::ffi::launched::{LaunchFailure, LaunchResult};

/// The Snipping Tool's protocol: an area snip that ends with its result code.
pub(crate) const SCREENCLIP_URI: &str = "ms-screenclip://capture/image?rectangle";
/// The package that answers the protocol.
pub(crate) const SNIPPING_TOOL_FAMILY: &str = "Microsoft.ScreenSketch_8wekyb3d8bbwe";
/// How long after an answer the picture may take to reach the clipboard.
pub(crate) const CLIPBOARD_WINDOW: Duration = Duration::from_secs(5);
/// How long after an Esc or the tool's own timeout a picture already on its way still counts.
pub(crate) const CANCEL_GRACE: Duration = Duration::from_millis(500);
/// A launch that fails sooner than this after it started, with the clipboard unmoved, failed at once.
pub(crate) const AT_ONCE: Duration = Duration::from_secs(1);
/// The pause before the one more try.
pub(crate) const RETRY_PAUSE: Duration = Duration::from_secs(1);
/// How often the clipboard's sequence number is read while waiting.
pub(crate) const CLIPBOARD_POLL: Duration = Duration::from_millis(100);

const CODE_OK: i32 = 200;
const CODE_CANCELLED: i32 = 499;
const CODE_TIMEOUT: i32 = 408;

/// Launches the protocol and waits for the tool's answer. Dropping the future cancels the launch.
pub(crate) trait Launcher {
    /// The window in front, read just before a launch.
    fn foreground(&self) -> Foreground;
    async fn launch(&self, uri: &str) -> Result<LaunchResult, LaunchFailure>;
}

/// The system clipboard.
pub(crate) trait Clipboard {
    /// Grows each time anything is put on the clipboard.
    fn sequence(&self) -> u32;
    /// The picture on the clipboard, or why it cannot be read.
    async fn image(&self) -> Result<Pixels, ImageError>;
    /// The ids of the formats on the clipboard and the names of the registered ones; `None` when it cannot be opened.
    async fn formats(&self) -> Option<Vec<(u32, Option<String>)>>;
}

/// Takes a screenshot with the Snipping Tool and reports how. A press while another screenshot runs is the cancel:
/// both answer `Cancelled`, and the second moves no window and reports nothing else.
pub(crate) async fn take_windows<L: Launcher, C: Clipboard, A: Aside>(
    state: &ScreenshotState,
    origin: Origin,
    launcher: &L,
    clipboard: &C,
    aside: &A,
) -> (Outcome, Steps) {
    let book = Book::default();
    let Some(running) = state.begin() else {
        state.cancel_running();
        return (Outcome::Cancelled, book.steps(origin, &Outcome::Cancelled, None));
    };
    let before = clipboard.sequence();
    let recording = Recording { inner: aside, book: &book };
    let work = async {
        let flow = Flow { launcher, clipboard, book: &book, before, start: Instant::now() };
        tokio::select! {
            _ = running.cancelled() => Outcome::Cancelled,
            ended = timeout(LIMIT, flow.run()) => ended.unwrap_or(Outcome::Timeout),
        }
    };
    let outcome = aside_while(Platform::Windows, origin, state, &recording, work).await;
    let formats = if book.with(|n| n.has_moved()) && !matches!(outcome, Outcome::Taken { .. }) { clipboard.formats().await } else { None };
    let steps = book.steps(origin, &outcome, formats);
    (outcome, steps)
}

/// How a launch's answer reads.
#[derive(PartialEq)]
enum Class {
    Coded(i32),
    /// A Success with no code that fits.
    NoCode,
    /// An error from the system, or a status other than Success.
    Failed,
}

struct Answered {
    at: Instant,
    class: Class,
    /// The answer came sooner than `AT_ONCE` after its launch.
    quick: bool,
}

struct Flow<'a, L, C> {
    launcher: &'a L,
    clipboard: &'a C,
    book: &'a Book,
    /// The clipboard's sequence number at the press.
    before: u32,
    /// The first launch.
    start: Instant,
}

impl<L: Launcher, C: Clipboard> Flow<'_, L, C> {
    async fn run(&self) -> Outcome {
        let first = match self.try_once().await {
            Ok(answered) => answered,
            Err(done) => return done,
        };
        if let Some(done) = self.conclude(&first, None).await {
            return done;
        }
        // The first launch failed at once: a picture may still arrive during the pause.
        if let Some(image) = self.poll_until(first.at + RETRY_PAUSE).await {
            return self.taken(image);
        }
        if self.moved() {
            return self.window(first.at, CLIPBOARD_WINDOW, Outcome::Unavailable).await;
        }
        let second = match self.try_once().await {
            Ok(answered) => answered,
            Err(done) => return done,
        };
        let no_code = first.class == Class::NoCode || second.class == Class::NoCode;
        self.conclude(&second, Some(no_code)).await.unwrap_or(Outcome::Unavailable)
    }

    /// One launch: `Err` is the press's end, a picture taken while the tool was open.
    async fn try_once(&self) -> Result<Answered, Outcome> {
        let foreground = self.launcher.foreground();
        self.book.with(|n| n.launching(foreground));
        let began = Instant::now();
        let mut launch = pin!(self.launcher.launch(SCREENCLIP_URI));
        let mut reading = None;
        let answer = loop {
            tokio::select! {
                answer = &mut launch => break answer,
                found = self.tick(&mut reading, || self.begin_read()) => if let Some(image) = found {
                    self.book.with(|n| n.took_from(TookFrom::ClipboardBeforeAnswer));
                    return Err(Outcome::Taken { image });
                },
            }
        };
        let took = began.elapsed();
        self.book.with(|n| n.answered(&answer, took));
        let class = match &answer {
            Ok(result) if result.status == 0 => result.code.as_ref().and_then(fit_i32).map_or(Class::NoCode, Class::Coded),
            _ => Class::Failed,
        };
        let at = Instant::now();
        // A read the answer cut off is the check at the answer: it gets the answer's own grace or window to finish.
        if let Some((sequence, read)) = reading {
            if let Ok(result) = timeout(grace_and_ending(&class).0, read).await {
                if let Some(image) = self.finish(sequence, result) {
                    return Err(self.taken(image));
                }
            }
        }
        Ok(Answered { at, class, quick: took < AT_ONCE })
    }

    /// What an answer ends the press with. `None`: the first launch failed at once and nothing has moved, so the
    /// press goes on to the pause. `second` is set on the second try: whether either try was a Success with no code.
    async fn conclude(&self, answered: &Answered, second: Option<bool>) -> Option<Outcome> {
        let (grace, ending) = grace_and_ending(&answered.class);
        if let Some(image) = self.check(left(answered.at + grace)).await {
            return Some(self.taken(image));
        }
        if !matches!(answered.class, Class::Coded(_)) && answered.quick && !self.moved() {
            match second {
                None => return None,
                Some(false) => return Some(Outcome::Unavailable),
                Some(true) => {}
            }
        }
        Some(self.window(answered.at, grace, ending).await)
    }

    /// Polls for a picture until `grace` after `from`; `ending` when none came.
    async fn window(&self, from: Instant, grace: Duration, ending: Outcome) -> Outcome {
        match self.poll_until(from + grace).await {
            Some(image) => self.taken(image),
            None => ending,
        }
    }

    fn taken(&self, image: Image) -> Outcome {
        self.book.with(|n| n.took_from(TookFrom::AfterAnswer));
        Outcome::Taken { image }
    }

    fn moved(&self) -> bool {
        self.book.with(|n| n.has_moved())
    }

    /// One poll while the tool is open: with no read running, the wait and then a check that starts one; a running
    /// read is awaited. The read is kept in `reading`, so dropping this call when the launch answers does not lose it.
    /// `start` is `begin_read`; the read keeps its own type, so it is `Send` exactly when the clipboard's reads are.
    async fn tick<F: Future<Output = Result<Pixels, ImageError>> + Unpin>(
        &self,
        reading: &mut Option<(u32, F)>,
        start: impl FnOnce() -> Option<(u32, F)>,
    ) -> Option<Image> {
        if reading.is_none() {
            sleep(CLIPBOARD_POLL).await;
            *reading = Some(start()?);
        }
        let (sequence, read) = reading.as_mut()?;
        let sequence = *sequence;
        let result = read.await;
        *reading = None;
        self.finish(sequence, result)
    }

    async fn poll_until(&self, deadline: Instant) -> Option<Image> {
        loop {
            let remaining = left(deadline);
            if remaining.is_zero() {
                return None;
            }
            sleep(CLIPBOARD_POLL.min(remaining)).await;
            if let Some(image) = self.check(left(deadline)).await {
                return Some(image);
            }
        }
    }

    /// The read rule: reads only when the sequence number moved past `before`, and after a failed read not again at
    /// the same number unless another program held the clipboard. A read that has not answered within `within` is
    /// abandoned; it is on record as unreadable from the moment it starts, so it is not started again at that number.
    async fn check(&self, within: Duration) -> Option<Image> {
        let (sequence, read) = self.begin_read()?;
        match timeout(within, read).await {
            Ok(result) => self.finish(sequence, result),
            Err(_) => None,
        }
    }

    /// Starts a read when the rule allows one, writing it down as unreadable first, so a read that never answers is
    /// already on record.
    fn begin_read(&self) -> Option<(u32, Pin<Box<impl Future<Output = Result<Pixels, ImageError>> + '_>>)> {
        let sequence = self.clipboard.sequence();
        if sequence == self.before {
            return None;
        }
        let skip = self.book.with(|n| {
            n.moved(self.start.elapsed());
            n.skips(sequence)
        });
        if skip {
            return None;
        }
        self.book.with(|n| n.reading(sequence));
        Some((sequence, Box::pin(self.clipboard.image())))
    }

    /// Notes what a read at `sequence` answered; the picture when it is usable.
    fn finish(&self, sequence: u32, result: Result<Pixels, ImageError>) -> Option<Image> {
        match result {
            Ok(pixels) => match usable(pixels) {
                Some(image) => {
                    if let Image::Rgba { width, height, .. } = &image {
                        self.book.with(|n| n.read_picture(*width, *height));
                    }
                    Some(image)
                }
                None => {
                    self.book.with(|n| n.read_failed(sequence, None));
                    None
                }
            },
            Err(error) => {
                self.book.with(|n| n.read_failed(sequence, Some(error)));
                None
            }
        }
    }
}

/// How long after an answer a picture still counts, and what the press ends with when none comes.
fn grace_and_ending(class: &Class) -> (Duration, Outcome) {
    match class {
        Class::Coded(CODE_CANCELLED) => (CANCEL_GRACE, Outcome::Cancelled),
        Class::Coded(CODE_TIMEOUT) => (CANCEL_GRACE, Outcome::Timeout),
        Class::Coded(CODE_OK) => (CLIPBOARD_WINDOW, Outcome::NoImage),
        _ => (CLIPBOARD_WINDOW, Outcome::Unavailable),
    }
}

/// The time until `deadline`, zero once it has passed.
fn left(deadline: Instant) -> Duration {
    deadline.saturating_duration_since(Instant::now())
}

/// A picture with a size and exactly the pixels that size needs.
fn usable(pixels: Pixels) -> Option<Image> {
    let Pixels { rgba, width, height } = pixels;
    let expected = (width as usize).checked_mul(height as usize)?.checked_mul(4)?;
    (width > 0 && height > 0 && rgba.len() == expected).then_some(Image::Rgba { data: rgba, width, height })
}
