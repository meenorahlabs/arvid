//! The vendor-neutral half of the live transcriber: what the webview sees, the handle it talks to, and the shared
//! `start`, which opens every side through a `Dial` and spawns the owner. A vendor (`google/live.rs`) supplies only a
//! `LiveVendor`: how to open, its frames, its parser, its rules and its two sentences.
//!
//! - `ai_live_audio` pushes one parcel (100 ms of 16 kHz PCM16) per call into the queue of its side. The queue holds
//!   `QUEUE_CAP` parcels and drops the oldest: a side that has no session (a reconnect, a wait for the sign-in) loses
//!   the oldest audio, never the newest, and never grows without limit.
//! - The task answers with `LiveEvent`s: `{ leg, kind, text }`, kind `interim`, `final`, `degraded`, `recovered` or
//!   `closed`. `text` is the transcript for the first two and the reason for `degraded`. They go to the main window
//!   only (`AppEmit`), never the panel.
//! - `LiveHandle::stop` asks the task to flush, wait for the last finals and close, and returns when it has.
//! - `LiveSlot` holds the one running transcriber. Starting and stopping go one at a time (an async lock held across
//!   the whole of each): a Stop that comes during a Start waits for it and then stops it, and a second Start stops the
//!   first, so nothing is ever left running with nobody to stop it. Audio does not wait on that lock.
//! - A `degraded` event can come twice in a row for a side (its first reason, then the real one once known, or the
//!   give-up): the second is an update of the reason, not a new incident, and the webview must not dedupe it.
//!
//! Traces (`Tracer`) carry counts, times, session numbers and reasons. They never carry a token or a word of the
//! transcript, and neither does the `Debug` of an event.

use std::collections::VecDeque;
use std::fmt;
use std::future::Future;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, oneshot, Notify};

use super::live_machine::Rules;
use super::live_owner;
use super::live_socket::{Dial, Opened};
use super::AiError;
use crate::calendar::lock;
use crate::login::{AccessDenied, Issued};
use crate::panel;

/// Samples in 100 ms at 16 kHz: the size of each parcel the page sends. The transport checks it.
pub(crate) const CHUNK_SAMPLES: usize = 1600;

/// What a message from the vendor means for the rules. It holds the vendor's text, so its `Debug` leaves the text out.
#[derive(Clone, PartialEq, Eq)]
pub(crate) enum ServerMsg {
    SetupComplete,
    /// The cumulative interim of the phrase now being spoken. Empty text is a message that carried none.
    Interim(String),
    /// A finished phrase. Empty text is a message that carried none.
    Final(String),
    /// The vendor will close this session soon.
    GoAway,
    /// Anything else: turn markers, usage, a shape not seen before, or text that is not JSON.
    Ignore,
}

impl fmt::Debug for ServerMsg {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            ServerMsg::SetupComplete => "SetupComplete",
            ServerMsg::Interim(_) => "Interim(..)",
            ServerMsg::Final(_) => "Final(..)",
            ServerMsg::GoAway => "GoAway",
            ServerMsg::Ignore => "Ignore",
        })
    }
}

/// Where tokens come from, and the one thing a scope refusal changes. Like `rest::TokenSource`, but its futures are
/// `Send`: the sessions run on tasks.
pub(crate) trait LiveTokens: Send + Sync + 'static {
    fn token(&self, force: bool) -> impl Future<Output = Result<Issued, AccessDenied>> + Send;
    fn mark_needs_sign_in(&self, issued: &Issued, reason: String) -> impl Future<Output = ()> + Send;
}

