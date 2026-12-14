//! The owner task of the live transcriber: one task holds the machines of both sides (`live_machine.rs`), so a side's
//! `last_text_at` is read for the other without a lock, and takes everything that happens as an event on one channel:
//! what a reader read, how a session ended, a connect attempt's outcome, the second's tick, the webview's audio, the
//! sign-in coming back, the stop. It does no I/O of its own. Per session two small tasks do: a writer (frames out,
//! one at a time) and a reader (messages in, and the end of the session). They know nothing of the rules.
//!
//! The owner carries out every `Action` as `live_machine.rs` documents it:
//! - `Rotate` and `Restart` close the session, and a reconnect is opened only on the `Reconnect` that `session_ended`
//!   returns, after its wait.
//! - While a flush is waiting for its final the reader keeps reading for up to `TEARDOWN_DRAIN` (a goAway does not stop
//!   it); the socket is closed when every flush has its final or when the time is up. Audio that arrives meanwhile stays in the side's
//!   queue and goes to the next session.
//! - A stop sends the queued audio, flushes, then waits for the last finals: it ends when every flush sent on the
//!   session has had its final, or after `STOP_FINAL_WAIT`, whichever comes first. So `ai_live_stop` takes at most
//!   `STOP_FINAL_WAIT` (a rotation's drain that is already running ends within `TEARDOWN_DRAIN`, alongside it), and
//!   with no flush waiting it is immediate. Audio keeps flowing meanwhile.
//! - A drain never ends early while a flush is still waiting for its final (a silence flush just before the
//!   teardown counts), and a final that arrives inside the window is always delivered.
//! - A reconnect that finds no token (or is refused for scope) puts the side in `waiting_for_sign_in`, which costs
//!   nothing; the sign-in coming back (`Control::SignedIn`, from the `login:status` event) calls `resume`.
//!
//! Events go to the webview through `Emit`: the transcript in `interim` and `final`, a reason in `degraded`. The
//! trace carries counts, times, session numbers and reasons, never a token or a word of the transcript.

use std::sync::Arc;
use std::time::Duration;

use tokio::sync::{mpsc, Notify};
use tokio::task::JoinSet;
use tokio::time::{sleep_until, Instant};

use super::live::{Control, Emit, Kind, Leg, LegRequest, LiveEvent, LiveTokens, LiveVendor, OwnerEnd, ParcelQueue, ServerMsg, Tracer};
use super::live_io::{Ev, Io};
use super::live_machine::{Action, End, Machine, Ms, Rules, Session, STOP_FINAL_WAIT, TEARDOWN_DRAIN};
use super::live_socket::{Dial, Opened};
use super::AiError;
use crate::login::AccessDenied;

const TICK: Duration = Duration::from_secs(1);

/// Starts the owner task over the sockets `start` opened, one per leg, in order.
pub(super) fn spawn<V: LiveVendor, D: Dial, K: LiveTokens>(
    vendor: V,
    dial: Arc<D>,
    tokens: Arc<K>,
    legs: &[LegRequest],
    emit: Arc<dyn Emit>,
    trace: Tracer,
    end: OwnerEnd,
    opened: Vec<Opened<D>>,
) {
    let rules = vendor.rules();
    let sides = legs.iter().map(|l| Side::new(l.leg, l.lang.clone(), rules)).collect();
    let (ev_tx, ev_rx) = mpsc::unbounded_channel();
    let owner = Owner { dial, tokens, vendor, emit, trace, t0: Instant::now(), sides, queues: end.queues.clone(), wake: end.wake.clone(), stopping: false, ev_tx, tasks: JoinSet::new() };
    tokio::spawn(owner.run(ev_rx, end, opened));
}

/// How long the reader keeps reading before the socket is closed, and whether audio waits meanwhile.
struct Drain {
    until: Instant,
    /// A stop's wait: audio keeps flowing. A teardown's: it is held for the next session.
    stop: bool,
}

struct Side {
    leg: Leg,
    lang: String,
    machine: Machine,
    io: Option<Io>,
    drain: Option<Drain>,
    reconnect_at: Option<Instant>,
    connecting: bool,
    /// A `degraded` event is what the person last saw for this side.
    down_shown: bool,
    /// Why the side waits for the sign-in.
    waiting_reason: Option<String>,
    /// Flushes (`audioStreamEnd`) sent on the current session whose final has not come: each non-empty final pays one
    /// back. While there is one, a drain does not end early, so a final in flight is never cut off.
    flushes_out: u32,
}

impl Side {
    fn new(leg: Leg, lang: String, rules: Rules) -> Self {
        Self { leg, lang, machine: Machine::with_rules(rules), io: None, drain: None, reconnect_at: None, connecting: false, down_shown: false, waiting_reason: None, flushes_out: 0 }
    }
}

