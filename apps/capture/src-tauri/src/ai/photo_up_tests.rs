//! A JPEG photo on own-cloud Google also asks which way is up. The question follows the photo prompt, and the answer's
//! "UP:" line never reaches the description. A screenshot, a PNG and an Azure photo send and answer what they always
//! did. The cases are `photo_up_cases.json`, the same file, byte for byte, as the meeting server's tests read; its
//! sha256 is pinned on both sides, so a change here is a change there. Wired from `ai/mod.rs` as
//! `#[cfg(test)] mod photo_up_tests;`.

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::async_runtime::block_on;

use super::google::fakes::*;
use super::provider::{self, Vendor};
use super::{azure, google, prompts, AiError, DescribeKind, DescribeRequest};

const TABLE: &str = include_str!("photo_up_cases.json");
const TABLE_SHA256: &str = "0beb77618f1db52f3451ce44835738ac29e45258cdbc28e6c0167fdb8a46d988";
const QUESTION_SHA256: &str = "e0cb260f6775cf116ca15a5c520ea092eaae8f00d40263315416c995ce53c245";

pub(super) fn table() -> Value {
    serde_json::from_str(TABLE).expect("the table of cases")
}

pub(super) fn request(kind: DescribeKind, mime: &str, image_base64: &str) -> DescribeRequest {
    DescribeRequest {
        image_base64: image_base64.into(),
        mime: mime.into(),
        lang_name: "Norwegian".into(),
        name: Some("Lamp review".into()),
        topic: None,
        transcript_tail: vec!["the second meter".into()],
        kind,
    }
}

pub(super) fn google_vendor() -> Vendor {
    Vendor::Google(google::Config { project: "acme-ai-1".into() })
}

pub(super) fn azure_vendor() -> Vendor {
    Vendor::Azure(azure::Config {
        host: "acme-ai.services.ai.azure.com".into(),
        region: "swedencentral".into(),
        chat_deployment: Some("gpt-acme".into()),
        voice_live_url: None,
        phrase_list: vec![],
    })
}

/// Google's answer with this text.
pub(super) fn google_says(text: &str) -> String {
    json!({"candidates": [{"content": {"parts": [{"text": text}]}}]}).to_string()
}

/// Azure's answer with this text.
pub(super) fn azure_says(text: &str) -> String {
    json!({"choices": [{"message": {"content": text}, "finish_reason": "stop"}]}).to_string()
}

/// Answers beside the table's: the answer, the word (`None` = no valid one) and the text that is left. The meeting
/// server's tests have the same rows in the same order.
pub(super) const MORE_LINES: [(&str, Option<&str>, &str); 7] = [
    ("UP: leftå\nEt måleapparat.", None, "Et måleapparat."),
    ("UP: venstre på\nEt måleapparat.", None, "Et måleapparat."),
    ("UP: left\nÅtte tall.", Some("left"), "Åtte tall."),
    ("UP:\tleft\nA meter.", Some("left"), "A meter."),
    ("UP: top, A meter.", Some("top"), "A meter."),
    ("UP: top; A meter.", Some("top"), "A meter."),
    ("UP: top: A meter.", Some("top"), "A meter."),
];