/// What a vendor supplies to the shared live engine (`live_machine.rs`, `live_owner.rs`, `live_io.rs`): how a session
/// is opened, the two frames the engine sends, how a message is read, the rules that differ, and the two sentences the
/// person reads when a side is down. The engine knows nothing else of the vendor.
pub(crate) trait LiveVendor: Clone + Send + Sync + 'static {
    /// One connect: a token, the upgrade, the setup and the wait for the vendor's "ready".
    fn open<D: Dial, K: LiveTokens>(&self, dial: &D, tokens: &K, lang: &str) -> impl Future<Output = Result<Opened<D>, AiError>> + Send;
    /// One frame of audio.
    fn audio_frame(&self, pcm: &[i16]) -> String;
    /// The frame that makes the vendor finish the open segment now.
    fn flush_frame(&self) -> String;
    /// The frame that throws away the audio the vendor holds, for a vendor whose `rules()` ask for `idle_discard`.
    /// None (the default) for a vendor that never holds quiet audio.
    fn discard_frame(&self) -> Option<String> {
        None
    }
    /// Reads one message. It never fails: what cannot be read is `Ignore`.
    fn parse(&self, raw: &str) -> ServerMsg;
    fn rules(&self) -> Rules;
    /// What the person reads when a side is down for a reason that is not the sign-in.
    fn lost_reason(&self) -> &'static str;
    /// What the person reads when the reconnect budget is spent.
    fn gave_up_reason(&self) -> &'static str;
}

/// Opens every side, forcing one token refresh first. Fails as a whole if any side fails.
pub(crate) async fn start<V: LiveVendor, D: Dial, K: LiveTokens>(
    vendor: V,
    dial: Arc<D>,
    tokens: Arc<K>,
    legs: &[LegRequest],
    emit: Arc<dyn Emit>,
    trace: Tracer,
) -> Result<LiveHandle, AiError> {
    check_legs(legs)?;
    // A dead sign-in is found here, before any socket opens and before any audio is recorded.
    tokens.token(true).await?;
    let (d, k, v) = (&*dial, &*tokens, &vendor);
    let (first, second) = tokio::join!(v.open(d, k, &legs[0].lang), async {
        match legs.get(1) {
            Some(l) => Some(v.open(d, k, &l.lang).await),
            None => None,
        }
    });
    let mut opened = vec![];
    let mut failed = None;
    for result in std::iter::once(first).chain(second) {
        match result {
            Ok(o) => opened.push(o),
            Err(e) => {
                failed.get_or_insert(e);
            }
        }
    }
    if let Some(e) = failed {
        return Err(e); // the sides that did open are dropped, and their sockets with them
    }
    let (handle, end) = channel(&legs.iter().map(|l| l.leg).collect::<Vec<_>>());
    live_owner::spawn(vendor, dial, tokens, legs, emit, trace, end, opened);
    Ok(handle)
}

/// The event the webview listens to.
pub(crate) const EVENT: &str = "ai:live";
/// Parcels held per side: ten seconds.
pub(crate) const QUEUE_CAP: usize = 100;
/// One parcel on the wire from the webview: 100 ms of 16-bit samples.
pub(crate) const PARCEL_BYTES: usize = CHUNK_SAMPLES * 2;

/// A side of the meeting: the microphone ("you") or the meeting's sound ("them").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Leg {
    You,
    Them,
}

impl Leg {
    pub(crate) fn index(self) -> usize {
        match self {
            Leg::You => 0,
            Leg::Them => 1,
        }
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Leg::You => "you",
            Leg::Them => "them",
        }
    }

    /// The side a header names.
    pub(crate) fn parse(s: &str) -> Option<Leg> {
        match s {
            "you" => Some(Leg::You),
            "them" => Some(Leg::Them),
            _ => None,
        }
    }
}

/// One side of a Start: which side, and the language it is spoken in.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub(crate) struct LegRequest {
    pub leg: Leg,
    pub lang: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StartRequest {
    pub(crate) legs: Vec<LegRequest>,
}

/// One or two sides, each at most once.
pub(crate) fn check_legs(legs: &[LegRequest]) -> Result<(), AiError> {
    let ok = match legs {
        [_] => true,
        [a, b] => a.leg != b.leg,
        _ => false,
    };
    if ok {
        Ok(())
    } else {
        Err(AiError::BadRequest("Live text needs one or two sides, each once".into()))
    }
}

