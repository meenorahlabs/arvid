//! The Vertex `generateContent` call: the JSON body, the answer, and what each HTTP status means.
//!
//! - 200: the parts of the first candidate, joined into one text.
//! - 401: the token went stale. One forced refresh, one retry; a second 401 is an error.
//! - 403 for scope: the sign-in did not get Google Cloud. The sign-in alone goes to "needs signing in again"
//!   (`TokenSource::mark_needs_sign_in`); nothing else is touched.
//! - 403 for permission: the person or the project may not use Vertex AI. The sign-in stays as it is.
//! - 404: the model is not served in `eu`.
//! - 429 and 503: one retry after a short pause.
//!
//! The network and the token are two small traits, so the table runs without either. The whole call has a time
//! budget: every request gets what is left of it as its own timeout, and no retry starts once it is spent.
//! Nothing here logs a token, a transcript or a description.

use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri_plugin_http::reqwest;

use super::Config;
use crate::ai::AiError;
use crate::login::{AccessDenied, Issued};

/// The reason the sign-in shows when Google says the grant has no Cloud scope.
pub(crate) const SCOPE_REASON: &str = "Google Cloud access was not allowed — sign in again and allow it";
const RETRY_PAUSE: Duration = Duration::from_millis(800);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Reply {
    pub status: u16,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum NetError {
    Timeout,
    Failed,
}

/// One POST, and a pause. The real one is `ReqwestTransport`.
pub(crate) trait Transport {
    async fn post(&self, url: &str, token: &str, body: &str, timeout: Duration) -> Result<Reply, NetError>;
    async fn pause(&self, d: Duration);
}

/// Where tokens come from, and the one thing a scope refusal changes.
pub(crate) trait TokenSource {
    async fn token(&self, force: bool) -> Result<Issued, AccessDenied>;
    async fn mark_needs_sign_in(&self, issued: &Issued, reason: String);
}

pub(crate) struct ReqwestTransport(reqwest::Client);

impl ReqwestTransport {
    pub(crate) fn new() -> Self {
        Self(crate::oauth::http_client())
    }
}

impl Transport for ReqwestTransport {
    async fn post(&self, url: &str, token: &str, body: &str, timeout: Duration) -> Result<Reply, NetError> {
        let net = |e: reqwest::Error| if e.is_timeout() { NetError::Timeout } else { NetError::Failed };
        let r = self.0.post(url).bearer_auth(token).header("content-type", "application/json").body(body.to_owned()).timeout(timeout).send().await.map_err(net)?;
        let status = r.status().as_u16();
        let body = r.text().await.map_err(net)?;
        Ok(Reply { status, body })
    }
    async fn pause(&self, d: Duration) {
        let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(d)).await;
    }
}

/// A text-only request.
pub(crate) fn text_body(system: &str, user: &str) -> Value {
    json!({
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": [{"role": "user", "parts": [{"text": user}]}],
        "generationConfig": generation_config(2048),
    })
}

/// Gemini 3 counts thinking tokens against the output cap, so thinking is kept minimal and the cap generous.
fn generation_config(max_output_tokens: u32) -> Value {
    json!({"temperature": 0.0, "maxOutputTokens": max_output_tokens, "thinkingConfig": {"thinkingLevel": "minimal"}})
}

fn inline_image_body(system: &str, mime: &str, data_base64: &str, user: &str, max_output_tokens: u32) -> Value {
    json!({
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": [{"role": "user", "parts": [
            {"inlineData": {"mimeType": mime, "data": data_base64}},
            {"text": user}
        ]}],
        "generationConfig": generation_config(max_output_tokens),
    })
}

/// A request with one inline image, then the text.
pub(crate) fn image_body(system: &str, mime: &str, data_base64: &str, user: &str) -> Value {
    inline_image_body(system, mime, data_base64, user, 2048)
}

/// A request with one inline screenshot, then the text: the same shape with room for a long transcription.
pub(crate) fn screenshot_body(system: &str, mime: &str, data_base64: &str, user: &str) -> Value {
    inline_image_body(system, mime, data_base64, user, 4096)
}

