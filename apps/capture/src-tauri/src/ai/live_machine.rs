//! The rules of the live transcriber, as a machine with no clock, no socket and no task of its own. The transport
//! (one sender and one reader per side) feeds it what happened, with the time it happened, and carries out the
//! actions it returns. Two sides each have their own machine; each is told when the other last produced text.
//!
//! The rules are the server relay's:
//! - Flush. After speech (loudness above `SPEECH_RMS`), 350 ms of quieter audio sends `audioStreamEnd`; so does 10 s
//!   of non-stop speech. The time is the time of the audio, counted from the samples, not the clock. There is never
//!   a flush without new speech since the last one, and every teardown (a rotation, a goAway, a watchdog restart,
//!   a stop) flushes first.
//! - Rotation. A session is replaced at the vendor's `Rules::max_stream_age` (Google's 510 s, ahead of its own goAway
//!   at about 541 s; Azure's 55 minutes, ahead of its 60-minute cap); a goAway rotates too.
//!   A rotation is clean: no degraded state, and the reconnect budget is full again. The reconnect itself comes from
//!   `session_ended`, never from the `Rotate` action.
//! - Watchdog. A side that heard speech in the last 30 s but got no transcription message for more than 30 s is
//!   restarted. Quiet audio gets no messages for 25 s and more, so silence on the wire is never read as a dead
//!   stream: no recent speech, no restart. If the other side produced text in the last 90 s, the restart is held
//!   back, but only until this side has been without a message for 90 s. A side that has never produced text does
//!   not hold the other back (the server relay counts it alive for its first 90 s). A vendor that sends nothing during
//!   quiet (Azure) sets `Rules::watchdog_from_onset`: the 30 s then count from the first speech after the last
//!   message, so the first words after a long pause are not read as a dead stream.
//! - Discard. A vendor that keeps appended quiet audio until the next flush (Azure, with its own turn detection off)
//!   opts in with `Rules::idle_discard`: after that much quiet with no speech since the last flush or discard, the
//!   machine asks for `Discard`, so a long quiet stretch never becomes one long item. The relay's rules never ask.
//! - Reconnects. After a death the waits are 0, 1, 2, 4, 8 and 16 s, one slot per recovered death in the incident
//!   and one per failed attempt; a seventh death gives up. A session that ran 60 s or more before it died, a
//!   rotation, a watchdog restart and an organic close each start with a full budget. A clean close in under 5 s is
//!   a death: a vendor that closes every session at once must run into the give-up, not into a loop.
//! - Sign-out. A reconnect that finds no token (signed out, or the sign-in needs doing again) is not a failed
//!   attempt: `waiting_for_sign_in` marks the side degraded and spends nothing, and `resume` (when the person has
//!   signed in again) gives it a full budget and a reconnect at once.
//! - Close check. 30 s or more of audio and no text at all means the side was starved.
//!
//! How the transport drives it:
//! - The transport opens the first session itself and reports `connected` or `connect_failed`. A Start that fails
//!   (missing scope, permission, the setup timeout) is not reported to the machine: Start fails and the machine is
//!   dropped, so such a failure never enters the backoff ladder. Otherwise a reconnect is opened only on a
//!   `Reconnect` action, after its wait.
//! - Every session has a number, given by `connected`. Inputs that belong to a session (`audio`, `message`,
//!   `session_ended`) carry it, and so do the actions that act on one (`SendStreamEnd`, `Rotate`, `Restart`,
//!   `Close`). The machine ignores an input from a session that is not the current one, and the transport drops an
//!   action whose session has ended: a late close must never reach the session that replaced it.
//! - `session_ended` is reported once per session. Read every message after a `Rotate` or `Restart` until the
//!   session ends: the vendor's last final arrives in the drain, and a goAway does not stop the reader.
//! - Both sides' machines take `now` from one shared origin (one `Instant`). Read the other side's
//!   `last_text_at()` before locking this side, or keep both machines in one owner; two locks held across each other
//!   deadlock when both tickers fire together. The simplest owner is one task holding both machines, fed by the
//!   per-side tasks over a channel.
//!
//! The text itself is never kept here, only counted and timed. Nothing here logs.

use super::live::ServerMsg;
use crate::ai::rms::{rms, SPEECH_RMS};

/// Milliseconds on the transport's clock. Only differences matter.
pub(crate) type Ms = u64;

/// The number of a session, counted from 1 by `connected`. 0 is before the first.
pub(crate) type Session = u64;

const SAMPLES_PER_MS: f64 = 16.0;
const FLUSH_SILENCE_MS: f64 = 350.0;
const FLUSH_BACKSTOP_MS: f64 = 10_000.0;
const WATCHDOG_WINDOW: Ms = 30_000;
const SIBLING_WINDOW: Ms = 90_000;
const BACKOFF: [Ms; 6] = [0, 1_000, 2_000, 4_000, 8_000, 16_000];
const HEALTHY_RUN: Ms = 60_000;
const MIN_CLEAN_SESSION: Ms = 5_000;
const STARVED_MIN_AUDIO_MS: f64 = 30_000.0;
/// After a `SendStreamEnd` that leads a `Rotate` or `Restart`: how long the reader keeps reading for the last final
/// before the socket is closed. It may end early on the first final. With no `SendStreamEnd` there is no drain.
pub(crate) const TEARDOWN_DRAIN: Ms = 1_000;
/// After the `SendStreamEnd(Stop)` that `stop()` returns: how long the reader keeps reading for the last finals
/// before the socket is closed. It may end early on the first final.
pub(crate) const STOP_FINAL_WAIT: Ms = 1_500;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FlushReason {
    Silence,
    Backstop,
    Rotation,
    GoAway,
    Watchdog,
    Stop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RotateReason {
    Timer,
    GoAway,
}

/// What the transport does next. They come in the order to carry them out. An action with a `session` acts on that
/// session only; if it has already ended, the action is dropped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Action {
    /// Send `audioStreamEnd`. When it leads a `Rotate` or `Restart` (or is the result of `stop()`), keep reading
    /// for `TEARDOWN_DRAIN` (`STOP_FINAL_WAIT` for a stop) so the last final arrives, then close. Without it, close
    /// at once.
    SendStreamEnd { session: Session, reason: FlushReason },
    /// Close this session, after the drain if a `SendStreamEnd` came first, and report the end with `session_ended`.
    /// The next session is opened on the `Reconnect` that `session_ended` returns, not on this action.
    Rotate { session: Session, reason: RotateReason },
    /// The watchdog's verdict: close this session, it is dead, after the drain if a `SendStreamEnd` came first. Report
    /// the end with `session_ended`.
    Restart { session: Session, result_gap_ms: Ms, speech_gap_ms: Ms },
    /// The watchdog would have restarted, and the other side's text held it back.
    WatchdogVeto { result_gap_ms: Ms, speech_gap_ms: Ms },
    /// A session that opened when it must not (after a stop, or after the give-up): close it now.
    Close { session: Session },
    /// Open a new session after waiting. Report the outcome with `connected` or `connect_failed`.
    Reconnect { after: Ms },
    /// The first death of an incident: tell the person this side is down.
    Degraded,
    /// A reconnect worked after a `Degraded`.
    Recovered,
    /// The budget is spent: this side stays down until `resume`.
    GiveUp,
    /// Throw away the quiet audio the vendor holds (`Rules::idle_discard`). Not a flush: no final comes back for it.
    Discard { session: Session },
}

/// How a session ended, as the reader saw it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum End {
    /// The socket closed in order.
    Clean,
    /// An error, or a close with a failure code.
    Failed,
}

/// What a side reports when it closes. `audio_ms` is audio that was sent; the server relay counts audio that was
/// fed, so a side that never connected reports 0 here and is not starved, but `clean` is false for it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct CloseReport {
    pub audio_ms: f64,
    pub transcripts: u64,
    /// Audio went in and no text came out.
    pub starved: bool,
    /// False if the side ended down (degraded or given up).
    pub clean: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Cause {
    Rotation,
    Watchdog,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    /// No session: before the first, between two, or while waiting to reconnect.
    Down,
    Live,
    /// A teardown was asked for; the session is still open until the transport closes it.
    Closing(Cause),
    GivenUp,
}

