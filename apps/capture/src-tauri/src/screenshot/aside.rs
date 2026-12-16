//! Arvid's windows while the tool is open. At every press, whatever started it (the panel's button, main's button, the
//! key), every Arvid window on screen steps aside: the panel hidden, main hidden on the Mac and, on Windows, always
//! minimised quietly (without activation, whether or not it has the keyboard), where a hidden window has no taskbar
//! button. A window that is not on screen (hidden, minimised, or on the Mac on
//! another Space) is never touched. Whatever the work does, even panic, main comes back when it was put aside: with the
//! keyboard when it had it at the press or the meeting ended meanwhile, otherwise quietly, under the app in front. The
//! panel comes back after it, while the meeting still runs. Each hide, each quiet come-back and the panel's show checks
//! the meeting's epoch in the same step as the move and answers whether it moved; a window that did not move is not
//! brought back.
#![allow(dead_code)] // the platform flows call it

use std::future::Future;
use std::panic::AssertUnwindSafe;
use std::time::Duration;

use futures_util::FutureExt;

use super::outcome::{Origin, Platform};
use super::slot::ScreenshotState;

/// How long the windows get to leave the screen before the tool starts.
pub(crate) const SETTLE: Duration = Duration::from_millis(200);

/// Main as the controller reads it at the press, in one main-thread step.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct MainWindow {
    /// The window is shown (false after a hide, a live close or hiding the app).
    pub shown: bool,
    /// The window is minimised (a minimised Windows main still reads as shown).
    pub minimized: bool,
    /// On the Mac the window is on the Space the user sees; elsewhere always true.
    pub on_active_space: bool,
    /// The window has the keyboard.
    pub focused: bool,
}

impl MainWindow {
    /// No main, a failed read or an app going away: not on screen, so left alone.
    pub(crate) const AWAY: MainWindow = MainWindow { shown: false, minimized: false, on_active_space: false, focused: false };

    /// Shown, not minimised and on the Space the user sees.
    pub(crate) fn on_screen(&self) -> bool {
        self.shown && !self.minimized && self.on_active_space
    }
}

/// The window reads and moves, one call each. Every `*_if` does its move only while the meeting still has `epoch`,
/// in the same step, and answers whether it moved.
pub(crate) trait Aside {
    async fn panel_visible(&self) -> bool;
    async fn main_window(&self) -> MainWindow;
    async fn hide_panel_if(&self, epoch: u64) -> bool;
    async fn show_panel_if(&self, epoch: u64) -> bool;
    async fn hide_main_if(&self, epoch: u64) -> bool;
    async fn show_main(&self);
    async fn show_main_quietly_if(&self, epoch: u64) -> bool;
    async fn minimize_main_quietly_if(&self, epoch: u64) -> bool;
    async fn restore_main(&self);
    async fn restore_main_quietly_if(&self, epoch: u64) -> bool;
}

pub(crate) async fn aside_while<A: Aside, T>(
    platform: Platform,
    _origin: Origin,
    state: &ScreenshotState,
    aside: &A,
    work: impl Future<Output = T>,
) -> T {
    let epoch = state.panel_epoch();
    // Both reads come before anything moves.
    let panel = aside.panel_visible().await;
    let main = aside.main_window().await;

    let hid_panel = panel && aside.hide_panel_if(epoch).await;
    let main_aside = if main.on_screen() {
        match platform {
            Platform::Mac => aside.hide_main_if(epoch).await,
            Platform::Windows => aside.minimize_main_quietly_if(epoch).await,
        }
    } else {
        false
    };
    if hid_panel || main_aside {
        tokio::time::sleep(SETTLE).await;
    }

    let done = AssertUnwindSafe(work).catch_unwind().await;

    let ended = state.panel_epoch() != epoch;
    if main_aside {
        let with_keyboard = ended || main.focused;
        let back = if with_keyboard {
            false
        } else {
            match platform {
                Platform::Mac => aside.show_main_quietly_if(epoch).await,
                Platform::Windows => aside.restore_main_quietly_if(epoch).await,
            }
        };
        if !back {
            match platform {
                Platform::Mac => aside.show_main().await,
                Platform::Windows => aside.restore_main().await,
            }
        }
    }
    if hid_panel && !ended && !state.panel_by_hand() {
        aside.show_panel_if(epoch).await;
    }
    match done {
        Ok(value) => value,
        Err(panic) => std::panic::resume_unwind(panic),
    }
}
