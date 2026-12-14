//! A sideways JPEG photo on own-cloud Google is read from an upright copy: which look's text is kept, which way the copy
//! is turned, how large it may be, how long the extra looks may take, and what the answer says about them. Nothing after
//! the first look can fail the photo. The cases and the pictures are `photo_up_cases.json` (four coloured quarters, made
//! up). Time is tokio's paused clock: it stands still while a copy is turned on the blocking pool of the same runtime and
//! jumps to the next timer when nothing else can run, so nothing here waits. Wired from `ai/mod.rs` as
//! `#[cfg(test)] mod photo_turn_tests;`.

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::{json, Value};
use tokio::time::Instant;

use super::google::fakes::*;
use super::google::{self, Reply, TokenSource, Transport};
use super::photo_up::{self, TurnFailed};
use super::photo_up_tests::{azure_says, azure_vendor, google_says, google_vendor, request, table, MORE_LINES};
use super::{provider, AiError, DescribeKind, DescribeRequest, Description};
use crate::login::{AccessDenied, Issued};

const LEFT: &str = "UP: left\nThe first text.";
const BOTTOM: &str = "UP: bottom\nThe second text.";
const TOP_SECOND: &str = "UP: top\nThe second text.";
const TOP_THIRD: &str = "UP: top\nThe third text.";

type Turned = Result<Option<Vec<u8>>, TurnFailed>;

fn config() -> google::Config {
    google::Config { project: "acme-ai-1".into() }
}

fn picture(name: &str) -> Vec<u8> {
    STANDARD.decode(table()["pictures"][name].as_str().expect("a picture of the table")).unwrap()
}

fn photo_of(jpeg: &[u8]) -> DescribeRequest {
    request(DescribeKind::Photo, "image/jpeg", &STANDARD.encode(jpeg))
}

fn photo(name: &str) -> DescribeRequest {
    photo_of(&picture(name))
}

/// A network with these looks, as the table writes them: a text, or `{"error": "failed" | "timeout"}`.
fn net(looks: &[Value]) -> FakeNet {
    FakeNet::answering(
        looks
            .iter()
            .map(|look| match look["error"].as_str() {
                None => reply(200, &google_says(look.as_str().expect("a text"))),
                Some("failed") => Err(NetError::Failed),
                Some("timeout") => Err(NetError::Timeout),
                Some(other) => panic!("an error the table does not have: {other}"),
            })
            .collect(),
    )
}

fn net_of(looks: &[&str]) -> FakeNet {
    net(&looks.iter().map(|l| json!(l)).collect::<Vec<_>>())
}

/// The answer as the webview gets it.
fn wire(d: &Description) -> Value {
    serde_json::to_value(d).unwrap()
}

/// The answer that keeps the first text.
fn first(up: &str) -> Value {
    json!({"text": "The first text.", "up": up, "look": 1})
}

/// The picture in one request.
fn sent_in(post: &Post) -> Vec<u8> {
    let body: Value = serde_json::from_str(&post.body).unwrap();
    let image = &body["contents"][0]["parts"][0]["inlineData"];
    assert_eq!(image["mimeType"], "image/jpeg");
    STANDARD.decode(image["data"].as_str().unwrap()).unwrap()
}

/// Width, height and the colour in the middle of each quarter: top left, top right, bottom left, bottom right.
fn quarters(jpeg: &[u8]) -> (u32, u32, String) {
    let colours = table()["colours"].clone();
    let im = image::load_from_memory(jpeg).expect("a picture that opens").to_rgb8();
    let (w, h) = im.dimensions();
    let at = |x: u32, y: u32| -> &'static str {
        let got = im.get_pixel(x, y).0;
        let near = |key: &str| (0..3usize).all(|c| (i64::from(got[c]) - colours[key][c].as_i64().unwrap()).abs() <= 40);
        ["R", "G", "B", "W"].into_iter().find(|key| near(key)).unwrap_or("?")
    };
    let all = [at(w / 4, h / 4), at(3 * w / 4, h / 4), at(w / 4, 3 * h / 4), at(3 * w / 4, 3 * h / 4)].concat();
    (w, h, all)
}

fn has_exif(jpeg: &[u8]) -> bool {
    jpeg.windows(4).any(|w| w == b"Exif")
}