/// The samples of one parcel, or why not. A parcel is exactly 100 ms: the vendor's own end-of-speech detection and
/// the rules' clock both count on it.
pub(crate) fn parcel_from_bytes(bytes: &[u8]) -> Result<Vec<i16>, AiError> {
    if bytes.len() != PARCEL_BYTES {
        return Err(AiError::BadRequest("Live audio must be 100 ms of 16 kHz 16-bit sound".into()));
    }
    Ok(bytes.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Interim,
    Final,
    Degraded,
    Recovered,
    Closed,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct LiveEvent {
    pub(crate) leg: Leg,
    pub(crate) kind: Kind,
    pub(crate) text: String,
}

impl fmt::Debug for LiveEvent {
    /// The text is the transcript (or a reason): it stays out of anything that prints an event.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LiveEvent").field("leg", &self.leg).field("kind", &self.kind).field("text", &"..").finish()
    }
}

/// Where events go. The real one is the main window.
pub(crate) trait Emit: Send + Sync + 'static {
    fn emit(&self, ev: LiveEvent);
}

pub(crate) struct AppEmit(pub AppHandle);

impl Emit for AppEmit {
    fn emit(&self, ev: LiveEvent) {
        let _ = self.0.emit_to(panel::MAIN_LABEL, EVENT, ev);
    }
}

/// One line of trace. No token, no transcript.
pub(crate) type Tracer = Arc<dyn Fn(String) + Send + Sync>;

pub(crate) fn stderr_tracer() -> Tracer {
    Arc::new(|line| eprintln!("live text: {line}"))
}

/// A bounded queue of parcels that drops the oldest.
#[derive(Default)]
pub(crate) struct ParcelQueue {
    parcels: Mutex<VecDeque<Vec<i16>>>,
}

impl ParcelQueue {
    /// Adds a parcel; at `QUEUE_CAP` the oldest goes. Returns whether one was dropped.
    pub(crate) fn push(&self, parcel: Vec<i16>) -> bool {
        let mut q = lock(&self.parcels);
        let dropped = q.len() >= QUEUE_CAP;
        if dropped {
            q.pop_front();
        }
        q.push_back(parcel);
        dropped
    }

    pub(crate) fn pop(&self) -> Option<Vec<i16>> {
        lock(&self.parcels).pop_front()
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        lock(&self.parcels).len()
    }
}

/// What the owner task is told besides audio.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Control {
    /// The person signed in again: a side that waits for it reconnects.
    SignedIn,
    Stop,
}

/// The webview's end: `push` audio, `stop`.
pub(crate) struct LiveHandle {
    open: [bool; 2],
    queues: [Arc<ParcelQueue>; 2],
    wake: Arc<Notify>,
    ctl: mpsc::UnboundedSender<Control>,
    done: oneshot::Receiver<()>,
}

/// The task's end of the same channels.
pub(crate) struct OwnerEnd {
    pub queues: [Arc<ParcelQueue>; 2],
    pub wake: Arc<Notify>,
    pub ctl: mpsc::UnboundedReceiver<Control>,
    pub done: oneshot::Sender<()>,
}

/// The two ends, for the sides that are open.
pub(crate) fn channel(legs: &[Leg]) -> (LiveHandle, OwnerEnd) {
    let queues = [Arc::new(ParcelQueue::default()), Arc::new(ParcelQueue::default())];
    let wake = Arc::new(Notify::new());
    let (ctl_tx, ctl_rx) = mpsc::unbounded_channel();
    let (done_tx, done_rx) = oneshot::channel();
    let mut open = [false; 2];
    for l in legs {
        open[l.index()] = true;
    }
    (
        LiveHandle { open, queues: queues.clone(), wake: wake.clone(), ctl: ctl_tx, done: done_rx },
        OwnerEnd { queues, wake, ctl: ctl_rx, done: done_tx },
    )
}

impl LiveHandle {
    /// Queues one parcel for a side that is open.
    pub(crate) fn push(&self, leg: Leg, parcel: Vec<i16>) -> Result<(), AiError> {
        if !self.open[leg.index()] {
            return Err(AiError::BadRequest("That side is not being transcribed".into()));
        }
        self.queues[leg.index()].push(parcel);
        self.wake.notify_one();
        Ok(())
    }

    /// Parcels waiting for a side, for the tests.
    #[cfg(test)]
    pub(crate) fn queued(&self, leg: Leg) -> usize {
        self.queues[leg.index()].len()
    }

    /// A way to tell the task the person signed in again. It outlives the handle's `stop`, harmlessly.
    pub(crate) fn control(&self) -> mpsc::UnboundedSender<Control> {
        self.ctl.clone()
    }

