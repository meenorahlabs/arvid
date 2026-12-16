//! The screenshot shortcut on Windows: `RegisterHotKey` posts its press to the thread that registered it, so Arvid
//! registers on a small thread of its own that runs a message loop (Tauri's loop on the main thread is not reachable
//! for it), and the meeting's end posts that thread a quit. These tests run that thread over a fake of its six Win32
//! calls, so they run on the Mac: the key and its no-repeat flag, the press, a refusal that ends the thread at once,
//! the quit that unregisters and ends it, a thread that does not answer in time, a failed message read, a quit that
//! is never answered (the meeting's end still returns), a press that panics, and one thread per meeting however often
//! main asks. Every wait is bounded. Wired from `lib.rs` as `#[cfg(test)] mod hotkey_win_tests;`.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use crate::hotkey::{
    HotkeyState, OnPress, Refused, Registration, WinMessage, WinOs, WinRegistrar, HOTKEY_ID, START_LIMIT, STOP_LIMIT,
    WINDOWS_KEY,
};

/// The thread id the fake answers; a quit posted to any other id is lost, as on Windows.
const TID: u32 = 4242;
/// The longest any test waits for the thread.
const BOUND: Duration = Duration::from_secs(5);

/// Win32 as the hotkey thread sees it: each call written down (with the calling thread's name for `register`), a
/// message queue the test and `post_quit` feed, an optional gate that holds `register` until opened, and a marker
/// whose count says how many copies of the fake are alive (the thread owns one while it runs).
#[derive(Clone)]
struct FakeWin {
    log: Arc<(Mutex<Vec<String>>, Condvar)>,
    queue_tx: Arc<Mutex<mpsc::Sender<WinMessage>>>,
    queue_rx: Arc<Mutex<mpsc::Receiver<WinMessage>>>,
    refuse: bool,
    ignore_quit: bool,
    gate: Option<Arc<(Mutex<bool>, Condvar)>>,
    alive: Arc<()>,
}