/// The first number of the first quantisation table, which names the quality: 92 is 3, 85 is 5, 75 is 8, 60 is 13.
fn quality_mark(jpeg: &[u8]) -> u8 {
    let at = jpeg.windows(2).position(|w| w == b"\xFF\xDB").expect("a quantisation table");
    jpeg[at + 5]
}

/// The same JPEG without its Huffman tables: its size can be read, but it cannot be opened.
fn unopenable(jpeg: &[u8]) -> Vec<u8> {
    let mut out = jpeg[..2].to_vec();
    let mut at = 2;
    while jpeg[at + 1] != 0xDA {
        assert_eq!(jpeg[at], 0xFF, "a JPEG segment");
        let end = at + 2 + usize::from(u16::from_be_bytes([jpeg[at + 2], jpeg[at + 3]]));
        if jpeg[at + 1] != 0xC4 {
            out.extend_from_slice(&jpeg[at..end]);
        }
        at = end;
    }
    out.extend_from_slice(&jpeg[at..]);
    out
}

/// A square of made-up noise, the hardest picture to save small.
fn noise(side: u32, quality: u8) -> Vec<u8> {
    let mut x: u32 = 0x2545_F491;
    let im = image::RgbImage::from_fn(side, side, |_, _| {
        let mut next = || {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            (x >> 24) as u8
        };
        image::Rgb([next(), next(), next()])
    });
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality).encode_image(&im).unwrap();
    out
}

// ---- the word

/// A turn with no copy to give: no extra look is made, and no word is added.
fn no_copy(_jpeg: &[u8], _clockwise: u16) -> Turned {
    Ok(None)
}

/// Every answer of the table that leaves a text, and the rows beside the table. There is no copy to look at, so `up` is
/// the one word that was read from the line.
#[tokio::test(start_paused = true)]
async fn the_word_is_read_from_every_form_of_the_line() {
    let t = table();
    let parse = t["parse"].as_array().unwrap();
    let cases = parse.iter().map(|case| (case["answer"].as_str().unwrap(), case["up"].as_str(), case["text"].as_str().unwrap()));
    let rows: Vec<(&str, Option<&str>, &str)> = cases.filter(|(_, _, text)| !text.is_empty()).chain(MORE_LINES).collect();
    assert_eq!(rows.len(), 19 + 7);
    let req = photo("plain");
    for (answer, word, text) in rows {
        let net = net_of(&[answer]);
        let got = photo_up::describe(&net, &FakeTokens::new(), &config(), &req, no_copy).await.unwrap();
        assert_eq!(wire(&got), json!({"text": text, "up": word.unwrap_or("none"), "look": 1}), "{answer:?}");
        assert_eq!(net.posts.borrow().len(), 1, "{answer:?}");
    }
}

// ---- the loop

#[tokio::test(start_paused = true)]
async fn every_path_of_the_loop_keeps_the_right_text_after_the_right_looks() {
    let t = table();
    let loops = t["loops"].as_array().unwrap();
    assert_eq!(loops.len(), 23);
    let sent = picture("plain");
    for case in loops {
        let name = case["name"].as_str().unwrap();
        let looks = case["answers"].as_array().unwrap();
        let net = net(looks);
        let got = provider::describe(&google_vendor(), &net, &FakeTokens::new(), &photo("plain")).await.unwrap();
        let kept = case["kept"].as_u64().unwrap();
        let text = ["The first text.", "The second text.", "The third text."][kept as usize - 1];
        assert_eq!(wire(&got), json!({"text": text, "up": case["up"], "look": kept}), "{name}");
        let posts = net.posts.borrow();
        assert_eq!(posts.len(), looks.len(), "{name}: the number of looks");
        assert_eq!(sent_in(&posts[0]), sent, "{name}: the first look is the photo as it came");
        for (post, clockwise) in posts[1..].iter().zip(case["clockwise"].as_array().unwrap()) {
            let want = match clockwise.as_u64() {
                Some(90) => "BRWG",
                Some(180) => "WBGR",
                Some(270) => "GWRB",
                other => panic!("{name}: {other:?}"),
            };
            let copy = sent_in(post);
            assert_eq!(quarters(&copy).2, want, "{name}: turned {clockwise} from the photo that was sent");
            let same = post.body.replacen(&STANDARD.encode(&copy), &STANDARD.encode(&sent), 1);
            assert_eq!(same, posts[0].body, "{name}: an extra look asks the same, about another picture");
        }
    }
}