/// What differs between vendors in the rules. The default is the relay's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Rules {
    /// A session is rotated at this age.
    pub(crate) max_stream_age: Ms,
    /// Quiet after which the vendor's held audio is discarded. None: never (the relay's rule).
    pub(crate) idle_discard: Option<Ms>,
    /// Whether the watchdog counts a silence from the first speech after the last message, not from the message. A
    /// vendor that answers only after a pause (Azure: finals only) says nothing for as long as the quiet lasted, so
    /// the first second of speech after a long quiet would otherwise look like a stalled stream. False: the relay's rule.
    pub(crate) watchdog_from_onset: bool,
}

impl Default for Rules {
    fn default() -> Self {
        Self { max_stream_age: 510_000, idle_discard: None, watchdog_from_onset: false }
    }
}

pub(crate) struct Machine {
    rules: Rules,
    phase: Phase,
    session: Session,
    /// The last number handed out. A number is current only once `connected` adopts it.
    next_session: Session,
    /// `waiting_for_sign_in` was called and `resume` has not answered it yet.
    waiting: bool,
    stop_requested: bool,
    session_started: Ms,
    last_result: Ms,
    /// The first speech since the last message (only kept under `Rules::watchdog_from_onset`).
    onset: Option<Ms>,
    last_speech: Option<Ms>,
    last_text: Option<Ms>,
    flush_speech_seen: bool,
    flush_silence_ms: f64,
    flush_open_ms: f64,
    /// Quiet audio since the last speech, flush or discard, while no speech is waiting for its flush.
    idle_quiet_ms: f64,
    recoveries: usize,
    attempt: usize,
    in_death: bool,
    degraded: bool,
    audio_ms: f64,
    transcripts: u64,
}

impl Machine {
    /// The relay's rules.
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn new() -> Self {
        Self::with_rules(Rules::default())
    }

    pub(crate) fn with_rules(rules: Rules) -> Self {
        Self {
            rules,
            phase: Phase::Down,
            session: 0,
            next_session: 0,
            waiting: false,
            stop_requested: false,
            session_started: 0,
            last_result: 0,
            onset: None,
            last_speech: None,
            last_text: None,
            flush_speech_seen: false,
            flush_silence_ms: 0.0,
            flush_open_ms: 0.0,
            idle_quiet_ms: 0.0,
            recoveries: 0,
            attempt: 0,
            in_death: false,
            degraded: false,
            audio_ms: 0.0,
            transcripts: 0,
        }
    }

    /// The current session: the last one `connected` adopted. The transport keeps its own copy of the number it
    /// was given; only the tests ask the machine.
    #[cfg(test)]
    pub(crate) fn session(&self) -> Session {
        self.session
    }

    /// The vendor answered `setupComplete`: a session is up, and this is its number. When a session must not open
    /// (after a stop, after the give-up, or while another session is still open) the answer is `Close` for the new
    /// number, which does not become current: shut that socket. A closed session needs no `session_ended`, and one
    /// that is reported is ignored.
    pub(crate) fn connected(&mut self, now: Ms) -> (Session, Vec<Action>) {
        self.next_session += 1;
        let session = self.next_session;
        if self.stop_requested || matches!(self.phase, Phase::GivenUp | Phase::Live | Phase::Closing(_)) {
            return (session, vec![Action::Close { session }]);
        }
        self.session = session;
        self.waiting = false;
        self.phase = Phase::Live;
        self.session_started = now;
        // A new session gets a whole window before it is judged.
        self.last_result = now;
        self.onset = None;
        self.flush_reset();
        if self.in_death {
            self.in_death = false;
            self.recoveries += 1;
        }
        if self.degraded {
            self.degraded = false;
            return (session, vec![Action::Recovered]);
        }
        (session, vec![])
    }

    /// A connect attempt failed (the socket, or the setup).
    pub(crate) fn connect_failed(&mut self, _now: Ms) -> Vec<Action> {
        if self.stop_requested || self.phase == Phase::GivenUp {
            return vec![];
        }
        self.phase = Phase::Down;
        let mut out = vec![];
        if self.in_death {
            self.next_attempt(&mut out);
        } else {
            self.begin_death(&mut out);
        }
        out
    }

    /// A reconnect found no token: signed out, or the sign-in needs doing again. The side is degraded (once) and
    /// waits; no slot of the ladder is spent, however long it waits. An empty answer still means wait. Call
    /// `resume` when the person has signed in again. It does nothing unless the side is down.
    pub(crate) fn waiting_for_sign_in(&mut self, _now: Ms) -> Vec<Action> {
        if self.stop_requested || self.phase != Phase::Down {
            return vec![];
        }
        self.waiting = true;
        if self.degraded {
            return vec![];
        }
        self.degraded = true;
        vec![Action::Degraded]
    }

    /// The person has signed in again. A side that is waiting for it (which means it is down with nothing pending), or has given
    /// up, gets a full budget and a reconnect at once. Any other side is left alone, because a reconnect is already
    /// on its way or a session is open: a second one would be a second socket.
    pub(crate) fn resume(&mut self, _now: Ms) -> Vec<Action> {
        let given_up = self.phase == Phase::GivenUp;
        if self.stop_requested || !(self.waiting || given_up) {
            return vec![];
        }
        self.phase = Phase::Down;
        self.waiting = false;
        self.recoveries = 0;
        // The reconnect returned here is the first slot of the ladder.
        self.attempt = 1;
        self.in_death = true;
        vec![Action::Reconnect { after: BACKOFF[0] }]
    }

    /// One parcel of audio (100 ms of 16 kHz samples). Call it after the parcel is written to the socket; a returned
    /// `SendStreamEnd` goes after it. Do not call it for parcels held in the queue while there is no session.
    pub(crate) fn audio(&mut self, session: Session, now: Ms, samples: &[i16]) -> Vec<Action> {
        if session != self.session || samples.is_empty() {
            return vec![];
        }
        let ms = samples.len() as f64 / SAMPLES_PER_MS;
        self.audio_ms += ms;
        if rms(samples) > SPEECH_RMS {
            self.last_speech = Some(now);
            if self.rules.watchdog_from_onset && self.onset.is_none() {
                self.onset = Some(now);
            }
            self.flush_speech_seen = true;
            self.flush_silence_ms = 0.0;
            self.idle_quiet_ms = 0.0;
        } else if self.flush_speech_seen {
            self.flush_silence_ms += ms;
        }
        if !self.flush_speech_seen {
            // Never a flush without new speech. A vendor that holds quiet audio may ask to have it thrown away.
            if let (Some(limit), Phase::Live) = (self.rules.idle_discard, self.phase) {
                self.idle_quiet_ms += ms;
                if self.idle_quiet_ms >= limit as f64 {
                    self.idle_quiet_ms = 0.0;
                    return vec![Action::Discard { session }];
                }
            }
            return vec![];
        }
        self.flush_open_ms += ms;
        if !matches!(self.phase, Phase::Live | Phase::Closing(_)) {
            return vec![];
        }
        let reason = if self.flush_silence_ms >= FLUSH_SILENCE_MS {
            FlushReason::Silence
        } else if self.flush_open_ms >= FLUSH_BACKSTOP_MS {
            FlushReason::Backstop
        } else {
            return vec![];
        };
        self.flush_reset();
        vec![Action::SendStreamEnd { session, reason }]
    }

    /// One message from the vendor.
    pub(crate) fn message(&mut self, session: Session, now: Ms, msg: &ServerMsg) -> Vec<Action> {
        if session != self.session {
            return vec![];
        }
        match msg {
            // Any transcription message shows the stream is alive, empty or not; only text counts as output.
            ServerMsg::Interim(text) | ServerMsg::Final(text) => {
                self.last_result = now;
                self.onset = None;
                if !text.is_empty() {
                    self.transcripts += 1;
                    self.last_text = Some(now);
                }
                vec![]
            }
            ServerMsg::GoAway if self.phase == Phase::Live && !self.stop_requested => {
                self.begin_teardown(FlushReason::GoAway, RotateOrRestart::Rotate(RotateReason::GoAway), Cause::Rotation)
            }
            _ => vec![],
        }
    }

