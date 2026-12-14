//! A screenshot in own-cloud Arvid Open (Rulings 12, 13 and 30 (4)): `DescribeRequest.kind` picks the extract prompt,
//! the user text "Read the attached screenshot." and an answer cap of 4096 with the least thinking the vendor offers;
//! a photo keeps everything it had. The extract prompt is a copy of the meeting server's default, pinned by the same
//! sha256 as the server's test: a change to this text changes that test and the server's copy
//! (`server_app/prompts.py`, `vision.extract.system`) with it. The describe budget is 90 s for both kinds. Wired from
//! `ai/mod.rs` as `#[cfg(test)] mod screenshot_tests;`.

use std::time::Duration;

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::async_runtime::block_on;

use super::google::fakes::*;
use super::provider::{self, Vendor, DESCRIBE_BUDGET};
use super::{azure, google, prompts, AiError, DescribeKind, DescribeRequest};

/// The sha256 of the extract prompt's default text with `{lang_name}` unrendered: 2738 bytes, 48 lines, three parts (a
/// first line naming what the screenshot shows, the text line by line, then after one empty line one paragraph on what
/// is shown but is not text). The meeting server's test (`services/church/tests/test_screenshot_describe.py`) pins the
/// same literal: a change to this text changes that pin and the server's copy (`server_app/prompts.py`,
/// `vision.extract.system`) with it.
const EXTRACT_SHA256: &str = "601d4105cc70f3040e42a9f944daec015d97df8ceacecc197f0fb93370259d24";
/// The sha256 and length of the photo prompt's exact bytes, `{lang_name}` unrendered, people rule included (that rule
/// is `picture_rules/photo.txt` in the index helper). A wording change to the prompt or to that file updates
/// `DESCRIBE_SHA256` and `DESCRIBE_LEN`, and the meeting server's default if the two are to stay equal.
const DESCRIBE_SHA256: &str = "44138c0884c5f597b907e6642eabe5b25c2d0c48030ce21f19f680700369501a";
const DESCRIBE_LEN: usize = 2683;
const OK: &str = r#"{"candidates":[{"content":{"parts":[{"text":"A spreadsheet.\nProduct | Q3"}]}}]}"#;
const AZURE_OK: &str = r#"{"choices":[{"message":{"content":"A spreadsheet."},"finish_reason":"stop"}]}"#;

fn req(kind: DescribeKind) -> DescribeRequest {
    DescribeRequest {
        image_base64: "QUJD".into(),
        mime: "image/png".into(),
        lang_name: "Norwegian".into(),
        name: Some("Budget review".into()),
        topic: None,
        transcript_tail: vec!["the third row".into()],
        kind,
    }
}

fn google_vendor() -> Vendor {
    Vendor::Google(google::Config { project: "acme-ai-1".into() })
}

fn azure_vendor() -> Vendor {
    Vendor::Azure(azure::Config {
        host: "acme-ai.services.ai.azure.com".into(),
        region: "swedencentral".into(),
        chat_deployment: Some("gpt-acme".into()),
        voice_live_url: None,
        phrase_list: vec![],
    })
}

