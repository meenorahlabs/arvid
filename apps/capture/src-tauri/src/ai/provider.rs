//! The vendors, one `match` per job. A job takes the vendor, a way to reach it (`Transport`) and a way to get its
//! token (`TokenSource`), so the tests need neither a network nor a sign-in. For Google the token is
//! `login::access_token`.

use std::sync::Arc;
use std::time::Duration;

use tauri::AppHandle;

use super::azure;
use super::google::{self, TokenSource, Transport};
use super::live::{Emit, LegRequest, LiveHandle, LiveTokens, Tracer};
use super::live_socket::Dial;
use super::{photo_up, prompts, AiError, DescribeKind, DescribeRequest, Description, SummaryRequest};
use crate::login::{self, AccessDenied, Issued};

/// The summary is what the end of a meeting waits for. Every request to the model is bounded by what is left of
/// this; getting a token is not (the caller races the whole job against its own timer).
pub(crate) const SUMMARY_BUDGET: Duration = Duration::from_secs(15);
/// A photo's or screenshot's description is awaited when the meeting settles; the meeting server's describe wait is
/// 90 s and the app's own race is 95 s, so this is never the later of the two.
pub(crate) const DESCRIBE_BUDGET: Duration = Duration::from_secs(90);

const IMAGE_TYPES: [&str; 2] = ["image/jpeg", "image/png"];
/// The longest photo, as base64: 600 KiB of image, the server's cap (600 * 1024 * 4 / 3).
const MAX_IMAGE_BASE64: usize = 819_200;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Vendor {
    Google(google::Config),
    Azure(azure::Config),
    /// An Arvid account: the meeting runs on the account's server, so no job here makes a call.
    Arvid(super::arvid::Config),
}

/// Google's tokens: the sign-in's, turned into a Vertex access token by `login::access_token`.
pub(crate) struct AppTokens(pub AppHandle);

impl TokenSource for AppTokens {
    async fn token(&self, force: bool) -> Result<Issued, AccessDenied> {
        login::access_token(&self.0, force).await
    }
    async fn mark_needs_sign_in(&self, issued: &Issued, reason: String) {
        login::mark_needs_sign_in(&self.0, issued, reason).await
    }
}

impl LiveTokens for AppTokens {
    async fn token(&self, force: bool) -> Result<Issued, AccessDenied> {
        login::access_token(&self.0, force).await
    }
    async fn mark_needs_sign_in(&self, issued: &Issued, reason: String) {
        login::mark_needs_sign_in(&self.0, issued, reason).await
    }
}

/// The refusal for every job of an Arvid account. The webview never asks in account mode; the arms exist because the
/// `match` must be complete.
fn arvid_no_call() -> AiError {
    AiError::BadRequest("An Arvid account does its AI on the account's server".into())
}

/// The summary of a finished meeting. No text in any line is an empty summary, without a call.
pub(crate) async fn summarize<T: Transport, K: TokenSource>(v: &Vendor, t: &T, k: &K, req: &SummaryRequest) -> Result<String, AiError> {
    if req.lines.iter().all(|l| l.text.trim().is_empty()) {
        return Ok(String::new());
    }
    let (system, user) = prompts::summary(req);
    match v {
        Vendor::Google(c) => google::generate(t, k, c, &google::text_body(&system, &user), SUMMARY_BUDGET).await,
        Vendor::Azure(c) => {
            let model = c.chat_model().map_err(AiError::Azure)?;
            azure::generate(t, k, c, model, &azure::text_body(model, &system, &user), SUMMARY_BUDGET).await
        }
        Vendor::Arvid(_) => Err(arvid_no_call()),
    }
}

