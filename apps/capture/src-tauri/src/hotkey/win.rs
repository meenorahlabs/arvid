//! The Windows registrar. `RegisterHotKey` posts a press to the thread that registered the key, so the key is
//! registered on a small thread of its own that runs a message loop; the meeting's end posts that thread a quit.
//! Compiled in tests on every platform over a fake of the six Win32 calls (`WinOs`); the real calls are in
//! `win_os.rs`. Every wait is bounded.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::mpsc;
use std::thread::JoinHandle;
use std::time::Duration;

use super::state::{Held, OnPress, Refused, Registrar};
use super::{Key, HOTKEY_ID};

/// What the message loop reads: `GetMessageW`'s answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WinMessage {
    /// `WM_HOTKEY`, with the id of the key that was pressed.
    Hotkey(i32),
    /// Any other message.
    Other,
    /// `WM_QUIT` (`GetMessageW` answered 0).
    Quit,
    /// `GetMessageW` answered -1.
    Failed,
}

/// The six Win32 calls the thread makes. All but `post_quit` are called on the hotkey thread.
pub(crate) trait WinOs: Clone + Send + Sync + 'static {
    /// Gives the calling thread a message queue, so a quit posted to it right away is not lost.
    fn prepare_queue(&self);
    fn thread_id(&self) -> u32;
    fn register(&self, id: i32, modifiers: u32, vk: u32) -> bool;
    fn unregister(&self, id: i32);
    /// Blocks until the thread has a message.
    fn next_message(&self) -> WinMessage;
    /// Posts a quit to the thread with this id; `false` when it could not be posted.
    fn post_quit(&self, thread_id: u32) -> bool;
}

/// How long the caller waits for the thread's answer to the registration.
pub(crate) const START_LIMIT: Duration = Duration::from_secs(2);
/// How long the caller waits for the thread to end after the quit.
pub(crate) const STOP_LIMIT: Duration = Duration::from_secs(2);

pub(crate) struct WinRegistrar<O: WinOs> {
    os: O,
    start: Duration,
    stop: Duration,
}

impl<O: WinOs> WinRegistrar<O> {
    pub(crate) fn new(os: O) -> Self {
        Self { os, start: START_LIMIT, stop: STOP_LIMIT }
    }

    #[cfg(test)]
    pub(crate) fn with_limits(os: O, start: Duration, stop: Duration) -> Self {
        Self { os, start, stop }
    }

    /// Registers the key on a new `arvid-hotkey` thread and waits at most the start limit for its answer.
    pub(crate) fn register_win(&self, key: Key, on_press: OnPress) -> Result<WinHeld<O>, Refused> {
        let (answer_tx, answer_rx) = mpsc::channel::<Result<u32, ()>>();
        let (ended_tx, ended_rx) = mpsc::channel::<()>();
        let os = self.os.clone();
        let spawned = std::thread::Builder::new().name("arvid-hotkey".into()).spawn(move || {
            run_thread(&os, key, on_press, answer_tx);
            let _ = ended_tx.send(());
        });
        let Ok(thread) = spawned else {
            return Err(Refused);
        };
        match answer_rx.recv_timeout(self.start) {
            Ok(Ok(thread_id)) => Ok(WinHeld { os: self.os.clone(), thread_id, thread, ended: ended_rx, stop: self.stop }),
            Ok(Err(())) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                // The thread has ended (or is ending): nothing is held.
                let _ = thread.join();
                Err(Refused)
            }
            // A thread that answers late finds nobody waiting, releases the key and ends by itself.
            Err(mpsc::RecvTimeoutError::Timeout) => Err(Refused),
        }
    }
}

/// The hotkey thread: the queue, the key, the answer, the loop, the release.
fn run_thread<O: WinOs>(os: &O, key: Key, on_press: OnPress, answer: mpsc::Sender<Result<u32, ()>>) {
    os.prepare_queue();
    if !os.register(HOTKEY_ID, key.modifiers, key.code) {
        let _ = answer.send(Err(()));
        return;
    }
    if answer.send(Ok(os.thread_id())).is_err() {
        os.unregister(HOTKEY_ID);
        return;
    }
    loop {
        match os.next_message() {
            WinMessage::Hotkey(id) if id == HOTKEY_ID => {
                let _ = catch_unwind(AssertUnwindSafe(|| on_press()));
            }
            WinMessage::Hotkey(_) | WinMessage::Other => {}
            WinMessage::Quit | WinMessage::Failed => break,
        }
    }
    os.unregister(HOTKEY_ID);
}

/// A key held by a running hotkey thread.
pub(crate) struct WinHeld<O: WinOs> {
    os: O,
    thread_id: u32,
    thread: JoinHandle<()>,
    ended: mpsc::Receiver<()>,
    stop: Duration,
}

impl<O: WinOs> WinHeld<O> {
    /// Posts the quit and waits at most the stop limit for the thread to end; `true` when it did.
    pub(crate) fn stop(self) -> bool {
        self.os.post_quit(self.thread_id);
        match self.ended.recv_timeout(self.stop) {
            // The signal is sent (or its sender dropped) as the thread's last act.
            Ok(()) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                let _ = self.thread.join();
                true
            }
            Err(mpsc::RecvTimeoutError::Timeout) => false,
        }
    }
}

impl<O: WinOs> Held for WinHeld<O> {
    fn release(self: Box<Self>) {
        (*self).stop();
    }
}

impl<O: WinOs> Registrar for WinRegistrar<O> {
    fn register(&self, key: Key, on_press: OnPress) -> Result<Box<dyn Held>, Refused> {
        self.register_win(key, on_press).map(|held| Box::new(held) as Box<dyn Held>)
    }
}
