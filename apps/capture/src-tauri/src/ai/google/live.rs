//! Google's live transcriber: opening a session and Start.
//!
//! - Connect (`open_session`): `wss://…/BidiGenerateContent` on the `eu` host, a bearer token from `login::access_token`
//!   on every connect, then the setup frame, then up to `SETUP_TIMEOUT_MS` for `setupComplete`. A refusal of the
//!   upgrade (or a policy close before `setupComplete`) is classified like the REST call (`rest::classify`): 401 gets
//!   one forced refresh and one retry; 403 for scope marks the sign-in "needs signing in again" and fails with the
//!   scope reason; 403 for permission fails with "No Vertex AI access on project X" and touches nothing.
//! - Start (`start`) forces one token refresh first (a dead sign-in is found there, before any socket opens), opens
//!   every side at once, and fails as a whole if any side does. Nothing is recorded by then. It then hands the open
//!   sockets to the owner task (`live_owner.rs`), which runs the rules (`live_machine.rs`) from there on.
//!
//! The token is a small trait (`LiveTokens`), so the table runs without a sign-in. Nothing here logs a token or a
//! word of the transcript.

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use tokio::time::timeout;

use super::live_wire::{audio_frame, parse, setup_frame, stream_end_frame, SETUP_TIMEOUT_MS};
use super::rest::{classify, Failure};
use super::{Config, SCOPE_REASON};
use crate::ai::live::{self, Emit, LegRequest, LiveHandle, LiveTokens, LiveVendor, ServerMsg, Tracer};
use crate::ai::live_machine::Rules;
use crate::ai::live_socket::{Dial, DialError, Inbound, Opened, WsSink, WsStream};
use crate::ai::AiError;
use crate::login::Issued;

/// What the person reads when a side is down for a reason that is not the sign-in.
const LOST_REASON: &str = "Lost the connection to Google. Trying again";
const GAVE_UP_REASON: &str = "Could not reconnect to Google. Stop and start the meeting again";

impl LiveVendor for Config {
    fn open<D: Dial, K: LiveTokens>(&self, dial: &D, tokens: &K, lang: &str) -> impl Future<Output = Result<Opened<D>, AiError>> + Send {
        open_session(dial, tokens, self, lang)
    }

    fn audio_frame(&self, pcm: &[i16]) -> String {
        audio_frame(pcm)
    }

    fn flush_frame(&self) -> String {
        stream_end_frame()
    }

    fn parse(&self, raw: &str) -> ServerMsg {
        parse(raw)
    }

    fn rules(&self) -> Rules {
        Rules::default()
    }

    fn lost_reason(&self) -> &'static str {
        LOST_REASON
    }

    fn gave_up_reason(&self) -> &'static str {
        GAVE_UP_REASON
    }
}

/// The error for an upgrade (or a policy close) that was refused. A scope refusal marks the sign-in.
async fn refusal<K: LiveTokens>(why: Failure, status: u16, issued: &Issued, tokens: &K, cfg: &Config) -> AiError {
    match why {
        Failure::Unauthorized => AiError::Unauthorized,
        Failure::Scope => {
            tokens.mark_needs_sign_in(issued, SCOPE_REASON.into()).await;
            AiError::ScopeRefused
        }
        Failure::Permission => AiError::NoVertexAccess { project: cfg.project.clone() },
        Failure::NotFound => AiError::ModelNotServed,
        Failure::Retryable => AiError::Http(status, String::new()),
        Failure::Other(s, word) => AiError::Http(s, word),
    }
}

/// How long the dial, and then the setup frame's send, may each take. The wait for `setupComplete` has its own limit.
pub(super) const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// What a policy close (1008) before `setupComplete` says is wrong, read from its reason.
#[derive(Debug, PartialEq, Eq)]
enum PolicyClass {
    Scope,
    ModelNotServed,
    Permission,
    /// None of those: Google's status word if the reason has one (the text itself can echo the request).
    Other(String),
}

fn policy_class(reason: &str) -> PolicyClass {
    if classify(403, reason) == Failure::Scope {
        return PolicyClass::Scope;
    }
    let lower = reason.to_lowercase();
    if ["not found", "not supported", "not served", "unsupported"].iter().any(|w| lower.contains(w)) {
        PolicyClass::ModelNotServed
    } else if lower.contains("permission") || lower.contains("denied") {
        PolicyClass::Permission
    } else {
        let word = reason.split(|c: char| !(c.is_ascii_uppercase() || c == '_')).find(|w| w.len() >= 4 && w.contains(|c: char| c.is_ascii_uppercase()));
        PolicyClass::Other(word.unwrap_or("").to_string())
    }
}

/// What ended the wait for `setupComplete`.
enum SetupEnd {
    /// A policy close, with the reason it gave.
    Policy(String),
    Dead,
}

/// One connect: a token, the upgrade (with the 401 rule), the setup, and the wait for `setupComplete`.
pub(super) async fn open_session<D: Dial, K: LiveTokens>(dial: &D, tokens: &K, cfg: &Config, lang: &str) -> Result<Opened<D>, AiError> {
    let mut issued = tokens.token(false).await?;
    let url = cfg.live_url();
    let mut refreshed = false;
    let (mut sink, mut stream) = loop {
        // The dial has no limit of its own (TCP, TLS and the upgrade), so a middlebox that never answers would hold a
        // Start for ever and leave a reconnect "connecting" with no backoff.
        match timeout(CONNECT_TIMEOUT, dial.dial(url, &issued.token)).await.map_err(|_| AiError::Timeout)? {
            Ok(pair) => break pair,
            Err(DialError::Failed) => return Err(AiError::Network),
            Err(DialError::Refused { status, body }) => match classify(status, &body) {
                Failure::Unauthorized if !refreshed => {
                    refreshed = true;
                    issued = tokens.token(true).await?;
                }
                other => return Err(refusal(other, status, &issued, tokens, cfg).await),
            },
        }
    };
    match timeout(CONNECT_TIMEOUT, sink.send(setup_frame(&cfg.live_model(), lang))).await {
        Ok(Ok(())) => {}
        Ok(Err(_)) => return Err(AiError::Network),
        Err(_) => return Err(AiError::Timeout),
    }
    let waited = timeout(Duration::from_millis(SETUP_TIMEOUT_MS), async {
        loop {
            match stream.next().await {
                Some(Ok(Inbound::Text(raw))) if parse(&raw) == ServerMsg::SetupComplete => return Ok(()),
                Some(Ok(Inbound::Text(_))) => {}
                Some(Ok(Inbound::Close { code: Some(1008), reason })) => return Err(SetupEnd::Policy(reason)),
                Some(Ok(Inbound::Close { .. })) | Some(Err(_)) | None => return Err(SetupEnd::Dead),
            }
        }
    })
    .await;
    match waited {
        Ok(Ok(())) => Ok(Opened { sink, stream }),
        Ok(Err(SetupEnd::Policy(reason))) => Err(match policy_class(&reason) {
            PolicyClass::Scope => refusal(Failure::Scope, 403, &issued, tokens, cfg).await,
            PolicyClass::ModelNotServed => AiError::LiveModelNotServed,
            PolicyClass::Permission => AiError::NoVertexAccess { project: cfg.project.clone() },
            PolicyClass::Other(word) => AiError::LiveRefused(word),
        }),
        Ok(Err(SetupEnd::Dead)) => Err(AiError::Network),
        Err(_) => Err(AiError::Timeout),
    }
}