/// The description of a photo, for the transcript record.
pub(crate) async fn describe<T: Transport, K: TokenSource>(v: &Vendor, t: &T, k: &K, req: &DescribeRequest) -> Result<Description, AiError> {
    if req.image_base64.is_empty() {
        return Err(AiError::BadRequest("There is no image to describe".into()));
    }
    if req.image_base64.len() > MAX_IMAGE_BASE64 {
        return Err(AiError::BadRequest("The photo is too large".into()));
    }
    if !IMAGE_TYPES.contains(&req.mime.as_str()) {
        return Err(AiError::BadRequest("That kind of file cannot be described".into()));
    }
    // A JPEG photo on Google also asks which edge is up, and may be read again from a turned copy.
    if let (Vendor::Google(c), DescribeKind::Photo, "image/jpeg") = (v, req.kind, req.mime.as_str()) {
        return photo_up::describe(t, k, c, req, photo_up::turned).await;
    }
    let (system, user) = prompts::describe(req);
    let shot = req.kind == DescribeKind::Screenshot;
    let text = match v {
        Vendor::Arvid(_) => return Err(arvid_no_call()),
        Vendor::Google(c) => {
            let body = if shot { google::screenshot_body } else { google::image_body }(&system, &req.mime, &req.image_base64, &user);
            google::generate(t, k, c, &body, DESCRIBE_BUDGET).await?
        }
        Vendor::Azure(c) => {
            let model = c.chat_model().map_err(AiError::Azure)?;
            let body = if shot { azure::screenshot_body } else { azure::image_body }(model, &system, &req.mime, &req.image_base64, &user);
            azure::generate(t, k, c, model, &body, DESCRIBE_BUDGET).await?
        }
    };
    Ok(Description { text, up: None, look: None })
}