    /// The poll, once a second. `sibling_last_text` is when the other side last produced text.
    pub(crate) fn tick(&mut self, now: Ms, sibling_last_text: Option<Ms>) -> Vec<Action> {
        if self.stop_requested || self.phase != Phase::Live {
            return vec![];
        }
        if now.saturating_sub(self.session_started) >= self.rules.max_stream_age {
            return self.begin_teardown(FlushReason::Rotation, RotateOrRestart::Rotate(RotateReason::Timer), Cause::Rotation);
        }
        // Silence on the wire is healthy. Only speech in, and nothing out, is a stalled stream.
        let Some(speech) = self.last_speech else { return vec![] };
        let silent_since = self.onset.map_or(self.last_result, |onset| onset.max(self.last_result));
        let result_gap_ms = now.saturating_sub(silent_since);
        let speech_gap_ms = now.saturating_sub(speech);
        if result_gap_ms <= WATCHDOG_WINDOW || speech_gap_ms > WATCHDOG_WINDOW {
            return vec![];
        }
        // The other side proves the path is alive, never this socket: the hold ends at the cap.
        let sibling_alive =
            result_gap_ms <= SIBLING_WINDOW && sibling_last_text.is_some_and(|t| now.saturating_sub(t) <= SIBLING_WINDOW);
        if sibling_alive {
            return vec![Action::WatchdogVeto { result_gap_ms, speech_gap_ms }];
        }
        self.begin_teardown(
            FlushReason::Watchdog,
            RotateOrRestart::Restart { result_gap_ms, speech_gap_ms },
            Cause::Watchdog,
        )
    }

    /// The session is over, whoever ended it. Once per session.
    pub(crate) fn session_ended(&mut self, session: Session, now: Ms, end: End) -> Vec<Action> {
        if session != self.session {
            return vec![];
        }
        let was = self.phase;
        if matches!(was, Phase::Down | Phase::GivenUp) {
            return vec![];
        }
        self.phase = Phase::Down;
        if self.stop_requested {
            return vec![];
        }
        let cause = if let Phase::Closing(c) = was { Some(c) } else { None };
        let age = now.saturating_sub(self.session_started);
        let killed = cause == Some(Cause::Watchdog);
        if end == End::Clean && !killed && (cause == Some(Cause::Rotation) || age >= MIN_CLEAN_SESSION) {
            // A rotation, or an organic close after a real run: clean, with a full budget.
            self.recoveries = 0;
            return vec![Action::Reconnect { after: 0 }];
        }
        // A death. Our own kill is our suspicion, not a sign of flapping, and a long healthy run starts afresh.
        if killed || age >= HEALTHY_RUN {
            self.recoveries = 0;
        }
        let mut out = vec![];
        self.begin_death(&mut out);
        out
    }

    /// The meeting is ending. From here on nothing starts: no reconnect, no rotation, no restart. If a session is
    /// open and there was speech since the last flush the answer is `SendStreamEnd(Stop)`: send it, keep reading for
    /// up to `STOP_FINAL_WAIT` (the finals are delivered), then close. An empty answer means close at once.
    pub(crate) fn stop(&mut self) -> Vec<Action> {
        if self.stop_requested {
            return vec![];
        }
        self.stop_requested = true;
        if matches!(self.phase, Phase::Live | Phase::Closing(_)) {
            return self.teardown_flush(FlushReason::Stop).into_iter().collect();
        }
        vec![]
    }

    /// When this side last produced text: what the other side's machine is told.
    pub(crate) fn last_text_at(&self) -> Option<Ms> {
        self.last_text
    }

    pub(crate) fn close_report(&self) -> CloseReport {
        CloseReport {
            audio_ms: self.audio_ms,
            transcripts: self.transcripts,
            starved: self.transcripts == 0 && self.audio_ms >= STARVED_MIN_AUDIO_MS,
            clean: !self.degraded,
        }
    }

    fn flush_reset(&mut self) {
        self.idle_quiet_ms = 0.0;
        self.flush_speech_seen = false;
        self.flush_silence_ms = 0.0;
        self.flush_open_ms = 0.0;
    }

    /// The flush that leads a teardown: only if there was speech since the last one.
    fn teardown_flush(&mut self, reason: FlushReason) -> Option<Action> {
        if !self.flush_speech_seen {
            return None;
        }
        self.flush_reset();
        Some(Action::SendStreamEnd { session: self.session, reason })
    }

    fn begin_teardown(&mut self, flush: FlushReason, then: RotateOrRestart, cause: Cause) -> Vec<Action> {
        let session = self.session;
        let mut out: Vec<Action> = self.teardown_flush(flush).into_iter().collect();
        out.push(match then {
            RotateOrRestart::Rotate(reason) => Action::Rotate { session, reason },
            RotateOrRestart::Restart { result_gap_ms, speech_gap_ms } => {
                Action::Restart { session, result_gap_ms, speech_gap_ms }
            }
        });
        self.phase = Phase::Closing(cause);
        out
    }

    fn begin_death(&mut self, out: &mut Vec<Action>) {
        if !self.degraded {
            self.degraded = true;
            out.push(Action::Degraded);
        }
        self.in_death = true;
        self.attempt = 0;
        self.next_attempt(out);
    }

    /// The next wait in the ladder. Each recovered death in the incident has used one slot, and each failed attempt
    /// in this death uses one more.
    fn next_attempt(&mut self, out: &mut Vec<Action>) {
        match BACKOFF.get(self.recoveries + self.attempt) {
            Some(&after) => {
                self.attempt += 1;
                out.push(Action::Reconnect { after });
            }
            None => {
                self.phase = Phase::GivenUp;
                out.push(Action::GiveUp);
            }
        }
    }
}

/// What ends a teardown's lead-in: used only to build the action once the session number is known.
enum RotateOrRestart {
    Rotate(RotateReason),
    Restart { result_gap_ms: Ms, speech_gap_ms: Ms },
}

#[cfg(test)]
mod tests {
    use super::Action::*;
    use super::*;

    fn loud(ms: u64) -> Vec<i16> {
        vec![3000; (ms * 16) as usize]
    }
    fn quiet(ms: u64) -> Vec<i16> {
        vec![50; (ms * 16) as usize]
    }
    fn live() -> Machine {
        let mut m = Machine::new();
        assert_eq!(m.connected(0), (1, vec![]));
        m
    }
    /// Feeds `n` parcels of `ms` each, the first at `start`; returns every action with the time it came.
    fn feed(m: &mut Machine, start: Ms, n: u64, ms: u64, pcm: &[i16]) -> Vec<(Ms, Action)> {
        let mut out = vec![];
        for i in 0..n {
            let at = start + i * ms;
            out.extend(m.audio(m.session(), at, pcm).into_iter().map(|a| (at, a)));
        }
        out
    }
    fn text(s: &str) -> ServerMsg {
        ServerMsg::Final(s.into())
    }
    /// A session that dies after `age` ms (from `now`), then a reconnect that works. Returns the time after.
    fn die_and_recover(m: &mut Machine, now: Ms, age: Ms) -> (Vec<Action>, Ms) {
        let died = m.session_ended(m.session(), now + age, End::Failed);
        let back = now + age + 10;
        assert_eq!(m.connected(back).1, vec![Recovered]);
        (died, back)
    }

    // ---- discard ----

    fn discarding() -> Machine {
        let mut m = Machine::with_rules(Rules { idle_discard: Some(10_000), ..Rules::default() });
        assert_eq!(m.connected(0), (1, vec![]));
        m
    }

    #[test]
    fn ten_seconds_of_quiet_with_no_speech_discards_and_then_again_every_ten_seconds() {
        let mut m = discarding();
        let acts = feed(&mut m, 0, 250, 100, &quiet(100));
        assert_eq!(acts, vec![(9_900, Discard { session: 1 }), (19_900, Discard { session: 1 })], "the 100th and the 200th parcel");
    }

