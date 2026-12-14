//! The notes a Windows screenshot press keeps while it runs, and the report built from them. The flow writes what it
//! sees as it goes, so a press that is cancelled or runs into its limit still reports every try it made. A wrapper
//! around the window controller records the press's window facts and passes every call through. Compiled on every
//! system; nothing here logs or touches a file.
#![allow(dead_code)] // only the Windows flow keeps notes

use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use super::aside::{Aside, MainWindow};
use super::outcome::{Origin, Outcome};
use super::steps::{
    fit_i32, hresult_hex, shape_formats, shape_keys, shape_reason, Attempt, Foreground, ImageError, MainAside, Seen, Steps, TookFrom,
};
use crate::ffi::launched::{LaunchFailure, LaunchResult};

/// What one press has seen so far.
pub(super) struct Notes {
    panel_on_screen: bool,
    main: MainWindow,
    panel_hidden: bool,
    main_aside: MainAside,
    attempts: Vec<Attempt>,
    moved: bool,
    clipboard_ms: Option<u64>,
    image: Seen,
    image_error: Option<ImageError>,
    took_from: TookFrom,
    /// The sequence number of the last failed read, and whether the clipboard was held by another program.
    failed_read: Option<(u32, bool)>,
}

impl Notes {
    /// A launch starts with this window in front.
    pub(super) fn launching(&mut self, foreground: Foreground) {
        self.attempts.push(Attempt {
            answer_ms: None,
            foreground,
            status: None,
            code: None,
            code_kind: None,
            reason: None,
            keys: vec![],
            hresult: None,
            failed_at: None,
        });
    }

    /// The launch that just started answered, this long after it began.
    pub(super) fn answered(&mut self, answer: &Result<LaunchResult, LaunchFailure>, took: Duration) {
        let Some(attempt) = self.attempts.last_mut() else { return };
        attempt.answer_ms = Some(took.as_millis() as u64);
        match answer {
            Ok(result) => {
                attempt.status = Some(result.status);
                attempt.code = result.code.as_ref().and_then(fit_i32);
                attempt.code_kind = result.code_kind;
                attempt.reason = result.reason.as_deref().map(shape_reason);
                attempt.keys = shape_keys(&result.keys);
            }
            Err(failure) => {
                attempt.hresult = Some(hresult_hex(failure.hresult));
                attempt.failed_at = Some(failure.failed_at);
            }
        }
    }

    /// A check saw the clipboard's sequence number move, `since_first_launch` after the first launch.
    pub(super) fn moved(&mut self, since_first_launch: Duration) {
        self.moved = true;
        self.clipboard_ms.get_or_insert(since_first_launch.as_millis() as u64);
    }

    pub(super) fn has_moved(&self) -> bool {
        self.moved
    }

    /// Whether a read at `sequence` is left out: the last read at that number failed and the clipboard was not held.
    pub(super) fn skips(&self, sequence: u32) -> bool {
        self.failed_read == Some((sequence, false))
    }

    /// A read at `sequence` is about to start; written before it, so a read that never answers is already on record
    /// and its number is not read again. The read's own answer replaces this.
    pub(super) fn reading(&mut self, sequence: u32) {
        self.image = Seen::Unreadable;
        self.image_error = Some(ImageError::Unknown);
        self.failed_read = Some((sequence, false));
    }

    pub(super) fn read_failed(&mut self, sequence: u32, error: Option<ImageError>) {
        self.image = Seen::Unreadable;
        self.image_error = error;
        self.failed_read = Some((sequence, error == Some(ImageError::Occupied)));
    }

    pub(super) fn read_picture(&mut self, width: u32, height: u32) {
        self.image = Seen::Picture { width, height };
        self.image_error = None;
    }

    pub(super) fn took_from(&mut self, from: TookFrom) {
        self.took_from = from;
    }
}

/// The notes of one press, shared by the flow and the window wrapper. A lock is never held across an `.await`.
pub(super) struct Book(Mutex<Notes>);

impl Default for Book {
    fn default() -> Self {
        Book(Mutex::new(Notes {
            panel_on_screen: false,
            main: MainWindow::AWAY,
            panel_hidden: false,
            main_aside: MainAside::None,
            attempts: vec![],
            moved: false,
            clipboard_ms: None,
            image: Seen::Nothing,
            image_error: None,
            took_from: TookFrom::None,
            failed_read: None,
        }))
    }
}

impl Book {
    fn locked(&self) -> MutexGuard<'_, Notes> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(super) fn with<T>(&self, note: impl FnOnce(&mut Notes) -> T) -> T {
        note(&mut self.locked())
    }

    /// The report: `formats` is the clipboard's format list, read at the end when the clipboard moved and nothing was taken.
    pub(super) fn steps(&self, origin: Origin, outcome: &Outcome, formats: Option<Vec<(u32, Option<String>)>>) -> Steps {
        let n = self.locked();
        Steps {
            origin,
            panel_on_screen: n.panel_on_screen,
            main_shown: n.main.shown,
            main_minimized: n.main.minimized,
            main_focused: n.main.focused,
            panel_hidden: n.panel_hidden,
            main_aside: n.main_aside,
            attempts: n.attempts.clone(),
            clipboard_moved: n.moved,
            clipboard_ms: n.clipboard_ms,
            image: n.image,
            image_error: n.image_error,
            formats: formats.map(|list| shape_formats(&list)),
            took_from: n.took_from,
            outcome: outcome.word(),
        }
    }
}

/// The window controller with the press's window facts written down: what was on screen at the press, whether the
/// panel was hidden, whether main was put aside. Every call passes through unchanged.
pub(super) struct Recording<'a, A> {
    pub(super) inner: &'a A,
    pub(super) book: &'a Book,
}

impl<A: Aside> Aside for Recording<'_, A> {
    async fn panel_visible(&self) -> bool {
        let visible = self.inner.panel_visible().await;
        self.book.with(|n| n.panel_on_screen = visible);
        visible
    }
    async fn main_window(&self) -> MainWindow {
        let main = self.inner.main_window().await;
        self.book.with(|n| n.main = main);
        main
    }
    async fn hide_panel_if(&self, epoch: u64) -> bool {
        let hid = self.inner.hide_panel_if(epoch).await;
        self.book.with(|n| n.panel_hidden = hid);
        hid
    }
    async fn show_panel_if(&self, epoch: u64) -> bool {
        self.inner.show_panel_if(epoch).await
    }
    async fn hide_main_if(&self, epoch: u64) -> bool {
        self.inner.hide_main_if(epoch).await
    }
    async fn show_main(&self) {
        self.inner.show_main().await
    }
    async fn show_main_quietly_if(&self, epoch: u64) -> bool {
        self.inner.show_main_quietly_if(epoch).await
    }
    async fn minimize_main_quietly_if(&self, epoch: u64) -> bool {
        let moved = self.inner.minimize_main_quietly_if(epoch).await;
        if moved {
            self.book.with(|n| n.main_aside = MainAside::Quiet);
        }
        moved
    }
    async fn restore_main(&self) {
        self.inner.restore_main().await
    }
    async fn restore_main_quietly_if(&self, epoch: u64) -> bool {
        self.inner.restore_main_quietly_if(epoch).await
    }
}