/// Opens every side, forcing one token refresh first. Fails as a whole if any side fails.
pub(crate) async fn start<D: Dial, K: LiveTokens>(
    dial: Arc<D>,
    tokens: Arc<K>,
    cfg: Config,
    legs: &[LegRequest],
    emit: Arc<dyn Emit>,
    trace: Tracer,
) -> Result<LiveHandle, AiError> {
    live::start(cfg, dial, tokens, legs, emit, trace).await
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::sync::Mutex;

    use serde_json::json;

    use super::*;
    use tokio::sync::mpsc;
    use tokio::time::Instant;

    use crate::ai::live_machine::STOP_FINAL_WAIT;
    use crate::ai::live_socket::{SocketError, TungsteniteDial};
    use crate::ai::live::{Control, Kind, Leg, LiveEvent};
    use crate::ai::rms::SPEECH_RMS;
    use crate::calendar::lock;
    use crate::login::AccessDenied;

    const PROJECT: &str = "acme-ai-1";
    const EMAIL: &str = "ann@example.test";
    const SCOPE_BODY: &str = r#"{"error":{"code":403,"message":"Request had insufficient authentication scopes.","status":"PERMISSION_DENIED","details":[{"reason":"ACCESS_TOKEN_SCOPE_INSUFFICIENT"}]}}"#;
    const PERMISSION_BODY: &str = r#"{"error":{"code":403,"message":"Permission 'aiplatform.endpoints.predict' denied","status":"PERMISSION_DENIED","details":[{"reason":"IAM_PERMISSION_DENIED"}]}}"#;
    const WORDS: &str = "SECRETWORDS spoken here";

    // ---- the fakes

    type Item = Result<Inbound, SocketError>;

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
        fn interim(&self, text: &str) {
            self.say(&json!({"serverContent": {"interimInputTranscription": {"text": text}}}).to_string());
        }
        fn fin(&self, text: &str) {
            self.say(&json!({"serverContent": {"inputTranscription": {"text": text}}}).to_string());
        }
        fn go_away(&self) {
            self.say(r#"{"goAway":{"timeLeft":"50s"}}"#);
        }
        fn close_with(&self, code: u16, reason: &str) {
            let _ = self.to_client.send(Ok(Inbound::Close { code: Some(code), reason: reason.into() }));
        }
        fn fail(&self) {
            let _ = self.to_client.send(Err(SocketError));
        }
        fn frames(&self) -> Vec<String> {
            lock(&self.sent).clone()
        }
        fn audio_frames(&self) -> usize {
            self.frames().iter().filter(|f| f.contains("\"audio\"")).count()
        }
        fn stream_ends(&self) -> usize {
            self.frames().iter().filter(|f| f.contains("audioStreamEnd")).count()
        }
        fn is_closed(&self) -> bool {
            self.closed.load(Ordering::SeqCst)
        }
        /// The client dropped its reading half: the socket is gone, closed or not.
        fn dropped(&self) -> bool {
            self.to_client.is_closed()
        }
    }

    #[derive(Clone, Copy)]
    enum Mode {
        Normal,
        /// Every send after the setup takes this long.
        Slow(u64),
        /// Every send after the setup never finishes.
        Stall,
        /// Even the setup frame's send never finishes.
        StallSetup,
    }

    struct FakeSink {
        sent: Arc<Mutex<Vec<String>>>,
        closed: Arc<AtomicBool>,
        auto_setup: bool,
        mode: Mode,
        to_client: mpsc::UnboundedSender<Item>,
    }

    impl WsSink for FakeSink {
        async fn send(&mut self, text: String) -> Result<(), SocketError> {
            let is_setup = text.starts_with("{\"setup\"");
            if is_setup && matches!(self.mode, Mode::StallSetup) {
                std::future::pending::<()>().await;
            }
            if !is_setup {
                match self.mode {
                    Mode::Normal | Mode::StallSetup => {}
                    Mode::Slow(ms) => tokio::time::sleep(Duration::from_millis(ms)).await,
                    Mode::Stall => std::future::pending::<()>().await,
                }
            }
            lock(&self.sent).push(text);
            if is_setup && self.auto_setup {
                let _ = self.to_client.send(Ok(Inbound::Text(r#"{"setupComplete":{}}"#.into())));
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
        /// The socket opens; with `setup` the vendor answers the setup frame.
        Up { setup: bool },
        Refused(u16, &'static str),
        Failed,
        /// The socket opens and the setup is answered; every later send is this slow.
        Slow(u64),
        /// The socket opens and the setup is answered; every later send never finishes.
        Stalled,
        /// The dial never answers.
        Hang,
        /// The socket opens but the setup frame's send never finishes.
        SetupStalled,
        /// The dial waits for the gate, then opens normally.
        Gate(Arc<tokio::sync::Notify>),
    }

    #[derive(Default)]
    struct FakeDial {
        plans: Mutex<VecDeque<Plan>>,
        /// The token of every dial, and the url.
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
            let plan = lock(&self.plans).pop_front().unwrap_or(Plan::Up { setup: true });
            let (auto_setup, mode) = match plan {
                Plan::Up { setup } => (setup, Mode::Normal),
                Plan::Slow(ms) => (true, Mode::Slow(ms)),
                Plan::Stalled => (true, Mode::Stall),
                Plan::Hang => std::future::pending().await,
                Plan::SetupStalled => (true, Mode::StallSetup),
                Plan::Gate(gate) => {
                    gate.notified().await;
                    (true, Mode::Normal)
                }
                Plan::Refused(status, body) => return Err(DialError::Refused { status, body: body.into() }),
                Plan::Failed => return Err(DialError::Failed),
            };
            let (tx, rx) = mpsc::unbounded_channel();
            let (sent, closed) = (Arc::new(Mutex::new(vec![])), Arc::new(AtomicBool::new(false)));
            lock(&self.servers).push(Arc::new(Server { to_client: tx.clone(), sent: sent.clone(), closed: closed.clone() }));
            Ok((FakeSink { sent, closed, auto_setup, mode, to_client: tx }, FakeStream(rx)))
        }
    }

    #[derive(Default)]
    struct FakeTokens {
        asked: Mutex<Vec<bool>>,
        marks: Mutex<Vec<(String, String)>>,
        denied: Mutex<Option<AccessDenied>>,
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
        async fn mark_needs_sign_in(&self, issued: &Issued, reason: String) {
            lock(&self.marks).push((issued.email.clone(), reason));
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
        fn all(&self) -> Vec<LiveEvent> {
            lock(&self.0).clone()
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

    fn leg(l: Leg, lang: &str) -> LegRequest {
        LegRequest { leg: l, lang: lang.into() }
    }

    impl Rig {
        async fn start(&self, legs: &[LegRequest]) -> Result<LiveHandle, AiError> {
            let traces = self.traces.clone();
            let tracer: Tracer = Arc::new(move |l| lock(&traces).push(l));
            start(self.dial.clone(), self.tokens.clone(), Config { project: PROJECT.into() }, legs, self.rec.clone(), tracer).await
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
        }
        settle().await;
    }

    // ---- start

    #[tokio::test(start_paused = true)]
    async fn start_opens_the_socket_with_the_bearer_the_setup_and_waits_for_setup_complete() {
        let r = rig();
        let h = r.start(&[leg(Leg::You, "no")]).await.expect("started");
        let dials = lock(&r.dial.dials).clone();
        assert_eq!(dials.len(), 1);
        assert_eq!(dials[0].0, "wss://aiplatform.eu.rep.googleapis.com/ws/google.cloud.aiplatform.v1beta1.LlmBidiService/BidiGenerateContent");
        let first = r.dial.server(0).frames().remove(0);
        let v: serde_json::Value = serde_json::from_str(&first).unwrap();
        assert_eq!(v["setup"]["model"], "projects/acme-ai-1/locations/eu/publishers/google/models/gemini-3.5-transcribe-live");
        assert_eq!(v["setup"]["inputAudioTranscription"]["languageCodes"], json!(["nb-NO"]));
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn start_always_forces_one_refresh_before_the_first_socket_and_never_a_second() {
        let r = rig();
        let h = r.start_both().await;
        let asked = r.tokens.asked();
        assert_eq!(asked[0], true, "the first ask is the forced one: {asked:?}");
        assert_eq!(asked.iter().filter(|f| **f).count(), 1, "one forced refresh in all: {asked:?}");
        assert_eq!(asked.len(), 3, "the forced one, then one ordinary ask per side: {asked:?}");
        assert_eq!(r.dial.server_count(), 2);
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn start_with_a_dead_sign_in_is_refused_before_any_socket_opens() {
        let r = rig();
        r.tokens.deny(Some(AccessDenied::NeedsSignIn));
        let e = r.start(&[leg(Leg::You, "no")]).await.err().expect("refused");
        assert_eq!(e, AiError::Access(AccessDenied::NeedsSignIn));
        assert_eq!(e.message(), "Sign in again in Settings to use AI");
        assert!(lock(&r.dial.dials).is_empty(), "no socket was opened");
        assert_eq!(r.tokens.asked(), vec![true]);
        r.tokens.deny(Some(AccessDenied::NotSignedIn));
        assert_eq!(r.start(&[leg(Leg::You, "no")]).await.err(), Some(AiError::Access(AccessDenied::NotSignedIn)));
        assert!(lock(&r.dial.dials).is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_403_for_scope_on_the_upgrade_fails_start_with_the_scope_reason_and_marks_the_sign_in() {
        let r = rig();
        r.dial.plan(Plan::Refused(403, SCOPE_BODY));
        let e = r.start(&[leg(Leg::You, "no")]).await.err().expect("fails");
        assert_eq!(e, AiError::ScopeRefused);
        assert_eq!(e.message(), "Google Cloud access was not allowed — sign in again and allow it");
        assert_eq!(*lock(&r.tokens.marks), vec![(EMAIL.to_string(), "Google Cloud access was not allowed — sign in again and allow it".to_string())]);
        assert_eq!(r.dial.server_count(), 0, "no session, so no audio");
    }

    #[tokio::test(start_paused = true)]
    async fn a_policy_close_before_setup_complete_is_classified_the_same_way() {
        let r = rig();
        r.dial.plan(Plan::Up { setup: false });
        let (dial, tokens) = (r.dial.clone(), r.tokens.clone());
        let starting = tokio::spawn({
            let r = r.clone();
            async move { r.start(&[leg(Leg::You, "no")]).await.err() }
        });
        settle().await;
        dial.server(0).close_with(1008, "Request had insufficient authentication scopes.");
        assert_eq!(starting.await.unwrap(), Some(AiError::ScopeRefused));
        assert_eq!(*lock(&tokens.marks), vec![(EMAIL.to_string(), SCOPE_REASON.to_string())]);

        // A policy close for any other reason is a permission refusal: the sign-in is not touched.
        let r = rig();
        r.dial.plan(Plan::Up { setup: false });
        let (dial, tokens) = (r.dial.clone(), r.tokens.clone());
        let starting = tokio::spawn({
            let r = r.clone();
            async move { r.start(&[leg(Leg::You, "no")]).await.err() }
        });
        settle().await;
        dial.server(0).close_with(1008, "Permission 'aiplatform.endpoints.predict' denied");
        let e = starting.await.unwrap().expect("fails");
        assert_eq!(e, AiError::NoVertexAccess { project: PROJECT.into() });
        assert!(lock(&tokens.marks).is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_403_for_permission_names_the_project_and_leaves_the_sign_in_alone() {
        let r = rig();
        r.dial.plan(Plan::Refused(403, PERMISSION_BODY));
        let e = r.start(&[leg(Leg::You, "no")]).await.err().expect("fails");
        assert_eq!(e.message(), "No Vertex AI access on project acme-ai-1");
        assert!(lock(&r.tokens.marks).is_empty(), "the sign-in stays signed in");
    }

    #[tokio::test(start_paused = true)]
    async fn a_401_on_the_upgrade_gets_one_forced_refresh_and_one_retry() {
        let r = rig();
        r.dial.plan(Plan::Refused(401, ""));
        let h = r.start(&[leg(Leg::You, "no")]).await.expect("the retry works");
        assert_eq!(r.tokens.asked(), vec![true, false, true], "Start's own, the ordinary one, the one refresh after the 401");
        assert_eq!(r.dial.tokens_dialled(), vec!["tok2".to_string(), "tok3".to_string()], "the retry carries the new token");
        h.stop().await;

        // A second 401 is an error, not a loop.
        let r = rig();
        r.dial.plan(Plan::Refused(401, ""));
        r.dial.plan(Plan::Refused(401, ""));
        let e = r.start(&[leg(Leg::You, "no")]).await.err().expect("fails");
        assert_eq!(e, AiError::Unauthorized);
        assert_eq!(r.dial.tokens_dialled().len(), 2, "one retry, no more");
    }

    #[tokio::test(start_paused = true)]
    async fn other_failures_of_the_upgrade_and_the_setup_are_errors_before_any_audio() {
        let r = rig();
        r.dial.plan(Plan::Refused(404, ""));
        assert_eq!(r.start(&[leg(Leg::You, "no")]).await.err(), Some(AiError::ModelNotServed));
        r.dial.plan(Plan::Refused(500, r#"{"error":{"status":"INTERNAL"}}"#));
        assert_eq!(r.start(&[leg(Leg::You, "no")]).await.err(), Some(AiError::Http(500, "INTERNAL".into())));
        r.dial.plan(Plan::Failed);
        assert_eq!(r.start(&[leg(Leg::You, "no")]).await.err(), Some(AiError::Network));
    }

    #[tokio::test(start_paused = true)]
    async fn a_setup_that_is_not_answered_in_ten_seconds_fails_start_with_a_timeout() {
        let r = rig();
        r.dial.plan(Plan::Up { setup: false });
        let started = Instant::now();
        let e = r.start(&[leg(Leg::You, "no")]).await.err().expect("fails");
        assert_eq!(e, AiError::Timeout);
        assert_eq!(started.elapsed(), Duration::from_millis(SETUP_TIMEOUT_MS));
    }

    #[tokio::test(start_paused = true)]
    async fn the_whole_start_fails_if_one_side_fails_and_nothing_is_left_running() {
        let r = rig();
        r.dial.plan(Plan::Up { setup: true });
        r.dial.plan(Plan::Refused(403, PERMISSION_BODY));
        let e = r.start_both_result().await.err().expect("fails");
        assert_eq!(e.message(), "No Vertex AI access on project acme-ai-1");
        advance(5000).await;
        assert!(r.rec.all().is_empty(), "no side is running");
        assert_eq!(r.dial.server_count(), 1);
        assert!(r.dial.server(0).dropped(), "the side that did open had its socket dropped");
    }

    impl Rig {
        async fn start_both_result(&self) -> Result<LiveHandle, AiError> {
            self.start(&[leg(Leg::You, "no"), leg(Leg::Them, "en")]).await
        }
    }

    // ---- running

    #[tokio::test(start_paused = true)]
    async fn interims_and_finals_reach_the_side_that_heard_them() {
        let r = rig();
        let h = r.start_both().await;
        r.dial.server(0).interim("hei ver");
        r.dial.server(0).fin("hei verden.");
        r.dial.server(1).interim("hello");
        r.dial.server(1).fin("hello world.");
        r.dial.server(1).say(r#"{"serverContent":{"turnComplete":true}}"#);
        r.dial.server(0).interim("");
        settle().await;
        assert_eq!(r.rec.of(Leg::You), vec![(Kind::Interim, "hei ver".into()), (Kind::Final, "hei verden.".into())]);
        assert_eq!(r.rec.of(Leg::Them), vec![(Kind::Interim, "hello".into()), (Kind::Final, "hello world.".into())]);
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn audio_is_sent_as_frames_in_order_and_a_quiet_gap_after_speech_sends_the_stream_end() {
        let r = rig();
        let h = r.start_you().await;
        push(&h, Leg::You, loud(), 3).await;
        assert_eq!(r.dial.server(0).audio_frames(), 3);
        assert_eq!(r.dial.server(0).stream_ends(), 0);
        push(&h, Leg::You, quiet(), 4).await; // 400 ms of quiet: past the 350 ms
        let frames = r.dial.server(0).frames();
        let last_audio = frames.iter().rposition(|f| f.contains("\"audio\"")).unwrap();
        let end = frames.iter().position(|f| f.contains("audioStreamEnd")).expect("flushed");
        assert!(end > frames.iter().position(|f| f.contains("\"audio\"")).unwrap());
        assert_eq!(end, last_audio + 1, "the flush comes right after the parcel that caused it, and no audio after it");
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_rotation_at_510_seconds_closes_the_session_and_reconnects_with_a_new_token() {
        let r = rig();
        let h = r.start_you().await;
        assert_eq!(r.dial.server_count(), 1);
        advance(509_000).await;
        assert_eq!(r.dial.server_count(), 1, "not yet");
        advance(2000).await;
        assert_eq!(r.dial.server_count(), 2, "the successor is open");
        assert!(r.dial.server(0).is_closed(), "the old session was closed");
        let tokens = r.dial.tokens_dialled();
        assert_eq!(tokens.len(), 2);
        assert_ne!(tokens[0], tokens[1], "a new token for the new session: {tokens:?}");
        assert_eq!(tokens[1], "tok3", "tok1 was Start's own refresh, tok2 the first connect, tok3 the reconnect");
        assert!(r.rec.kinds(Leg::You).is_empty(), "a rotation is clean: nothing is shown");
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_go_away_flushes_keeps_reading_through_the_drain_then_rotates() {
        let r = rig();
        let h = r.start_you().await;
        push(&h, Leg::You, loud(), 3).await;
        r.dial.server(0).go_away();
        settle().await;
        assert_eq!(r.dial.server(0).stream_ends(), 1, "goAway flushes first");
        assert!(!r.dial.server(0).is_closed(), "the drain: the reader keeps reading");
        advance(500).await;
        assert_eq!(lock(&r.dial.dials).len(), 1, "no successor is opened by the rotation itself, only by its Reconnect");
        r.dial.server(0).fin("the last words.");
        r.dial.server(0).fin("a late one.");
        settle().await;
        assert_eq!(r.rec.of(Leg::You), vec![(Kind::Final, "the last words.".into())], "a final that arrives after the goAway is delivered; the drain ends on the first, and a message of the closed session is not");
        assert!(r.dial.server(0).is_closed(), "the first final ends the drain early");
        assert_eq!(r.dial.server_count(), 2, "and the successor opens");
        assert!(r.rec.kinds(Leg::You).iter().all(|k| *k != Kind::Degraded));
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_drain_that_gets_no_final_ends_after_a_second() {
        let r = rig();
        let h = r.start_you().await;
        push(&h, Leg::You, loud(), 3).await;
        r.dial.server(0).go_away();
        settle().await;
        advance(900).await;
        assert!(!r.dial.server(0).is_closed());
        advance(200).await;
        assert!(r.dial.server(0).is_closed(), "TEARDOWN_DRAIN is 1 s");
        assert_eq!(r.dial.server_count(), 2);
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn audio_held_across_a_rotation_drain_reaches_the_next_session_and_not_the_closing_one() {
        let r = rig();
        let h = r.start_you().await;
        push(&h, Leg::You, loud(), 2).await;
        r.dial.server(0).go_away();
        settle().await;
        let before = r.dial.server(0).audio_frames();
        push(&h, Leg::You, loud(), 3).await; // during the drain
        assert_eq!(r.dial.server(0).audio_frames(), before, "nothing goes to the session that is closing");
        r.dial.server(0).fin("done.");
        settle().await;
        assert_eq!(r.dial.server_count(), 2);
        assert_eq!(r.dial.server(1).audio_frames(), 3, "the three held parcels went to the successor");
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn the_stop_flush_delivers_the_last_final_then_closes() {
        let r = rig();
        let h = r.start_you().await;
        push(&h, Leg::You, loud(), 3).await;
        let server = r.dial.server(0);
        let stopping = tokio::spawn(h.stop());
        settle().await;
        assert_eq!(server.stream_ends(), 1, "stop flushes");
        assert!(!server.is_closed(), "and waits for the last finals");
        advance(700).await;
        server.fin("the very last words.");
        stopping.await.unwrap();
        assert_eq!(r.rec.of(Leg::You), vec![(Kind::Final, "the very last words.".into()), (Kind::Closed, String::new())]);
        assert!(server.is_closed());
    }

    #[tokio::test(start_paused = true)]
    async fn the_stop_wait_is_at_most_a_second_and_a_half() {
        let r = rig();
        let h = r.start_you().await;
        push(&h, Leg::You, loud(), 3).await;
        let started = Instant::now();
        h.stop().await;
        assert_eq!(started.elapsed(), STOP_FINAL_WAIT_STD);
        assert!(r.dial.server(0).is_closed());
        assert_eq!(r.rec.kinds(Leg::You), vec![Kind::Closed]);
    }

    const STOP_FINAL_WAIT_STD: Duration = Duration::from_millis(STOP_FINAL_WAIT);

    #[tokio::test(start_paused = true)]
    async fn a_stop_with_no_speech_since_the_last_flush_closes_at_once_and_closes_every_side() {
        let r = rig();
        let h = r.start_both().await;
        let started = Instant::now();
        h.stop().await;
        assert_eq!(started.elapsed(), Duration::ZERO);
        assert!(r.dial.server(0).is_closed() && r.dial.server(1).is_closed());
        assert_eq!(r.rec.kinds(Leg::You), vec![Kind::Closed]);
        assert_eq!(r.rec.kinds(Leg::Them), vec![Kind::Closed]);
    }

    #[tokio::test(start_paused = true)]
    async fn audio_that_is_still_queued_when_stop_comes_is_sent_before_the_flush() {
        let r = rig();
        let h = r.start_you().await;
        settle().await; // the task is waiting for something to happen
        let ctl = h.control();
        for _ in 0..4 {
            h.push(Leg::You, loud()).unwrap();
        }
        ctl.send(Control::Stop).unwrap(); // before the task has run: the audio and the stop are ready together
        let server = r.dial.server(0);
        let stopping = tokio::spawn(h.stop());
        settle().await;
        let frames = server.frames();
        assert_eq!(server.audio_frames(), 4);
        assert!(frames.last().unwrap().contains("audioStreamEnd"), "the flush is the last frame: {} frames", frames.len());
        advance(2000).await;
        stopping.await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn a_stop_while_a_reconnect_is_in_flight_does_not_wait_for_it() {
        let r = rig();
        let h = r.start_you().await;
        advance(2000).await;
        r.dial.plan(Plan::Up { setup: false }); // the reconnect hangs in setup
        r.dial.server(0).fail();
        settle().await;
        assert_eq!(r.dial.server_count(), 2, "the reconnect is in flight");
        let started = Instant::now();
        h.stop().await;
        assert_eq!(started.elapsed(), Duration::ZERO);
        advance(30_000).await;
        assert_eq!(r.dial.server_count(), 2, "and nothing else is opened");
        assert_eq!(r.rec.kinds(Leg::You), vec![Kind::Degraded, Kind::Closed]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_side_that_is_already_down_learns_why_when_the_reconnect_finds_no_token() {
        let r = rig();
        let h = r.start_you().await;
        advance(2000).await;
        r.tokens.deny(Some(AccessDenied::NotSignedIn));
        r.dial.server(0).fail();
        settle().await;
        assert_eq!(
            r.rec.of(Leg::You),
            vec![(Kind::Degraded, "Lost the connection to Google. Trying again".to_string()), (Kind::Degraded, "Sign in in Settings to use AI".to_string())]
        );
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn nothing_reconnects_after_stop() {
        let r = rig();
        let h = r.start_you().await;
        h.stop().await;
        advance(30_000).await;
        assert_eq!(r.dial.server_count(), 1);
    }

    // ---- reconnects and the ladder

    #[tokio::test(start_paused = true)]
    async fn a_session_that_dies_degrades_the_side_and_the_reconnect_recovers_it() {
        let r = rig();
        let h = r.start_you().await;
        advance(2000).await;
        r.dial.server(0).fail();
        settle().await;
        assert_eq!(r.dial.server_count(), 2, "the first wait is 0 s");
        assert_eq!(r.rec.kinds(Leg::You), vec![Kind::Degraded, Kind::Recovered]);
        assert_eq!(r.rec.of(Leg::You)[0].1, "Lost the connection to Google. Trying again");
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_reconnect_is_opened_only_on_the_reconnect_action_and_after_its_wait() {
        let r = rig();
        let h = r.start_you().await;
        r.dial.plan(Plan::Failed); // the first reconnect fails; the next wait is 1 s
        advance(2000).await;
        r.dial.server(0).fail();
        settle().await;
        assert_eq!(lock(&r.dial.dials).len(), 2, "the immediate attempt (0 s), which failed");
        advance(900).await;
        assert_eq!(lock(&r.dial.dials).len(), 2, "not before the 1 s wait is over");
        advance(200).await;
        assert_eq!(lock(&r.dial.dials).len(), 3);
        assert_eq!(r.dial.server_count(), 2);
        // A rotation opens exactly one successor, not one on `Rotate` and one on `Reconnect`.
        advance(512_000).await;
        assert_eq!(lock(&r.dial.dials).len(), 4);
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn giving_up_emits_degraded_with_its_own_reason_and_stops_trying() {
        let r = rig();
        let h = r.start_you().await;
        for _ in 0..8 {
            r.dial.plan(Plan::Failed);
        }
        advance(2000).await;
        r.dial.server(0).fail();
        advance(100_000).await;
        // The first death plus six slots: 7 dials in all (the first session, then 0, 1, 2, 4, 8, 16 s).
        assert_eq!(lock(&r.dial.dials).len(), 1 + 6);
        let events = r.rec.of(Leg::You);
        assert_eq!(events.first(), Some(&(Kind::Degraded, "Lost the connection to Google. Trying again".to_string())));
        assert_eq!(events.last(), Some(&(Kind::Degraded, "Could not reconnect to Google. Stop and start the meeting again".to_string())));
        advance(200_000).await;
        assert_eq!(lock(&r.dial.dials).len(), 1 + 6, "it stays down");
        h.stop().await;
        assert_eq!(r.rec.kinds(Leg::You).last(), Some(&Kind::Closed));
    }

    #[tokio::test(start_paused = true)]
    async fn no_token_on_a_reconnect_degrades_the_side_with_the_reason_and_the_sign_in_resumes_it() {
        let r = rig();
        let h = r.start_you().await;
        r.tokens.deny(Some(AccessDenied::NeedsSignIn));
        advance(511_000).await; // the rotation's reconnect finds no token
        assert_eq!(r.rec.of(Leg::You), vec![(Kind::Degraded, "Sign in again in Settings to use AI".to_string())]);
        assert_eq!(r.dial.server_count(), 1, "no socket was opened without a token");
        let asked_before = r.tokens.asked().len();
        advance(120_000).await;
        assert_eq!(r.tokens.asked().len(), asked_before, "waiting spends nothing: no retries while the sign-in is dead");
        assert_eq!(r.rec.kinds(Leg::You), vec![Kind::Degraded], "and says nothing more");

        r.tokens.deny(None);
        h.control().send(Control::SignedIn).unwrap();
        settle().await;
        assert_eq!(r.dial.server_count(), 2, "the sign-in coming back reconnects at once");
        assert_eq!(r.rec.kinds(Leg::You), vec![Kind::Degraded, Kind::Recovered]);
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_sign_in_that_comes_back_while_nothing_waits_does_nothing() {
        let r = rig();
        let h = r.start_both().await;
        h.control().send(Control::SignedIn).unwrap();
        settle().await;
        assert_eq!(r.dial.server_count(), 2, "no second socket for a side that is up");
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_scope_refusal_on_a_reconnect_marks_the_sign_in_and_waits_for_it() {
        let r = rig();
        let h = r.start_you().await;
        r.dial.plan(Plan::Refused(403, SCOPE_BODY));
        advance(511_000).await;
        assert_eq!(lock(&r.tokens.marks).len(), 1);
        assert_eq!(r.rec.of(Leg::You), vec![(Kind::Degraded, SCOPE_REASON.to_string())]);
        h.stop().await;
    }

    // ---- the sides are independent, and the watchdog's veto reads the other side

    #[tokio::test(start_paused = true)]
    async fn a_side_that_dies_leaves_the_other_running() {
        let r = rig();
        let h = r.start_both().await;
        advance(2000).await;
        r.dial.server(0).fail();
        settle().await;
        r.dial.server(1).fin("still here.");
        settle().await;
        assert_eq!(r.rec.kinds(Leg::Them), vec![Kind::Final]);
        assert!(r.rec.kinds(Leg::You).contains(&Kind::Degraded));
        h.stop().await;
    }

    /// 10 parcels a second of speech on the given sides, for `secs` seconds.
    async fn speak(h: &LiveHandle, sides: &[Leg], secs: u64) {
        for _ in 0..secs * 10 {
            for l in sides {
                h.push(*l, loud()).unwrap();
            }
            advance(100).await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_watchdog_restarts_a_silent_side_but_the_other_sides_text_holds_it_back() {
        // Speech in and nothing out for more than 30 s: restart. The other side's recent text vetoes it.
        let r = rig();
        let h = r.start_both().await;
        speak(&h, &[Leg::You, Leg::Them], 25).await;
        r.dial.server(1).fin("the other side is alive.");
        settle().await;
        speak(&h, &[Leg::You, Leg::Them], 12).await; // past 30 s without a message on "you"
        assert_eq!(r.dial.server_count(), 2, "vetoed: the other side produced text a moment ago");
        assert!(!r.dial.server(0).is_closed());
        h.stop().await;

        let r = rig();
        let h = r.start_both().await;
        speak(&h, &[Leg::You], 36).await;
        advance(2000).await;
        assert!(r.dial.server(0).is_closed(), "no text anywhere: the silent side is restarted");
        assert!(!r.dial.server(1).is_closed(), "and the quiet side is not");
        assert_eq!(r.dial.server_count(), 3);
        h.stop().await;
    }

    // ---- bounds: the dial, a slow or stalled uplink

    #[tokio::test(start_paused = true)]
    async fn a_dial_that_never_answers_fails_start_after_the_connect_timeout() {
        let r = rig();
        r.dial.plan(Plan::Hang);
        let started = Instant::now();
        let e = r.start(&[leg(Leg::You, "no")]).await.err().expect("fails");
        assert_eq!(e, AiError::Timeout);
        assert_eq!(started.elapsed(), CONNECT_TIMEOUT);
        assert_eq!(CONNECT_TIMEOUT, Duration::from_secs(10));
    }

    #[tokio::test(start_paused = true)]
    async fn a_reconnect_that_hangs_is_one_failed_attempt_and_the_ladder_goes_on() {
        let r = rig();
        let h = r.start_you().await;
        advance(2000).await;
        r.dial.plan(Plan::Hang);
        r.dial.server(0).fail();
        settle().await;
        assert_eq!(lock(&r.dial.dials).len(), 2, "the immediate attempt hangs");
        advance(9000).await;
        assert_eq!(lock(&r.dial.dials).len(), 2);
        advance(1500).await; // 10 s: the attempt fails; the next slot waits 1 s
        assert_eq!(lock(&r.dial.dials).len(), 2, "not before the wait");
        advance(1000).await;
        assert_eq!(lock(&r.dial.dials).len(), 3, "the next attempt follows its wait");
        assert_eq!(r.rec.kinds(Leg::You), vec![Kind::Degraded, Kind::Recovered]);
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_send_that_never_finishes_ends_the_session_after_ten_seconds_and_the_unsent_audio_goes_on() {
        let r = rig();
        r.dial.plan(Plan::Stalled);
        let h = r.start_you().await;
        for _ in 0..30 {
            h.push(Leg::You, loud()).unwrap();
        }
        settle().await;
        advance(9000).await;
        assert_eq!(r.dial.server_count(), 1, "not before the limit");
        assert!(r.rec.kinds(Leg::You).is_empty());
        advance(2000).await;
        assert_eq!(r.rec.kinds(Leg::You), vec![Kind::Degraded, Kind::Recovered], "the send timeout ended the session and a reconnect followed");
        assert_eq!(r.dial.server_count(), 2);
        let on_the_new_one = r.dial.server(1).audio_frames();
        assert!(on_the_new_one >= 20, "audio that was not sent stayed in the queue and went to the next session: {on_the_new_one}");
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_slow_uplink_backs_up_into_the_drop_oldest_queue_and_memory_stays_bounded() {
        let r = rig();
        r.dial.plan(Plan::Slow(1000)); // a second per parcel: a tenth of the speed needed
        let h = r.start_you().await;
        for _ in 0..300 {
            h.push(Leg::You, loud()).unwrap();
            advance(100).await;
        }
        assert_eq!(h.queued(Leg::You), crate::ai::live::QUEUE_CAP, "the queue is full and holds no more");
        let sent = r.dial.server(0).audio_frames();
        assert!(sent <= 31, "the writer went at its own pace: {sent}");
        assert!(r.rec.kinds(Leg::You).is_empty(), "a slow socket is not a dead one");
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn an_organic_close_after_a_long_run_reconnects_quietly_and_a_failure_code_shows_degraded() {
        let r = rig();
        let h = r.start_you().await;
        advance(61_000).await;
        r.dial.server(0).close_with(1000, "");
        settle().await;
        assert_eq!(r.dial.server_count(), 2, "reconnected");
        assert!(r.rec.kinds(Leg::You).is_empty(), "an orderly close is not an incident");
        advance(61_000).await;
        r.dial.server(1).close_with(1011, "internal");
        settle().await;
        assert_eq!(r.dial.server_count(), 3);
        assert_eq!(r.rec.kinds(Leg::You), vec![Kind::Degraded, Kind::Recovered], "a failure code is one");
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_session_that_opens_after_the_stop_is_refused_and_the_stop_does_not_hang() {
        let r = rig();
        let h = r.start_both().await;
        push(&h, Leg::You, loud(), 3).await; // "you" will wait for its last final
        settle().await;
        let gate = Arc::new(tokio::sync::Notify::new());
        r.dial.plan(Plan::Gate(gate.clone()));
        advance(2000).await;
        r.dial.server(1).fail(); // "them" reconnects, held at the gate
        settle().await;
        let ctl = h.control();
        gate.notify_one(); // the connect finishes ahead of the stop in the owner's queue
        ctl.send(Control::Stop).unwrap();
        let stopped = tokio::time::timeout(Duration::from_secs(5), h.stop()).await;
        assert!(stopped.is_ok(), "the stop returned");
        assert_eq!(r.dial.server_count(), 3, "the reconnect did open");
        assert!(r.dial.server(2).dropped(), "and was refused: not adopted, not left open");
        assert_eq!(r.rec.kinds(Leg::Them).last(), Some(&Kind::Closed));
    }

    #[tokio::test(start_paused = true)]
    async fn a_setup_frame_that_cannot_be_sent_fails_start_after_the_connect_timeout() {
        let r = rig();
        r.dial.plan(Plan::SetupStalled);
        let started = Instant::now();
        assert_eq!(r.start(&[leg(Leg::You, "no")]).await.err(), Some(AiError::Timeout));
        assert_eq!(started.elapsed(), CONNECT_TIMEOUT);
    }

    #[tokio::test(start_paused = true)]
    async fn start_refuses_no_sides_and_the_same_side_twice_before_asking_anyone() {
        let r = rig();
        assert!(matches!(r.start(&[]).await.err(), Some(AiError::BadRequest(_))));
        assert!(matches!(r.start(&[leg(Leg::You, "no"), leg(Leg::You, "en")]).await.err(), Some(AiError::BadRequest(_))));
        assert!(r.tokens.asked().is_empty() && lock(&r.dial.dials).is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_burst_of_audio_goes_out_as_fast_as_the_writer_makes_room() {
        let r = rig();
        let h = r.start_you().await;
        settle().await;
        for _ in 0..50 {
            h.push(Leg::You, loud()).unwrap();
        }
        settle().await; // no time passes: only the writer's wake-ups move the rest
        assert_eq!(r.dial.server(0).audio_frames(), 50);
        assert_eq!(h.queued(Leg::You), 0);
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn audio_keeps_flowing_to_the_session_during_the_stop_wait() {
        let r = rig();
        let h = r.start_you().await;
        push(&h, Leg::You, loud(), 3).await;
        let server = r.dial.server(0);
        h.control().send(Control::Stop).unwrap();
        settle().await;
        assert!(!server.is_closed(), "waiting for the last final");
        assert_eq!(server.audio_frames(), 3);
        push(&h, Leg::You, loud(), 2).await; // the webview has not stopped sending yet
        assert_eq!(server.audio_frames(), 5, "not held, as a rotation's drain would hold it");
        advance(300).await;
        server.fin("done.");
        h.stop().await;
        assert!(server.is_closed());
    }

    // ---- the drain waits for every flush's final

    #[tokio::test(start_paused = true)]
    async fn two_finals_in_flight_at_a_teardown_are_both_delivered() {
        let r = rig();
        let h = r.start_you().await;
        push(&h, Leg::You, loud(), 3).await;
        push(&h, Leg::You, quiet(), 4).await; // the silence flush: segment A
        assert_eq!(r.dial.server(0).stream_ends(), 1);
        push(&h, Leg::You, loud(), 3).await; // segment B
        r.dial.server(0).go_away(); // flushes B
        settle().await;
        assert_eq!(r.dial.server(0).stream_ends(), 2);
        advance(200).await;
        r.dial.server(0).fin("A.");
        advance(200).await;
        assert!(!r.dial.server(0).is_closed(), "one flush is still waiting: the drain goes on");
        r.dial.server(0).fin("B.");
        settle().await;
        assert_eq!(r.rec.of(Leg::You), vec![(Kind::Final, "A.".into()), (Kind::Final, "B.".into())], "no final inside the window is dropped");
        assert!(r.dial.server(0).is_closed(), "and the drain ended when the last one came");
        assert_eq!(r.dial.server_count(), 2);
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_quick_stop_right_after_a_silence_flush_still_waits_for_that_final() {
        let r = rig();
        let h = r.start_you().await;
        push(&h, Leg::You, loud(), 3).await;
        push(&h, Leg::You, quiet(), 4).await; // the silence flush; no new speech after it
        assert_eq!(r.dial.server(0).stream_ends(), 1);
        let server = r.dial.server(0);
        let started = Instant::now();
        let stopping = tokio::spawn(h.stop());
        settle().await;
        assert_eq!(server.stream_ends(), 1, "no second flush: there was no new speech");
        assert!(!server.is_closed(), "but the final of the first is still on its way");
        advance(400).await;
        server.fin("the last sentence.");
        stopping.await.unwrap();
        assert_eq!(r.rec.of(Leg::You), vec![(Kind::Final, "the last sentence.".into()), (Kind::Closed, String::new())]);
        assert_eq!(started.elapsed(), Duration::from_millis(400), "ended on the final, not at the limit");
    }

    #[tokio::test(start_paused = true)]
    async fn a_stop_never_waits_longer_than_the_stop_wait_even_if_a_final_never_comes() {
        let r = rig();
        let h = r.start_you().await;
        push(&h, Leg::You, loud(), 3).await;
        push(&h, Leg::You, quiet(), 4).await;
        push(&h, Leg::You, loud(), 3).await;
        let started = Instant::now();
        h.stop().await;
        assert_eq!(started.elapsed(), STOP_FINAL_WAIT_STD, "two flushes, no finals: still the stop wait and no more");
    }

    #[tokio::test(start_paused = true)]
    async fn a_rotation_right_after_a_silence_flush_drains_for_its_final() {
        let r = rig();
        let h = r.start_you().await;
        push(&h, Leg::You, loud(), 3).await;
        push(&h, Leg::You, quiet(), 4).await; // the silence flush
        r.dial.server(0).go_away(); // no new speech: the machine sends no flush of its own
        settle().await;
        assert_eq!(r.dial.server(0).stream_ends(), 1);
        assert!(!r.dial.server(0).is_closed(), "the rotation waits for the final that is in flight");
        advance(300).await;
        r.dial.server(0).fin("that sentence.");
        settle().await;
        assert_eq!(r.rec.of(Leg::You), vec![(Kind::Final, "that sentence.".into())]);
        assert_eq!(r.dial.server_count(), 2);
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn the_flush_has_a_slot_of_its_own_when_the_writer_is_backed_up_and_the_next_teardown_drains_for_it() {
        let r = rig();
        r.dial.plan(Plan::Slow(1000)); // a second per frame: the writer's channel fills
        let h = r.start_you().await;
        // Eight parcels: four of speech, four quiet. The eighth is the one that triggers the silence flush, and it
        // is admitted when only the flush's own slot is left.
        for _ in 0..4 {
            h.push(Leg::You, loud()).unwrap();
        }
        for _ in 0..4 {
            h.push(Leg::You, quiet()).unwrap();
        }
        advance(15_000).await;
        let server = r.dial.server(0);
        assert_eq!(server.audio_frames(), 8);
        assert_eq!(server.stream_ends(), 1, "the silence flush was not refused for want of room");
        server.go_away(); // no new speech: the rotation sends no flush of its own
        settle().await;
        assert!(!server.is_closed(), "the teardown drains for the flush that is in flight");
        advance(1100).await;
        assert!(server.is_closed());
        h.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn the_flush_count_starts_again_with_each_session() {
        let r = rig();
        let h = r.start_you().await;
        push(&h, Leg::You, loud(), 3).await;
        push(&h, Leg::You, quiet(), 4).await; // a silence flush whose final never comes
        assert_eq!(r.dial.server(0).stream_ends(), 1);
        r.dial.server(0).fail();
        settle().await;
        assert_eq!(r.dial.server_count(), 2, "the next session is up");
        let started = Instant::now();
        h.stop().await;
        assert_eq!(started.elapsed(), Duration::ZERO, "nothing is waiting on the new session: the stop is immediate");
    }

    // ---- what a policy close before setupComplete says

    async fn start_refused_by_policy_close(reason: &str) -> (AiError, Rig) {
        let r = rig();
        r.dial.plan(Plan::Up { setup: false });
        let starting = tokio::spawn({
            let r = r.clone();
            async move { r.start(&[leg(Leg::You, "no")]).await.err() }
        });
        settle().await;
        r.dial.server(0).close_with(1008, reason);
        (starting.await.unwrap().expect("Start fails"), r)
    }

    #[tokio::test(start_paused = true)]
    async fn a_policy_close_is_told_by_its_reason_one_class_each() {
        let (e, r) = start_refused_by_policy_close("Request had insufficient authentication scopes.").await;
        assert_eq!(e, AiError::ScopeRefused);
        assert_eq!(lock(&r.tokens.marks).len(), 1);

        let (e, r) = start_refused_by_policy_close("models/some-live-model was not found").await;
        assert_eq!(e.message(), "The live model is not served in eu");
        assert!(lock(&r.tokens.marks).is_empty());

        let (e, r) = start_refused_by_policy_close("Permission denied on resource project").await;
        assert_eq!(e.message(), "No Vertex AI access on project acme-ai-1");
        assert!(lock(&r.tokens.marks).is_empty());

        let (e, r) = start_refused_by_policy_close("Quota is over for acme-secret-thing. RESOURCE_EXHAUSTED").await;
        assert_eq!(e.message(), "Google refused the live connection (RESOURCE_EXHAUSTED)");
        assert!(lock(&r.tokens.marks).is_empty());

        let (e, _) = start_refused_by_policy_close("something odd about acme-secret-thing").await;
        assert_eq!(e.message(), "Google refused the live connection", "the reason's own text is never shown");
    }

    #[test]
    fn the_policy_reason_table() {
        use PolicyClass::*;
        let other = |w: &str| Other(w.to_string());
        let table = [
            ("Request had insufficient authentication scopes.", Scope),
            ("ACCESS_TOKEN_SCOPE_INSUFFICIENT", Scope),
            ("Model not found", ModelNotServed),
            ("The model is not supported in this location", ModelNotServed),
            ("Permission 'aiplatform.endpoints.predict' denied", Permission),
            ("PERMISSION_DENIED", Permission),
            ("Resource exhausted: RESOURCE_EXHAUSTED", other("RESOURCE_EXHAUSTED")),
            ("Invalid setup field", other("")),
            ("", other("")),
        ];
        for (reason, want) in table {
            assert_eq!(policy_class(reason), want, "{reason:?}");
        }
    }

    // ---- what is traced and who hears it

    #[tokio::test(start_paused = true)]
    async fn no_trace_carries_a_token_or_a_word_of_the_transcript() {
        let r = rig();
        let h = r.start_both().await;
        push(&h, Leg::You, loud(), 3).await;
        r.dial.server(0).interim(WORDS);
        r.dial.server(0).fin(WORDS);
        r.dial.server(1).fin(WORDS);
        settle().await;
        r.dial.server(0).go_away();
        advance(1500).await;
        r.dial.server(1).fail();
        advance(3000).await;
        h.stop().await;
        let trace = r.trace_text();
        assert!(!trace.is_empty(), "the task does trace");
        assert!(!trace.contains("SECRETWORDS") && !trace.contains("spoken here"), "{trace}");
        for t in ["tok1", "tok2", "tok3", "tok4", "Bearer"] {
            assert!(!trace.contains(t), "{t} in {trace}");
        }
        assert!(r.rec.of(Leg::You).iter().any(|(_, t)| t.contains("SECRETWORDS")), "while the events do carry the text");
    }

    #[test]
    fn the_vendors_task_prints_nothing_itself_only_the_tracer_it_is_given_does() {
        for (name, src) in [("live.rs", include_str!("live.rs")), ("live_owner.rs", include_str!("../live_owner.rs")), ("live_socket.rs", include_str!("../live_socket.rs"))] {
            let live = &src[..src.find("#[cfg(test)]").unwrap_or(src.len())];
            for forbidden in ["println!", "dbg!"] {
                assert_eq!(live.matches(forbidden).count(), 0, "{forbidden} in {name}");
            }
        }
    }

    // ---- the smoke test: real Vertex, run by hand

    /// Streams a 16 kHz mono PCM16 file to the real socket and checks that both interims and finals arrive.
    /// `AI_SMOKE_PCM` is the file, `AI_SMOKE_TOKEN` an access token with the Cloud scope, `AI_SMOKE_PROJECT` the
    /// project. `AI_SMOKE_LANG` is the clip's language, one of our codes (not set: Norwegian), and `AI_SMOKE_TEXT_OUT` a
    /// file that gets the finals, one on each line (`smoke.rs`). Not run by default: it needs the network and a clip.
    #[tokio::test]
    #[ignore = "calls the real Vertex socket: set AI_SMOKE_PCM, AI_SMOKE_TOKEN and AI_SMOKE_PROJECT"]
    async fn smoke_streams_a_clip_and_gets_interims_and_finals() {
        struct FixedToken(String);
        impl LiveTokens for FixedToken {
            async fn token(&self, _force: bool) -> Result<Issued, AccessDenied> {
                Ok(Issued { token: self.0.clone(), email: "smoke@example.test".into(), session: 1 })
            }
            async fn mark_needs_sign_in(&self, _issued: &Issued, _reason: String) {}
        }
        use crate::ai::smoke;
        let out = smoke::TextOut::new(std::env::var("AI_SMOKE_TEXT_OUT").ok());
        let (lang, sent) = smoke::lang(std::env::var("AI_SMOKE_LANG").ok(), super::super::live_wire::language_code).unwrap_or_else(|e| panic!("{e}"));
        eprintln!("smoke: language {lang}, sent as {sent}");
        let pcm = std::fs::read(std::env::var("AI_SMOKE_PCM").expect("AI_SMOKE_PCM")).expect("the clip");
        let token = std::env::var("AI_SMOKE_TOKEN").expect("AI_SMOKE_TOKEN");
        let project = std::env::var("AI_SMOKE_PROJECT").expect("AI_SMOKE_PROJECT");
        let rec = Arc::new(Rec::default());
        let tracer: Tracer = Arc::new(|l| eprintln!("smoke: {l}"));
        let h = start(Arc::new(TungsteniteDial), Arc::new(FixedToken(token)), Config { project }, &[leg(Leg::You, &lang)], rec.clone(), tracer).await.expect("Start");
        for chunk in pcm.chunks_exact(crate::ai::live::PARCEL_BYTES) {
            h.push(Leg::You, crate::ai::live::parcel_from_bytes(chunk).unwrap()).unwrap();
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        h.stop().await;
        out.finals(&rec.of(Leg::You).into_iter().filter(|(k, t)| *k == Kind::Final && !t.is_empty()).map(|(_, t)| t).collect::<Vec<_>>());
        let kinds = rec.kinds(Leg::You);
        assert!(kinds.contains(&Kind::Interim), "no interim arrived: {kinds:?}");
        assert!(kinds.contains(&Kind::Final), "no final arrived: {kinds:?}");
        assert!(!kinds.contains(&Kind::Degraded), "the connection was lost on the way, so words may be missing: {kinds:?}");
    }
}