    fn azure_like() -> Machine {
        let mut m = Machine::with_rules(Rules { idle_discard: Some(10_000), watchdog_from_onset: true, ..Rules::default() });
        assert_eq!(m.connected(0), (1, vec![]));
        m
    }

    #[test]
    fn a_vendor_that_answers_after_a_pause_is_not_restarted_for_the_quiet_before_the_speech() {
        // 60 s of quiet and no message, then speech: the relay's rule restarts at the first tick (the vendor there
        // answers at once); the onset rule waits 30 s from the speech.
        let mut relay = live();
        relay.audio(1, 60_000, &loud(100));
        assert!(matches!(relay.tick(61_000, None).last(), Some(Restart { .. })));

        let mut m = azure_like();
        m.audio(1, 60_000, &loud(100));
        assert_eq!(m.tick(61_000, None), vec![]);
        assert_eq!(m.tick(89_000, None), vec![]);
        m.audio(1, 89_900, &loud(100)); // still speaking
        assert!(matches!(m.tick(90_100, None).last(), Some(Restart { .. })), "30 s of speech with no message is still a stalled stream");
    }

    #[test]
    fn a_message_ends_the_onset() {
        let mut m = azure_like();
        m.audio(1, 60_000, &loud(100));
        m.message(1, 62_000, &text("hei"));
        m.audio(1, 100_000, &loud(100)); // a new onset, 38 s after the message
        assert_eq!(m.tick(101_000, None), vec![]);
    }

    #[test]
    fn the_relay_rules_never_discard() {
        let mut m = live();
        assert_eq!(feed(&mut m, 0, 1_000, 100, &quiet(100)), vec![]);
        assert_eq!(Rules::default().idle_discard, None);
    }

    #[test]
    fn speech_restarts_the_quiet_and_the_count_runs_from_the_flush() {
        let mut m = discarding();
        assert_eq!(feed(&mut m, 0, 90, 100, &quiet(100)), vec![]);
        m.audio(m.session(), 9_000, &loud(100)); // speech: the count starts over
        let acts = feed(&mut m, 9_100, 4, 100, &quiet(100)); // 400 ms: the flush
        assert_eq!(acts, vec![(9_400, SendStreamEnd { session: 1, reason: FlushReason::Silence })]);
        assert_eq!(feed(&mut m, 9_500, 99, 100, &quiet(100)), vec![], "99 parcels after the flush");
        assert_eq!(feed(&mut m, 19_400, 1, 100, &quiet(100)), vec![(19_400, Discard { session: 1 })]);
    }

    #[test]
    fn no_discard_while_a_session_is_closing_or_down() {
        let mut m = discarding();
        m.tick(520_000, None); // rotation by age: Closing
        assert_eq!(feed(&mut m, 520_000, 150, 100, &quiet(100)), vec![]);
        let mut m = Machine::with_rules(Rules { idle_discard: Some(10_000), ..Rules::default() });
        assert_eq!(m.audio(0, 0, &quiet(100)), vec![], "no session yet");
    }

    // ---- flush ----

    #[test]
    fn quiet_after_speech_flushes_at_350_ms_of_audio_not_before() {
        let mut m = live();
        assert_eq!(m.audio(m.session(), 0, &loud(100)), vec![]);
        for i in 0..6 {
            assert_eq!(m.audio(m.session(), 100 + i * 50, &quiet(50)), vec![], "{} ms of quiet", (i + 1) * 50);
        }
        assert_eq!(m.audio(m.session(), 400, &quiet(50)), vec![SendStreamEnd { session: 1, reason: FlushReason::Silence }], "350 ms of quiet");
    }

    #[test]
    fn a_hundred_ms_parcels_flush_on_the_fourth_quiet_one() {
        let mut m = live();
        m.audio(m.session(), 0, &loud(100));
        let acts = feed(&mut m, 100, 4, 100, &quiet(100));
        assert_eq!(acts, vec![(400, SendStreamEnd { session: 1, reason: FlushReason::Silence })]);
    }

    #[test]
    fn speech_in_the_middle_of_the_quiet_starts_the_count_again() {
        let mut m = live();
        m.audio(m.session(), 0, &loud(100));
        assert_eq!(feed(&mut m, 100, 3, 100, &quiet(100)), vec![]);
        m.audio(m.session(), 400, &loud(100));
        assert_eq!(feed(&mut m, 500, 3, 100, &quiet(100)), vec![], "300 ms again, not 600");
        assert_eq!(m.audio(m.session(), 800, &quiet(100)), vec![SendStreamEnd { session: 1, reason: FlushReason::Silence }]);
    }

    #[test]
    fn it_never_flushes_without_new_speech() {
        let mut m = live();
        assert_eq!(feed(&mut m, 0, 600, 100, &quiet(100)), vec![], "a minute of quiet, no speech ever");
    }

    #[test]
    fn it_flushes_once_per_quiet_stretch() {
        let mut m = live();
        m.audio(m.session(), 0, &loud(100));
        assert_eq!(feed(&mut m, 100, 4, 100, &quiet(100)).len(), 1);
        assert_eq!(feed(&mut m, 500, 100, 100, &quiet(100)), vec![], "10 s more of quiet");
    }

    #[test]
    fn new_speech_arms_the_next_flush() {
        let mut m = live();
        m.audio(m.session(), 0, &loud(100));
        assert_eq!(feed(&mut m, 100, 4, 100, &quiet(100)).len(), 1);
        m.audio(m.session(), 500, &loud(100));
        assert_eq!(feed(&mut m, 600, 4, 100, &quiet(100)), vec![(900, SendStreamEnd { session: 1, reason: FlushReason::Silence })]);
    }

    #[test]
    fn ten_seconds_of_non_stop_speech_flush_with_the_backstop() {
        let mut m = live();
        let acts = feed(&mut m, 0, 99, 100, &loud(100));
        assert_eq!(acts, vec![], "9.9 s");
        assert_eq!(m.audio(m.session(), 9_900, &loud(100)), vec![SendStreamEnd { session: 1, reason: FlushReason::Backstop }], "10 s");
        // The next segment has its own 10 s.
        assert_eq!(feed(&mut m, 10_000, 99, 100, &loud(100)), vec![]);
        assert_eq!(m.audio(m.session(), 19_900, &loud(100)), vec![SendStreamEnd { session: 1, reason: FlushReason::Backstop }]);
    }

    #[test]
    fn when_both_are_due_in_one_parcel_the_silence_is_the_reason() {
        let mut m = live();
        assert_eq!(feed(&mut m, 0, 96, 100, &loud(100)), vec![]);
        m.audio(m.session(), 9_600, &loud(50));
        // Open since the first speech: 9.65 s. 350 ms of quiet makes 10 s open and 350 ms silent.
        assert_eq!(m.audio(m.session(), 9_650, &quiet(350)), vec![SendStreamEnd { session: 1, reason: FlushReason::Silence }]);
    }

    #[test]
    fn loudness_300_is_not_speech_and_301_is() {
        let mut m = live();
        m.audio(m.session(), 0, &vec![300; 1600]);
        assert_eq!(feed(&mut m, 100, 10, 100, &quiet(100)), vec![], "300 is not speech: nothing to flush");
        m.audio(m.session(), 1_100, &vec![301; 1600]);
        assert_eq!(feed(&mut m, 1_200, 4, 100, &quiet(100)).len(), 1);
    }

    #[test]
    fn silence_is_counted_in_audio_time_not_clock_time() {
        let mut m = live();
        m.audio(m.session(), 0, &loud(100));
        // One quiet parcel an hour later is still only 100 ms of quiet.
        assert_eq!(m.audio(m.session(), 3_600_000, &quiet(100)), vec![]);
        assert_eq!(feed(&mut m, 3_600_100, 3, 1, &quiet(100)).len(), 1, "300 ms more in the same millisecond");
    }

    #[test]
    fn speech_that_died_with_a_session_is_not_flushed_in_the_next() {
        let mut m = live();
        m.audio(m.session(), 0, &loud(100));
        m.session_ended(m.session(), 1_000, End::Failed);
        m.connected(1_100);
        assert_eq!(feed(&mut m, 1_100, 10, 100, &quiet(100)), vec![]);
    }

    // ---- teardown flushes ----