/// The text of the answer, or why there is none.
pub(crate) fn parse_response(body: &str) -> Result<String, AiError> {
    let v: Value = serde_json::from_str(body).map_err(|_| AiError::BadAnswer)?;
    let candidate = &v["candidates"][0];
    let text: String = candidate["content"]["parts"]
        .as_array()
        .map(|parts| parts.iter().filter(|p| p["thought"].as_bool() != Some(true)).filter_map(|p| p["text"].as_str()).collect())
        .unwrap_or_default();
    let text = text.trim();
    if !text.is_empty() {
        return Ok(text.to_string());
    }
    if let Some(why) = v["promptFeedback"]["blockReason"].as_str() {
        return Err(AiError::Blocked(why.into()));
    }
    match candidate["finishReason"].as_str() {
        Some(why @ ("SAFETY" | "PROHIBITED_CONTENT" | "BLOCKLIST" | "SPII" | "RECITATION" | "IMAGE_SAFETY")) => Err(AiError::Blocked(why.into())),
        _ => Err(AiError::Empty),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Failure {
    Unauthorized,
    Scope,
    Permission,
    NotFound,
    Retryable,
    Other(u16, String),
}

pub(crate) fn classify(status: u16, body: &str) -> Failure {
    match status {
        401 => Failure::Unauthorized,
        403 => {
            let b = body.to_lowercase();
            if b.contains("access_token_scope_insufficient") || b.contains("insufficient authentication scopes") {
                Failure::Scope
            } else {
                Failure::Permission
            }
        }
        404 => Failure::NotFound,
        429 | 503 => Failure::Retryable,
        s => {
            // Google's own status word only; its message can echo the request.
            let word = serde_json::from_str::<Value>(body).ok().and_then(|v| v["error"]["status"].as_str().map(String::from)).unwrap_or_default();
            Failure::Other(s, word)
        }
    }
}

/// One call: a token, the POST, and the rules above. `budget` bounds the whole call.
pub(crate) async fn generate<T: Transport, K: TokenSource>(t: &T, k: &K, cfg: &Config, body: &Value, budget: Duration) -> Result<String, AiError> {
    let body = body.to_string();
    let url = cfg.url();
    let start = Instant::now();
    let left = || budget.checked_sub(start.elapsed()).filter(|d| !d.is_zero()).ok_or(AiError::Timeout);
    let mut issued = k.token(false).await?;
    let (mut refreshed, mut retried) = (false, false);
    loop {
        let reply = t.post(&url, &issued.token, &body, left()?).await.map_err(|e| match e {
            NetError::Timeout => AiError::Timeout,
            NetError::Failed => AiError::Network,
        })?;
        if reply.status == 200 {
            return parse_response(&reply.body);
        }
        match classify(reply.status, &reply.body) {
            Failure::Unauthorized if !refreshed => {
                refreshed = true;
                issued = k.token(true).await?;
            }
            Failure::Unauthorized => return Err(AiError::Unauthorized),
            Failure::Scope => {
                k.mark_needs_sign_in(&issued, SCOPE_REASON.into()).await;
                return Err(AiError::ScopeRefused);
            }
            Failure::Permission => return Err(AiError::NoVertexAccess { project: cfg.project.clone() }),
            Failure::NotFound => return Err(AiError::ModelNotServed),
            Failure::Retryable if !retried => {
                retried = true;
                t.pause(RETRY_PAUSE).await;
            }
            Failure::Retryable => return Err(AiError::Http(reply.status, String::new())),
            Failure::Other(s, word) => return Err(AiError::Http(s, word)),
        }
    }
}

/// Scripted network and token source, shared with the provider's tests.
#[cfg(test)]
pub(crate) mod fakes {
    use std::cell::{Cell, RefCell};
    use std::collections::VecDeque;
    use std::time::Duration;

    use super::*;

    pub(crate) use super::NetError;

    pub(crate) struct Post {
        pub(crate) url: String,
        pub(crate) token: String,
        pub(crate) body: String,
        pub(crate) timeout: Duration,
    }

    pub(crate) struct FakeNet {
        pub(crate) replies: RefCell<VecDeque<Result<Reply, NetError>>>,
        pub(crate) posts: RefCell<Vec<Post>>,
        pub(crate) pauses: Cell<u32>,
    }

    impl FakeNet {
        pub(crate) fn answering(replies: Vec<Result<Reply, NetError>>) -> Self {
            Self { replies: RefCell::new(replies.into()), posts: RefCell::new(vec![]), pauses: Cell::new(0) }
        }
    }

    pub(crate) fn reply(status: u16, body: &str) -> Result<Reply, NetError> {
        Ok(Reply { status, body: body.into() })
    }

    impl Transport for FakeNet {
        async fn post(&self, url: &str, token: &str, body: &str, timeout: Duration) -> Result<Reply, NetError> {
            self.posts.borrow_mut().push(Post { url: url.into(), token: token.into(), body: body.into(), timeout });
            self.replies.borrow_mut().pop_front().expect("a scripted reply")
        }
        async fn pause(&self, _d: Duration) {
            self.pauses.set(self.pauses.get() + 1);
        }
    }

    pub(crate) struct FakeTokens {
        pub(crate) denied: Option<AccessDenied>,
        pub(crate) asked: RefCell<Vec<bool>>,
        pub(crate) marks: RefCell<Vec<(Issued, String)>>,
    }

    impl FakeTokens {
        pub(crate) fn new() -> Self {
            Self { denied: None, asked: RefCell::new(vec![]), marks: RefCell::new(vec![]) }
        }
    }

    impl TokenSource for FakeTokens {
        async fn token(&self, force: bool) -> Result<Issued, AccessDenied> {
            self.asked.borrow_mut().push(force);
            if let Some(d) = &self.denied {
                return Err(d.clone());
            }
            Ok(Issued { token: if force { "fresh".into() } else { "first".into() }, email: "ann@example.test".into(), session: 7 })
        }
        async fn mark_needs_sign_in(&self, issued: &Issued, reason: String) {
            self.marks.borrow_mut().push((issued.clone(), reason));
        }
    }
}

#[cfg(test)]
mod tests {
    use tauri::async_runtime::block_on;

    use super::fakes::*;
    use super::*;

    const PROJECT: &str = "acme-ai-1";
    const OK: &str = r#"{"candidates":[{"content":{"parts":[{"text":"A summary."}]}}]}"#;

    fn cfg() -> Config {
        Config { project: PROJECT.into() }
    }

    // ---- the bodies

    #[test]
    fn the_text_body_is_the_golden_one() {
        assert_eq!(
            text_body("be brief", "Hello"),
            json!({
                "systemInstruction": {"parts": [{"text": "be brief"}]},
                "contents": [{"role": "user", "parts": [{"text": "Hello"}]}],
                "generationConfig": {"temperature": 0.0, "maxOutputTokens": 2048, "thinkingConfig": {"thinkingLevel": "minimal"}}
            })
        );
    }

    #[test]
    fn the_image_body_puts_the_image_before_the_text() {
        assert_eq!(
            image_body("describe", "image/png", "QUJD", "What is this?"),
            json!({
                "systemInstruction": {"parts": [{"text": "describe"}]},
                "contents": [{"role": "user", "parts": [
                    {"inlineData": {"mimeType": "image/png", "data": "QUJD"}},
                    {"text": "What is this?"}
                ]}],
                "generationConfig": {"temperature": 0.0, "maxOutputTokens": 2048, "thinkingConfig": {"thinkingLevel": "minimal"}}
            })
        );
    }

    // ---- the answer

    #[test]
    fn the_answer_table() {
        let blocked_prompt = r#"{"promptFeedback":{"blockReason":"SAFETY"}}"#;
        let blocked_answer = r#"{"candidates":[{"finishReason":"SAFETY"}]}"#;
        let rows: [(&str, Result<String, AiError>); 9] = [
            (OK, Ok("A summary.".into())),
            (r#"{"candidates":[{"content":{"parts":[{"text":"One. "},{"text":"Two."}]}}]}"#, Ok("One. Two.".into())),
            (r#"{"candidates":[{"content":{"parts":[{"text":"hidden","thought":true},{"text":"  Shown.  "}]}}]}"#, Ok("Shown.".into())),
            (r#"{"candidates":[{"content":{"parts":[{"text":""}]}}]}"#, Err(AiError::Empty)),
            (r#"{"candidates":[{"content":{"parts":[]},"finishReason":"STOP"}]}"#, Err(AiError::Empty)),
            (r#"{"candidates":[]}"#, Err(AiError::Empty)),
            (blocked_prompt, Err(AiError::Blocked("SAFETY".into()))),
            (blocked_answer, Err(AiError::Blocked("SAFETY".into()))),
            ("<html>", Err(AiError::BadAnswer)),
        ];
        for (body, want) in rows {
            assert_eq!(parse_response(body), want, "{body}");
        }
    }

    // ---- the status table

    #[test]
    fn the_status_classes() {
        let scope = r#"{"error":{"code":403,"message":"Request had insufficient authentication scopes.","status":"PERMISSION_DENIED","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"ACCESS_TOKEN_SCOPE_INSUFFICIENT"}]}}"#;
        let scope_text_only = r#"{"error":{"code":403,"message":"Request had insufficient authentication scopes.","status":"PERMISSION_DENIED"}}"#;
        let permission = r#"{"error":{"code":403,"message":"Permission 'aiplatform.endpoints.predict' denied on resource","status":"PERMISSION_DENIED","details":[{"reason":"IAM_PERMISSION_DENIED"}]}}"#;
        let rows = [
            (401, "", Failure::Unauthorized),
            (403, scope, Failure::Scope),
            (403, scope_text_only, Failure::Scope),
            (403, permission, Failure::Permission),
            (403, "", Failure::Permission),
            (404, "", Failure::NotFound),
            (429, "", Failure::Retryable),
            (503, "", Failure::Retryable),
            (400, r#"{"error":{"status":"INVALID_ARGUMENT","message":"secret words of the transcript"}}"#, Failure::Other(400, "INVALID_ARGUMENT".into())),
            (500, "not json", Failure::Other(500, String::new())),
        ];
        for (status, body, want) in rows {
            assert_eq!(classify(status, body), want, "{status} {body}");
        }
    }

    // ---- the call

    const BUDGET: Duration = Duration::from_secs(15);

    fn run(net: &FakeNet, tokens: &FakeTokens) -> Result<String, AiError> {
        block_on(generate(net, tokens, &cfg(), &json!({"hello": "world"}), BUDGET))
    }

    #[test]
    fn a_good_answer_is_one_post_to_the_url_with_the_token_and_the_body() {
        let net = FakeNet::answering(vec![reply(200, OK)]);
        let tokens = FakeTokens::new();
        assert_eq!(run(&net, &tokens), Ok("A summary.".into()));
        let posts = net.posts.borrow();
        assert_eq!(posts.len(), 1);
        assert_eq!(posts[0].url, cfg().url());
        assert_eq!(posts[0].token, "first");
        assert_eq!(serde_json::from_str::<Value>(&posts[0].body).unwrap(), json!({"hello": "world"}));
        assert_eq!(*tokens.asked.borrow(), vec![false], "the cached token is fine for a first try");
    }

    #[test]
    fn a_401_gets_one_forced_refresh_and_a_retry_with_the_new_token() {
        let net = FakeNet::answering(vec![reply(401, ""), reply(200, OK)]);
        let tokens = FakeTokens::new();
        assert_eq!(run(&net, &tokens), Ok("A summary.".into()));
        assert_eq!(*tokens.asked.borrow(), vec![false, true]);
        let tokens_used: Vec<String> = net.posts.borrow().iter().map(|p| p.token.clone()).collect();
        assert_eq!(tokens_used, vec!["first", "fresh"]);
        assert!(tokens.marks.borrow().is_empty(), "a stale token does not end the sign-in");
    }

    #[test]
    fn a_second_401_is_an_error_after_exactly_one_refresh_and_two_posts() {
        let net = FakeNet::answering(vec![reply(401, ""), reply(401, "")]);
        let tokens = FakeTokens::new();
        assert_eq!(run(&net, &tokens), Err(AiError::Unauthorized));
        assert_eq!(*tokens.asked.borrow(), vec![false, true]);
        assert_eq!(net.posts.borrow().len(), 2);
    }

    #[test]
    fn a_403_for_scope_moves_only_the_sign_in_and_is_not_retried() {
        let scope = r#"{"error":{"code":403,"status":"PERMISSION_DENIED","details":[{"reason":"ACCESS_TOKEN_SCOPE_INSUFFICIENT"}]}}"#;
        let net = FakeNet::answering(vec![reply(403, scope)]);
        let tokens = FakeTokens::new();
        assert_eq!(run(&net, &tokens), Err(AiError::ScopeRefused));
        let marks = tokens.marks.borrow();
        assert_eq!(marks.len(), 1, "the sign-in is marked once");
        assert_eq!((marks[0].0.email.as_str(), marks[0].0.session, marks[0].1.as_str()), ("ann@example.test", 7, SCOPE_REASON), "under the token's own email and sign-in");
        assert_eq!(net.posts.borrow().len(), 1);
        assert_eq!(*tokens.asked.borrow(), vec![false], "no refresh: it would succeed without the scope");
    }

    #[test]
    fn a_403_for_permission_names_the_project_and_leaves_the_sign_in_alone() {
        let permission = r#"{"error":{"code":403,"status":"PERMISSION_DENIED","message":"Permission denied","details":[{"reason":"IAM_PERMISSION_DENIED"}]}}"#;
        let net = FakeNet::answering(vec![reply(403, permission)]);
        let tokens = FakeTokens::new();
        let err = run(&net, &tokens).unwrap_err();
        assert_eq!(err, AiError::NoVertexAccess { project: PROJECT.into() });
        assert_eq!(err.message(), "No Vertex AI access on project acme-ai-1");
        assert!(tokens.marks.borrow().is_empty());
        assert_eq!(net.posts.borrow().len(), 1);
    }

    #[test]
    fn a_404_says_the_model_is_not_served_in_eu() {
        let net = FakeNet::answering(vec![reply(404, "")]);
        let err = run(&net, &FakeTokens::new()).unwrap_err();
        assert_eq!(err, AiError::ModelNotServed);
        assert_eq!(err.message(), "Model not served in eu");
        assert_eq!(net.posts.borrow().len(), 1);
    }

    #[test]
    fn a_429_or_503_gets_one_retry_after_a_pause() {
        for status in [429, 503] {
            let net = FakeNet::answering(vec![reply(status, ""), reply(200, OK)]);
            assert_eq!(run(&net, &FakeTokens::new()), Ok("A summary.".into()), "{status}");
            assert_eq!((net.posts.borrow().len(), net.pauses.get()), (2, 1));
            let net = FakeNet::answering(vec![reply(status, ""), reply(status, "")]);
            assert_eq!(run(&net, &FakeTokens::new()), Err(AiError::Http(status, String::new())), "{status} twice");
            assert_eq!(net.posts.borrow().len(), 2, "one retry, not more");
        }
    }

    #[test]
    fn a_401_and_a_429_each_get_their_own_one_retry() {
        let net = FakeNet::answering(vec![reply(401, ""), reply(429, ""), reply(200, OK)]);
        assert_eq!(run(&net, &FakeTokens::new()), Ok("A summary.".into()));
        assert_eq!(net.posts.borrow().len(), 3);
    }

    #[test]
    fn another_status_is_an_error_with_googles_own_word_and_never_its_message() {
        let net = FakeNet::answering(vec![reply(400, r#"{"error":{"status":"INVALID_ARGUMENT","message":"words from the transcript"}}"#)]);
        let err = run(&net, &FakeTokens::new()).unwrap_err();
        assert_eq!(err.message(), "Google answered 400 (INVALID_ARGUMENT)");
    }

    #[test]
    fn a_network_failure_and_a_timeout_are_not_retried() {
        let net = FakeNet::answering(vec![Err(NetError::Failed)]);
        assert_eq!(run(&net, &FakeTokens::new()), Err(AiError::Network));
        let net = FakeNet::answering(vec![Err(NetError::Timeout)]);
        assert_eq!(run(&net, &FakeTokens::new()), Err(AiError::Timeout));
        assert_eq!(net.posts.borrow().len(), 1);
    }

    #[test]
    fn no_token_means_no_post_and_the_reason_from_the_sign_in() {
        for denied in [AccessDenied::DirectOff, AccessDenied::NotSignedIn, AccessDenied::NeedsSignIn, AccessDenied::Offline("x".into())] {
            let net = FakeNet::answering(vec![]);
            let mut tokens = FakeTokens::new();
            tokens.denied = Some(denied.clone());
            assert_eq!(run(&net, &tokens), Err(AiError::Access(denied)));
            assert!(net.posts.borrow().is_empty());
        }
    }

    #[test]
    fn the_budget_bounds_every_request_and_a_spent_budget_starts_nothing() {
        let net = FakeNet::answering(vec![reply(200, OK)]);
        run(&net, &FakeTokens::new()).unwrap();
        let t = net.posts.borrow()[0].timeout;
        assert!(t <= BUDGET && t > Duration::from_secs(14), "the request gets what is left of the 15 s: {t:?}");
        let net = FakeNet::answering(vec![]);
        let r = block_on(generate(&net, &FakeTokens::new(), &cfg(), &json!({}), Duration::ZERO));
        assert_eq!(r, Err(AiError::Timeout));
        assert!(net.posts.borrow().is_empty());
    }

    /// A scope refusal reaches the sign-in only; the calendar is another grant and nothing in `ai/` reaches into it.
    #[test]
    fn this_folder_never_touches_the_calendar() {
        let path = ["cal", "endar::"].concat();
        for (name, src) in [("mod.rs", include_str!("mod.rs")), ("rest.rs", include_str!("rest.rs")), ("provider.rs", include_str!("../provider.rs"))] {
            assert!(!src.contains(&path), "{name} reaches into the calendar");
        }
    }

    // ---- the real thing, by hand

    /// Two real calls (a summary and a photo description) with a token from `gcloud auth print-access-token` and a
    /// project that has Vertex AI on: `AI_SMOKE_TOKEN=$(gcloud auth print-access-token) AI_SMOKE_PROJECT=<id>
    /// cargo test -p arvid-capture smoke -- --ignored`. `AI_SMOKE_LANG_NAME` is the summary's language by its English
    /// name (not set: English), and `AI_SMOKE_TEXT_OUT` a file that gets the summary (`smoke.rs`). No app is involved.
    #[test]
    #[ignore]
    fn smoke_a_summary_and_a_description_against_the_real_service() {
        use crate::ai::{provider, DescribeRequest, SummaryLine, SummaryRequest};
        let out = crate::ai::smoke::TextOut::new(std::env::var("AI_SMOKE_TEXT_OUT").ok());
        let lang_name = crate::ai::smoke::lang_name(std::env::var("AI_SMOKE_LANG_NAME").ok()).unwrap_or_else(|e| panic!("{e}"));
        let token = std::env::var("AI_SMOKE_TOKEN").expect("AI_SMOKE_TOKEN");
        let project = std::env::var("AI_SMOKE_PROJECT").expect("AI_SMOKE_PROJECT");
        struct Fixed(String);
        impl TokenSource for Fixed {
            async fn token(&self, _force: bool) -> Result<Issued, AccessDenied> {
                Ok(Issued { token: self.0.clone(), email: "smoke@example.test".into(), session: 0 })
            }
            async fn mark_needs_sign_in(&self, _issued: &Issued, _reason: String) {}
        }
        let vendor = provider::Vendor::Google(Config { project });
        let (net, tokens) = (ReqwestTransport::new(), Fixed(token));
        let summary = block_on(provider::summarize(
            &vendor,
            &net,
            &tokens,
            &SummaryRequest {
                lines: vec![
                    SummaryLine { ts: "10:00:01".into(), text: "We agreed to ship the new lamp driver in March.".into(), speaker: Some("you".into()) },
                    SummaryLine { ts: "10:00:20".into(), text: "The supplier needs the order by the end of January.".into(), speaker: Some("them".into()) },
                ],
                lang_name,
                topic: None,
            },
        ))
        .expect("summary");
        out.text(&summary);
        assert!(summary.len() > 20, "{summary}");
        // A 1x1 white PNG.
        let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        let described = block_on(provider::describe(
            &vendor,
            &net,
            &tokens,
            &DescribeRequest { image_base64: png.into(), mime: "image/png".into(), lang_name: "English".into(), name: None, topic: None, transcript_tail: vec![], kind: crate::ai::DescribeKind::Photo },
        ))
        .expect("description");
        assert!(!described.text.is_empty());
    }
}