struct Owner<V: LiveVendor, D: Dial, K: LiveTokens> {
    dial: Arc<D>,
    tokens: Arc<K>,
    vendor: V,
    emit: Arc<dyn Emit>,
    trace: Tracer,
    /// The one origin both machines take their time from.
    t0: Instant,
    sides: Vec<Side>,
    queues: [Arc<ParcelQueue>; 2],
    /// Wakes the loop: the webview pushed audio, or a writer made room.
    wake: Arc<Notify>,
    stopping: bool,
    ev_tx: mpsc::UnboundedSender<Ev<D>>,
    /// The connect attempts in flight; dropping the set (or `abort_all`) cancels them.
    tasks: JoinSet<()>,
}

impl<V: LiveVendor, D: Dial, K: LiveTokens> Owner<V, D, K> {
    fn now(&self) -> Ms {
        self.t0.elapsed().as_millis() as Ms
    }

    fn trace(&self, i: usize, what: String) {
        (self.trace)(format!("{}: {what}", self.sides[i].leg.name()));
    }

    fn say(&self, i: usize, kind: Kind, text: &str) {
        self.emit.emit(LiveEvent { leg: self.sides[i].leg, kind, text: text.to_string() });
    }

    async fn run(mut self, mut events: mpsc::UnboundedReceiver<Ev<D>>, mut end: OwnerEnd, first: Vec<Opened<D>>) {
        for (i, opened) in first.into_iter().enumerate() {
            self.adopt(i, opened);
        }
        let mut ticker = tokio::time::interval(TICK);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut controls_open = true;
        loop {
            self.run_due();
            self.pump_all();
            while self.tasks.try_join_next().is_some() {}
            if self.stopping && self.sides.iter().all(|s| s.io.is_none()) {
                break;
            }
            let next = self.next_deadline();
            // Biased: a stop or a sign-in is handled before the audio and the messages that are ready with it.
            tokio::select! {
                biased;
                control = end.ctl.recv(), if controls_open => match control {
                    Some(Control::SignedIn) => self.on_signed_in(),
                    Some(Control::Stop) => self.begin_stop(),
                    None => {
                        controls_open = false;
                        self.begin_stop(); // the handle is gone: nobody can ask for a stop any more
                    }
                },
                _ = ticker.tick() => self.on_tick(),
                Some(ev) = events.recv() => self.on_event(ev),
                _ = end.wake.notified() => {}
                _ = async {
                    match next {
                        Some(at) => sleep_until(at).await,
                        None => std::future::pending::<()>().await,
                    }
                } => {}
            }
        }
        for i in 0..self.sides.len() {
            let report = self.sides[i].machine.close_report();
            self.trace(i, format!("closed: audio {:.0} ms, {} transcripts, starved {}, clean {}", report.audio_ms, report.transcripts, report.starved, report.clean));
            self.say(i, Kind::Closed, "");
        }
        let _ = end.done.send(());
    }

    /// The soonest time something is due: a drain's end, a reconnect.
    fn next_deadline(&self) -> Option<Instant> {
        self.sides
            .iter()
            .flat_map(|s| {
                let reconnect = if s.connecting || self.stopping { None } else { s.reconnect_at };
                s.drain.as_ref().map(|d| d.until).into_iter().chain(reconnect)
            })
            .min()
    }

    /// What is due now: drains that ended, reconnects whose wait is over.
    fn run_due(&mut self) {
        let now = Instant::now();
        for i in 0..self.sides.len() {
            if self.sides[i].drain.as_ref().is_some_and(|d| now >= d.until) {
                self.close_session(i);
            }
            let side = &mut self.sides[i];
            if self.stopping {
                side.reconnect_at = None;
            } else if side.reconnect_at.is_some_and(|at| now >= at) && !side.connecting {
                side.reconnect_at = None;
                if side.io.is_none() {
                    self.start_connect(i);
                }
            }
        }
    }

    fn start_connect(&mut self, i: usize) {
        self.sides[i].connecting = true;
        let (dial, tokens, vendor, lang, tx) = (self.dial.clone(), self.tokens.clone(), self.vendor.clone(), self.sides[i].lang.clone(), self.ev_tx.clone());
        self.tasks.spawn(async move {
            let result = vendor.open(&*dial, &*tokens, &lang).await;
            let _ = tx.send(Ev::Connected { side: i, result });
        });
    }

    fn on_event(&mut self, ev: Ev<D>) {
        match ev {
            Ev::Connected { side, result } => self.on_connected(side, result),
            Ev::Msg { side, session, msg } => self.on_msg(side, session, msg),
            Ev::Ended { side, session, end } => {
                if self.sides[side].io.as_ref().is_some_and(|io| io.session == session) {
                    self.sides[side].io = None; // its tasks are over; nothing to close
                    self.sides[side].drain = None;
                    let now = self.now();
                    let acts = self.sides[side].machine.session_ended(session, now, end);
                    self.trace(side, format!("session {session} ended ({end:?})"));
                    self.act(side, acts);
                }
            }
        }
    }