/// The live transcriber: opens every side (forcing one token refresh first) and hands back the handle audio is pushed
/// into. The whole call fails if any side does.
pub(crate) async fn open_live<D: Dial, K: LiveTokens>(
    v: &Vendor,
    dial: Arc<D>,
    tokens: Arc<K>,
    legs: &[LegRequest],
    emit: Arc<dyn Emit>,
    trace: Tracer,
) -> Result<LiveHandle, AiError> {
    match v {
        Vendor::Google(c) => google::start_live(dial, tokens, c.clone(), legs, emit, trace).await,
        Vendor::Azure(c) => azure::start_live(dial, tokens, c.clone(), legs, emit, trace).await,
        Vendor::Arvid(_) => Err(arvid_no_call()),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;
    use tauri::async_runtime::block_on;

    use super::*;
    use crate::ai::azure;
    use crate::ai::google::fakes::*;
    use crate::ai::{SummaryLine, SummaryRequest};

    const OK: &str = r#"{"candidates":[{"content":{"parts":[{"text":"Text."}]}}]}"#;

    fn vendor() -> Vendor {
        Vendor::Google(google::Config { project: "acme-ai-1".into() })
    }

    fn summary_req(lines: usize) -> SummaryRequest {
        SummaryRequest {
            lines: (0..lines).map(|i| SummaryLine { ts: format!("t{i}"), text: "Hello".into(), speaker: None }).collect(),
            lang_name: "English".into(),
            topic: None,
        }
    }

    fn describe_req(mime: &str, image: &str) -> DescribeRequest {
        DescribeRequest { image_base64: image.into(), mime: mime.into(), lang_name: "English".into(), name: None, topic: None, transcript_tail: vec![], kind: crate::ai::DescribeKind::Photo }
    }

    fn body_of(net: &FakeNet) -> Value {
        serde_json::from_str(&net.posts.borrow()[0].body).unwrap()
    }

    #[test]
    fn a_summary_sends_the_servers_prompt_and_the_transcript_to_the_model() {
        let net = FakeNet::answering(vec![reply(200, OK)]);
        assert_eq!(block_on(summarize(&vendor(), &net, &FakeTokens::new(), &summary_req(2))), Ok("Text.".into()));
        let posts = net.posts.borrow();
        assert!(posts[0].url.ends_with("/models/gemini-3.5-flash:generateContent"));
        let b = body_of(&net);
        assert!(b["systemInstruction"]["parts"][0]["text"].as_str().unwrap().contains("summary of a recorded meeting"));
        assert!(b["contents"][0]["parts"][0]["text"].as_str().unwrap().contains("--- t1 ---\nHello"));
        assert!(posts[0].timeout <= SUMMARY_BUDGET && posts[0].timeout > Duration::from_secs(14));
    }

    #[test]
    fn a_summary_of_nothing_is_nothing_and_asks_nobody() {
        let net = FakeNet::answering(vec![]);
        let tokens = FakeTokens::new();
        assert_eq!(block_on(summarize(&vendor(), &net, &tokens, &summary_req(0))), Ok(String::new()));
        assert!(net.posts.borrow().is_empty() && tokens.asked.borrow().is_empty());
    }

    #[test]
    fn a_summary_request_is_bounded_by_what_is_left_of_the_15_seconds() {
        assert_eq!(SUMMARY_BUDGET, Duration::from_secs(15));
        let net = FakeNet::answering(vec![Err(NetError::Timeout)]);
        assert_eq!(block_on(summarize(&vendor(), &net, &FakeTokens::new(), &summary_req(1))), Err(AiError::Timeout));
        assert!(net.posts.borrow()[0].timeout <= Duration::from_secs(15), "the request itself is bounded by what is left of the budget");
    }

    #[test]
    fn a_description_sends_the_image_then_the_text_and_returns_the_text() {
        let net = FakeNet::answering(vec![reply(200, OK)]);
        let got = block_on(describe(&vendor(), &net, &FakeTokens::new(), &describe_req("image/jpeg", "QUJD")));
        assert_eq!(got.map(|d| d.text), Ok("Text.".into()));
        let b = body_of(&net);
        assert_eq!(b["contents"][0]["parts"][0]["inlineData"], serde_json::json!({"mimeType": "image/jpeg", "data": "QUJD"}));
        assert!(b["contents"][0]["parts"][1]["text"].as_str().unwrap().ends_with("Describe the attached image."));
        assert!(b["systemInstruction"]["parts"][0]["text"].as_str().unwrap().contains("People are never described"));
    }

    #[test]
    fn a_photo_that_is_not_an_image_or_is_empty_is_refused_before_any_call() {
        let too_big = "A".repeat(MAX_IMAGE_BASE64 + 1);
        for (mime, image) in [("application/pdf", "QUJD"), ("image/jpeg", ""), ("", "QUJD"), ("image/webp", "QUJD"), ("image/heic", "QUJD"), ("image/heif", "QUJD"), ("image/jpeg", too_big.as_str())] {
            let net = FakeNet::answering(vec![]);
            let tokens = FakeTokens::new();
            let r = block_on(describe(&vendor(), &net, &tokens, &describe_req(mime, image)));
            assert!(matches!(r, Err(AiError::BadRequest(_))), "{mime} {}: {r:?}", image.len());
            assert!(net.posts.borrow().is_empty() && tokens.asked.borrow().is_empty());
        }
    }

    #[test]
    fn a_photo_at_the_cap_is_sent() {
        let net = FakeNet::answering(vec![reply(200, OK)]);
        let at_cap = "A".repeat(MAX_IMAGE_BASE64);
        assert!(block_on(describe(&vendor(), &net, &FakeTokens::new(), &describe_req("image/png", &at_cap))).is_ok());
    }

    #[test]
    fn blank_lines_are_dropped_and_all_blank_asks_nobody() {
        let net = FakeNet::answering(vec![reply(200, OK)]);
        let mut r = summary_req(0);
        r.lines = ["  Hello  ", " ", "", "\n"].iter().enumerate().map(|(i, t)| SummaryLine { ts: format!("t{i}"), text: (*t).into(), speaker: None }).collect();
        assert_eq!(block_on(summarize(&vendor(), &net, &FakeTokens::new(), &r)), Ok("Text.".into()));
        let user = body_of(&net)["contents"][0]["parts"][0]["text"].as_str().unwrap().to_string();
        assert!(user.contains("--- t0 ---\nHello\n\nWrite the retrospective"), "{user}");
        assert!(!user.contains("t1") && !user.contains("t2") && !user.contains("t3"), "{user}");

        let net = FakeNet::answering(vec![]);
        let tokens = FakeTokens::new();
        r.lines.remove(0);
        assert_eq!(block_on(summarize(&vendor(), &net, &tokens, &r)), Ok(String::new()));
        assert!(net.posts.borrow().is_empty() && tokens.asked.borrow().is_empty());
    }

    #[test]
    fn a_description_with_no_text_is_an_error_never_a_blank_line() {
        let net = FakeNet::answering(vec![reply(200, r#"{"candidates":[{"content":{"parts":[{"text":" "}]}}]}"#)]);
        assert_eq!(block_on(describe(&vendor(), &net, &FakeTokens::new(), &describe_req("image/png", "QUJD"))), Err(AiError::Empty));
    }

    fn azure() -> Vendor {
        Vendor::Azure(azure::Config {
            host: "acme-ai.services.ai.azure.com".into(),
            region: "swedencentral".into(),
            chat_deployment: Some("gpt-acme".into()),
            voice_live_url: None,
            phrase_list: vec![],
        })
    }

    const AZURE_OK: &str = r#"{"choices":[{"message":{"content":"Azure text."},"finish_reason":"stop"}]}"#;

    /// An Azure job calls the chat deployment with the sign-in's token.
    #[test]
    fn an_azure_job_calls_the_chat_deployment_with_the_sign_ins_token() {
        let net = FakeNet::answering(vec![reply(200, AZURE_OK), reply(200, AZURE_OK)]);
        let tokens = FakeTokens::new();
        assert_eq!(block_on(summarize(&azure(), &net, &tokens, &summary_req(2))), Ok("Azure text.".into()));
        assert_eq!(block_on(describe(&azure(), &net, &tokens, &describe_req("image/png", "QUJD"))).map(|d| d.text), Ok("Azure text.".into()));
        let posts = net.posts.borrow();
        assert_eq!(posts.len(), 2);
        for (p, budget) in posts.iter().zip([SUMMARY_BUDGET, DESCRIBE_BUDGET]) {
            assert_eq!(p.url, "https://acme-ai.services.ai.azure.com/openai/v1/chat/completions");
            assert_eq!(p.token, "first");
            assert!(p.timeout <= budget && p.timeout > budget - Duration::from_secs(1), "{:?}", p.timeout);
        }
        let (s, d) = (serde_json::from_str::<Value>(&posts[0].body).unwrap(), serde_json::from_str::<Value>(&posts[1].body).unwrap());
        assert_eq!(s["model"], "gpt-acme");
        assert!(s["messages"][0]["content"].as_str().unwrap().contains("summary of a recorded meeting"));
        assert!(s["messages"][1]["content"].as_str().unwrap().contains("--- t1 ---\nHello"));
        assert_eq!(d["messages"][1]["content"][0]["image_url"]["url"], "data:image/png;base64,QUJD");
        assert!(d["messages"][1]["content"][1]["text"].as_str().unwrap().ends_with("Describe the attached image."));
    }

    /// No chat deployment in the setup files: the job fails at once, asks for no token and makes no call.
    #[test]
    fn an_azure_job_without_a_chat_deployment_asks_no_token_and_makes_no_call() {
        let Vendor::Azure(mut c) = azure() else { unreachable!() };
        c.chat_deployment = None;
        let v = Vendor::Azure(c);
        let net = FakeNet::answering(vec![]);
        let tokens = FakeTokens::new();
        let want = Err(AiError::Azure(azure::Error::NoChatModel));
        assert_eq!(block_on(summarize(&v, &net, &tokens, &summary_req(2))), want);
        assert_eq!(block_on(describe(&v, &net, &tokens, &describe_req("image/png", "QUJD"))).map(|d| d.text), want);
        assert!(net.posts.borrow().is_empty() && tokens.asked.borrow().is_empty());
    }

    #[test]
    fn the_photo_refusals_hold_for_azure_too() {
        let too_big = "A".repeat(MAX_IMAGE_BASE64 + 1);
        for (mime, image) in [("application/pdf", "QUJD"), ("image/jpeg", ""), ("image/webp", "QUJD"), ("image/jpeg", too_big.as_str())] {
            let net = FakeNet::answering(vec![]);
            let tokens = FakeTokens::new();
            let r = block_on(describe(&azure(), &net, &tokens, &describe_req(mime, image)));
            assert!(matches!(r, Err(AiError::BadRequest(_))), "{mime}: {r:?}");
            assert!(net.posts.borrow().is_empty() && tokens.asked.borrow().is_empty());
        }
    }

    #[test]
    fn an_azure_summary_of_nothing_is_nothing_and_asks_nobody() {
        let net = FakeNet::answering(vec![]);
        let tokens = FakeTokens::new();
        assert_eq!(block_on(summarize(&azure(), &net, &tokens, &summary_req(0))), Ok(String::new()));
        assert!(net.posts.borrow().is_empty() && tokens.asked.borrow().is_empty());
    }

    #[test]
    fn an_azure_live_start_goes_to_the_voice_endpoint_and_a_file_without_one_asks_no_token() {
        use std::sync::atomic::{AtomicBool, Ordering};

        use crate::ai::live_socket::{DialError, Inbound, SocketError, WsSink, WsStream};
        use crate::ai::live::{Leg, LiveEvent};

        struct NoSink;
        impl WsSink for NoSink {
            async fn send(&mut self, _t: String) -> Result<(), SocketError> {
                unreachable!()
            }
            async fn close(&mut self) {}
        }
        impl WsStream for NoSink {
            async fn next(&mut self) -> Option<Result<Inbound, SocketError>> {
                unreachable!()
            }
        }
        #[derive(Default)]
        struct Flag(AtomicBool);
        impl Dial for Flag {
            type Sink = NoSink;
            type Stream = NoSink;
            async fn dial(&self, _u: &str, _t: &str) -> Result<(NoSink, NoSink), DialError> {
                self.0.store(true, Ordering::SeqCst);
                Err(DialError::Failed)
            }
        }
        impl LiveTokens for Flag {
            async fn token(&self, _force: bool) -> Result<Issued, AccessDenied> {
                self.0.store(true, Ordering::SeqCst);
                Err(AccessDenied::NeedsSignIn)
            }
            async fn mark_needs_sign_in(&self, _i: &Issued, _r: String) {}
        }
        struct Nobody;
        impl Emit for Nobody {
            fn emit(&self, _e: LiveEvent) {}
        }
        let both = Arc::new(Flag::default());
        let legs = [LegRequest { leg: Leg::You, lang: "no".into() }];
        // No voice endpoint in the file: a config error, before any token or socket.
        let r = block_on(open_live(&azure(), both.clone(), both.clone(), &legs, Arc::new(Nobody), Arc::new(|_| {})));
        assert_eq!(r.err(), Some(AiError::Config(crate::ai::config::ConfigError::Invalid("no Azure voice endpoint (voiceLive.endpoint)".into()))));
        assert!(!both.0.load(Ordering::SeqCst), "no token asked, no socket dialled");
        // With one, the Azure live start runs: its token is asked first (here the sign-in is dead, so it stops there).
        let Vendor::Azure(mut c) = azure() else { unreachable!() };
        c.voice_live_url = Some("wss://acme-ai.services.ai.azure.com/voice-live/realtime".into());
        let r = block_on(open_live(&Vendor::Azure(c), both.clone(), both.clone(), &legs, Arc::new(Nobody), Arc::new(|_| {})));
        assert_eq!(r.err(), Some(AiError::Access(AccessDenied::NeedsSignIn)));
        assert!(both.0.load(Ordering::SeqCst), "the Azure arm asked for a token");
    }

    /// The live job goes through the same `match` as the others: the vendor's project is the one that is used, and a
    /// dead sign-in is refused at Start before any socket is asked for.
    #[test]
    fn a_live_start_with_a_dead_sign_in_is_refused_before_a_socket_is_opened() {
        use std::sync::atomic::{AtomicBool, Ordering};

        use crate::ai::live_socket::{DialError, Inbound, SocketError, WsSink, WsStream};
        use crate::ai::live::{Leg, LiveEvent};

        struct NoSink;
        impl WsSink for NoSink {
            async fn send(&mut self, _t: String) -> Result<(), SocketError> {
                unreachable!()
            }
            async fn close(&mut self) {}
        }
        impl WsStream for NoSink {
            async fn next(&mut self) -> Option<Result<Inbound, SocketError>> {
                unreachable!()
            }
        }
        #[derive(Default)]
        struct NeverDial(AtomicBool);
        impl Dial for NeverDial {
            type Sink = NoSink;
            type Stream = NoSink;
            async fn dial(&self, _u: &str, _t: &str) -> Result<(NoSink, NoSink), DialError> {
                self.0.store(true, Ordering::SeqCst);
                Err(DialError::Failed)
            }
        }
        struct Dead;
        impl LiveTokens for Dead {
            async fn token(&self, _force: bool) -> Result<Issued, AccessDenied> {
                Err(AccessDenied::NeedsSignIn)
            }
            async fn mark_needs_sign_in(&self, _i: &Issued, _r: String) {}
        }
        struct Nobody;
        impl Emit for Nobody {
            fn emit(&self, _e: LiveEvent) {}
        }
        let dial = Arc::new(NeverDial::default());
        let legs = [LegRequest { leg: Leg::You, lang: "no".into() }];
        let r = block_on(open_live(&vendor(), dial.clone(), Arc::new(Dead), &legs, Arc::new(Nobody), Arc::new(|_| {})));
        assert_eq!(r.err(), Some(AiError::Access(AccessDenied::NeedsSignIn)));
        assert!(!dial.0.load(Ordering::SeqCst));
    }

    /// An Arvid account does its AI on the account's server: each job answers its refusal, and no request, token or
    /// socket is asked for.
    #[test]
    fn an_arvid_vendor_makes_no_call() {
        use std::sync::atomic::{AtomicBool, Ordering};

        use crate::ai::live::{Leg, LiveEvent};
        use crate::ai::live_socket::{DialError, Inbound, SocketError, WsSink, WsStream};

        struct NoSink;
        impl WsSink for NoSink {
            async fn send(&mut self, _t: String) -> Result<(), SocketError> {
                unreachable!()
            }
            async fn close(&mut self) {}
        }
        impl WsStream for NoSink {
            async fn next(&mut self) -> Option<Result<Inbound, SocketError>> {
                unreachable!()
            }
        }
        #[derive(Default)]
        struct Probe(AtomicBool);
        impl Dial for Probe {
            type Sink = NoSink;
            type Stream = NoSink;
            async fn dial(&self, _u: &str, _t: &str) -> Result<(NoSink, NoSink), DialError> {
                self.0.store(true, Ordering::SeqCst);
                Err(DialError::Failed)
            }
        }
        impl LiveTokens for Probe {
            async fn token(&self, _force: bool) -> Result<Issued, AccessDenied> {
                self.0.store(true, Ordering::SeqCst);
                Err(AccessDenied::NeedsSignIn)
            }
            async fn mark_needs_sign_in(&self, _i: &Issued, _r: String) {}
        }
        struct Nobody;
        impl Emit for Nobody {
            fn emit(&self, _e: LiveEvent) {}
        }
        let arvid = Vendor::Arvid(crate::ai::arvid::Config { server: "https://gw.example.test".into(), site: None });
        let want = Err(AiError::BadRequest("An Arvid account does its AI on the account's server".into()));
        let net = FakeNet::answering(vec![]);
        let tokens = FakeTokens::new();
        assert_eq!(block_on(summarize(&arvid, &net, &tokens, &summary_req(2))), want.clone().map(|_: ()| String::new()));
        assert_eq!(block_on(describe(&arvid, &net, &tokens, &describe_req("image/jpeg", "QUJD"))).map(|d| d.text), want.clone().map(|_: ()| String::new()));
        assert!(net.posts.borrow().is_empty() && tokens.asked.borrow().is_empty(), "no request, no token");
        let probe = Arc::new(Probe::default());
        let legs = [LegRequest { leg: Leg::You, lang: "no".into() }];
        let r = block_on(open_live(&arvid, probe.clone(), probe.clone(), &legs, Arc::new(Nobody), Arc::new(|_| {})));
        assert_eq!(r.err(), want.err());
        assert!(!probe.0.load(Ordering::SeqCst), "no token asked, no socket dialled");
    }
}