    #[test]
    fn the_timer_rotation_at_510_s_flushes_first_if_there_was_speech() {
        let mut m = live();
        m.audio(m.session(), 509_000, &loud(100));
        m.message(m.session(), 509_500, &text("x"));
        assert_eq!(m.tick(509_999, None), vec![]);
        assert_eq!(m.tick(510_000, None), vec![SendStreamEnd { session: 1, reason: FlushReason::Rotation }, Rotate { session: 1, reason: RotateReason::Timer }]);
    }

    #[test]
    fn the_age_counts_from_the_session_start_not_from_the_first_connect() {
        let mut m = live();
        m.session_ended(m.session(), 100_000, End::Clean);
        m.connected(100_000);
        assert_eq!(m.tick(609_999, None), vec![]);
        assert_eq!(m.tick(610_000, None), vec![Rotate { session: 2, reason: RotateReason::Timer }]);
    }

    #[test]
    fn a_rotation_after_the_last_flush_with_no_new_speech_sends_nothing_first() {
        let mut m = live();
        m.audio(m.session(), 0, &loud(100));
        assert_eq!(feed(&mut m, 100, 4, 100, &quiet(100)).len(), 1);
        assert_eq!(m.tick(510_000, None), vec![Rotate { session: 1, reason: RotateReason::Timer }]);
    }

    #[test]
    fn a_rotation_is_asked_for_once() {
        let mut m = live();
        assert_eq!(m.tick(510_000, None), vec![Rotate { session: 1, reason: RotateReason::Timer }]);
        assert_eq!(m.tick(511_000, None), vec![]);
        assert_eq!(m.message(m.session(), 511_500, &ServerMsg::GoAway), vec![], "a goAway while closing adds nothing");
    }

    #[test]
    fn go_away_flushes_then_rotates() {
        let mut m = live();
        m.audio(m.session(), 1_000, &loud(100));
        assert_eq!(
            m.message(m.session(), 2_000, &ServerMsg::GoAway),
            vec![SendStreamEnd { session: 1, reason: FlushReason::GoAway }, Rotate { session: 1, reason: RotateReason::GoAway }]
        );
    }

    #[test]
    fn a_rotation_end_reconnects_at_once_and_is_clean_even_when_young() {
        let mut m = live();
        m.message(m.session(), 1_000, &ServerMsg::GoAway);
        assert_eq!(m.session_ended(m.session(), 1_500, End::Clean), vec![Reconnect { after: 0 }], "no degraded");
        assert_eq!(m.connected(1_510).1, vec![]);
        assert_eq!(m.close_report().clean, true);
    }

    #[test]
    fn a_rotation_gives_the_budget_back() {
        let mut m = live();
        let mut now = 0;
        for _ in 0..3 {
            let (_, back) = die_and_recover(&mut m, now, 1_000);
            now = back;
        }
        // Three recoveries used: the next death would wait 4 s.
        m.message(m.session(), now + 10_000, &ServerMsg::GoAway);
        assert_eq!(m.session_ended(m.session(), now + 10_500, End::Clean), vec![Reconnect { after: 0 }]);
        m.connected(now + 11_000);
        assert_eq!(m.session_ended(m.session(), now + 12_000, End::Failed), vec![Degraded, Reconnect { after: 0 }], "full budget again");
    }

    #[test]
    fn a_goaway_during_a_stop_does_not_rotate_or_reconnect() {
        let mut m = live();
        m.audio(m.session(), 0, &loud(100));
        assert_eq!(m.stop(), vec![SendStreamEnd { session: 1, reason: FlushReason::Stop }]);
        assert_eq!(m.message(m.session(), 100, &ServerMsg::GoAway), vec![]);
        assert_eq!(m.session_ended(m.session(), 200, End::Clean), vec![]);
        assert_eq!(m.tick(510_000, None), vec![]);
    }

    #[test]
    fn nothing_is_judged_after_a_stop_even_while_the_session_is_still_open() {
        let mut m = live();
        m.audio(m.session(), 30_900, &loud(100));
        m.stop();
        assert_eq!(m.tick(31_000, None), vec![], "no watchdog restart");
        assert_eq!(m.tick(510_000, None), vec![], "no rotation");
    }

    #[test]
    fn stop_flushes_only_with_new_speech_and_only_once() {
        let mut m = live();
        assert_eq!(m.stop(), vec![], "no speech since the last flush");
        let mut m = live();
        m.audio(m.session(), 0, &loud(100));
        assert_eq!(m.stop(), vec![SendStreamEnd { session: 1, reason: FlushReason::Stop }]);
        m.audio(m.session(), 100, &loud(100));
        assert_eq!(m.stop(), vec![], "a second stop does not flush again");
    }

    #[test]
    fn stop_with_no_session_has_nothing_to_flush() {
        let mut m = Machine::new();
        m.audio(m.session(), 0, &loud(100));
        assert_eq!(m.stop(), vec![], "mid-backoff or before the first session");
        // After a give-up too.
        let mut m = Machine::new();
        m.connect_failed(0);
        for _ in 0..6 {
            m.connect_failed(1);
        }
        assert_eq!(m.stop(), vec![]);
    }

    #[test]
    fn a_death_during_a_stop_neither_reconnects_nor_gives_up() {
        let mut m = live();
        m.stop();
        assert_eq!(m.session_ended(m.session(), 1_000, End::Failed), vec![]);
        assert_eq!(m.connect_failed(1_100), vec![]);
    }

    #[test]
    fn audio_keeps_flushing_through_a_stop() {
        let mut m = live();
        m.audio(m.session(), 0, &loud(100));
        m.stop();
        m.audio(m.session(), 100, &loud(100));
        assert_eq!(feed(&mut m, 200, 4, 100, &quiet(100)).len(), 1, "the segment still finishes by silence");
    }

    // ---- watchdog ----

    #[test]
    fn twenty_five_seconds_of_quiet_with_no_message_is_not_a_death() {
        let mut m = live();
        for s in 1..=120u64 {
            m.audio(m.session(), s * 1_000, &quiet(100));
            assert_eq!(m.tick(s * 1_000, None), vec![], "second {s}");
        }
    }

    #[test]
    fn speech_long_ago_does_not_fire_even_past_the_cap_with_a_live_sibling() {
        let mut m = live();
        m.audio(m.session(), 0, &loud(100));
        for s in [31u64, 60, 91, 200, 400] {
            assert_eq!(m.tick(s * 1_000, Some(s * 1_000 - 500)), vec![], "second {s}");
        }
    }

    #[test]
    fn speech_with_no_message_restarts_when_the_gap_passes_30_s() {
        let mut m = live();
        for s in 1..=30u64 {
            m.audio(m.session(), s * 1_000, &loud(100));
            assert_eq!(m.tick(s * 1_000, None), vec![], "second {s}: a gap of {s} s");
        }
        m.audio(m.session(), 31_000, &loud(100));
        assert_eq!(
            m.tick(31_000, None),
            vec![SendStreamEnd { session: 1, reason: FlushReason::Watchdog }, Restart { session: 1, result_gap_ms: 31_000, speech_gap_ms: 0 }]
        );
    }

    #[test]
    fn a_message_resets_the_gap_and_so_does_an_empty_one() {
        let mut m = live();
        m.audio(m.session(), 20_000, &loud(100));
        m.message(m.session(), 20_000, &ServerMsg::Interim(String::new()));
        m.audio(m.session(), 40_000, &loud(100));
        assert_eq!(m.tick(49_999, None), vec![]);
        assert!(matches!(m.tick(50_001, None).last(), Some(Restart { .. })));
    }

    #[test]
    fn a_watchdog_restart_flushes_first_only_with_new_speech() {
        let mut m = live();
        m.audio(m.session(), 0, &loud(100));
        feed(&mut m, 100, 4, 100, &quiet(100)); // flushed by silence
        m.audio(m.session(), 30_500, &loud(100)); // new speech, no text since the connect
        let acts = m.tick(31_000, None);
        assert_eq!(acts[0], SendStreamEnd { session: 1, reason: FlushReason::Watchdog });
        assert!(matches!(acts[1], Restart { .. }));

        let mut m = live();
        m.audio(m.session(), 30_500, &loud(100));
        feed(&mut m, 30_600, 4, 100, &quiet(100)); // flushed by silence after the speech
        let acts = m.tick(31_000, None);
        assert_eq!(acts.len(), 1, "no new speech since the flush: nothing to send first");
        assert!(matches!(acts[0], Restart { .. }));
    }

