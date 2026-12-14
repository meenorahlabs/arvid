use tauri::async_runtime::block_on;

use super::*;
use crate::ai::google::fakes::*;

const HOST: &str = "acme-ai.services.ai.azure.com";
const OK: &str = r#"{"choices":[{"message":{"role":"assistant","content":"A summary."},"finish_reason":"stop"}]}"#;
const BUDGET: Duration = Duration::from_secs(15);

fn cfg() -> Config {
    Config { host: HOST.into(), region: "swedencentral".into(), chat_deployment: Some("gpt-acme".into()), voice_live_url: None, phrase_list: vec![] }
}

fn run(net: &FakeNet, tokens: &FakeTokens) -> Result<String, AiError> {
    block_on(generate(net, tokens, &cfg(), "gpt-acme", &json!({"hello": "world"}), BUDGET))
}

fn azure(e: Error) -> AiError {
    AiError::Azure(e)
}

// ---- the bodies

#[test]
fn the_text_body_is_the_golden_one() {
    assert_eq!(
        text_body("gpt-acme", "be brief", "Hello"),
        json!({
            "model": "gpt-acme",
            "messages": [{"role": "system", "content": "be brief"}, {"role": "user", "content": "Hello"}],
            "max_completion_tokens": 2048,
            "reasoning_effort": "none"
        })
    );
}

#[test]
fn the_image_body_puts_the_image_before_the_text() {
    assert_eq!(
        image_body("gpt-acme", "describe", "image/png", "QUJD", "What is this?"),
        json!({
            "model": "gpt-acme",
            "messages": [
                {"role": "system", "content": "describe"},
                {"role": "user", "content": [
                    {"type": "image_url", "image_url": {"url": "data:image/png;base64,QUJD"}},
                    {"type": "text", "text": "What is this?"}
                ]}
            ],
            "max_completion_tokens": 2048,
            "reasoning_effort": "none"
        })
    );
}

#[test]
fn the_url_is_the_chat_path_on_the_host_from_ai_json() {
    assert_eq!(url(&cfg()), "https://acme-ai.services.ai.azure.com/openai/v1/chat/completions");
}

// ---- the answer

