use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;

use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio::time::Instant;

use super::*;
use crate::ai::live::{Control, Kind, Leg, LiveEvent};
use crate::ai::live_machine::STOP_FINAL_WAIT;
use crate::ai::live_socket::{SocketError, TungsteniteDial};
use crate::ai::rms::SPEECH_RMS;
use crate::calendar::lock;

const HOST: &str = "acme-ai.services.ai.azure.com";
const VOICE_URL: &str = "wss://acme-ai.services.ai.azure.com/voice-live/realtime";
const FULL_URL: &str = "wss://acme-ai.services.ai.azure.com/voice-live/realtime?api-version=2026-04-10&model=gpt-5.6-terra";
const EMAIL: &str = "ann@example.test";
const WORDS: &str = "SECRETWORDS spoken here";

// ---- the fakes

type Item = Result<Inbound, SocketError>;

/// What the vendor answers to the `session.update`.
#[derive(Clone)]
enum Reply {
    /// `session.created` then a `session.updated` as asked.
    Good,
    /// Only `session.created`: the update is never confirmed.
    Silent,
    /// A `session.updated` that kept server voice detection.
    Vad,
    /// A `session.updated` with another transcription model.
    OtherModel,
    /// An `error` event with this code (and a message that echoes the request).
    Error(&'static str),
}

/// The vendor's end of one fake socket.
struct Server {
    to_client: mpsc::UnboundedSender<Item>,
    sent: Arc<Mutex<Vec<String>>>,
    closed: Arc<AtomicBool>,
}

impl Server {
    fn say(&self, raw: &str) {
        let _ = self.to_client.send(Ok(Inbound::Text(raw.to_string())));
    }
    fn fin(&self, text: &str) {
        self.say(&json!({"type": "conversation.item.input_audio_transcription.completed", "transcript": text, "item_id": "i"}).to_string());
    }
    fn failed(&self) {
        self.say(&json!({"type": "conversation.item.input_audio_transcription.failed", "error": {"message": WORDS}}).to_string());
    }
    fn error(&self, code: &str) {
        self.say(&json!({"type": "error", "error": {"code": code, "message": WORDS}}).to_string());
    }
    fn close_with(&self, code: u16, reason: &str) {
        let _ = self.to_client.send(Ok(Inbound::Close { code: Some(code), reason: reason.into() }));
    }
    fn frames(&self) -> Vec<String> {
        lock(&self.sent).clone()
    }
    fn count(&self, kind: &str) -> usize {
        self.frames().iter().filter(|f| json_of(f)["type"] == kind).count()
    }
    fn audio_frames(&self) -> usize {
        self.count("input_audio_buffer.append")
    }
    fn commits(&self) -> usize {
        self.count("input_audio_buffer.commit")
    }
    fn clears(&self) -> usize {
        self.count("input_audio_buffer.clear")
    }
    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }
}

fn json_of(s: &str) -> Value {
    serde_json::from_str(s).expect("a frame is JSON")
}

struct FakeSink {
    sent: Arc<Mutex<Vec<String>>>,
    closed: Arc<AtomicBool>,
    reply: Reply,
    to_client: mpsc::UnboundedSender<Item>,
}

impl WsSink for FakeSink {
    async fn send(&mut self, text: String) -> Result<(), SocketError> {
        let is_setup = text.contains("session.update");
        lock(&self.sent).push(text);
        if is_setup {
            let say = |v: Value| {
                let _ = self.to_client.send(Ok(Inbound::Text(v.to_string())));
            };
            let updated = |td: Value, model: &str| json!({"type": "session.updated", "session": {"turn_detection": td, "input_audio_sampling_rate": 16000, "input_audio_transcription": {"model": model, "language": "nb"}}});
            say(json!({"type": "session.created", "session": {"turn_detection": {"type": "server_vad", "create_response": true}}}));
            match self.reply.clone() {
                Reply::Good => say(updated(Value::Null, "mai-transcribe-2")),
                Reply::Silent => {}
                Reply::Vad => say(updated(json!({"type": "server_vad", "create_response": true}), "mai-transcribe-2")),
                Reply::OtherModel => say(updated(Value::Null, "azure-speech")),
                Reply::Error(code) => say(json!({"type": "error", "error": {"code": code, "message": WORDS, "param": "session.input_audio_transcription.language"}})),
            }
        }
        Ok(())
    }
    async fn close(&mut self) {
        self.closed.store(true, Ordering::SeqCst);
    }
}

struct FakeStream(mpsc::UnboundedReceiver<Item>);