    #[test]
    fn a_restart_is_asked_for_once() {
        let mut m = live();
        m.audio(m.session(), 30_900, &loud(100));
        assert!(!m.tick(31_000, None).is_empty());
        assert_eq!(m.tick(32_000, None), vec![]);
        assert_eq!(m.tick(600_000, None), vec![], "and no rotation on top of it");
    }

    #[test]
    fn the_sibling_holds_the_restart_back_until_this_side_has_been_without_a_message_for_90_s() {
        let mut m = live();
        let veto = |gap: Ms, speech: Ms| WatchdogVeto { result_gap_ms: gap, speech_gap_ms: speech };
        m.audio(m.session(), 31_000, &loud(100));
        assert_eq!(m.tick(31_000, Some(30_000)), vec![veto(31_000, 0)]);
        m.audio(m.session(), 89_000, &loud(100));
        assert_eq!(m.tick(90_000, Some(89_500)), vec![veto(90_000, 1_000)], "a gap of exactly 90 s is still held back");
        m.audio(m.session(), 90_900, &loud(100));
        let acts = m.tick(91_000, Some(90_500));
        assert!(matches!(acts.last(), Some(Restart { session: 1, result_gap_ms: 91_000, .. })), "{acts:?}");
    }

    #[test]
    fn a_sibling_whose_last_text_is_over_90_s_old_does_not_hold_it_back() {
        // The session started at 100 s, so the gap is 31 s while the sibling's text can be 90 s old and more.
        let mut m = Machine::new();
        m.connected(100_000);
        m.audio(m.session(), 130_900, &loud(100));
        let acts = m.tick(131_000, Some(41_000));
        assert!(matches!(acts.last(), Some(WatchdogVeto { .. })), "text exactly 90 s ago still counts: {acts:?}");
        let mut m = Machine::new();
        m.connected(100_000);
        m.audio(m.session(), 130_900, &loud(100));
        let acts = m.tick(131_000, Some(40_999));
        assert!(matches!(acts.last(), Some(Restart { .. })), "text 90.001 s ago does not: {acts:?}");
    }

    #[test]
    fn a_sibling_with_no_text_ever_does_not_hold_it_back() {
        let mut m = live();
        m.audio(m.session(), 31_000, &loud(100));
        assert!(matches!(m.tick(31_000, None).last(), Some(Restart { .. })));
    }

    #[test]
    fn a_restart_is_a_death_with_a_full_budget() {
        let mut m = live();
        let mut now = 0;
        for _ in 0..4 {
            let (_, back) = die_and_recover(&mut m, now, 1_000);
            now = back;
        }
        m.audio(m.session(), now + 30_900, &loud(100));
        assert!(!m.tick(now + 31_000, None).is_empty());
        assert_eq!(
            m.session_ended(m.session(), now + 31_500, End::Clean),
            vec![Degraded, Reconnect { after: 0 }],
            "a clean close of a session we killed is a death, and it costs no budget"
        );
    }

    #[test]
    fn nothing_is_judged_without_a_session() {
        let mut m = Machine::new();
        m.audio(m.session(), 40_000, &loud(100));
        assert_eq!(m.tick(41_000, None), vec![]);
        assert_eq!(m.tick(700_000, None), vec![]);
    }

    // ---- reconnects ----

    #[test]
    fn the_waits_are_0_1_2_4_8_16_s_and_then_it_gives_up() {
        let mut m = live();
        assert_eq!(m.session_ended(m.session(), 1_000, End::Failed), vec![Degraded, Reconnect { after: 0 }]);
        for wait in [1_000, 2_000, 4_000, 8_000, 16_000] {
            assert_eq!(m.connect_failed(2_000), vec![Reconnect { after: wait }]);
        }
        assert_eq!(m.connect_failed(2_000), vec![GiveUp]);
        assert_eq!(m.connect_failed(2_000), vec![], "nothing after a give-up");
        assert_eq!(m.close_report().clean, false);
    }

    #[test]
    fn a_failed_first_connect_is_a_death_too() {
        let mut m = Machine::new();
        assert_eq!(m.connect_failed(0), vec![Degraded, Reconnect { after: 0 }]);
        assert_eq!(m.connect_failed(0), vec![Reconnect { after: 1_000 }]);
        assert_eq!(m.connected(1_000).1, vec![Recovered]);
    }

    #[test]
    fn six_deaths_each_recovered_use_the_six_slots_and_the_seventh_gives_up() {
        let mut m = live();
        let mut now = 0;
        for wait in [0, 1_000, 2_000, 4_000, 8_000, 16_000] {
            let (died, back) = die_and_recover(&mut m, now, 1_000);
            assert_eq!(died, vec![Degraded, Reconnect { after: wait }]);
            now = back;
        }
        assert_eq!(m.session_ended(m.session(), now + 1_000, End::Failed), vec![Degraded, GiveUp]);
        assert_eq!(m.close_report().clean, false);
    }

    #[test]
    fn degraded_is_said_once_per_incident_and_recovered_once() {
        let mut m = live();
        assert_eq!(m.session_ended(m.session(), 1_000, End::Failed), vec![Degraded, Reconnect { after: 0 }]);
        assert_eq!(m.connect_failed(1_100), vec![Reconnect { after: 1_000 }]);
        assert_eq!(m.connect_failed(2_100), vec![Reconnect { after: 2_000 }]);
        assert_eq!(m.connected(4_100).1, vec![Recovered]);
        assert_eq!(m.close_report().clean, true);
    }

    #[test]
    fn a_failed_attempt_costs_a_slot_within_the_incident_but_only_the_recovery_counts_after_it() {
        let mut m = live();
        m.session_ended(m.session(), 1_000, End::Failed); // slot 0
        m.connect_failed(1_000); // slot 1
        m.connect_failed(2_000); // slot 2
        m.connected(4_000); // one recovery
        assert_eq!(m.session_ended(m.session(), 5_000, End::Failed), vec![Degraded, Reconnect { after: 1_000 }], "slot 1: one recovery used");
    }

    #[test]
    fn a_session_that_ran_60_s_before_dying_starts_a_fresh_incident() {
        let mut m = live();
        let mut now = 0;
        for _ in 0..3 {
            let (_, back) = die_and_recover(&mut m, now, 1_000);
            now = back;
        }
        assert_eq!(m.session_ended(m.session(), now + 59_999, End::Failed), vec![Degraded, Reconnect { after: 4_000 }], "59.999 s is not healthy");
        m.connected(now + 70_000);
        let t = now + 70_000;
        assert_eq!(m.session_ended(m.session(), t + 60_000, End::Failed), vec![Degraded, Reconnect { after: 0 }], "60 s is");
    }

    #[test]
    fn a_clean_close_in_under_5_s_is_a_death() {
        let mut m = live();
        assert_eq!(m.session_ended(m.session(), 4_999, End::Clean), vec![Degraded, Reconnect { after: 0 }]);
        assert_eq!(m.connected(5_000).1, vec![Recovered]);
        assert_eq!(m.session_ended(m.session(), 5_000 + 4_999, End::Clean), vec![Degraded, Reconnect { after: 1_000 }], "and it costs budget");
    }

    #[test]
    fn a_clean_close_after_5_s_is_organic_and_gives_the_budget_back() {
        let mut m = live();
        let (_, back) = die_and_recover(&mut m, 0, 1_000);
        assert_eq!(m.session_ended(m.session(), back + 5_000, End::Clean), vec![Reconnect { after: 0 }], "no degraded");
        m.connected(back + 5_010);
        assert_eq!(m.session_ended(m.session(), back + 6_000, End::Failed), vec![Degraded, Reconnect { after: 0 }]);
    }