    /// The first session of a side, opened by `start`.
    fn adopt(&mut self, i: usize, opened: Opened<D>) {
        let now = self.now();
        let (session, acts) = self.sides[i].machine.connected(now);
        self.spawn_io(i, session, opened);
        self.trace(i, format!("session {session} open"));
        self.act(i, acts);
    }

    fn on_connected(&mut self, i: usize, result: Result<Opened<D>, AiError>) {
        self.sides[i].connecting = false;
        let now = self.now();
        match result {
            Ok(opened) => {
                let (session, acts) = self.sides[i].machine.connected(now);
                if acts.contains(&Action::Close { session }) {
                    self.trace(i, format!("session {session} opened when it must not: closed"));
                    return; // dropping `opened` closes the socket
                }
                self.sides[i].waiting_reason = None;
                self.spawn_io(i, session, opened);
                self.trace(i, format!("session {session} open"));
                self.act(i, acts);
            }
            Err(e) if self.stopping => self.trace(i, format!("connect ended by the stop: {}", e.message())),
            Err(e @ (AiError::Access(AccessDenied::NotSignedIn | AccessDenied::NeedsSignIn) | AiError::ScopeRefused)) => {
                // No token, or the Cloud scope refused: nothing to retry until the person signs in again.
                let reason = e.message();
                self.trace(i, format!("waiting for the sign-in: {reason}"));
                self.sides[i].waiting_reason = Some(reason.clone());
                let acts = self.sides[i].machine.waiting_for_sign_in(now);
                let shown = acts.contains(&Action::Degraded);
                self.act(i, acts);
                if !shown && self.sides[i].down_shown {
                    self.say(i, Kind::Degraded, &reason); // already down: the person now learns why
                }
            }
            Err(e) => {
                self.trace(i, format!("connect failed: {}", e.message()));
                let acts = self.sides[i].machine.connect_failed(now);
                self.act(i, acts);
            }
        }
    }

    fn on_msg(&mut self, i: usize, session: Session, msg: ServerMsg) {
        if !self.sides[i].io.as_ref().is_some_and(|io| io.session == session) {
            return;
        }
        let mut final_in_drain = false;
        match &msg {
            ServerMsg::Interim(text) if !text.is_empty() => self.say(i, Kind::Interim, text),
            // Any non-empty final pays back one flush. That is a deliberate heuristic: a final the vendor sends on its
            // own (its endpointing, not our flush) inside a drain can end that drain one final early.
            ServerMsg::Final(text) if !text.is_empty() => {
                self.say(i, Kind::Final, text);
                let side = &mut self.sides[i];
                side.flushes_out = side.flushes_out.saturating_sub(1);
                final_in_drain = side.drain.is_some() && side.flushes_out == 0;
            }
            _ => {}
        }
        let now = self.now();
        let acts = self.sides[i].machine.message(session, now, &msg);
        self.act(i, acts);
        if final_in_drain {
            self.close_session(i); // every flush has its final: the drain may end early
        }
    }

    fn on_tick(&mut self) {
        let now = self.now();
        for i in 0..self.sides.len() {
            // Both machines live here, so the other side's `last_text_at` is read without a lock.
            let sibling = self.sides.iter().enumerate().find(|(j, _)| *j != i).and_then(|(_, s)| s.machine.last_text_at());
            let acts = self.sides[i].machine.tick(now, sibling);
            self.act(i, acts);
        }
    }

    fn on_signed_in(&mut self) {
        let now = self.now();
        for i in 0..self.sides.len() {
            let acts = self.sides[i].machine.resume(now);
            if !acts.is_empty() {
                self.trace(i, "the sign-in is back".into());
            }
            self.act(i, acts);
        }
    }