    /// Flush, wait for the last finals, close; returns when the task is done.
    pub(crate) async fn stop(self) {
        let _ = self.ctl.send(Control::Stop);
        let _ = self.done.await;
    }
}

/// A running transcriber, and what undoes what was set up around it (the sign-in listener).
pub(crate) struct Active {
    handle: LiveHandle,
    cleanup: Option<Box<dyn FnOnce() + Send>>,
}

impl Active {
    pub(crate) fn new(handle: LiveHandle, cleanup: impl FnOnce() + Send + 'static) -> Self {
        Self { handle, cleanup: Some(Box::new(cleanup)) }
    }

    async fn stop(mut self) {
        if let Some(cleanup) = self.cleanup.take() {
            cleanup();
        }
        self.handle.stop().await;
    }
}

/// The one running transcriber. `op` makes start and stop go one at a time, across their whole length; `active` is
/// what audio reads, behind a plain lock so a push never waits on a start.
#[derive(Default)]
pub(crate) struct LiveSlot {
    op: tokio::sync::Mutex<()>,
    active: Mutex<Option<Active>>,
}

impl LiveSlot {
    /// Stops what runs, then opens the new one (`open` is not polled before the lock is held) and keeps it.
    pub(crate) async fn start(&self, open: impl Future<Output = Result<Active, AiError>>) -> Result<(), AiError> {
        let _op = self.op.lock().await;
        self.stop_held().await;
        let fresh = open.await?;
        let old = lock(&self.active).replace(fresh);
        if let Some(old) = old {
            old.stop().await; // cannot happen under the lock; if it ever does, nothing is leaked
        }
        Ok(())
    }

    /// Stops what runs; a start in progress finishes first and is stopped too.
    pub(crate) async fn stop(&self) {
        let _op = self.op.lock().await;
        self.stop_held().await;
    }

    async fn stop_held(&self) {
        let running = lock(&self.active).take();
        if let Some(running) = running {
            running.stop().await;
        }
    }