    #[test]
    fn a_vendor_that_closes_every_session_at_once_runs_into_the_give_up() {
        let mut m = live();
        let mut now = 0;
        let mut gave_up = false;
        for _ in 0..20 {
            let acts = m.session_ended(m.session(), now + 100, End::Clean);
            if acts.contains(&GiveUp) {
                gave_up = true;
                break;
            }
            now += 200;
            m.connected(now);
        }
        assert!(gave_up, "a loop of instant clean closes must end");
    }

    // ---- close check ----

    fn fed(m: &mut Machine, seconds: u64) {
        feed(m, 0, seconds * 10, 100, &quiet(100));
    }

    #[test]
    fn thirty_seconds_of_audio_and_no_text_is_starved() {
        let mut m = live();
        fed(&mut m, 30);
        let r = m.close_report();
        assert!(r.starved);
        assert_eq!((r.transcripts, r.audio_ms), (0, 30_000.0));
    }

    #[test]
    fn under_30_seconds_of_audio_is_not_starved() {
        let mut m = live();
        fed(&mut m, 29);
        feed(&mut m, 0, 9, 100, &quiet(100));
        assert!(!m.close_report().starved, "29.9 s");
    }

    #[test]
    fn text_means_not_starved_and_an_empty_message_is_not_text() {
        let mut m = live();
        fed(&mut m, 40);
        m.message(m.session(), 1, &ServerMsg::Interim(String::new()));
        m.message(m.session(), 2, &ServerMsg::Final(String::new()));
        assert!(m.close_report().starved);
        m.message(m.session(), 3, &ServerMsg::Interim("a".into()));
        let r = m.close_report();
        assert!(!r.starved);
        assert_eq!(r.transcripts, 1);
        assert_eq!(m.last_text_at(), Some(3));
    }

    #[test]
    fn the_audio_is_counted_across_sessions() {
        let mut m = live();
        fed(&mut m, 20);
        m.session_ended(m.session(), 1_000, End::Failed);
        m.connected(1_100);
        fed(&mut m, 10);
        assert!(m.close_report().starved);
    }

    #[test]
    fn setup_complete_and_ignored_messages_change_nothing() {
        let mut m = live();
        assert_eq!(m.message(m.session(), 1, &ServerMsg::SetupComplete), vec![]);
        assert_eq!(m.message(m.session(), 2, &ServerMsg::Ignore), vec![]);
        assert_eq!(m.last_text_at(), None);
    }

    // ---- sessions ----

    #[test]
    fn each_connect_numbers_a_session_from_one() {
        let mut m = Machine::new();
        assert_eq!(m.session(), 0);
        assert_eq!(m.connected(0).0, 1);
        m.session_ended(1, 1_000, End::Failed);
        assert_eq!(m.connected(1_010).0, 2);
        assert_eq!(m.session(), 2);
    }

    #[test]
    fn a_late_session_ended_from_an_old_session_does_not_touch_the_new_one() {
        let mut m = live();
        assert_eq!(m.session_ended(1, 1_000, End::Failed), vec![Degraded, Reconnect { after: 0 }]);
        m.connected(1_010);
        assert_eq!(m.session_ended(1, 1_020, End::Failed), vec![], "session 1 again, after session 2 is up");
        // Session 2 is still live: it rotates at its own 510 s.
        assert_eq!(m.tick(1_010 + 510_000, None), vec![Rotate { session: 2, reason: RotateReason::Timer }]);
    }

    #[test]
    fn a_session_ending_twice_does_nothing_the_second_time() {
        let mut m = live();
        assert_eq!(m.session_ended(1, 1_000, End::Failed), vec![Degraded, Reconnect { after: 0 }]);
        assert_eq!(m.session_ended(1, 1_001, End::Failed), vec![], "no second reconnect");
        assert_eq!(m.connect_failed(1_100), vec![Reconnect { after: 1_000 }], "the ladder was spent once");
        // And after a give-up.
        for _ in 0..4 {
            m.connect_failed(1_200);
        }
        assert_eq!(m.connect_failed(1_300), vec![GiveUp]);
        assert_eq!(m.session_ended(1, 1_400, End::Failed), vec![], "no way back in from a give-up");
    }

    #[test]
    fn a_late_message_from_an_old_session_is_ignored() {
        let mut m = Machine::new();
        m.connected(0);
        m.session_ended(1, 1_000, End::Failed);
        m.connected(100_000);
        assert_eq!(m.message(1, 120_000, &text("late words")), vec![]);
        assert_eq!(m.message(1, 120_001, &ServerMsg::GoAway), vec![], "an old goAway does not rotate the new session");
        assert_eq!(m.last_text_at(), None);
        assert_eq!(m.close_report().transcripts, 0);
        // The stale message did not stamp the gap either: 31 s after the connect, with speech, the watchdog fires.
        m.audio(2, 130_900, &loud(100));
        assert!(matches!(m.tick(131_000, None).last(), Some(Restart { session: 2, .. })));
    }

    #[test]
    fn a_late_audio_parcel_from_an_old_session_is_ignored() {
        let mut m = Machine::new();
        m.connected(0);
        m.session_ended(1, 1_000, End::Failed);
        m.connected(2_000);
        assert_eq!(m.audio(1, 2_100, &loud(100)), vec![]);
        assert_eq!(m.close_report().audio_ms, 0.0, "not counted");
        assert_eq!(m.stop(), vec![], "and it left no speech to flush");
    }

    #[test]
    fn a_deferred_restart_names_the_session_it_was_for() {
        let mut m = live();
        m.audio(1, 30_900, &loud(100));
        let acts = m.tick(31_000, None);
        let Some(Restart { session: asked_for, .. }) = acts.last().copied() else { panic!("{acts:?}") };
        // The vendor drops the socket before the close is carried out; a new session comes up.
        m.session_ended(1, 31_100, End::Failed);
        m.connected(31_200);
        assert_eq!(asked_for, 1);
        assert_ne!(asked_for, m.session(), "the transport can see the Restart is not for the live session");
    }

    // ---- the times the transport waits ----

    #[test]
    fn the_drain_times_are_the_server_relays() {
        assert_eq!(TEARDOWN_DRAIN, 1_000);
        assert_eq!(STOP_FINAL_WAIT, 1_500);
    }

    // ---- a connect that lands too late ----

    #[test]
    fn a_connect_after_a_stop_is_closed_and_is_not_a_recovery() {
        let mut m = live();
        m.session_ended(1, 1_000, End::Failed); // degraded, waiting to reconnect
        m.stop();
        assert_eq!(m.connected(1_500), (2, vec![Close { session: 2 }]), "no Recovered either");
        assert_eq!(m.tick(1_600, None), vec![], "and the side did not go live");
        assert_eq!(m.audio(2, 1_700, &loud(100)), vec![]);
    }

    #[test]
    fn a_connect_after_a_give_up_is_closed() {
        let mut m = Machine::new();
        m.connect_failed(0);
        for _ in 0..6 {
            m.connect_failed(1);
        }
        assert_eq!(m.connected(10), (1, vec![Close { session: 1 }]));
    }

    // ---- no audio between sessions ----

    #[test]
    fn audio_with_no_session_or_after_a_give_up_asks_for_nothing_even_after_speech_and_quiet() {
        let mut m = Machine::new();
        assert_eq!(m.audio(0, 0, &loud(100)), vec![]);
        assert_eq!(feed(&mut m, 100, 10, 100, &quiet(100)), vec![], "before the first session");
        let mut m = live();
        m.session_ended(1, 1_000, End::Failed); // down, waiting to reconnect
        m.audio(1, 1_000, &loud(100));
        assert_eq!(feed(&mut m, 1_100, 10, 100, &quiet(100)), vec![], "between two sessions");
        let mut m = Machine::new();
        m.connected(0);
        m.audio(1, 0, &loud(100));
        m.session_ended(1, 100, End::Failed);
        for _ in 0..6 {
            m.connect_failed(200);
        }
        feed(&mut m, 300, 1, 100, &loud(100));
        assert_eq!(feed(&mut m, 400, 10, 100, &quiet(100)), vec![], "after the give-up");
    }

    // ---- stop and audio during a teardown ----