#[test]
fn the_answer_table() {
    let filtered = r#"{"choices":[{"message":{"content":"cut off"},"finish_reason":"content_filter"}]}"#;
    let refused = r#"{"choices":[{"message":{"content":null,"refusal":"I cannot help."},"finish_reason":"stop"}]}"#;
    let rows: [(&str, Result<String, Error>); 9] = [
        (OK, Ok("A summary.".into())),
        (r#"{"choices":[{"message":{"content":"\n  Shown.  \n"},"finish_reason":"stop"}]}"#, Ok("Shown.".into())),
        (r#"{"choices":[{"message":{"content":" "},"finish_reason":"stop"}]}"#, Err(Error::Empty)),
        (r#"{"choices":[{"message":{"content":null},"finish_reason":"stop"}]}"#, Err(Error::Empty)),
        (r#"{"choices":[]}"#, Err(Error::Empty)),
        (filtered, Err(Error::Blocked("content_filter".into()))),
        (refused, Err(Error::Blocked("refusal".into()))),
        ("<html>", Err(Error::BadAnswer)),
        ("", Err(Error::BadAnswer)),
    ];
    for (body, want) in rows {
        assert_eq!(parse_response(body), want, "{body}");
    }
}

// ---- the status table

#[test]
fn the_status_classes() {
    let filter = r#"{"error":{"code":"content_filter","message":"words of the transcript"}}"#;
    let rows = [
        (401, "", Failure::Unauthorized),
        (403, "", Failure::Permission),
        (404, r#"{"error":{"code":"DeploymentNotFound"}}"#, Failure::NotFound),
        (429, "", Failure::Retryable),
        (503, "", Failure::Retryable),
        (400, filter, Failure::ContentFilter),
        (400, r#"{"error":{"code":"invalid_request_error","message":"secret words of the transcript"}}"#, Failure::Other(400, "invalid_request_error".into())),
        (500, "not json", Failure::Other(500, String::new())),
    ];
    for (status, body, want) in rows {
        assert_eq!(classify(status, body), want, "{status} {body}");
    }
}

// ---- the call

#[test]
fn a_good_answer_is_one_post_to_the_url_with_the_token_and_the_body() {
    let net = FakeNet::answering(vec![reply(200, OK)]);
    let tokens = FakeTokens::new();
    assert_eq!(run(&net, &tokens), Ok("A summary.".into()));
    let posts = net.posts.borrow();
    assert_eq!(posts.len(), 1);
    assert_eq!(posts[0].url, url(&cfg()));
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
    let used: Vec<String> = net.posts.borrow().iter().map(|p| p.token.clone()).collect();
    assert_eq!(used, vec!["first", "fresh"]);
    assert!(tokens.marks.borrow().is_empty(), "a stale token does not end the sign-in");
}

#[test]
fn a_second_401_is_an_error_after_exactly_one_refresh_and_two_posts() {
    let net = FakeNet::answering(vec![reply(401, ""), reply(401, "")]);
    let tokens = FakeTokens::new();
    assert_eq!(run(&net, &tokens), Err(azure(Error::Unauthorized)));
    assert_eq!(*tokens.asked.borrow(), vec![false, true]);
    assert_eq!(net.posts.borrow().len(), 2);
}

#[test]
fn a_403_names_the_host_and_leaves_the_sign_in_alone() {
    let net = FakeNet::answering(vec![reply(403, r#"{"error":{"code":"PermissionDenied"}}"#)]);
    let tokens = FakeTokens::new();
    let err = run(&net, &tokens).unwrap_err();
    assert_eq!(err.message(), "No Azure AI access at acme-ai.services.ai.azure.com");
    assert!(tokens.marks.borrow().is_empty());
    assert_eq!(net.posts.borrow().len(), 1, "not retried");
}

#[test]
fn a_404_names_the_deployment() {
    let net = FakeNet::answering(vec![reply(404, r#"{"error":{"code":"DeploymentNotFound"}}"#)]);
    let err = run(&net, &FakeTokens::new()).unwrap_err();
    assert_eq!(err.message(), "The chat model gpt-acme is not deployed on Azure");
    assert_eq!(net.posts.borrow().len(), 1);
}

#[test]
fn a_400_content_filter_is_blocked_and_not_retried() {
    let net = FakeNet::answering(vec![reply(400, r#"{"error":{"code":"content_filter","message":"words"}}"#)]);
    assert_eq!(run(&net, &FakeTokens::new()), Err(azure(Error::Blocked("content_filter".into()))));
    assert_eq!(net.posts.borrow().len(), 1);
}

#[test]
fn a_429_or_503_gets_one_retry_after_a_pause() {
    for status in [429, 503] {
        let net = FakeNet::answering(vec![reply(status, ""), reply(200, OK)]);
        assert_eq!(run(&net, &FakeTokens::new()), Ok("A summary.".into()), "{status}");
        assert_eq!((net.posts.borrow().len(), net.pauses.get()), (2, 1));
        let net = FakeNet::answering(vec![reply(status, ""), reply(status, "")]);
        assert_eq!(run(&net, &FakeTokens::new()), Err(azure(Error::Http(status, String::new()))), "{status} twice");
        assert_eq!(net.posts.borrow().len(), 2, "one retry, not more");
    }
}

#[test]
fn another_status_is_an_error_with_azures_code_and_never_its_message() {
    let net = FakeNet::answering(vec![reply(400, r#"{"error":{"code":"invalid_request_error","message":"words from the transcript"}}"#)]);
    assert_eq!(run(&net, &FakeTokens::new()).unwrap_err().message(), "Azure answered 400 (invalid_request_error)");
}

#[test]
fn a_network_failure_and_a_timeout_are_not_retried() {
    let net = FakeNet::answering(vec![Err(NetError::Failed)]);
    assert_eq!(run(&net, &FakeTokens::new()), Err(azure(Error::Network)));
    let net = FakeNet::answering(vec![Err(NetError::Timeout)]);
    assert_eq!(run(&net, &FakeTokens::new()), Err(azure(Error::Timeout)));
    assert_eq!(net.posts.borrow().len(), 1);
}

#[test]
fn no_token_means_no_post_and_the_reason_from_the_sign_in() {
    for denied in [AccessDenied::DirectOff, AccessDenied::NotSignedIn, AccessDenied::NeedsSignIn] {
        let net = FakeNet::answering(vec![]);
        let mut tokens = FakeTokens::new();
        tokens.denied = Some(denied.clone());
        assert_eq!(run(&net, &tokens), Err(AiError::Access(denied)));
        assert!(net.posts.borrow().is_empty());
    }
}

#[test]
fn an_offline_sign_in_says_microsoft_not_google() {
    let net = FakeNet::answering(vec![]);
    let mut tokens = FakeTokens::new();
    tokens.denied = Some(AccessDenied::Offline("dns".into()));
    let err = run(&net, &tokens).unwrap_err();
    assert_eq!(err, azure(Error::Offline));
    assert_eq!(err.message(), "Microsoft sign-in could not be reached");
    assert!(net.posts.borrow().is_empty());
}

#[test]
fn the_budget_bounds_every_request_and_a_spent_budget_starts_nothing() {
    let net = FakeNet::answering(vec![reply(200, OK)]);
    run(&net, &FakeTokens::new()).unwrap();
    let t = net.posts.borrow()[0].timeout;
    assert!(t <= BUDGET && t > Duration::from_secs(14), "the request gets what is left of the 15 s: {t:?}");
    let net = FakeNet::answering(vec![]);
    let r = block_on(generate(&net, &FakeTokens::new(), &cfg(), "gpt-acme", &json!({}), Duration::ZERO));
    assert_eq!(r, Err(azure(Error::Timeout)));
    assert!(net.posts.borrow().is_empty());
}

// ---- the real thing, by hand

/// Two real calls (a summary and a photo description) with a token from `az` and the resource's host:
/// `AI_SMOKE_AZURE_TOKEN=$(az account get-access-token --resource https://cognitiveservices.azure.com --query accessToken -o tsv)
/// AI_SMOKE_AZURE_HOST=<name>.services.ai.azure.com AI_SMOKE_AZURE_CHAT=<deployment>
/// cargo test -p arvid-capture --no-default-features smoke_azure -- --ignored`. `AI_SMOKE_LANG_NAME` is the summary's
/// language by its English name (not set: English), and `AI_SMOKE_TEXT_OUT` a file that gets the summary (`smoke.rs`).
/// No app is involved.
#[test]
#[ignore]
fn smoke_azure_a_summary_and_a_description_against_the_real_service() {
    use crate::ai::google::ReqwestTransport;
    use crate::ai::{provider, DescribeRequest, SummaryLine, SummaryRequest};
    let out = crate::ai::smoke::TextOut::new(std::env::var("AI_SMOKE_TEXT_OUT").ok());
    let lang_name = crate::ai::smoke::lang_name(std::env::var("AI_SMOKE_LANG_NAME").ok()).unwrap_or_else(|e| panic!("{e}"));
    let token = std::env::var("AI_SMOKE_AZURE_TOKEN").expect("AI_SMOKE_AZURE_TOKEN");
    let host = std::env::var("AI_SMOKE_AZURE_HOST").expect("AI_SMOKE_AZURE_HOST");
    let chat = std::env::var("AI_SMOKE_AZURE_CHAT").expect("AI_SMOKE_AZURE_CHAT");
    struct Fixed(String);
    impl TokenSource for Fixed {
        async fn token(&self, _force: bool) -> Result<Issued, AccessDenied> {
            Ok(Issued { token: self.0.clone(), email: "smoke@example.test".into(), session: 0 })
        }
        async fn mark_needs_sign_in(&self, _issued: &Issued, _reason: String) {}
    }
    let vendor = provider::Vendor::Azure(Config { host, region: "swedencentral".into(), chat_deployment: Some(chat), voice_live_url: None, phrase_list: vec![] });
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