/// The copy is never turned a second time: each turn starts at the photo that was sent, by the whole angle, and runs on
/// another thread than the calls.
#[tokio::test(start_paused = true)]
async fn every_turn_is_of_the_picture_that_was_sent_and_runs_on_a_blocking_thread() {
    let t = table();
    let here = std::thread::current().id();
    for case in t["loops"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let calls: Arc<Mutex<Vec<(Vec<u8>, u16, bool)>>> = Arc::default();
        let seen = calls.clone();
        let turn = move |jpeg: &[u8], clockwise: u16| -> Turned {
            seen.lock().unwrap().push((jpeg.to_vec(), clockwise, std::thread::current().id() == here));
            photo_up::turned(jpeg, clockwise)
        };
        let net = net(case["answers"].as_array().unwrap());
        photo_up::describe(&net, &FakeTokens::new(), &config(), &photo("plain"), turn).await.unwrap();
        let calls = calls.lock().unwrap();
        assert_eq!(json!(calls.iter().map(|c| c.1).collect::<Vec<_>>()), case["clockwise"], "{name}");
        assert!(calls.iter().all(|c| c.0 == picture("plain")), "{name}: always from the photo that was sent");
        assert!(calls.iter().all(|c| !c.2), "{name}: never on the thread that makes the calls");
    }
}

// ---- the copy