    #[test]
    fn a_stop_during_a_rotation_drain_still_flushes_the_speech_since_the_rotations_flush() {
        let mut m = live();
        m.audio(1, 509_000, &loud(100));
        m.message(1, 509_500, &text("x"));
        assert_eq!(m.tick(510_000, None).len(), 2); // flush + Rotate: now closing
        m.audio(1, 510_100, &loud(100)); // new speech during the drain
        assert_eq!(m.stop(), vec![SendStreamEnd { session: 1, reason: FlushReason::Stop }]);
    }

    #[test]
    fn silence_after_new_speech_during_a_teardown_drain_still_flushes() {
        let mut m = live();
        assert_eq!(m.tick(510_000, None), vec![Rotate { session: 1, reason: RotateReason::Timer }]);
        m.audio(1, 510_100, &loud(100));
        assert_eq!(
            feed(&mut m, 510_200, 4, 100, &quiet(100)),
            vec![(510_500, SendStreamEnd { session: 1, reason: FlushReason::Silence })]
        );
    }

    // ---- sign-out ----

    #[test]
    fn waiting_for_a_sign_in_degrades_once_and_spends_no_slot() {
        let mut m = live();
        assert_eq!(m.session_ended(1, 20_000, End::Clean), vec![Reconnect { after: 0 }]); // organic close
        assert_eq!(m.waiting_for_sign_in(20_001), vec![Degraded]);
        for _ in 0..50 {
            assert_eq!(m.waiting_for_sign_in(30_000), vec![], "waiting is not a failed attempt");
        }
        assert_eq!(m.close_report().clean, false);
        // Nothing is given up however long it waits: resume brings the whole ladder back.
        assert_eq!(m.resume(900_000), vec![Reconnect { after: 0 }]);
        assert_eq!(m.connected(900_050), (2, vec![Recovered]));
        assert_eq!(m.close_report().clean, true);
    }

    #[test]
    fn a_resume_gives_a_side_that_gave_up_a_full_budget() {
        let mut m = live();
        let mut now = 0;
        for _ in 0..3 {
            now = die_and_recover(&mut m, now, 1_000).1;
        }
        // Three slots are used; three are left (4, 8 and 16 s).
        let sess = m.session();
        assert_eq!(m.session_ended(sess, now + 1_000, End::Failed), vec![Degraded, Reconnect { after: 4_000 }]);
        assert_eq!(m.connect_failed(2_000), vec![Reconnect { after: 8_000 }]);
        assert_eq!(m.connect_failed(2_000), vec![Reconnect { after: 16_000 }]);
        assert_eq!(m.connect_failed(2_000), vec![GiveUp]);
        assert_eq!(m.waiting_for_sign_in(3_000), vec![], "a side that gave up is already down");
        assert_eq!(m.resume(100_000), vec![Reconnect { after: 0 }]);
        // The ladder is whole again: the next failures wait 1, 2, 4, 8 and 16 s before the give-up.
        for wait in [1_000, 2_000, 4_000, 8_000, 16_000] {
            assert_eq!(m.connect_failed(100_100), vec![Reconnect { after: wait }]);
        }
        assert_eq!(m.connect_failed(100_100), vec![GiveUp]);
    }

    #[test]
    fn resume_does_nothing_unless_the_side_is_waiting_for_a_sign_in_or_has_given_up() {
        let mut m = Machine::new();
        assert_eq!(m.resume(0), vec![], "a fresh side: Start is still opening the first session");
        let mut m = live();
        assert_eq!(m.resume(1_000), vec![], "live");
        assert_eq!(m.session_ended(1, 20_000, End::Clean), vec![Reconnect { after: 0 }]);
        assert_eq!(m.resume(20_001), vec![], "a reconnect is already on its way");
        let mut m = live();
        m.session_ended(1, 1_000, End::Failed);
        assert_eq!(m.resume(1_100), vec![], "in a backoff wait, not waiting for a sign-in");
        let mut m = live();
        m.tick(510_000, None);
        assert_eq!(m.resume(510_100), vec![], "closing");
        let mut m = live();
        m.session_ended(1, 1_000, End::Failed);
        m.stop();
        assert_eq!(m.resume(2_000), vec![], "stopped");
        let mut m = live();
        m.session_ended(1, 1_000, End::Failed);
        m.waiting_for_sign_in(1_100);
        m.stop();
        assert_eq!(m.resume(2_000), vec![], "waiting, then stopped");
    }

    #[test]
    fn a_resume_is_answered_once_per_wait() {
        let mut m = live();
        m.session_ended(1, 1_000, End::Failed);
        m.waiting_for_sign_in(1_100);
        assert_eq!(m.resume(2_000), vec![Reconnect { after: 0 }]);
        assert_eq!(m.resume(2_001), vec![], "the second resume finds a reconnect on its way");
    }

    #[test]
    fn a_connect_while_a_session_is_open_is_closed_and_the_open_one_stays_current() {
        let mut m = live();
        assert_eq!(m.connected(1_000), (2, vec![Close { session: 2 }]));
        assert_eq!(m.session(), 1, "session 1 stays the current one");
        m.message(1, 1_100, &text("still counted"));
        assert_eq!(m.last_text_at(), Some(1_100), "its messages still count");
        assert_eq!(m.audio(1, 1_200, &loud(100)), vec![]);
        assert_eq!(m.close_report().audio_ms, 100.0, "and its audio");
        assert_eq!(m.session_ended(2, 1_300, End::Failed), vec![], "a closed session needs no session_ended; one is ignored");
        assert_eq!(
            m.tick(510_000, None),
            vec![SendStreamEnd { session: 1, reason: FlushReason::Rotation }, Rotate { session: 1, reason: RotateReason::Timer }],
            "session 1 is still live, with its speech to flush"
        );
    }

    #[test]
    fn a_connect_while_a_teardown_is_closing_is_closed_too() {
        let mut m = live();
        m.tick(510_000, None);
        assert_eq!(m.connected(510_100), (2, vec![Close { session: 2 }]));
        assert_eq!(m.session_ended(1, 510_200, End::Clean), vec![Reconnect { after: 0 }], "session 1's end is still its own");
        assert_eq!(m.connected(510_210), (3, vec![]), "numbers keep counting");
        assert_eq!(m.session(), 3);
    }

    #[test]
    fn a_closed_connect_after_a_stop_does_not_move_the_current_session() {
        let mut m = live();
        m.stop();
        assert_eq!(m.connected(1_000), (2, vec![Close { session: 2 }]));
        assert_eq!(m.session(), 1);
    }

    #[test]
    fn waiting_for_a_sign_in_on_a_live_side_does_nothing_and_leaves_it_clean() {
        let mut m = live();
        assert_eq!(m.waiting_for_sign_in(1_000), vec![]);
        assert_eq!(m.close_report().clean, true);
        m.tick(510_000, None); // closing
        assert_eq!(m.waiting_for_sign_in(510_100), vec![]);
        assert_eq!(m.close_report().clean, true);
    }

    #[test]
    fn a_connect_ends_the_wait_so_a_later_resume_finds_a_reconnect_already_pending() {
        let mut m = live();
        m.session_ended(1, 1_000, End::Failed);
        m.waiting_for_sign_in(1_100);
        assert_eq!(m.connected(2_000), (2, vec![Recovered]), "the connect landed without a resume");
        assert_eq!(m.session_ended(2, 20_000, End::Clean), vec![Reconnect { after: 0 }]);
        assert_eq!(m.resume(20_001), vec![], "no longer waiting: a reconnect is on its way");
    }

    #[test]
    fn a_side_that_dies_again_after_a_resume_has_used_one_slot_not_the_ones_from_before_the_wait() {
        let mut m = live();
        m.session_ended(1, 1_000, End::Failed);
        m.connect_failed(1_100);
        m.connect_failed(2_100);
        m.waiting_for_sign_in(3_000);
        assert_eq!(m.resume(50_000), vec![Reconnect { after: 0 }]);
        m.connected(50_010);
        assert_eq!(m.session_ended(2, 51_000, End::Failed), vec![Degraded, Reconnect { after: 1_000 }], "a new incident, one recovery used");
    }
}