impl WsStream for FakeStream {
    async fn next(&mut self) -> Option<Item> {
        self.0.recv().await
    }
}

enum Plan {
    Up(Reply),
    Refused(u16, &'static str),
    Failed,
}

#[derive(Default)]
struct FakeDial {
    plans: Mutex<VecDeque<Plan>>,
    /// The url and the token of every dial.
    dials: Mutex<Vec<(String, String)>>,
    servers: Mutex<Vec<Arc<Server>>>,
}

impl FakeDial {
    fn plan(&self, p: Plan) {
        lock(&self.plans).push_back(p);
    }
    fn tokens_dialled(&self) -> Vec<String> {
        lock(&self.dials).iter().map(|(_, t)| t.clone()).collect()
    }
    fn server(&self, n: usize) -> Arc<Server> {
        lock(&self.servers)[n].clone()
    }
    fn server_count(&self) -> usize {
        lock(&self.servers).len()
    }
}

impl Dial for FakeDial {
    type Sink = FakeSink;
    type Stream = FakeStream;
    async fn dial(&self, url: &str, token: &str) -> Result<(FakeSink, FakeStream), DialError> {
        lock(&self.dials).push((url.to_string(), token.to_string()));
        let reply = match lock(&self.plans).pop_front().unwrap_or(Plan::Up(Reply::Good)) {
            Plan::Up(r) => r,
            Plan::Refused(status, body) => return Err(DialError::Refused { status, body: body.into() }),
            Plan::Failed => return Err(DialError::Failed),
        };
        let (tx, rx) = mpsc::unbounded_channel();
        let (sent, closed) = (Arc::new(Mutex::new(vec![])), Arc::new(AtomicBool::new(false)));
        lock(&self.servers).push(Arc::new(Server { to_client: tx.clone(), sent: sent.clone(), closed: closed.clone() }));
        Ok((FakeSink { sent, closed, reply, to_client: tx }, FakeStream(rx)))
    }
}

#[derive(Default)]
struct FakeTokens {
    asked: Mutex<Vec<bool>>,
    denied: Mutex<Option<AccessDenied>>,
    marks: Mutex<Vec<String>>,
    n: AtomicU32,
}

impl FakeTokens {
    fn deny(&self, d: Option<AccessDenied>) {
        *lock(&self.denied) = d;
    }
    fn asked(&self) -> Vec<bool> {
        lock(&self.asked).clone()
    }
}

impl LiveTokens for FakeTokens {
    async fn token(&self, force: bool) -> Result<Issued, AccessDenied> {
        lock(&self.asked).push(force);
        if let Some(d) = lock(&self.denied).clone() {
            return Err(d);
        }
        let n = self.n.fetch_add(1, Ordering::SeqCst) + 1;
        Ok(Issued { token: format!("tok{n}"), email: EMAIL.into(), session: 7 })
    }
    async fn mark_needs_sign_in(&self, _issued: &Issued, reason: String) {
        lock(&self.marks).push(reason);
    }
}

#[derive(Default)]
struct Rec(Mutex<Vec<LiveEvent>>);

impl Emit for Rec {
    fn emit(&self, ev: LiveEvent) {
        lock(&self.0).push(ev);
    }
}

impl Rec {
    fn of(&self, leg: Leg) -> Vec<(Kind, String)> {
        lock(&self.0).iter().filter(|e| e.leg == leg).map(|e| (e.kind, e.text.clone())).collect()
    }
    fn kinds(&self, leg: Leg) -> Vec<Kind> {
        self.of(leg).into_iter().map(|(k, _)| k).collect()
    }
}

#[derive(Clone)]
struct Rig {
    dial: Arc<FakeDial>,
    tokens: Arc<FakeTokens>,
    rec: Arc<Rec>,
    traces: Arc<Mutex<Vec<String>>>,
}

fn rig() -> Rig {
    Rig { dial: Arc::new(FakeDial::default()), tokens: Arc::new(FakeTokens::default()), rec: Arc::new(Rec::default()), traces: Arc::new(Mutex::new(vec![])) }
}

fn cfg() -> Config {
    Config { host: HOST.into(), region: "swedencentral".into(), chat_deployment: None, voice_live_url: Some(VOICE_URL.into()), phrase_list: vec![] }
}

fn leg(l: Leg, lang: &str) -> LegRequest {
    LegRequest { leg: l, lang: lang.into() }
}

impl Rig {
    async fn start_with(&self, cfg: Config, legs: &[LegRequest]) -> Result<LiveHandle, AiError> {
        let traces = self.traces.clone();
        let tracer: Tracer = Arc::new(move |l| lock(&traces).push(l));
        start(self.dial.clone(), self.tokens.clone(), cfg, legs, self.rec.clone(), tracer).await
    }
    async fn start(&self, legs: &[LegRequest]) -> Result<LiveHandle, AiError> {
        self.start_with(cfg(), legs).await
    }
    async fn start_you(&self) -> LiveHandle {
        self.start(&[leg(Leg::You, "no")]).await.expect("Start succeeds")
    }
    async fn start_both(&self) -> LiveHandle {
        self.start(&[leg(Leg::You, "no"), leg(Leg::Them, "en")]).await.expect("Start succeeds")
    }
    fn trace_text(&self) -> String {
        lock(&self.traces).join("\n")
    }
}

/// Lets every ready task run.
async fn settle() {
    for _ in 0..30 {
        tokio::task::yield_now().await;
    }
}

/// Moves the clock by `ms` in steps of at most a second, so every tick fires, and lets the tasks run.
async fn advance(ms: u64) {
    let mut left = ms;
    while left > 0 {
        let step = left.min(1000);
        tokio::time::advance(Duration::from_millis(step)).await;
        settle().await;
        left -= step;
    }
    settle().await;
}

fn loud() -> Vec<i16> {
    vec![(SPEECH_RMS as i16) * 10; crate::ai::live::CHUNK_SAMPLES]
}
fn quiet() -> Vec<i16> {
    vec![10; crate::ai::live::CHUNK_SAMPLES]
}

async fn push(h: &LiveHandle, l: Leg, pcm: Vec<i16>, n: usize) {
    for _ in 0..n {
        h.push(l, pcm.clone()).unwrap();
        settle().await;
    }
}

// ---- start

#[tokio::test(start_paused = true)]
async fn start_dials_the_exact_url_and_sends_the_session_update_first() {
    let r = rig();
    let h = r.start_you().await;
    let dials = lock(&r.dial.dials).clone();
    assert_eq!(dials.len(), 1);
    assert_eq!(dials[0].0, FULL_URL);
    let frames = r.dial.server(0).frames();
    assert_eq!(
        json_of(&frames[0]),
        json!({"type": "session.update", "session": {
            "modalities": ["text"],
            "input_audio_sampling_rate": 16000,
            "input_audio_format": "pcm16",
            "input_audio_transcription": {"model": "mai-transcribe-2", "language": "nb"},
            "turn_detection": null,
        }})
    );
    assert_eq!(frames.len(), 1, "nothing but the update has gone out");
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn each_side_gets_its_language_and_the_phrase_list_when_there_is_one() {
    let r = rig();
    let mut c = cfg();
    c.phrase_list = vec!["Acme".into(), "Arvid".into()];
    let h = r.start_with(c, &[leg(Leg::You, "no"), leg(Leg::Them, "is")]).await.expect("started");
    let tx = |n: usize| json_of(&r.dial.server(n).frames()[0])["session"]["input_audio_transcription"].clone();
    assert_eq!(tx(0), json!({"model": "mai-transcribe-2", "language": "nb", "phrase_list": ["Acme", "Arvid"]}));
    assert_eq!(tx(1), json!({"model": "mai-transcribe-2", "phrase_list": ["Acme", "Arvid"]}), "a language outside the table sends none");
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn no_audio_goes_out_until_the_update_is_confirmed() {
    let r = rig();
    r.dial.plan(Plan::Up(Reply::Silent));
    let starting = tokio::spawn({
        let r = r.clone();
        async move { r.start(&[leg(Leg::You, "no")]).await.err() }
    });
    settle().await;
    let server = r.dial.server(0);
    assert_eq!(server.frames().len(), 1, "only the update");
    assert!(!starting.is_finished(), "Start waits for session.updated");
    server.say(&json!({"type": "session.updated", "session": {"turn_detection": null, "input_audio_sampling_rate": 16000, "input_audio_transcription": {"model": "mai-transcribe-2"}}}).to_string());
    assert_eq!(starting.await.unwrap(), None);
}

#[tokio::test(start_paused = true)]
async fn an_error_before_the_update_is_confirmed_fails_start_with_the_code_only() {
    let r = rig();
    r.dial.plan(Plan::Up(Reply::Error("invalid_input_audio_transcription_language")));
    let e = r.start(&[leg(Leg::You, "no")]).await.err().expect("fails");
    assert_eq!(e, AiError::Azure(Error::LiveRefused("invalid_input_audio_transcription_language".into())));
    assert_eq!(e.message(), "Azure refused the live connection (invalid_input_audio_transcription_language)");
    assert!(!e.message().contains("SECRET"));
}

#[tokio::test(start_paused = true)]
async fn a_session_that_kept_voice_detection_or_changed_the_model_is_refused() {
    for reply in [Reply::Vad, Reply::OtherModel] {
        let r = rig();
        r.dial.plan(Plan::Up(reply));
        let e = r.start(&[leg(Leg::You, "no")]).await.err().expect("fails");
        assert_eq!(e, AiError::Azure(Error::LiveRefused("session".into())));
        assert_eq!(e.message(), "Azure refused the live connection (session)");
    }
}

#[tokio::test(start_paused = true)]
async fn an_update_that_is_never_confirmed_fails_start_with_a_timeout_after_ten_seconds() {
    let r = rig();
    r.dial.plan(Plan::Up(Reply::Silent));
    let started = Instant::now();
    let e = r.start(&[leg(Leg::You, "no")]).await.err().expect("fails");
    assert_eq!(e, AiError::Azure(Error::Timeout));
    assert_eq!(started.elapsed(), SETUP_TIMEOUT);
}

#[tokio::test(start_paused = true)]
async fn a_policy_close_before_the_update_is_a_refusal_without_a_word() {
    let r = rig();
    r.dial.plan(Plan::Up(Reply::Silent));
    let starting = tokio::spawn({
        let r = r.clone();
        async move { r.start(&[leg(Leg::You, "no")]).await.err() }
    });
    settle().await;
    r.dial.server(0).close_with(1008, "SECRETWORDS");
    let e = starting.await.unwrap().expect("fails");
    assert_eq!(e.message(), "Azure refused the live connection");
}

#[tokio::test(start_paused = true)]
async fn every_connect_takes_a_forced_token() {
    let r = rig();
    let h = r.start_both().await;
    assert_eq!(r.tokens.asked(), vec![true, true, true], "Start's own, then one per side");
    assert_eq!(r.dial.tokens_dialled(), vec!["tok2".to_string(), "tok3".to_string()]);
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn the_upgrade_refusals_have_their_own_sentences() {
    let table: [(u16, &str, &str); 6] = [
        (403, "", "No Azure AI access at acme-ai.services.ai.azure.com"),
        (404, "", "No Azure voice service at acme-ai.services.ai.azure.com"),
        (429, "", "Azure has too many new live sessions just now. Try again in a minute"),
        (503, "", "Azure answered 503"),
        (500, r#"{"error":{"code":"InternalError","message":"SECRETWORDS"}}"#, "Azure answered 500 (InternalError)"),
        (401, "", "Azure did not accept the sign-in. Sign in again in Settings"),
    ];
    for (status, body, want) in table {
        let r = rig();
        r.dial.plan(Plan::Refused(status, body));
        if status == 401 {
            r.dial.plan(Plan::Refused(401, ""));
        }
        let e = r.start(&[leg(Leg::You, "no")]).await.err().expect("fails");
        assert_eq!(e.message(), want, "{status}");
        assert!(r.tokens.marks.lock().unwrap().is_empty(), "a refusal never touches the sign-in");
        assert_eq!(r.dial.server_count(), 0, "no session, so no audio");
    }
    let r = rig();
    r.dial.plan(Plan::Failed);
    assert_eq!(r.start(&[leg(Leg::You, "no")]).await.err(), Some(AiError::Azure(Error::Network)));
}

#[tokio::test(start_paused = true)]
async fn a_401_on_the_upgrade_gets_one_refresh_and_one_retry() {
    let r = rig();
    r.dial.plan(Plan::Refused(401, ""));
    let h = r.start_you().await;
    assert_eq!(r.tokens.asked(), vec![true, true, true], "Start's own, the connect's, the one after the 401");
    assert_eq!(r.dial.tokens_dialled(), vec!["tok2".to_string(), "tok3".to_string()], "the retry carries the new token");
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_dead_sign_in_is_refused_before_any_socket_and_keeps_its_own_words() {
    for (denied, want) in [(AccessDenied::NeedsSignIn, "Sign in again in Settings to use AI"), (AccessDenied::NotSignedIn, "Sign in in Settings to use AI")] {
        let r = rig();
        r.tokens.deny(Some(denied.clone()));
        let e = r.start(&[leg(Leg::You, "no")]).await.err().expect("refused");
        assert_eq!(e, AiError::Access(denied));
        assert_eq!(e.message(), want);
        assert!(lock(&r.dial.dials).is_empty());
        assert_eq!(r.tokens.asked(), vec![true]);
    }
}

#[tokio::test(start_paused = true)]
async fn open_session_returns_the_sign_in_refusals_unwrapped_so_the_owner_waits() {
    for denied in [AccessDenied::NotSignedIn, AccessDenied::NeedsSignIn] {
        let r = rig();
        r.tokens.deny(Some(denied.clone()));
        let e = open_session(&*r.dial, &*r.tokens, &cfg(), "no").await.err();
        assert_eq!(e, Some(AiError::Access(denied)));
    }
}

#[tokio::test(start_paused = true)]
async fn a_sign_in_that_cannot_be_reached_says_so_in_azures_words_at_start_and_on_a_reconnect() {
    let r = rig();
    r.tokens.deny(Some(AccessDenied::Offline("token: 503".into())));
    let e = r.start(&[leg(Leg::You, "no")]).await.err().expect("fails");
    assert_eq!(e, AiError::Azure(Error::Offline));
    assert_eq!(e.message(), "Microsoft sign-in could not be reached");
    assert!(lock(&r.dial.dials).is_empty());
    let e = open_session(&*r.dial, &*r.tokens, &cfg(), "no").await.err();
    assert_eq!(e, Some(AiError::Azure(Error::Offline)));
}

#[tokio::test(start_paused = true)]
async fn a_file_with_no_voice_endpoint_is_refused_before_any_token() {
    let r = rig();
    let mut c = cfg();
    c.voice_live_url = None;
    let e = r.start_with(c, &[leg(Leg::You, "no")]).await.err().expect("fails");
    assert_eq!(e, AiError::Config(ConfigError::Invalid("no Azure voice endpoint (voiceLive.endpoint)".into())));
    assert!(r.tokens.asked().is_empty() && lock(&r.dial.dials).is_empty());
}

#[tokio::test(start_paused = true)]
async fn the_whole_start_fails_if_one_side_fails_and_nothing_is_left_running() {
    let r = rig();
    r.dial.plan(Plan::Up(Reply::Good));
    r.dial.plan(Plan::Refused(403, ""));
    let e = r.start_both_result().await.err().expect("fails");
    assert_eq!(e.message(), "No Azure AI access at acme-ai.services.ai.azure.com");
    advance(5000).await;
    assert!(lock(&r.rec.0).is_empty(), "no side is running");
    assert_eq!(r.dial.server_count(), 1);
}

impl Rig {
    async fn start_both_result(&self) -> Result<LiveHandle, AiError> {
        self.start(&[leg(Leg::You, "no"), leg(Leg::Them, "en")]).await
    }
}

// ---- running

#[tokio::test(start_paused = true)]
async fn a_quiet_gap_after_speech_sends_exactly_one_commit_and_the_completed_becomes_a_final() {
    let r = rig();
    let h = r.start_both().await;
    push(&h, Leg::You, loud(), 3).await;
    assert_eq!(r.dial.server(0).audio_frames(), 3);
    assert_eq!(r.dial.server(0).commits(), 0);
    push(&h, Leg::You, quiet(), 3).await; // 300 ms: not yet
    assert_eq!(r.dial.server(0).commits(), 0, "350 ms of quiet is the rule");
    push(&h, Leg::You, quiet(), 1).await;
    assert_eq!(r.dial.server(0).commits(), 1);
    let frames = r.dial.server(0).frames();
    assert_eq!(json_of(frames.last().unwrap())["type"], "input_audio_buffer.commit", "the commit comes right after the parcel that caused it");
    push(&h, Leg::You, quiet(), 5).await;
    assert_eq!(r.dial.server(0).commits(), 1, "never a second flush without new speech");
    r.dial.server(0).fin(&format!("  {WORDS}\n"));
    r.dial.server(1).fin("hello there.");
    settle().await;
    assert_eq!(r.rec.of(Leg::You), vec![(Kind::Final, WORDS.to_string())]);
    assert_eq!(r.rec.of(Leg::Them), vec![(Kind::Final, "hello there.".to_string())]);
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn ten_seconds_of_speech_without_a_pause_commits_anyway() {
    let r = rig();
    let h = r.start_you().await;
    push(&h, Leg::You, loud(), 99).await;
    assert_eq!(r.dial.server(0).commits(), 0);
    push(&h, Leg::You, loud(), 1).await;
    assert_eq!(r.dial.server(0).commits(), 1, "the 10 s backstop");
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn an_empty_commit_error_and_a_failed_item_are_ignored_and_the_session_lives_on() {
    let r = rig();
    let h = r.start_you().await;
    push(&h, Leg::You, loud(), 2).await;
    r.dial.server(0).error("input_audio_buffer_commit_empty");
    r.dial.server(0).failed();
    r.dial.server(0).say(&json!({"type": "response.created"}).to_string());
    settle().await;
    advance(3000).await;
    assert!(r.rec.of(Leg::You).is_empty(), "no text, no degraded state");
    assert_eq!(r.dial.server_count(), 1, "the session was not restarted");
    push(&h, Leg::You, loud(), 2).await;
    assert_eq!(r.dial.server(0).audio_frames(), 4, "audio still goes to it");
    r.dial.server(0).fin("still here.");
    settle().await;
    assert_eq!(r.rec.of(Leg::You), vec![(Kind::Final, "still here.".into())]);
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn ten_seconds_of_quiet_with_no_speech_sends_clear_and_never_a_commit() {
    let r = rig();
    let h = r.start_you().await;
    push(&h, Leg::You, quiet(), 99).await;
    assert_eq!(r.dial.server(0).clears(), 0, "9.9 s");
    push(&h, Leg::You, quiet(), 1).await;
    assert_eq!(r.dial.server(0).clears(), 1, "10 s");
    push(&h, Leg::You, quiet(), 100).await;
    assert_eq!(r.dial.server(0).clears(), 2, "and every 10 s after");
    assert_eq!(r.dial.server(0).commits(), 0);
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn the_quiet_is_counted_from_the_last_flush_and_a_discard_is_not_a_flush() {
    let r = rig();
    let h = r.start_you().await;
    push(&h, Leg::You, loud(), 3).await;
    push(&h, Leg::You, quiet(), 4).await; // the commit
    assert_eq!(r.dial.server(0).commits(), 1);
    push(&h, Leg::You, quiet(), 99).await;
    assert_eq!(r.dial.server(0).clears(), 0, "counted from the flush, not from the speech");
    push(&h, Leg::You, quiet(), 1).await;
    assert_eq!(r.dial.server(0).clears(), 1);
    // The commit's final comes; the discard asked for none. With nothing owed, a stop closes at once.
    r.dial.server(0).fin("done.");
    settle().await;
    let started = Instant::now();
    h.stop().await;
    assert!(started.elapsed() < Duration::from_millis(STOP_FINAL_WAIT), "the stop did not wait for a final nobody owes: {:?}", started.elapsed());
    assert!(r.dial.server(0).is_closed());
}

#[tokio::test(start_paused = true)]
async fn a_rotation_at_55_minutes_takes_a_new_token_and_held_audio_goes_to_the_next_session() {
    let r = rig();
    let h = r.start_you().await;
    advance(54 * 60 * 1000 + 59_000).await;
    assert_eq!(r.dial.server_count(), 1, "not yet");
    push(&h, Leg::You, loud(), 3).await;
    advance(2000).await; // the tick at 55 minutes (the session began a second in)
    assert_eq!(r.dial.server(0).commits(), 1, "a rotation flushes first");
    assert!(!r.dial.server(0).is_closed(), "and keeps reading for the last final");
    push(&h, Leg::You, loud(), 2).await; // during the drain
    r.dial.server(0).fin("the last words.");
    settle().await;
    assert!(r.dial.server(0).is_closed());
    assert_eq!(r.dial.server_count(), 2);
    assert_eq!(r.dial.server(1).audio_frames(), 2, "the held parcels went to the successor");
    assert_eq!(r.dial.tokens_dialled(), vec!["tok2".to_string(), "tok3".to_string()], "a new token for the new session");
    assert!(r.tokens.asked().iter().all(|f| *f), "every ask was a forced one: {:?}", r.tokens.asked());
    assert_eq!(r.rec.kinds(Leg::You), vec![Kind::Final], "a rotation is clean: nothing is shown but the text");
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn speech_after_a_long_quiet_is_not_mistaken_for_a_stalled_stream() {
    let r = rig();
    let h = r.start_you().await;
    advance(120_000).await; // two quiet minutes: Azure says nothing
    for _ in 0..3 {
        push(&h, Leg::You, loud(), 10).await; // a second of speech, then a tick
        advance(1000).await;
    }
    assert_eq!(r.dial.server_count(), 1, "the session was not restarted");
    assert!(r.rec.of(Leg::You).is_empty(), "and nothing was shown as down");
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_stop_commits_waits_for_the_last_final_and_closes() {
    let r = rig();
    let h = r.start_you().await;
    push(&h, Leg::You, loud(), 3).await;
    let server = r.dial.server(0);
    let stopping = tokio::spawn(h.stop());
    settle().await;
    assert_eq!(server.commits(), 1);
    assert!(!server.is_closed());
    advance(700).await;
    server.fin("the very last words.");
    stopping.await.unwrap();
    assert_eq!(r.rec.of(Leg::You), vec![(Kind::Final, "the very last words.".into()), (Kind::Closed, String::new())]);
    assert!(server.is_closed());

    let r = rig();
    let h = r.start_you().await;
    push(&h, Leg::You, loud(), 3).await;
    let started = Instant::now();
    h.stop().await;
    assert_eq!(started.elapsed(), Duration::from_millis(STOP_FINAL_WAIT), "and at most 1.5 s when no final comes");
}

#[tokio::test(start_paused = true)]
async fn a_sign_out_degrades_the_side_and_signing_in_again_recovers_it() {
    let r = rig();
    let h = r.start_you().await;
    r.tokens.deny(Some(AccessDenied::NeedsSignIn));
    r.dial.server(0).close_with(1011, "gone");
    advance(3000).await;
    assert_eq!(
        r.rec.of(Leg::You),
        vec![(Kind::Degraded, LOST_REASON.to_string()), (Kind::Degraded, "Sign in again in Settings to use AI".to_string())],
        "first the Azure sentence, then the real reason; it does not give up while it waits"
    );
    advance(60_000).await;
    assert_eq!(r.rec.kinds(Leg::You).len(), 2, "waiting costs nothing and says nothing more");
    r.tokens.deny(None);
    h.control().send(Control::SignedIn).unwrap();
    advance(3000).await;
    assert_eq!(r.rec.kinds(Leg::You), vec![Kind::Degraded, Kind::Degraded, Kind::Recovered]);
    assert_eq!(r.dial.server_count(), 2);
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn the_degraded_and_gave_up_texts_name_azure() {
    let r = rig();
    let h = r.start_you().await;
    for _ in 0..8 {
        r.dial.plan(Plan::Failed);
    }
    r.dial.server(0).close_with(1011, "gone");
    advance(60_000).await;
    let events = r.rec.of(Leg::You);
    assert_eq!(events.first(), Some(&(Kind::Degraded, "Lost the connection to Azure. Trying again".to_string())));
    assert_eq!(events.last(), Some(&(Kind::Degraded, "Could not reconnect to Azure. Stop and start the meeting again".to_string())));
    h.stop().await;
}

#[tokio::test(start_paused = true)]
async fn no_token_and_no_word_of_the_transcript_appears_in_a_trace() {
    let r = rig();
    let h = r.start_you().await;
    push(&h, Leg::You, loud(), 3).await;
    push(&h, Leg::You, quiet(), 4).await;
    r.dial.server(0).fin(WORDS);
    r.dial.server(0).error("input_audio_buffer_commit_empty");
    settle().await;
    h.stop().await;
    let trace = r.trace_text();
    assert!(!trace.is_empty());
    assert!(!trace.contains("SECRET") && !trace.contains("tok") && !trace.contains("Bearer"), "{trace}");
    assert!(!format!("{:?}", lock(&r.rec.0).clone()).contains("SECRET"), "the Debug of an event leaves the text out");
}

// ---- the real service

/// One real session against Voice Live, with a token from `az`, the resource's host and a 16 kHz mono PCM16 clip
/// (a WAV file, or raw samples) of generated speech:
/// `AI_SMOKE_AZURE_TOKEN=$(az account get-access-token --resource https://cognitiveservices.azure.com --query accessToken -o tsv)
/// AI_SMOKE_AZURE_HOST=<name>.services.ai.azure.com AI_SMOKE_PCM=<clip.wav>
/// cargo test -p arvid-capture --no-default-features smoke_azure_voice_live -- --ignored --nocapture`.
/// `AI_SMOKE_LANG` is the clip's language, one of our codes (not set: Norwegian), and `AI_SMOKE_TEXT_OUT` a file that
/// gets the engine's finals, one on each line (`smoke.rs`).
/// It opens the session as the app does, sends the first 20 seconds of the clip at the pace of speech, commits, and
/// checks that a final with text comes back and that no `response.*` event ever does; then runs Start with the engine on
/// the whole clip. No app is involved. Never use meeting audio.
#[tokio::test]
#[ignore]
async fn smoke_azure_voice_live_a_clip_comes_back_as_text_and_nothing_answers() {
    use crate::ai::smoke;
    let out = smoke::TextOut::new(std::env::var("AI_SMOKE_TEXT_OUT").ok());
    let (lang, sent) = smoke::lang(std::env::var("AI_SMOKE_LANG").ok(), super::super::live_wire::language_code).unwrap_or_else(|e| panic!("{e}"));
    println!("smoke: language {lang}, sent as {sent}");
    let token = std::env::var("AI_SMOKE_AZURE_TOKEN").expect("AI_SMOKE_AZURE_TOKEN");
    let host = std::env::var("AI_SMOKE_AZURE_HOST").expect("AI_SMOKE_AZURE_HOST");
    let clip = std::fs::read(std::env::var("AI_SMOKE_PCM").expect("AI_SMOKE_PCM")).expect("the clip");
    struct Fixed(String);
    impl LiveTokens for Fixed {
        async fn token(&self, _force: bool) -> Result<Issued, AccessDenied> {
            Ok(Issued { token: self.0.clone(), email: "smoke@example.test".into(), session: 0 })
        }
        async fn mark_needs_sign_in(&self, _issued: &Issued, _reason: String) {}
    }
    // A WAV file: the samples are after its `data` header. Anything else is taken as raw samples.
    let pcm: &[u8] = match clip.windows(4).position(|w| w == b"data").filter(|_| clip.starts_with(b"RIFF")) {
        Some(at) => &clip[at + 8..],
        None => &clip,
    };
    let parcels: Vec<Vec<i16>> = pcm
        .chunks(crate::ai::live::PARCEL_BYTES)
        .map(|c| {
            let mut samples: Vec<i16> = c.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
            samples.resize(crate::ai::live::CHUNK_SAMPLES, 0);
            samples
        })
        .collect();
    assert!(parcels.len() > 10, "the clip is too short");
    let cfg = Config {
        host: host.clone(),
        region: "swedencentral".into(),
        chat_deployment: None,
        voice_live_url: Some(format!("wss://{host}{}", super::super::VOICE_LIVE_PATH)),
        phrase_list: vec!["Arvid".into()],
    };

    // 1. The raw session: what the service sends back.
    let tokens = Fixed(token.clone());
    let Opened { mut sink, mut stream } = open_session(&TungsteniteDial, &tokens, &cfg, &lang).await.unwrap_or_else(|e| panic!("open: {}", e.message()));
    for p in parcels.iter().take(200) {
        sink.send(audio_frame(p)).await.expect("send");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    sink.send(commit_frame()).await.expect("commit");
    let mut seen: Vec<String> = vec![];
    let mut transcript = String::new();
    let _ = timeout(Duration::from_secs(20), async {
        while let Some(Ok(Inbound::Text(raw))) = stream.next().await {
            let v: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            seen.push(v["type"].as_str().unwrap_or("?").to_string());
            if let ServerMsg::Final(t) = parse(&raw) {
                transcript = t;
                break;
            }
        }
    })
    .await;
    // Anything that would be a model's answer shows up in the next second and a half.
    let _ = timeout(Duration::from_millis(1500), async {
        while let Some(Ok(Inbound::Text(raw))) = stream.next().await {
            let v: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            seen.push(v["type"].as_str().unwrap_or("?").to_string());
        }
    })
    .await;
    println!("events: {seen:?}");
    println!("final characters: {}", transcript.chars().count());
    assert!(!transcript.is_empty(), "no final with text came back: {seen:?}");
    assert!(seen.iter().all(|t| !t.starts_with("response.")), "something answered: {seen:?}");
    sink.close().await;

    // 2. The same clip through Start and the engine.
    let rec = Arc::new(Rec::default());
    let tracer: Tracer = Arc::new(|l| println!("trace: {l}"));
    let handle = start(Arc::new(TungsteniteDial), Arc::new(Fixed(token)), cfg, &[leg(Leg::You, &lang)], rec.clone(), tracer).await.unwrap_or_else(|e| panic!("start: {}", e.message()));
    for p in &parcels {
        handle.push(Leg::You, p.clone()).expect("push");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    for _ in 0..8 {
        handle.push(Leg::You, vec![0; crate::ai::live::CHUNK_SAMPLES]).expect("push");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    handle.stop().await;
    let finals: Vec<_> = rec.of(Leg::You).into_iter().filter(|(k, t)| *k == Kind::Final && !t.is_empty()).collect();
    out.finals(&finals.iter().map(|(_, t)| t.clone()).collect::<Vec<_>>());
    println!("engine finals: {}", finals.len());
    assert!(!finals.is_empty(), "the engine delivered no final: {:?}", rec.kinds(Leg::You));
    assert!(!rec.kinds(Leg::You).contains(&Kind::Degraded));
}