impl FakeWin {
    fn new() -> Self {
        let (tx, rx) = mpsc::channel();
        Self {
            log: Arc::new((Mutex::new(vec![]), Condvar::new())),
            queue_tx: Arc::new(Mutex::new(tx)),
            queue_rx: Arc::new(Mutex::new(rx)),
            refuse: false,
            ignore_quit: false,
            gate: None,
            alive: Arc::new(()),
        }
    }
    fn note(&self, line: String) {
        let (lines, changed) = &*self.log;
        lines.lock().unwrap().push(line);
        changed.notify_all();
    }
    fn log(&self) -> Vec<String> {
        self.log.0.lock().unwrap().clone()
    }
    fn wait_for(&self, line: &str) -> bool {
        let (lines, changed) = &*self.log;
        let deadline = Instant::now() + BOUND;
        let mut held = lines.lock().unwrap();
        while !held.iter().any(|l| l == line) {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            held = changed.wait_timeout(held, left).unwrap().0;
        }
        true
    }
    fn send(&self, m: WinMessage) {
        self.queue_tx.lock().unwrap().send(m).unwrap();
    }
    fn copies(&self) -> usize {
        Arc::strong_count(&self.alive)
    }
    fn wait_copies(&self, n: usize) -> bool {
        let deadline = Instant::now() + BOUND;
        while self.copies() != n {
            if Instant::now() > deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        true
    }
}

fn open(gate: &Arc<(Mutex<bool>, Condvar)>) {
    *gate.0.lock().unwrap() = true;
    gate.1.notify_all();
}

impl WinOs for FakeWin {
    fn prepare_queue(&self) {
        self.note("prepare".into());
    }
    fn thread_id(&self) -> u32 {
        TID
    }
    fn register(&self, id: i32, modifiers: u32, vk: u32) -> bool {
        if let Some(gate) = &self.gate {
            let (opened, changed) = &**gate;
            let _ = changed.wait_timeout_while(opened.lock().unwrap(), BOUND, |o| !*o).unwrap();
        }
        let me = std::thread::current();
        self.note(format!("register {id} {modifiers} {vk} on {}", me.name().unwrap_or("?")));
        !self.refuse
    }
    fn unregister(&self, id: i32) {
        self.note(format!("unregister {id}"));
    }
    fn next_message(&self) -> WinMessage {
        self.queue_rx.lock().unwrap().recv_timeout(BOUND).unwrap_or(WinMessage::Failed)
    }
    fn post_quit(&self, thread_id: u32) -> bool {
        self.note(format!("post_quit {thread_id}"));
        if self.ignore_quit || thread_id != TID {
            return false;
        }
        self.queue_tx.lock().unwrap().send(WinMessage::Quit).is_ok()
    }
}

/// A press that counts and says so on a channel, so a test can wait for it without sleeping.
fn presses() -> (Arc<AtomicUsize>, mpsc::Receiver<()>, OnPress) {
    let n = Arc::new(AtomicUsize::new(0));
    let (tx, rx) = mpsc::channel();
    let (m, tx) = (n.clone(), Mutex::new(tx));
    let press: OnPress = Box::new(move || {
        m.fetch_add(1, Ordering::SeqCst);
        let _ = tx.lock().unwrap().send(());
    });
    (n, rx, press)
}

#[test]
fn the_key_is_registered_on_arvid_s_own_hotkey_thread_as_ctrl_shift_2_without_repeat() {
    let win = FakeWin::new();
    let held = WinRegistrar::new(win.clone()).register_win(WINDOWS_KEY, Box::new(|| {})).expect("registered");
    // The queue first, so a quit posted right after the answer is never lost; then id 1, 0x4006, VK_2.
    assert_eq!(win.log(), ["prepare", "register 1 16390 50 on arvid-hotkey"]);
    assert!(held.stop());
}

#[test]
fn a_press_of_arvid_s_key_calls_the_app_once_and_other_messages_do_nothing() {
    let win = FakeWin::new();
    let (n, rx, press) = presses();
    let held = WinRegistrar::new(win.clone()).register_win(WINDOWS_KEY, press).expect("registered");
    win.send(WinMessage::Hotkey(HOTKEY_ID + 100));
    win.send(WinMessage::Other);
    win.send(WinMessage::Hotkey(HOTKEY_ID));
    rx.recv_timeout(BOUND).expect("the press arrives");
    assert!(held.stop());
    assert_eq!(n.load(Ordering::SeqCst), 1);
}

#[test]
fn the_meeting_s_end_posts_a_quit_and_the_thread_unregisters_and_ends() {
    let win = FakeWin::new();
    let reg = WinRegistrar::new(win.clone());
    let before = win.copies();
    let held = reg.register_win(WINDOWS_KEY, Box::new(|| {})).expect("registered");
    let t = Instant::now();
    assert!(held.stop(), "the thread ended within the stop limit");
    assert!(t.elapsed() < STOP_LIMIT);
    assert_eq!(win.log()[2..], ["post_quit 4242", "unregister 1"]);
    assert_eq!(win.copies(), before, "no thread left behind");
}

#[test]
fn a_key_windows_refuses_ends_the_thread_at_once_and_holds_nothing() {
    let win = FakeWin { refuse: true, ..FakeWin::new() };
    let reg = WinRegistrar::new(win.clone());
    let before = win.copies();
    assert!(matches!(reg.register_win(WINDOWS_KEY, Box::new(|| {})), Err(Refused)));
    assert_eq!(win.log(), ["prepare", "register 1 16390 50 on arvid-hotkey"], "nothing to unregister, no quit");
    assert_eq!(win.copies(), before, "the thread has ended: nothing waits for messages");
}

#[test]
fn a_thread_that_does_not_answer_in_time_is_refused_and_tidies_up_after_itself() {
    let gate = Arc::new((Mutex::new(false), Condvar::new()));
    let win = FakeWin { gate: Some(gate.clone()), ..FakeWin::new() };
    let reg = WinRegistrar::with_limits(win.clone(), Duration::ZERO, STOP_LIMIT);
    let before = win.copies();
    let t = Instant::now();
    assert!(matches!(reg.register_win(WINDOWS_KEY, Box::new(|| {})), Err(Refused)));
    assert!(t.elapsed() < Duration::from_secs(1), "the answer does not wait for the thread");
    open(&gate);
    assert!(win.wait_for("unregister 1"), "the late thread finds nobody waiting and releases the key");
    assert!(win.wait_copies(before), "and ends");
    assert!(!win.log().iter().any(|l| l.starts_with("post_quit")));
}

#[test]
fn a_failed_message_read_ends_the_loop_and_releases_the_key() {
    let win = FakeWin::new();
    let held = WinRegistrar::new(win.clone()).register_win(WINDOWS_KEY, Box::new(|| {})).expect("registered");
    win.send(WinMessage::Failed);
    assert!(win.wait_for("unregister 1"));
    let t = Instant::now();
    assert!(held.stop(), "the meeting's end finds the thread already gone");
    assert!(t.elapsed() < STOP_LIMIT);
}

#[test]
fn a_quit_that_is_never_answered_still_lets_the_meeting_end_within_the_stop_limit() {
    let win = FakeWin { ignore_quit: true, ..FakeWin::new() };
    let reg = WinRegistrar::with_limits(win.clone(), START_LIMIT, Duration::from_millis(50));
    let held = reg.register_win(WINDOWS_KEY, Box::new(|| {})).expect("registered");
    let t = Instant::now();
    assert!(!held.stop(), "the thread did not end");
    assert!(t.elapsed() < Duration::from_secs(2), "the stop waited only its limit");
    win.send(WinMessage::Quit);
    assert!(win.wait_for("unregister 1"));
}

#[test]
fn the_thread_s_start_and_stop_each_wait_at_most_two_seconds() {
    assert_eq!(START_LIMIT, Duration::from_secs(2));
    assert_eq!(STOP_LIMIT, Duration::from_secs(2));
}

#[test]
fn a_press_that_panics_does_not_end_the_thread() {
    let win = FakeWin::new();
    let calls = Arc::new(AtomicUsize::new(0));
    let (tx, rx) = mpsc::channel();
    let (c, tx) = (calls.clone(), Mutex::new(tx));
    let press: OnPress = Box::new(move || {
        if c.fetch_add(1, Ordering::SeqCst) == 0 {
            panic!("the first press fails");
        }
        let _ = tx.lock().unwrap().send(());
    });
    let held = WinRegistrar::new(win.clone()).register_win(WINDOWS_KEY, press).expect("registered");
    win.send(WinMessage::Hotkey(HOTKEY_ID));
    win.send(WinMessage::Hotkey(HOTKEY_ID));
    rx.recv_timeout(BOUND).expect("the second press still arrives");
    assert!(held.stop());
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[test]
fn asked_twice_during_a_meeting_windows_starts_one_thread() {
    let win = FakeWin::new();
    let reg = WinRegistrar::new(win.clone());
    let state = HotkeyState::default();
    for _ in 0..2 {
        assert_eq!(state.register(Some(&reg), WINDOWS_KEY, Box::new(|| {})), Registration::Registered { key: "Ctrl+Shift+2" });
    }
    assert_eq!(win.log().iter().filter(|l| *l == "prepare").count(), 1);
    assert!(state.unregister(HOTKEY_ID));
    assert!(win.wait_for("unregister 1"));
}

/// The fake, but the copy the hotkey thread owns takes 200 ms to go, so the thread is still alive just after its
/// last call: only a join waits for its real end.
#[derive(Clone)]
struct Lingering(FakeWin);

impl Drop for Lingering {
    fn drop(&mut self) {
        if std::thread::current().name() == Some("arvid-hotkey") {
            std::thread::sleep(Duration::from_millis(200));
        }
    }
}

impl WinOs for Lingering {
    fn prepare_queue(&self) {
        self.0.prepare_queue()
    }
    fn thread_id(&self) -> u32 {
        self.0.thread_id()
    }
    fn register(&self, id: i32, modifiers: u32, vk: u32) -> bool {
        self.0.register(id, modifiers, vk)
    }
    fn unregister(&self, id: i32) {
        self.0.unregister(id)
    }
    fn next_message(&self) -> WinMessage {
        self.0.next_message()
    }
    fn post_quit(&self, thread_id: u32) -> bool {
        self.0.post_quit(thread_id)
    }
}

#[test]
fn the_meeting_s_end_and_a_refusal_answer_only_once_the_thread_is_gone() {
    let win = FakeWin::new();
    let before = win.copies();
    let held = WinRegistrar::new(Lingering(win.clone())).register_win(WINDOWS_KEY, Box::new(|| {})).expect("registered");
    assert!(held.stop());
    assert_eq!(win.copies(), before, "the meeting's end joined the thread");
    let refused = FakeWin { refuse: true, ..FakeWin::new() };
    let before = refused.copies();
    let answer = WinRegistrar::new(Lingering(refused.clone())).register_win(WINDOWS_KEY, Box::new(|| {}));
    assert!(matches!(answer, Err(Refused)));
    assert_eq!(refused.copies(), before, "the refusal joined the thread");
}

#[test]
fn the_registrar_the_app_builds_waits_two_seconds_for_the_start_and_for_the_end() {
    let gate = Arc::new((Mutex::new(false), Condvar::new()));
    let slow = FakeWin { gate: Some(gate.clone()), ..FakeWin::new() };
    let t = Instant::now();
    assert!(matches!(WinRegistrar::new(slow.clone()).register_win(WINDOWS_KEY, Box::new(|| {})), Err(Refused)));
    let waited = t.elapsed();
    assert!(waited >= START_LIMIT && waited < START_LIMIT + Duration::from_secs(1), "the start waited {waited:?}");
    open(&gate);
    assert!(slow.wait_for("unregister 1"));
    let deaf = FakeWin { ignore_quit: true, ..FakeWin::new() };
    let held = WinRegistrar::new(deaf.clone()).register_win(WINDOWS_KEY, Box::new(|| {})).expect("registered");
    let t = Instant::now();
    assert!(!held.stop());
    let waited = t.elapsed();
    assert!(waited >= STOP_LIMIT && waited < STOP_LIMIT + Duration::from_secs(1), "the stop waited {waited:?}");
    deaf.send(WinMessage::Quit);
    assert!(deaf.wait_for("unregister 1"));
}