    /// One parcel for the running transcriber.
    pub(crate) fn push(&self, leg: Leg, parcel: Vec<i16>) -> Result<(), AiError> {
        match lock(&self.active).as_ref() {
            Some(running) => running.handle.push(leg, parcel),
            None => Err(AiError::BadRequest("Live text is not running".into())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parcel(n: i16) -> Vec<i16> {
        vec![n; CHUNK_SAMPLES]
    }

    #[test]
    fn the_queue_holds_a_hundred_parcels_and_drops_the_oldest() {
        let q = ParcelQueue::default();
        for n in 0..QUEUE_CAP as i16 {
            assert!(!q.push(parcel(n)), "{n}");
        }
        assert_eq!(q.len(), 100);
        assert!(q.push(parcel(100)), "the 101st parcel pushes the oldest out");
        assert!(q.push(parcel(101)));
        assert_eq!(q.len(), 100);
        assert_eq!(q.pop().unwrap()[0], 2, "parcels 0 and 1 were dropped, not 100 and 101");
        let mut last = 0;
        while let Some(p) = q.pop() {
            last = p[0];
        }
        assert_eq!(last, 101);
        assert_eq!(q.pop(), None);
    }

    #[test]
    fn a_parcel_is_exactly_3200_bytes_little_endian() {
        assert_eq!(PARCEL_BYTES, 3200);
        let mut bytes = vec![0u8; PARCEL_BYTES];
        bytes[0] = 1;
        bytes[1] = 0xff;
        bytes[2] = 0x02;
        let p = parcel_from_bytes(&bytes).unwrap();
        assert_eq!((p.len(), p[0], p[1]), (CHUNK_SAMPLES, -255, 2));
        for n in [0, 1, 3198, 3199, 3201, 6400] {
            assert!(matches!(parcel_from_bytes(&vec![0; n]), Err(AiError::BadRequest(_))), "{n}");
        }
    }

    #[test]
    fn a_side_is_you_or_them_and_nothing_else() {
        assert_eq!((Leg::parse("you"), Leg::parse("them")), (Some(Leg::You), Some(Leg::Them)));
        for bad in ["", "You", "me", "mic", "you "] {
            assert_eq!(Leg::parse(bad), None, "{bad:?}");
        }
        assert_eq!((Leg::You.index(), Leg::Them.index()), (0, 1));
        assert_eq!((Leg::You.name(), Leg::Them.name()), ("you", "them"));
    }

    #[test]
    fn a_start_names_one_or_two_sides_each_once() {
        let l = |leg| LegRequest { leg, lang: "no".into() };
        assert!(check_legs(&[l(Leg::You)]).is_ok());
        assert!(check_legs(&[l(Leg::You), l(Leg::Them)]).is_ok());
        assert!(check_legs(&[l(Leg::Them), l(Leg::You)]).is_ok());
        for bad in [vec![], vec![l(Leg::You), l(Leg::You)], vec![l(Leg::You), l(Leg::Them), l(Leg::You)]] {
            assert!(matches!(check_legs(&bad), Err(AiError::BadRequest(_))), "{bad:?}");
        }
        let r: StartRequest = serde_json::from_str(r#"{"legs":[{"leg":"you","lang":"no"},{"leg":"them","lang":"en"}]}"#).unwrap();
        assert_eq!(r.legs, vec![LegRequest { leg: Leg::You, lang: "no".into() }, LegRequest { leg: Leg::Them, lang: "en".into() }]);
    }

    #[test]
    fn an_event_is_leg_kind_text_in_lowercase_and_debug_leaves_the_text_out() {
        let ev = LiveEvent { leg: Leg::Them, kind: Kind::Final, text: "secret words".into() };
        assert_eq!(serde_json::to_value(&ev).unwrap(), serde_json::json!({"leg": "them", "kind": "final", "text": "secret words"}));
        for (k, name) in [(Kind::Interim, "interim"), (Kind::Final, "final"), (Kind::Degraded, "degraded"), (Kind::Recovered, "recovered"), (Kind::Closed, "closed")] {
            assert_eq!(serde_json::to_value(k).unwrap(), name);
        }
        let shown = format!("{ev:?} {:?}", vec![ev.clone()]);
        assert!(!shown.contains("secret"), "{shown}");
    }

    /// Events are for the main window alone: the panel would show a meeting's words on a floating card. A test cannot
    /// see a window, so this pins the one line that decides it.
    #[test]
    fn events_go_to_the_main_window_by_its_label_and_to_nobody_else() {
        let src = include_str!("live.rs");
        let live = &src[..src.find("#[cfg(test)]").unwrap()];
        assert_eq!(live.matches(".emit_to(panel::MAIN_LABEL, EVENT,").count(), 1);
        assert_eq!(live.matches(".emit(").count(), 0, "a broadcast reaches every window");
        assert_eq!(live.matches("emit_to(").count(), 1);
        assert_eq!(panel::MAIN_LABEL, "main");
        assert_eq!(EVENT, "ai:live");
    }

    #[tokio::test]
    async fn a_side_that_is_not_open_refuses_audio_and_an_open_one_queues_and_wakes() {
        let (h, end) = channel(&[Leg::You]);
        assert!(h.push(Leg::You, parcel(1)).is_ok());
        assert!(matches!(h.push(Leg::Them, parcel(1)), Err(AiError::BadRequest(_))));
        assert_eq!(end.queues[0].len(), 1);
        assert_eq!(end.queues[1].len(), 0);
        end.wake.notified().await; // the push left a permit
    }

    #[tokio::test]
    async fn stop_tells_the_task_and_returns_when_it_says_done() {
        let (h, mut end) = channel(&[Leg::You, Leg::Them]);
        let task = tokio::spawn(async move {
            assert_eq!(end.ctl.recv().await, Some(Control::Stop));
            let _ = end.done.send(());
        });
        h.stop().await;
        task.await.unwrap();
    }

    // ---- the slot: start and stop one at a time

    #[derive(Default)]
    struct Counts {
        made: std::sync::atomic::AtomicU32,
        stopped: std::sync::atomic::AtomicU32,
        unlistened: std::sync::atomic::AtomicU32,
    }

    /// A transcriber that does nothing but answer a stop; `Counts` says what happened to it.
    fn fake_active(counts: &Arc<Counts>) -> Active {
        use std::sync::atomic::Ordering::SeqCst;
        counts.made.fetch_add(1, SeqCst);
        let (handle, mut end) = channel(&[Leg::You]);
        let c = counts.clone();
        tokio::spawn(async move {
            while let Some(ctl) = end.ctl.recv().await {
                if ctl == Control::Stop {
                    c.stopped.fetch_add(1, SeqCst);
                    let _ = end.done.send(());
                    return;
                }
            }
        });
        let c = counts.clone();
        Active::new(handle, move || {
            c.unlistened.fetch_add(1, SeqCst);
        })
    }

    async fn slow_open(counts: Arc<Counts>) -> Result<Active, AiError> {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        Ok(fake_active(&counts))
    }

    async fn settle() {
        for _ in 0..30 {
            tokio::task::yield_now().await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_stop_during_a_start_waits_for_it_and_then_stops_it() {
        use std::sync::atomic::Ordering::SeqCst;
        let (slot, counts) = (Arc::new(LiveSlot::default()), Arc::new(Counts::default()));
        let starting = tokio::spawn({
            let (slot, counts) = (slot.clone(), counts.clone());
            async move { slot.start(slow_open(counts)).await }
        });
        settle().await;
        let stopping = tokio::spawn({
            let slot = slot.clone();
            async move { slot.stop().await }
        });
        settle().await;
        assert!(!stopping.is_finished(), "the stop waits for the start");
        tokio::time::advance(std::time::Duration::from_secs(6)).await;
        starting.await.unwrap().unwrap();
        stopping.await.unwrap();
        assert_eq!((counts.made.load(SeqCst), counts.stopped.load(SeqCst), counts.unlistened.load(SeqCst)), (1, 1, 1), "nothing is left running");
        assert!(slot.push(Leg::You, vec![0; CHUNK_SAMPLES]).is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn a_second_start_stops_the_first_so_one_transcriber_and_one_listener_remain() {
        use std::sync::atomic::Ordering::SeqCst;
        let (slot, counts) = (Arc::new(LiveSlot::default()), Arc::new(Counts::default()));
        let both: Vec<_> = (0..2)
            .map(|_| {
                let (slot, counts) = (slot.clone(), counts.clone());
                tokio::spawn(async move { slot.start(slow_open(counts)).await })
            })
            .collect();
        settle().await;
        tokio::time::advance(std::time::Duration::from_secs(20)).await;
        for s in both {
            s.await.unwrap().unwrap();
        }
        assert_eq!((counts.made.load(SeqCst), counts.stopped.load(SeqCst), counts.unlistened.load(SeqCst)), (2, 1, 1), "the first was stopped and unlistened");
        assert!(slot.push(Leg::You, vec![0; CHUNK_SAMPLES]).is_ok(), "the second runs");
        slot.stop().await;
        assert_eq!((counts.stopped.load(SeqCst), counts.unlistened.load(SeqCst)), (2, 2));
    }

    #[tokio::test(start_paused = true)]
    async fn a_start_that_fails_leaves_nothing_running_and_the_old_one_is_gone() {
        use std::sync::atomic::Ordering::SeqCst;
        let (slot, counts) = (LiveSlot::default(), Arc::new(Counts::default()));
        slot.start(async { Ok(fake_active(&counts)) }).await.unwrap();
        let e = slot.start(async { Err::<Active, _>(AiError::Timeout) }).await.err();
        assert_eq!(e, Some(AiError::Timeout));
        assert_eq!((counts.stopped.load(SeqCst), counts.unlistened.load(SeqCst)), (1, 1));
        assert!(slot.push(Leg::You, vec![0; CHUNK_SAMPLES]).is_err());
        slot.stop().await; // nothing to stop is fine
    }

    #[tokio::test(start_paused = true)]
    async fn audio_does_not_wait_for_a_start() {
        let (slot, counts) = (Arc::new(LiveSlot::default()), Arc::new(Counts::default()));
        slot.start(async { Ok(fake_active(&counts)) }).await.unwrap();
        let restart = tokio::spawn({
            let (slot, counts) = (slot.clone(), counts.clone());
            async move { slot.start(slow_open(counts)).await }
        });
        settle().await;
        // The first is already stopped by the restart; the point is that push returns at once, not that it succeeds.
        let _ = slot.push(Leg::You, vec![0; CHUNK_SAMPLES]);
        tokio::time::advance(std::time::Duration::from_secs(6)).await;
        restart.await.unwrap().unwrap();
    }
}