#[tokio::test(start_paused = true)]
async fn each_turn_gives_the_right_picture_without_an_orientation_tag() {
    assert!(has_exif(&picture("tagged")), "the table's tagged picture has a tag");
    let t = table();
    let turns = t["turns"].as_array().unwrap();
    assert_eq!(turns.len(), 11);
    for turn in turns {
        let word = match turn["clockwise"].as_u64() {
            Some(90) => "left",
            Some(180) => "bottom",
            Some(270) => "right",
            other => panic!("{other:?}"),
        };
        let net = net_of(&[&format!("UP: {word}\nThe first text."), TOP_SECOND]);
        let got = provider::describe(&google_vendor(), &net, &FakeTokens::new(), &photo(turn["picture"].as_str().unwrap())).await.unwrap();
        assert_eq!(wire(&got), json!({"text": "The second text.", "up": format!("{word},top"), "look": 2}), "{turn}");
        let copy = sent_in(&net.posts.borrow()[1]);
        let (width, height, corners) = quarters(&copy);
        assert_eq!(json!([width, height, corners]), json!([turn["width"], turn["height"], turn["corners"]]), "{turn}");
        assert!(!has_exif(&copy), "{turn}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_picture_that_is_too_large_or_broken_gets_no_extra_look() {
    let t = table();
    let refused = t["refused"].as_array().unwrap();
    assert_eq!(refused.len(), 3);
    for case in refused {
        let up = match case["why"].as_str() {
            Some("too large") => "left",
            Some("broken") => "left,failed",
            other => panic!("{other:?}"),
        };
        let net = net_of(&[LEFT]);
        let got = provider::describe(&google_vendor(), &net, &FakeTokens::new(), &photo(case["picture"].as_str().unwrap())).await.unwrap();
        assert_eq!(wire(&got), first(up), "{case}");
        assert_eq!(net.posts.borrow().len(), 1, "{case}");
    }
}

/// These pictures tell their size and fail when they are opened. Over the limit nothing fails, so nothing was opened.
#[tokio::test(start_paused = true)]
async fn a_picture_over_the_limit_is_never_opened() {
    for (name, up) in [("too_wide", "left"), ("too_tall", "left"), ("widest", "left,failed"), ("tallest", "left,failed")] {
        let net = net_of(&[LEFT]);
        let got = provider::describe(&google_vendor(), &net, &FakeTokens::new(), &photo_of(&unopenable(&picture(name)))).await.unwrap();
        assert_eq!(wire(&got), first(up), "{name}");
        assert_eq!(net.posts.borrow().len(), 1, "{name}");
    }
}

#[test]
fn the_copy_takes_the_first_quality_that_fits() {
    assert_eq!(photo_up::MAX_COPY_BYTES, 600 * 1024);
    let sent = noise(64, 92);
    let copy = |max: usize| photo_up::turned_within(&sent, 90, max).expect("a picture that turns");
    let mut max = usize::MAX;
    for mark in [3, 5, 8, 13] {
        let got = copy(max).expect("a copy that fits");
        assert_eq!(quality_mark(&got), mark, "at most {max} bytes");
        assert_eq!(copy(got.len()), Some(got.clone()), "a copy of exactly the limit fits");
        max = got.len() - 1;
    }
    assert_eq!(copy(max), None, "nothing is saved below the last quality");
}

/// The photo itself is within 600 KiB in both rows. In the first only the copy of the last quality is; in the second
/// none is, and no extra look is made.
#[tokio::test(start_paused = true)]
async fn a_copy_that_does_not_fit_in_600_kib_is_not_sent() {
    let fits = noise(768, 40);
    let net = net_of(&[LEFT, TOP_SECOND]);
    let got = provider::describe(&google_vendor(), &net, &FakeTokens::new(), &photo_of(&fits)).await.unwrap();
    assert_eq!(wire(&got), json!({"text": "The second text.", "up": "left,top", "look": 2}));
    let copy = sent_in(&net.posts.borrow()[1]);
    assert_eq!(quality_mark(&copy), 13);
    assert!(copy.len() <= 600 * 1024, "{}", copy.len());

    let net = net_of(&[LEFT]);
    let got = provider::describe(&google_vendor(), &net, &FakeTokens::new(), &photo_of(&noise(960, 30))).await.unwrap();
    assert_eq!(wire(&got), first("left"));
    assert_eq!(net.posts.borrow().len(), 1);
}

// ---- nothing after the first look fails the photo

fn panics(_jpeg: &[u8], _clockwise: u16) -> Turned {
    panic!("a made-up panic")
}

fn fails(_jpeg: &[u8], _clockwise: u16) -> Turned {
    Err(TurnFailed)
}

fn panics_the_second_time(jpeg: &[u8], clockwise: u16) -> Turned {
    assert_eq!(clockwise, 90, "a made-up panic");
    photo_up::turned(jpeg, clockwise)
}

#[tokio::test(start_paused = true)]
async fn a_panic_or_an_error_while_turning_ends_in_the_first_description() {
    type Turn = fn(&[u8], u16) -> Turned;
    let rows: [(Turn, &[&str], &str); 3] = [
        (panics as Turn, &[LEFT], "left,failed"),
        (fails as Turn, &[LEFT], "left,failed"),
        (panics_the_second_time as Turn, &[LEFT, BOTTOM], "left,bottom,failed"),
    ];
    for (turn, looks, up) in rows {
        let net = net_of(looks);
        let got = photo_up::describe(&net, &FakeTokens::new(), &config(), &photo("plain"), turn).await.unwrap();
        assert_eq!(wire(&got), first(up));
        assert_eq!(net.posts.borrow().len(), looks.len(), "{up}");
    }
}

#[tokio::test(start_paused = true)]
async fn an_extra_look_that_is_refused_blocked_or_unreadable_ends_in_the_first_description() {
    let blocked = r#"{"candidates":[{"finishReason":"SAFETY"}]}"#;
    let rows: [&[(u16, &str)]; 7] =
        [&[(500, "")], &[(403, "")], &[(404, "")], &[(200, "<html>")], &[(200, blocked)], &[(401, ""), (401, "")], &[(429, ""), (429, "")]];
    for row in rows {
        let mut replies = vec![reply(200, &google_says(LEFT))];
        replies.extend(row.iter().map(|(status, body)| reply(*status, body)));
        let net = FakeNet::answering(replies);
        let got = provider::describe(&google_vendor(), &net, &FakeTokens::new(), &photo("plain")).await.unwrap();
        assert_eq!(wire(&got), first("left,failed"), "{row:?}");
        assert_eq!(net.posts.borrow().len(), 1 + row.len(), "{row:?}");
    }
}

// ---- the time

/// A network whose answers take this many seconds each. It answers late too, whatever time the request was given: the
/// limit must not depend on the other side keeping it.
struct SlowNet {
    inner: FakeNet,
    seconds: RefCell<VecDeque<u64>>,
}

impl Transport for SlowNet {
    async fn post(&self, url: &str, token: &str, body: &str, timeout: Duration) -> Result<Reply, NetError> {
        let seconds = self.seconds.borrow_mut().pop_front().expect("a scripted wait");
        let answer = self.inner.post(url, token, body, timeout).await;
        tokio::time::sleep(Duration::from_secs(seconds)).await;
        answer
    }
    async fn pause(&self, d: Duration) {
        tokio::time::sleep(d).await;
    }
}

fn slow(looks: &[(u64, &str)]) -> SlowNet {
    let texts: Vec<&str> = looks.iter().map(|(_, text)| *text).collect();
    SlowNet { inner: net_of(&texts), seconds: RefCell::new(looks.iter().map(|(seconds, _)| *seconds).collect()) }
}

/// The answer, how long the photo took on the paused clock, and the time each request was given.
async fn timed(looks: &[(u64, &str)]) -> (Value, Duration, Vec<Duration>) {
    let net = slow(looks);
    let start = Instant::now();
    let got = provider::describe(&google_vendor(), &net, &FakeTokens::new(), &photo("plain")).await.unwrap();
    let took = start.elapsed();
    let given = net.inner.posts.borrow().iter().map(|p| p.timeout).collect();
    (wire(&got), took, given)
}

/// The paused clock moves in milliseconds, one or two per timer.
fn about(took: Duration, seconds: u64) -> bool {
    let want = Duration::from_secs(seconds);
    took >= want && took <= want + Duration::from_millis(100)
}

#[tokio::test(start_paused = true)]
async fn the_extra_looks_get_20_seconds_together_from_the_end_of_the_first() {
    let (got, took, given) = timed(&[(5, LEFT), (60, TOP_SECOND)]).await;
    assert_eq!(got, first("left,timeout"));
    assert!(about(took, 25), "{took:?}");
    assert_eq!(given.len(), 2);

    let (got, took, given) = timed(&[(5, LEFT), (15, BOTTOM), (6, TOP_THIRD)]).await;
    assert_eq!(got, first("left,bottom,timeout"), "the third look does not get 20 seconds of its own");
    assert!(about(took, 25), "{took:?}");
    assert_eq!(given.len(), 3);
}

#[tokio::test(start_paused = true)]
async fn an_extra_look_within_the_20_seconds_is_used() {
    let (got, took, _) = timed(&[(5, LEFT), (19, TOP_SECOND)]).await;
    assert_eq!(got, json!({"text": "The second text.", "up": "left,top", "look": 2}));
    assert!(about(took, 24), "{took:?}");
    let (got, took, _) = timed(&[(5, LEFT), (10, BOTTOM), (9, TOP_THIRD)]).await;
    assert_eq!(got, json!({"text": "The third text.", "up": "left,bottom,top", "look": 3}));
    assert!(about(took, 24), "{took:?}");
}

#[tokio::test(start_paused = true)]
async fn the_whole_photo_stays_within_90_seconds() {
    let (got, took, given) = timed(&[(80, LEFT), (60, TOP_SECOND)]).await;
    assert_eq!(got, first("left,timeout"));
    assert!(about(took, 90), "{took:?}");
    assert_eq!(given.len(), 2);

    let (got, took, given) = timed(&[(90, LEFT)]).await;
    assert_eq!(got, first("left,timeout"), "no time left");
    assert!(about(took, 90), "{took:?}");
    assert_eq!(given.len(), 1, "no look starts without time");
}

#[tokio::test(start_paused = true)]
async fn each_request_is_given_what_is_left() {
    let within = |given: Duration, seconds: u64| given <= Duration::from_secs(seconds) && given > Duration::from_secs(seconds - 1);
    let (_, _, given) = timed(&[(5, LEFT), (15, BOTTOM), (1, TOP_THIRD)]).await;
    assert_eq!(given.len(), 3);
    assert!(within(given[0], 90) && within(given[1], 20) && within(given[2], 5), "{given:?}");
    let (_, _, given) = timed(&[(80, LEFT), (1, TOP_SECOND)]).await;
    assert_eq!(given.len(), 2);
    assert!(within(given[0], 90) && within(given[1], 10), "{given:?}");
}

/// Gives a token once, and never again.
struct OneToken(Cell<bool>);

impl TokenSource for OneToken {
    async fn token(&self, _force: bool) -> Result<Issued, AccessDenied> {
        if self.0.replace(true) {
            std::future::pending::<()>().await;
        }
        Ok(Issued { token: "first".into(), email: "ann@example.test".into(), session: 7 })
    }
    async fn mark_needs_sign_in(&self, _issued: &Issued, _reason: String) {}
}

#[tokio::test(start_paused = true)]
async fn a_token_that_never_comes_is_inside_the_20_seconds() {
    let net = net_of(&[LEFT]);
    let start = Instant::now();
    let got = provider::describe(&google_vendor(), &net, &OneToken(Cell::new(false)), &photo("plain")).await.unwrap();
    assert_eq!(wire(&got), first("left,timeout"));
    assert!(about(start.elapsed(), 20), "{:?}", start.elapsed());
    assert_eq!(net.posts.borrow().len(), 1);
}

/// The turn is held on its thread while the clock passes the limit. The photo has its answer before the thread is let
/// go. The hold ends by itself after 10 s, so a describer that waits for the thread fails here and does not hang.
#[tokio::test(start_paused = true)]
async fn time_that_runs_out_while_turning_is_a_timeout_and_nothing_waits_for_the_thread() {
    let (started, turning) = tokio::sync::oneshot::channel::<()>();
    let started = Arc::new(Mutex::new(Some(started)));
    let (let_go, held) = mpsc::channel::<()>();
    let held = Arc::new(Mutex::new(held));
    let over = Arc::new(AtomicBool::new(false));
    let ended = over.clone();
    let turn = move |jpeg: &[u8], clockwise: u16| -> Turned {
        if let Some(tell) = started.lock().unwrap().take() {
            let _ = tell.send(());
        }
        let _ = held.lock().unwrap().recv_timeout(Duration::from_secs(10));
        ended.store(true, Ordering::SeqCst);
        photo_up::turned(jpeg, clockwise)
    };
    let net = net_of(&[LEFT]);
    let (tokens, cfg, req) = (FakeTokens::new(), config(), photo("plain"));
    let clock = async {
        if turning.await.is_ok() {
            tokio::time::advance(Duration::from_secs(21)).await;
        }
    };
    let (got, ()) = tokio::join!(photo_up::describe(&net, &tokens, &cfg, &req, turn), clock);
    assert!(!over.load(Ordering::SeqCst), "the answer came while the thread was still held");
    drop(let_go);
    assert_eq!(wire(&got.unwrap()), first("left,timeout"));
    assert_eq!(net.posts.borrow().len(), 1);
}

// ---- what stays as it was

#[tokio::test(start_paused = true)]
async fn a_first_look_that_fails_is_the_error_it_always_was() {
    let blocked = r#"{"candidates":[{"finishReason":"SAFETY"}]}"#;
    let rows = [
        (Err(NetError::Timeout), AiError::Timeout),
        (Err(NetError::Failed), AiError::Network),
        (reply(500, ""), AiError::Http(500, String::new())),
        (reply(200, blocked), AiError::Blocked("SAFETY".into())),
        (reply(200, &google_says("UP: left")), AiError::Empty),
    ];
    for (answer, want) in rows {
        let net = FakeNet::answering(vec![answer]);
        let got = provider::describe(&google_vendor(), &net, &FakeTokens::new(), &photo("plain")).await;
        assert_eq!(got, Err(want));
        assert_eq!(net.posts.borrow().len(), 1);
    }
}

#[tokio::test(start_paused = true)]
async fn every_other_picture_answers_with_its_text_and_no_new_key() {
    let plain = STANDARD.encode(picture("plain"));
    let want = json!({"text": LEFT});
    for (kind, mime) in [(DescribeKind::Screenshot, "image/jpeg"), (DescribeKind::Screenshot, "image/png"), (DescribeKind::Photo, "image/png")] {
        let net = net_of(&[LEFT]);
        let got = provider::describe(&google_vendor(), &net, &FakeTokens::new(), &request(kind, mime, &plain)).await.unwrap();
        assert_eq!(wire(&got), want, "Google {kind:?} {mime}");
    }
    for kind in [DescribeKind::Photo, DescribeKind::Screenshot] {
        let net = FakeNet::answering(vec![reply(200, &azure_says(LEFT))]);
        let got = provider::describe(&azure_vendor(), &net, &FakeTokens::new(), &request(kind, "image/jpeg", &plain)).await.unwrap();
        assert_eq!(wire(&got), want, "Azure {kind:?}");
    }
}

#[test]
fn the_photo_code_writes_no_log_line() {
    let src = include_str!("photo_up.rs");
    for word in ["print!", "println!", "dbg!"] {
        assert!(!src.contains(word), "{word}");
    }
}