    /// Everything the machine asked for, in order.
    fn act(&mut self, i: usize, actions: Vec<Action>) {
        for action in actions {
            match action {
                Action::SendStreamEnd { session, reason } => {
                    if self.send(i, session, self.vendor.flush_frame()) {
                        self.sides[i].flushes_out += 1;
                    }
                    self.trace(i, format!("flush ({reason:?})"));
                }
                // Not a flush: the vendor answers a discard with nothing, so it is not counted against a final.
                Action::Discard { session } => {
                    if let Some(frame) = self.vendor.discard_frame() {
                        self.send(i, session, frame);
                        self.trace(i, "discard".into());
                    }
                }
                Action::Rotate { session, reason } => {
                    self.trace(i, format!("rotation ({reason:?})"));
                    self.tear_down(i, session);
                }
                Action::Restart { session, result_gap_ms, speech_gap_ms } => {
                    self.trace(i, format!("restart: no message for {result_gap_ms} ms, speech {speech_gap_ms} ms ago"));
                    self.tear_down(i, session);
                }
                Action::WatchdogVeto { result_gap_ms, speech_gap_ms } => {
                    self.trace(i, format!("restart held back by the other side's text: no message for {result_gap_ms} ms, speech {speech_gap_ms} ms ago"));
                }
                // A session that opened when it must not: `on_connected` already dropped it.
                Action::Close { .. } => {}
                Action::Reconnect { after } => {
                    self.trace(i, format!("reconnect in {after} ms"));
                    self.sides[i].reconnect_at = Some(Instant::now() + Duration::from_millis(after));
                }
                Action::Degraded => {
                    let reason = self.sides[i].waiting_reason.clone().unwrap_or_else(|| self.vendor.lost_reason().into());
                    self.sides[i].down_shown = true;
                    self.say(i, Kind::Degraded, &reason);
                }
                Action::Recovered => {
                    self.sides[i].down_shown = false;
                    self.say(i, Kind::Recovered, "");
                }
                Action::GiveUp => {
                    self.trace(i, "gave up reconnecting".into());
                    self.sides[i].down_shown = true;
                    self.say(i, Kind::Degraded, self.vendor.gave_up_reason());
                }
            }
        }
    }

    /// A frame for the session, if it is the one still open.
    fn send(&self, i: usize, session: Session, frame: String) -> bool {
        match &self.sides[i].io {
            Some(io) if io.session == session => io.try_frame(frame),
            _ => false,
        }
    }

    /// Rotate or Restart: while a flush is waiting for its final (this teardown's, or an earlier silence flush's) the
    /// reader keeps reading for `TEARDOWN_DRAIN`; with none the socket closes now.
    fn tear_down(&mut self, i: usize, session: Session) {
        if !self.sides[i].io.as_ref().is_some_and(|io| io.session == session) {
            return;
        }
        if self.sides[i].flushes_out > 0 {
            self.sides[i].drain = Some(Drain { until: Instant::now() + Duration::from_millis(TEARDOWN_DRAIN), stop: false });
        } else {
            self.close_session(i);
        }
    }

    /// Closes the side's session and tells the machine, which says whether to reconnect.
    fn close_session(&mut self, i: usize) {
        let Some(io) = self.sides[i].io.take() else { return };
        self.sides[i].drain = None;
        let session = io.session;
        io.close();
        self.trace(i, format!("session {session} closed"));
        let now = self.now();
        let acts = self.sides[i].machine.session_ended(session, now, End::Clean);
        self.act(i, acts);
    }

    fn spawn_io(&mut self, i: usize, session: Session, opened: Opened<D>) {
        self.sides[i].flushes_out = 0;
        self.sides[i].io = Some(Io::spawn::<V, D>(self.vendor.clone(), i, session, opened, self.ev_tx.clone(), self.wake.clone()));
    }

    fn pump_all(&mut self) {
        for i in 0..self.sides.len() {
            self.pump(i);
        }
    }

    /// Sends the side's queued audio to its session, unless a teardown's drain holds it for the next one.
    fn pump(&mut self, i: usize) {
        loop {
            let side = &self.sides[i];
            let (Some(io), holding) = (&side.io, side.drain.as_ref().is_some_and(|d| !d.stop)) else { return };
            if holding {
                return;
            }
            if !io.has_room() {
                return; // the writer is behind (or gone): the rest waits in the queue, which drops its oldest
            }
            let session = io.session;
            let Some(parcel) = self.queues[side.leg.index()].pop() else { return };
            if !io.try_frame(self.vendor.audio_frame(&parcel)) {
                return;
            }
            let now = self.now();
            let acts = self.sides[i].machine.audio(session, now, &parcel);
            self.act(i, acts);
        }
    }

    /// The stop: queued audio first, then the flush, then the wait for the last finals.
    fn begin_stop(&mut self) {
        if self.stopping {
            return;
        }
        self.stopping = true;
        self.tasks.abort_all(); // a connect still in flight is no longer wanted
        for i in 0..self.sides.len() {
            self.sides[i].reconnect_at = None;
            self.pump(i);
            let (had_io, draining) = (self.sides[i].io.is_some(), self.sides[i].drain.is_some());
            let acts = self.sides[i].machine.stop();
            self.act(i, acts);
            self.trace(i, "stop".into());
            if had_io && !draining {
                if self.sides[i].flushes_out > 0 {
                    self.sides[i].drain = Some(Drain { until: Instant::now() + Duration::from_millis(STOP_FINAL_WAIT), stop: true });
                } else {
                    self.close_session(i);
                }
            }
        }
    }
}