fn sha256(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// The description of a JPEG photo that Google answers this way, from one request.
fn described(answer: &str) -> Result<String, AiError> {
    let net = FakeNet::answering(vec![reply(200, &google_says(answer))]);
    let got = block_on(provider::describe(&google_vendor(), &net, &FakeTokens::new(), &request(DescribeKind::Photo, "image/jpeg", "QUJD")));
    assert_eq!(net.posts.borrow().len(), 1, "{answer:?}");
    got.map(|d| d.text)
}

#[test]
fn the_shared_table_and_its_question_are_pinned() {
    assert_eq!(sha256(TABLE), TABLE_SHA256, "the meeting server's tests read the same bytes");
    let t = table();
    let question = t["question"].as_str().unwrap();
    assert_eq!(question.len(), 362);
    assert_eq!(sha256(question), QUESTION_SHA256);
    assert_eq!(t["question_sha256"], QUESTION_SHA256);
}

#[test]
fn a_google_jpeg_photo_asks_which_way_is_up_after_the_photo_prompt() {
    let req = request(DescribeKind::Photo, "image/jpeg", "QUJD");
    let net = FakeNet::answering(vec![reply(200, &google_says("UP: top\nA meter."))]);
    block_on(provider::describe(&google_vendor(), &net, &FakeTokens::new(), &req)).unwrap();
    let (prompt, user) = prompts::describe(&req);
    let asked = format!("{prompt}\n\n{}", table()["question"].as_str().unwrap());
    let posts = net.posts.borrow();
    assert_eq!(posts.len(), 1);
    assert_eq!(posts[0].body, google::image_body(&asked, "image/jpeg", "QUJD", &user).to_string());
}

/// The request is today's, byte for byte, and an answer that happens to start with "UP:" is kept whole.
#[test]
fn every_other_picture_sends_and_answers_what_it_always_did() {
    const ANSWER: &str = "UP: left\nA meter.";
    let pictures = [(DescribeKind::Photo, "image/png"), (DescribeKind::Screenshot, "image/png"), (DescribeKind::Screenshot, "image/jpeg")];
    for (kind, mime) in pictures {
        let req = request(kind, mime, "QUJD");
        let (system, user) = prompts::describe(&req);
        let want = match kind {
            DescribeKind::Photo => google::image_body(&system, mime, "QUJD", &user),
            DescribeKind::Screenshot => google::screenshot_body(&system, mime, "QUJD", &user),
        };
        let net = FakeNet::answering(vec![reply(200, &google_says(ANSWER))]);
        let got = block_on(provider::describe(&google_vendor(), &net, &FakeTokens::new(), &req));
        assert_eq!(got.map(|d| d.text), Ok(ANSWER.to_string()), "Google {kind:?} {mime}");
        assert_eq!(net.posts.borrow().len(), 1, "Google {kind:?} {mime}");
        assert_eq!(net.posts.borrow()[0].body, want.to_string(), "Google {kind:?} {mime}");
    }
    for (kind, mime) in pictures.into_iter().chain([(DescribeKind::Photo, "image/jpeg")]) {
        let req = request(kind, mime, "QUJD");
        let (system, user) = prompts::describe(&req);
        let want = match kind {
            DescribeKind::Photo => azure::image_body("gpt-acme", &system, mime, "QUJD", &user),
            DescribeKind::Screenshot => azure::screenshot_body("gpt-acme", &system, mime, "QUJD", &user),
        };
        let net = FakeNet::answering(vec![reply(200, &azure_says(ANSWER))]);
        let got = block_on(provider::describe(&azure_vendor(), &net, &FakeTokens::new(), &req));
        assert_eq!(got.map(|d| d.text), Ok(ANSWER.to_string()), "Azure {kind:?} {mime}");
        assert_eq!(net.posts.borrow().len(), 1, "Azure {kind:?} {mime}");
        assert_eq!(net.posts.borrow()[0].body, want.to_string(), "Azure {kind:?} {mime}");
    }
}

/// Every case of the table: the line is gone, the rest is whole, and nothing left is an empty answer.
#[test]
fn the_up_line_never_reaches_the_description() {
    let t = table();
    let cases = t["parse"].as_array().unwrap();
    assert_eq!(cases.len(), 22);
    for case in cases {
        let (answer, text) = (case["answer"].as_str().unwrap(), case["text"].as_str().unwrap());
        let want = if text.is_empty() { Err(AiError::Empty) } else { Ok(text.to_string()) };
        assert_eq!(described(answer), want, "{answer:?}");
    }
}

#[test]
fn an_answer_in_other_letters_is_read_without_losing_one() {
    for answer in ["Ål og måleglass på bordet.", "上の写真。", "UP"] {
        assert_eq!(described(answer), Ok(answer.to_string()), "no line, so nothing is removed");
    }
    for (answer, _, text) in MORE_LINES {
        assert_eq!(described(answer), Ok(text.to_string()), "{answer:?}");
    }
}