fn sent(net: &FakeNet) -> Value {
    serde_json::from_str(&net.posts.borrow()[0].body).unwrap()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

// ---- the prompt copy

#[test]
fn the_extract_prompt_is_the_meeting_server_s_default_byte_for_byte() {
    assert_eq!(prompts::EXTRACT_SYSTEM.len(), 2738);
    assert_eq!(prompts::EXTRACT_SYSTEM.lines().count(), 48);
    assert_eq!(hex(&Sha256::digest(prompts::EXTRACT_SYSTEM.as_bytes())), EXTRACT_SHA256);
    assert_eq!(prompts::EXTRACT_SYSTEM.matches("{lang_name}").count(), 2);
    let unrendered = prompts::EXTRACT_SYSTEM.replace("{lang_name}", "");
    assert!(!unrendered.contains('{') && !unrendered.contains('}'), "no brace but the two placeholders");
    assert!(prompts::EXTRACT_SYSTEM.is_ascii() && !prompts::EXTRACT_SYSTEM.ends_with('\n'));
}

#[test]
fn the_describe_prompt_is_pinned_byte_for_byte() {
    assert_eq!(prompts::DESCRIBE_SYSTEM.len(), DESCRIBE_LEN);
    assert_eq!(hex(&Sha256::digest(prompts::DESCRIBE_SYSTEM.as_bytes())), DESCRIBE_SHA256);
}

const PHOTO_RULE: &str = include_str!("../../../index-helper/src/picture_rules/photo.txt");
const SCREENSHOT_RULE: &str = include_str!("../../../index-helper/src/picture_rules/screenshot.txt");

#[test]
fn the_people_rule_files_are_bare_bullets() {
    for rule in [PHOTO_RULE, SCREENSHOT_RULE] {
        assert!(!rule.is_empty() && !rule.starts_with("- ") && !rule.ends_with('\n'), "{rule:?}");
    }
}

#[test]
fn each_prompt_holds_its_people_rule_file_once() {
    for (prompt, rule) in [(prompts::DESCRIBE_SYSTEM, PHOTO_RULE), (prompts::EXTRACT_SYSTEM, SCREENSHOT_RULE)] {
        assert_eq!(prompt.matches(&format!("\n- {rule}\n")).count(), 1);
    }
}

#[test]
fn a_screenshot_gets_the_extract_prompt_and_its_own_last_line_and_a_photo_keeps_its_own() {
    let (system, user) = prompts::describe(&req(DescribeKind::Screenshot));
    assert_eq!(system, prompts::EXTRACT_SYSTEM.replace("{lang_name}", "Norwegian"));
    assert!(!system.contains('{') && !system.contains('}'), "{system}");
    assert_eq!(user, "Meeting: Budget review\nRecent transcript, oldest first:\n- the third row\nRead the attached screenshot.");
    let (photo_system, photo_user) = prompts::describe(&req(DescribeKind::Photo));
    assert!(photo_system.starts_with("THE SUBJECT is the thing being shown"), "{photo_system}");
    assert!(!photo_system.contains("THE SCREENSHOT"));
    assert_eq!(photo_user, "Meeting: Budget review\nRecent transcript, oldest first:\n- the third row\nDescribe the attached image.");
}

// ---- the request's kind

#[test]
fn the_kind_is_photo_unless_the_webview_says_screenshot_and_an_unknown_kind_is_refused() {
    let base = json!({"imageBase64": "QUJD", "mime": "image/png", "langName": "English"});
    let read = |kind: Option<Value>| {
        let mut v = base.clone();
        if let Some(k) = kind {
            v["kind"] = k;
        }
        serde_json::from_value::<DescribeRequest>(v).map(|r| r.kind)
    };
    assert_eq!(read(None).unwrap(), DescribeKind::Photo, "an older webview sends no kind");
    assert_eq!(read(Some(json!("photo"))).unwrap(), DescribeKind::Photo);
    assert_eq!(read(Some(json!("screenshot"))).unwrap(), DescribeKind::Screenshot);
    for odd in [json!("Screenshot"), json!("diagram"), json!(""), json!(1), json!(null)] {
        assert!(read(Some(odd.clone())).is_err(), "{odd}");
    }
}

// ---- the vendor calls

#[test]
fn a_google_screenshot_asks_for_up_to_4096_tokens_with_minimal_thinking_and_a_photo_keeps_2048() {
    let net = FakeNet::answering(vec![reply(200, OK)]);
    let got = block_on(provider::describe(&google_vendor(), &net, &FakeTokens::new(), &req(DescribeKind::Screenshot)));
    assert_eq!(got.map(|d| d.text), Ok("A spreadsheet.\nProduct | Q3".into()), "the reading keeps its line breaks");
    let b = sent(&net);
    assert_eq!(b["generationConfig"], json!({"temperature": 0.0, "maxOutputTokens": 4096, "thinkingConfig": {"thinkingLevel": "minimal"}}));
    assert_eq!(b["contents"][0]["parts"][0]["inlineData"], json!({"mimeType": "image/png", "data": "QUJD"}), "the image first");
    assert!(b["contents"][0]["parts"][1]["text"].as_str().unwrap().ends_with("Read the attached screenshot."));
    assert_eq!(b["systemInstruction"]["parts"][0]["text"], prompts::EXTRACT_SYSTEM.replace("{lang_name}", "Norwegian"));

    let net = FakeNet::answering(vec![reply(200, OK)]);
    block_on(provider::describe(&google_vendor(), &net, &FakeTokens::new(), &req(DescribeKind::Photo))).unwrap();
    let b = sent(&net);
    assert_eq!(b["generationConfig"], json!({"temperature": 0.0, "maxOutputTokens": 2048, "thinkingConfig": {"thinkingLevel": "minimal"}}));
    assert!(b["contents"][0]["parts"][1]["text"].as_str().unwrap().ends_with("Describe the attached image."));
    assert!(b["systemInstruction"]["parts"][0]["text"].as_str().unwrap().starts_with("THE SUBJECT is the thing being shown"));
}

#[test]
fn an_azure_screenshot_asks_for_up_to_4096_tokens_with_thinking_off_and_a_photo_keeps_2048() {
    let net = FakeNet::answering(vec![reply(200, AZURE_OK), reply(200, AZURE_OK)]);
    let tokens = FakeTokens::new();
    block_on(provider::describe(&azure_vendor(), &net, &tokens, &req(DescribeKind::Screenshot))).unwrap();
    block_on(provider::describe(&azure_vendor(), &net, &tokens, &req(DescribeKind::Photo))).unwrap();
    let posts = net.posts.borrow();
    let (shot, photo): (Value, Value) = (serde_json::from_str(&posts[0].body).unwrap(), serde_json::from_str(&posts[1].body).unwrap());
    assert_eq!((&shot["model"], &shot["max_completion_tokens"], &shot["reasoning_effort"]), (&json!("gpt-acme"), &json!(4096), &json!("none")));
    assert_eq!(shot["messages"][0]["content"], prompts::EXTRACT_SYSTEM.replace("{lang_name}", "Norwegian"));
    assert!(shot["messages"][1]["content"][1]["text"].as_str().unwrap().ends_with("Read the attached screenshot."));
    assert_eq!((&photo["max_completion_tokens"], &photo["reasoning_effort"]), (&json!(2048), &json!("none")));
    assert!(photo["messages"][1]["content"][1]["text"].as_str().unwrap().ends_with("Describe the attached image."));
}

#[test]
fn the_describe_budget_is_90_seconds_for_both_kinds() {
    assert_eq!(DESCRIBE_BUDGET, Duration::from_secs(90));
    for kind in [DescribeKind::Photo, DescribeKind::Screenshot] {
        let net = FakeNet::answering(vec![reply(200, OK)]);
        block_on(provider::describe(&google_vendor(), &net, &FakeTokens::new(), &req(kind))).unwrap();
        let t = net.posts.borrow()[0].timeout;
        assert!(t <= Duration::from_secs(90) && t > Duration::from_secs(89), "{kind:?}: {t:?}");
    }
    let net = FakeNet::answering(vec![Err(NetError::Timeout)]);
    assert_eq!(block_on(provider::describe(&google_vendor(), &net, &FakeTokens::new(), &req(DescribeKind::Screenshot))), Err(AiError::Timeout));
}

#[test]
fn a_screenshot_is_refused_like_a_photo_before_any_call() {
    let arvid = Vendor::Arvid(crate::ai::arvid::Config { server: "https://gw.example.test".into(), site: None });
    let mut empty = req(DescribeKind::Screenshot);
    empty.image_base64 = String::new();
    let mut pdf = req(DescribeKind::Screenshot);
    pdf.mime = "application/pdf".into();
    for (vendor, r) in [(arvid, req(DescribeKind::Screenshot)), (google_vendor(), empty), (google_vendor(), pdf)] {
        let (net, tokens) = (FakeNet::answering(vec![]), FakeTokens::new());
        assert!(matches!(block_on(provider::describe(&vendor, &net, &tokens, &r)), Err(AiError::BadRequest(_))));
        assert!(net.posts.borrow().is_empty() && tokens.asked.borrow().is_empty());
    }
}
