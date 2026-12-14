//! The connect's tests: the browser round trip against the real loopback with a scripted "browser", the token call
//! against a one-request portal on 127.0.0.1, the computer's name, the refusals, the one-at-a-time slot, the row's
//! view, the Keychain write and delete against a fake store that checks the gate, and the source pins for what no
//! test can run (the commands' threads and registration). Wired from `lib.rs` as `#[cfg(test)] mod arvid_connect_tests;`.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::ai::arvid::Config;
use crate::ai::config::ConfigError;
use crate::ai::provider::Vendor;
use crate::arvid_connect::*;
use crate::login::StoredAccount;
use crate::panel::MAIN_LABEL;
use crate::setup_import::AccountStore;

const SITE: &str = "https://account.example.test";
const SERVER: &str = "https://gw.example.test";

fn endpoints() -> AccountEndpoints {
    AccountEndpoints::new(SITE, "Kari's MacBook")
}

fn query(url: &str) -> HashMap<String, String> {
    tauri::Url::parse(url).unwrap().query_pairs().into_owned().collect()
}

fn port_of(redirect_uri: &str) -> u16 {
    redirect_uri.rsplit(':').next().unwrap().parse().unwrap()
}

/// What a browser sends to the loopback: one request line, then it reads the page.
fn knock(port: u16, path: &str) -> String {
    let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
    write!(s, "GET {path} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
    let mut out = String::new();
    let _ = s.read_to_string(&mut out);
    out
}

fn later() -> Instant {
    Instant::now() + Duration::from_secs(10)
}

// ---- The browser round trip ----

#[test]
fn the_allow_address_is_the_site_with_the_oauth_pairs_and_the_device_name() {
    let seen = RefCell::new(String::new());
    // Cancelled before the wait: the address is built and handed to the opener, then the wait ends at once.
    let got = connect_flow(&endpoints(), &AtomicBool::new(true), later(), |url| { *seen.borrow_mut() = url.to_string(); Ok(()) }, |_| panic!("no code, no exchange"));
    assert_eq!(got, Ok(None));
    let url = tauri::Url::parse(&seen.borrow()).unwrap();
    assert_eq!(url.origin().unicode_serialization(), SITE);
    assert_eq!(url.path(), "/connect");
    let q = query(&seen.borrow());
    for (k, v) in [("client_id", "arvid"), ("response_type", "code"), ("scope", ""), ("code_challenge_method", "S256"), ("device_name", "Kari's MacBook")] {
        assert_eq!(q.get(k).map(String::as_str), Some(v), "{k}");
    }
    let redirect = &q["redirect_uri"];
    assert!(redirect.starts_with("http://127.0.0.1:"), "{redirect}");
    assert!(port_of(redirect) >= 1024, "{redirect}");
    assert_eq!(redirect, &format!("http://127.0.0.1:{}", port_of(redirect)), "no path, query or fragment after the port");
    assert_eq!((q["state"].len(), q["code_challenge"].len()), (43, 43), "32 random bytes each, base64url");
    assert_eq!(q.len(), 8, "exactly the OAuth pairs and the device name: {q:?}");
}

#[test]
fn the_code_under_our_state_is_exchanged_with_its_verifier_and_a_stranger_is_ignored() {
    let seen: RefCell<Option<HashMap<String, String>>> = RefCell::new(None);
    let browser = RefCell::new(None);
    let got = connect_flow(
        &endpoints(),
        &AtomicBool::new(false),
        later(),
        |url| {
            let q = query(url);
            let port = port_of(&q["redirect_uri"]);
            // The listener is bound before the browser opens: a connection made now is accepted, then dropped unread.
            drop(TcpStream::connect(("127.0.0.1", port)).expect("the listener is bound before the browser opens"));
            let state = q["state"].clone();
            *browser.borrow_mut() = Some(std::thread::spawn(move || (knock(port, "/?code=stolen&state=someone-else"), knock(port, &format!("/?code=c-1&state={state}")))));
            *seen.borrow_mut() = Some(q);
            Ok(())
        },
        |grant| {
            let q = seen.borrow().clone().unwrap();
            assert_eq!(grant.code, "c-1", "only the code under our own state");
            assert_eq!(grant.redirect_uri, q["redirect_uri"], "the exchange names the redirect the address named");
            assert_eq!(grant.verifier.len(), 43);
            assert_eq!(crate::oauth::challenge_for(&grant.verifier), q["code_challenge"], "the verifier the challenge was made from");
            Ok("arvid_ck_test".into())
        },
    );
    assert_eq!(got, Ok(Some("arvid_ck_test".to_string())));
    let (stranger, ours) = browser.borrow_mut().take().unwrap().join().unwrap();
    assert!(stranger.starts_with("HTTP/1.1 404"), "a code under another state is a stranger's: {stranger}");
    assert!(ours.starts_with("HTTP/1.1 200") && ours.contains("This computer is connected to your Arvid account."), "{ours}");
}

#[test]
fn a_cancel_on_the_allow_page_is_no_error_and_nothing_is_exchanged() {
    let browser = RefCell::new(None);
    let got = connect_flow(
        &endpoints(),
        &AtomicBool::new(false),
        later(),
        |url| {
            let q = query(url);
            let (port, state) = (port_of(&q["redirect_uri"]), q["state"].clone());
            *browser.borrow_mut() = Some(std::thread::spawn(move || knock(port, &format!("/?error=access_denied&state={state}"))));
            Ok(())
        },
        |_| panic!("a denial is never exchanged"),
    );
    assert_eq!(got, Ok(None), "the person's choice, not an error");
    let page = browser.borrow_mut().take().unwrap().join().unwrap();
    assert!(page.contains("This computer was not connected. You can close this tab."), "{page}");
}

#[test]
fn cancel_and_the_deadline_end_the_wait_and_close_the_listener() {
    let port = Cell::new(0u16);
    let cancel = AtomicBool::new(false);
    let got = std::thread::scope(|s| {
        s.spawn(|| {
            std::thread::sleep(Duration::from_millis(300));
            cancel.store(true, Ordering::Relaxed);
        });
        connect_flow(&endpoints(), &cancel, later(), |url| { port.set(port_of(&query(url)["redirect_uri"])); Ok(()) }, |_| panic!("no code, no exchange"))
    });
    assert_eq!(got, Ok(None), "Cancel in the app");
    assert!(TcpStream::connect(("127.0.0.1", port.get())).is_err(), "Cancel leaves no listener");
    let started = Instant::now();
    let got = connect_flow(&endpoints(), &AtomicBool::new(false), Instant::now() + Duration::from_millis(300), |url| { port.set(port_of(&query(url)["redirect_uri"])); Ok(()) }, |_| panic!("no code, no exchange"));
    assert_eq!(got, Err("No answer from the browser. Press Connect again".to_string()));
    assert!(started.elapsed() < Duration::from_secs(5), "the deadline ends the wait");
    assert!(TcpStream::connect(("127.0.0.1", port.get())).is_err(), "the deadline leaves no listener");
}

#[test]
fn a_browser_that_does_not_open_is_an_error_and_nothing_waits() {
    let port = Cell::new(0u16);
    let started = Instant::now();
    let got = connect_flow(&endpoints(), &AtomicBool::new(false), later(), |url| { port.set(port_of(&query(url)["redirect_uri"])); Err("browser: no handler for https".into()) }, |_| panic!("no code, no exchange"));
    assert_eq!(got, Err("The browser could not be opened".to_string()));
    assert!(started.elapsed() < Duration::from_secs(5), "no wait after a failed open");
    assert!(TcpStream::connect(("127.0.0.1", port.get())).is_err(), "no listener left behind");
}

#[test]
fn an_exchange_that_fails_is_the_answer_and_each_connect_has_its_own_state() {
    let mut states = Vec::new();
    for _ in 0..2 {
        let browser = RefCell::new(None);
        let got = connect_flow(
            &endpoints(),
            &AtomicBool::new(false),
            later(),
            |url| {
                let q = query(url);
                let (port, state) = (port_of(&q["redirect_uri"]), q["state"].clone());
                states.push(state.clone());
                *browser.borrow_mut() = Some(std::thread::spawn(move || knock(port, &format!("/?code=c-1&state={state}"))));
                Ok(())
            },
            |_| Err("The Arvid account did not accept this computer. Press Connect again".into()),
        );
        assert_eq!(got, Err("The Arvid account did not accept this computer. Press Connect again".to_string()));
        browser.borrow_mut().take().unwrap().join().unwrap();
    }
    assert_ne!(states[0], states[1], "a new state for every connect");
}

#[test]
fn debug_never_prints_a_code_a_verifier_or_the_computers_name() {
    let g = Grant { code: "c-SECRET".into(), verifier: "v-SECRET".into(), redirect_uri: "http://127.0.0.1:4321".into() };
    let shown = format!("{g:?}");
    assert!(!shown.contains("c-SECRET") && !shown.contains("v-SECRET") && shown.contains("<redacted>"), "{shown}");
    let e = format!("{:?}", AccountEndpoints::new(SITE, "Kari's MacBook"));
    assert!(!e.contains("Kari"), "{e}");
}

#[test]
fn the_pages_say_connected_and_not_connected() {
    assert!(CONNECT_PAGES.done.contains("This computer is connected to your Arvid account. You can close this tab and go back to Arvid."));
    assert!(CONNECT_PAGES.denied.contains("This computer was not connected. You can close this tab."));
    assert!(!CONNECT_PAGES.done.contains("signed in"));
}

// ---- The token call ----

fn http(status: &str, body: &str) -> String {
    format!("HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
}

/// A portal that takes one request on 127.0.0.1, answers `answer` and hands back the request it read (head and body).
fn fake_portal(answer: String) -> (String, std::thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let site = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let server = std::thread::spawn(move || {
        let (mut s, _) = listener.accept().unwrap();
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let (mut got, mut buf) = (Vec::new(), [0u8; 4096]);
        loop {
            let text = String::from_utf8_lossy(&got).to_string();
            if let Some(end) = text.find("\r\n\r\n") {
                let len = text[..end]
                    .lines()
                    .find_map(|l| {
                        let l = l.to_ascii_lowercase();
                        l.strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap())
                    })
                    .unwrap_or(0);
                if got.len() >= end + 4 + len {
                    break;
                }
            }
            let n = s.read(&mut buf).unwrap();
            assert!(n > 0, "the request ended early");
            got.extend_from_slice(&buf[..n]);
        }
        s.write_all(answer.as_bytes()).unwrap();
        String::from_utf8_lossy(&got).to_string()
    });
    (site, server)
}

fn grant() -> Grant {
    Grant { code: "c-SECRET1".into(), verifier: "v-SECRET1".into(), redirect_uri: "http://127.0.0.1:4321".into() }
}

#[test]
fn the_token_call_carries_the_portal_headers_and_the_plain_oauth_form() {
    let (site, server) = fake_portal(http("200 OK", r#"{"access_token":"arvid_ck_test","token_type":"bearer"}"#));
    let e = AccountEndpoints::new(&site, "Kari's MacBook");
    let key = tauri::async_runtime::block_on(exchange_for_key(&connect_client(&site), &e, &grant()));
    let request = server.join().unwrap();
    assert_eq!(key, Ok("arvid_ck_test".to_string()));
    let lower = request.to_lowercase();
    assert!(lower.starts_with("post /api/connect/token http/1.1\r\n"), "{request}");
    assert!(lower.contains(&format!("\r\norigin: {site}\r\n")), "Origin is the site, byte for byte: {request}");
    assert!(lower.contains("\r\nx-portal-request: 1\r\n"), "{request}");
    assert!(lower.contains("\r\ncontent-type: application/x-www-form-urlencoded"), "{request}");
    assert!(!lower.contains("\r\ncookie:") && !lower.contains("\r\nauthorization:"), "no session and no bearer: {request}");
    let body = request.split("\r\n\r\n").nth(1).unwrap();
    let form: Vec<(String, String)> = tauri::Url::parse(&format!("http://x/?{body}")).unwrap().query_pairs().into_owned().collect();
    let want: Vec<(String, String)> = [("client_id", "arvid"), ("code", "c-SECRET1"), ("redirect_uri", "http://127.0.0.1:4321"), ("grant_type", "authorization_code"), ("code_verifier", "v-SECRET1")]
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    assert_eq!(form, want, "exactly the five pairs, each once, no client_secret");
}

#[test]
fn every_refusal_is_one_sentence_with_no_code_key_or_address() {
    let refused = "The Arvid account did not accept this computer. Press Connect again";
    let unreachable = "The Arvid account website could not be reached. Press Connect again";
    let no_key = "The Arvid account sent no key. Press Connect again";
    for (answer, want) in [
        (http("400 Bad Request", r#"{"error":"invalid_grant","message":"the code is not valid"}"#), refused),
        (http("403 Forbidden", r#"{"error":"forbidden_origin","message":"x"}"#), unreachable),
        (http("404 Not Found", r#"{"error":"not_found","message":"x"}"#), unreachable),
        (http("429 Too Many Requests", r#"{"error":"slow_down","message":"x"}"#), unreachable),
        (http("500 Internal Server Error", "oops"), unreachable),
        (http("200 OK", r#"{"access_token":"not-a-key-SECRET2","token_type":"bearer"}"#), no_key),
    ] {
        let (site, server) = fake_portal(answer);
        let got = tauri::async_runtime::block_on(exchange_for_key(&connect_client(&site), &AccountEndpoints::new(&site, "Kari's MacBook"), &grant()));
        server.join().unwrap();
        let e = got.unwrap_err();
        assert_eq!(e, want);
        for secret in ["SECRET1", "SECRET2", "127.0.0.1", "invalid_grant", "slow_down"] {
            assert!(!e.contains(secret), "{e}");
        }
    }
    // Nobody answers at all.
    let closed = { let l = TcpListener::bind("127.0.0.1:0").unwrap(); format!("http://127.0.0.1:{}", l.local_addr().unwrap().port()) };
    let got = tauri::async_runtime::block_on(exchange_for_key(&connect_client(&closed), &AccountEndpoints::new(&closed, "Kari's MacBook"), &grant()));
    assert_eq!(got, Err(unreachable.to_string()));
}

/// The code, the verifier and the key go only to the site Rust read from `ai.json`: no proxy matcher (the spec client's
/// rule, `login/fetch.rs`), which also keeps a shell proxy variable from breaking the local stack.
#[test]
fn the_connect_client_goes_to_the_site_directly() {
    assert!(!format!("{:?}", connect_client(SITE)).contains("proxies"));
    assert!(format!("{:?}", crate::oauth::http_client()).contains("proxies"), "the check can see a proxy matcher");
}

/// The code and the verifier go only to the site, and the key comes only from it: a redirect from the token address
/// is not followed (it reads as "could not be reached"), so no second address hears the form or answers a key.
#[test]
fn the_token_call_follows_no_redirect() {
    let elsewhere = TcpListener::bind("127.0.0.1:0").unwrap();
    elsewhere.set_nonblocking(true).unwrap();
    let to = format!("http://127.0.0.1:{}/api/connect/token", elsewhere.local_addr().unwrap().port());
    let stop = std::sync::Arc::new(AtomicBool::new(false));
    let stopped = stop.clone();
    let heard = std::thread::spawn(move || {
        while !stopped.load(Ordering::Relaxed) {
            if let Ok((mut s, _)) = elsewhere.accept() {
                s.set_nonblocking(false).unwrap();
                s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut buf = [0u8; 4096];
                let n = s.read(&mut buf).unwrap_or(0);
                let _ = s.write_all(http("200 OK", r#"{"access_token":"arvid_ck_elsewhere","token_type":"bearer"}"#).as_bytes());
                return String::from_utf8_lossy(&buf[..n]).to_string();
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        String::new()
    });
    let (site, server) = fake_portal(format!("HTTP/1.1 307 Temporary Redirect\r\nlocation: {to}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"));
    let got = tauri::async_runtime::block_on(exchange_for_key(&connect_client(&site), &AccountEndpoints::new(&site, "Kari's MacBook"), &grant()));
    server.join().unwrap();
    stop.store(true, Ordering::Relaxed);
    let heard = heard.join().unwrap();
    assert_eq!(heard, "", "a second address heard the token call");
    assert_eq!(got, Err("The Arvid account website could not be reached. Press Connect again".to_string()));
}

// ---- The computer's name ----

#[test]
fn the_device_name_is_the_computers_name_cleaned_and_capped() {
    assert_eq!(device_name_from(Some("Kari's MacBook\n")), "Kari's MacBook");
    assert_eq!(device_name_from(Some("  Ann\u{7}s\tMac   Pro ")), "Ann s Mac Pro");
    assert_eq!(device_name_from(Some("x\u{0}y")), "x y");
    assert_eq!(device_name_from(Some(&"æ".repeat(250))).chars().count(), 200, "at most 200 characters, not bytes");
    assert_eq!(device_name_from(Some(&format!("{} x", "a".repeat(199)))), "a".repeat(199), "a cut never ends in a space");
    for empty in [None, Some(""), Some(" \n\t ")] {
        assert_eq!(device_name_from(empty), "A computer with Arvid", "{empty:?}");
    }
    assert!(!device_name_from(Some("a\u{1b}[31mb")).chars().any(char::is_control), "no control character reaches Allow");
}

// ---- Refusals, the slot, the row ----

fn with_site() -> Result<Vendor, ConfigError> {
    Ok(Vendor::Arvid(Config { server: SERVER.into(), site: Some(SITE.into()) }))
}
fn key_only() -> Result<Vendor, ConfigError> {
    Ok(Vendor::Arvid(Config { server: SERVER.into(), site: None }))
}
fn google() -> Result<Vendor, ConfigError> {
    Ok(Vendor::Google(crate::ai::google::Config { project: "acme-ai-1".into() }))
}
fn missing() -> Result<Vendor, ConfigError> {
    Err(ConfigError::Missing)
}

#[test]
fn connect_and_disconnect_are_refused_in_this_order() {
    let read = Cell::new(false);
    let go = |direct: bool, label: &str, busy: bool, running: bool, vendor: Result<Vendor, ConfigError>, verb: Verb| admitted(direct, label, busy, running, || { read.set(true); vendor }, verb);
    let err = |s: &str| Err::<Account, String>(s.to_string());
    assert_eq!(go(false, "panel", true, true, with_site(), Verb::Connect), err("Direct mode is off"));
    assert_eq!(go(true, "panel", true, true, with_site(), Verb::Connect), err("Only the main window can connect to the Arvid account"));
    assert_eq!(go(true, MAIN_LABEL, true, true, with_site(), Verb::Connect), err("Stop the meeting first, then connect"));
    assert_eq!(go(true, MAIN_LABEL, true, true, with_site(), Verb::Disconnect), err("Stop the meeting first, then disconnect"));
    assert_eq!(go(true, MAIN_LABEL, false, true, with_site(), Verb::Connect), err("Arvid is already connecting"));
    assert_eq!(go(true, MAIN_LABEL, false, true, with_site(), Verb::Disconnect), err("Cancel the connect first, then disconnect"));
    assert!(!read.get(), "nothing is read before those refusals");
    for vendor in [key_only as fn() -> Result<Vendor, ConfigError>, google, missing] {
        for verb in [Verb::Connect, Verb::Disconnect] {
            assert_eq!(go(true, MAIN_LABEL, false, false, vendor(), verb), err("This setup has no Arvid account website. Import the setup file from your Arvid account"), "{verb:?}");
        }
    }
    for verb in [Verb::Connect, Verb::Disconnect] {
        assert_eq!(go(true, MAIN_LABEL, false, false, with_site(), verb), Ok(Account { site: SITE.into(), server: SERVER.into() }));
    }
}

#[test]
fn one_connect_at_a_time_and_each_starts_uncancelled() {
    let s = ConnectState::default();
    s.cancel.store(true, Ordering::Relaxed);
    let first = s.begin().expect("the slot is free");
    assert!(!s.cancel.load(Ordering::Relaxed), "a new connect starts uncancelled");
    assert!(s.running());
    assert!(s.begin().is_none(), "a second connect while one runs");
    drop(first);
    assert!(!s.running(), "the slot is freed however the connect ended");
    assert!(s.begin().is_some());
}

#[test]
fn the_row_reads_connected_only_with_an_item_for_this_server() {
    let item = |server: &str| Ok(Some(StoredAccount { server: server.into(), key: "arvid_ck_test".into() }));
    let view = |site: Option<&str>, connected: bool, connecting: bool| ConnectView { site: site.map(String::from), connected, connecting };
    assert_eq!(connect_view(with_site(), || item(SERVER), false), view(Some("account.example.test"), true, false));
    assert_eq!(connect_view(with_site(), || item("https://other.example.test"), false), view(Some("account.example.test"), false, false));
    assert_eq!(connect_view(with_site(), || Ok(None), false), view(Some("account.example.test"), false, false));
    assert_eq!(connect_view(with_site(), || Err("keychain: locked".into()), false), view(Some("account.example.test"), false, false));
    assert_eq!(connect_view(with_site(), || Ok(None), true), view(Some("account.example.test"), false, true));
    // No website: no row, and the Keychain is not asked.
    for vendor in [key_only as fn() -> Result<Vendor, ConfigError>, google, missing] {
        assert_eq!(connect_view(vendor(), || panic!("the Keychain is not asked"), false), view(None, false, false));
    }
    let json = serde_json::to_string(&connect_view(with_site(), || item(SERVER), false)).unwrap();
    assert_eq!(json, r#"{"site":"account.example.test","connected":true,"connecting":false}"#, "the view never carries the key or an address");
}

#[test]
fn the_last_check_refuses_a_meeting_or_a_changed_setup() {
    let account = Account { site: SITE.into(), server: SERVER.into() };
    let changed = Err("The setup changed while connecting. Press Connect again".to_string());
    assert_eq!(still_the_same(false, with_site(), &account), Ok(SERVER.to_string()));
    assert_eq!(still_the_same(true, with_site(), &account), Err("Stop the meeting first, then connect".to_string()));
    let other_server = Ok(Vendor::Arvid(Config { server: "https://other.example.test".into(), site: Some(SITE.into()) }));
    let other_site = Ok(Vendor::Arvid(Config { server: SERVER.into(), site: Some("https://elsewhere.example.test".into()) }));
    for vendor in [other_server, other_site, key_only(), google(), missing()] {
        assert_eq!(still_the_same(false, vendor, &account), changed);
    }
}

// ---- The Keychain item ----

/// A store that records its calls and checks that the gate is held for each.
struct Fake {
    gate: Mutex<()>,
    item: RefCell<Option<StoredAccount>>,
    log: RefCell<Vec<&'static str>>,
    fail_write: bool,
    /// `Some(answer)`: the delete fails with it, as the real store answers the Keychain's code (`Some(n)`) or no code.
    delete_fails: Option<Option<i32>>,
}

impl Fake {
    fn new(item: Option<StoredAccount>) -> Self {
        Self { gate: Mutex::new(()), item: RefCell::new(item), log: RefCell::new(Vec::new()), fail_write: false, delete_fails: None }
    }
}

impl AccountStore for Fake {
    fn read(&self) -> Result<Option<StoredAccount>, String> {
        assert!(self.gate.try_lock().is_err(), "the secrets gate is held during read");
        self.log.borrow_mut().push("read");
        Ok(self.item.borrow().clone())
    }
    fn write(&self, a: &StoredAccount) -> Result<(), String> {
        assert!(self.gate.try_lock().is_err(), "the secrets gate is held during write");
        self.log.borrow_mut().push("write");
        if self.fail_write {
            return Err("keychain: denied arvid_ck_test".into());
        }
        *self.item.borrow_mut() = Some(a.clone());
        Ok(())
    }
    fn delete(&self) -> Result<(), Option<i32>> {
        assert!(self.gate.try_lock().is_err(), "the secrets gate is held during delete");
        self.log.borrow_mut().push("delete");
        if let Some(answer) = self.delete_fails {
            return Err(answer);
        }
        *self.item.borrow_mut() = None;
        Ok(())
    }
}

#[test]
fn the_key_is_stored_for_the_setups_server_under_the_gate_after_a_last_check() {
    let f = Fake::new(None);
    let stored = store_key(&f.gate, &f, || { assert!(f.gate.try_lock().is_err(), "the last check runs under the gate"); Ok(SERVER.to_string()) }, "arvid_ck_test".into());
    assert_eq!(stored, Ok(()));
    assert_eq!(*f.item.borrow(), Some(StoredAccount { server: SERVER.into(), key: "arvid_ck_test".into() }), "the server is the setup's");
    assert_eq!(*f.log.borrow(), ["write"]);
    // The last check refuses (a meeting started, the setup changed): nothing is written.
    let old = StoredAccount { server: SERVER.into(), key: "arvid_ck_old".into() };
    let f = Fake::new(Some(old.clone()));
    assert_eq!(store_key(&f.gate, &f, || Err("Stop the meeting first, then connect".into()), "arvid_ck_new".into()), Err("Stop the meeting first, then connect".to_string()));
    assert_eq!(*f.item.borrow(), Some(old.clone()));
    assert!(f.log.borrow().is_empty());
    // A write that fails is one sentence, with no key in it.
    let mut f = Fake::new(Some(old));
    f.fail_write = true;
    assert_eq!(store_key(&f.gate, &f, || Ok(SERVER.to_string()), "arvid_ck_new".into()), Err("The key could not be saved on this computer".to_string()));
}

#[test]
fn disconnect_deletes_the_item_under_the_gate_and_nothing_else() {
    let f = Fake::new(Some(StoredAccount { server: SERVER.into(), key: "arvid_ck_test".into() }));
    assert_eq!(remove_key(&f.gate, &f, SERVICE), Ok(()));
    assert_eq!(*f.item.borrow(), None);
    assert_eq!(*f.log.borrow(), ["delete"]);
    let f = Fake::new(None);
    assert_eq!(remove_key(&f.gate, &f, SERVICE), Ok(()), "nothing to delete is fine");
}

/// A made-up service: the real one is the build's own (`identity::login_service`), never a literal here.
const SERVICE: &str = "svc.test";

/// The account's delete keeps the Keychain's code and only the code. The refusals an item saved by an earlier,
/// differently signed build gets are one class, every other code the other, no code a third; the item stays (no
/// local forget), one delete under the gate.
#[test]
fn disconnect_keeps_the_keychain_code_by_class_and_names_the_service() {
    let rows: [(Option<i32>, &str); 9] = [
        (Some(-25293), "keychain-remove:refused:-25293:svc.test"),
        (Some(-25308), "keychain-remove:refused:-25308:svc.test"),
        (Some(-128), "keychain-remove:refused:-128:svc.test"),
        (Some(-25244), "keychain-remove:refused:-25244:svc.test"),
        (Some(-61), "keychain-remove:other:-61:svc.test"),
        (Some(-25299), "keychain-remove:other:-25299:svc.test"),
        (Some(i32::MIN), "keychain-remove:other:-2147483648:svc.test"),
        (Some(1), "keychain-remove:other:1:svc.test"),
        (None, "keychain-remove:none"),
    ];
    for (code, want) in rows {
        let item = StoredAccount { server: SERVER.into(), key: "arvid_ck_test".into() };
        let mut f = Fake::new(Some(item.clone()));
        f.delete_fails = Some(code);
        assert_eq!(remove_key(&f.gate, &f, SERVICE), Err(want.to_string()), "{code:?}");
        assert_eq!(*f.item.borrow(), Some(item), "{code:?}: the item is still there, nothing forgotten");
        assert_eq!(*f.log.borrow(), ["delete"], "{code:?}: one delete, under the gate");
        assert_eq!(remove_answer(code, SERVICE), want, "{code:?}");
    }
    assert_eq!(KEYCHAIN_REFUSED, [-25293, -25308, -128, -25244]);
}

/// errSecItemNotFound: nothing to delete is a Disconnect that worked.
#[test]
fn not_found_is_a_disconnect_that_worked() {
    let mut f = Fake::new(None);
    f.delete_fails = Some(Some(-25300));
    assert_eq!(remove_key(&f.gate, &f, SERVICE), Ok(()));
}

/// No answer carries the key, the server, the item or Apple's words: the class, the code and the service only.
#[test]
fn no_answer_carries_the_key_the_server_or_apples_words() {
    let form = |s: &str| {
        let parts: Vec<&str> = s.split(':').collect();
        s == "keychain-remove:none"
            || (parts.len() == 4
                && parts[0] == "keychain-remove"
                && (parts[1] == "refused" || parts[1] == "other")
                && parts[2].parse::<i32>().is_ok()
                && parts[3] == SERVICE)
    };
    for code in [Some(-25293), Some(-25308), Some(-128), Some(-25244), Some(-61), Some(-34018), Some(i32::MAX), None] {
        let mut f = Fake::new(Some(StoredAccount { server: SERVER.into(), key: "arvid_ck_test".into() }));
        f.delete_fails = Some(code);
        let answer = remove_key(&f.gate, &f, SERVICE).unwrap_err();
        assert!(form(&answer), "{answer}");
        for leak in ["arvid_ck_test", "gw.example.test", "keychain:", "passphrase", "not correct", "interaction"] {
            assert!(!answer.contains(leak), "{answer} carries {leak}");
        }
    }
}

/// What no test can run: the Disconnect command names the build's own service (never a literal), a failed thread
/// answers the no-code form, the Keychain's code-carrying delete exists on each platform and keeps the number only,
/// and only the account item uses it (the sign-in's delete keeps its string).
#[test]
fn the_disconnect_names_the_builds_own_service_and_a_failed_thread_has_no_code() {
    let prod = include_str!("arvid_connect.rs").split("#[cfg(test)]").next().unwrap();
    assert_eq!(prod.matches("identity::login_service(identity::BUILD, identity::DEBUG)").count(), 1, "the build's own service, once");
    assert_eq!(prod.matches("remove_answer(None").count(), 1, "a failed thread is the no-code form");
    assert_eq!(prod.matches("The key could not be removed from this computer").count(), 0, "the plain sentence is the card's words now");
    assert_eq!(prod.matches(concat!("com.", "meenorah")).count(), 0, "no service literal");
    let keychain = include_str!("keychain.rs");
    assert_eq!(keychain.matches("fn delete_item_status(").count(), 3, "macOS, Windows and the rest");
    assert_eq!(keychain.matches("Some(e.code())").count(), 1, "the macOS arm keeps the number only, never Apple's message");
    let secrets = include_str!("login/secrets.rs").split("#[cfg(test)]").next().unwrap();
    assert!(secrets.contains("keychain::delete_item_status(service(), ACCOUNT_ARVID)"), "the account item alone uses it");
    assert_eq!(secrets.matches("keychain::delete_item(").count(), 1, "the sign-in's delete keeps its string");
}

// ---- What no test can run: the commands ----

/// The commands are Tauri glue no unit test can call, so the source is pinned: each asks the mode, does its Keychain
/// work off the main thread, takes the real gate, never uses the shared OAuth client, writes no log line, and is
/// registered with its state.
#[test]
fn the_commands_ask_the_mode_work_off_the_main_thread_and_are_registered() {
    let prod = include_str!("arvid_connect.rs").split("#[cfg(test)]").next().unwrap();
    for sig in ["pub async fn arvid_connect_status_get(", "pub async fn arvid_connect(", "pub async fn arvid_disconnect(", "pub fn arvid_connect_cancel("] {
        assert_eq!(prod.matches(sig).count(), 1, "{sig}");
    }
    assert_eq!(prod.matches("direct_mode::on()").count(), 3, "status, connect and disconnect each pass the mode");
    assert_eq!(prod.matches("any_busy()").count(), 3, "Connect's admission, Disconnect's admission and the last check before the write each ask the shell");
    assert_eq!(prod.matches("spawn_blocking(").count(), 2, "status and disconnect read and delete on the blocking pool");
    assert_eq!(prod.matches(".name(\"arvid-connect\".into())").count(), 1, "the wait, the exchange and the write run on their own thread");
    assert_eq!(prod.matches("secrets_gate").count(), 2, "the write and the delete take the login's real gate");
    assert_eq!(prod.matches("connect_client(").count(), 2, "the definition and the one call");
    assert_eq!(prod.matches("http_client(").count(), 0, "never the shared client: no portal headers, a proxy matcher");
    assert_eq!(prod.matches("let Some(_running) = state.begin() else { return Err(ALREADY.into()) };").count(), 1, "only the connect that takes the one slot runs");
    for word in ["println!", "eprintln!", "dbg!", "log::", "tracing::", "trace("] {
        assert_eq!(prod.matches(word).count(), 0, "no log line: {word}");
    }
    let lib = include_str!("lib.rs");
    for line in ["mod arvid_connect;", ".manage(arvid_connect::ConnectState::default())", "arvid_connect::arvid_connect_status_get,", "arvid_connect::arvid_connect,", "arvid_connect::arvid_connect_cancel,", "arvid_connect::arvid_disconnect,"] {
        assert!(lib.contains(line), "lib.rs: {line}");
    }
}

// ---- The local stack (CONTROLLER step C3; never in a suite) ----

/// The app's own connect against the local stack's portal: `cargo test -p arvid-capture
/// arvid_connect_tests::connect_against_the_local_stack -- --ignored --exact`, with `ARVID_CONNECT_SITE` (the stack
/// portal's `PORTAL_PUBLIC_ORIGIN`, `http://localhost:<port>`), `ARVID_CONNECT_URL_FILE` (where the Allow address is
/// written for the browser driver, which signs in and presses Allow) and `ARVID_CONNECT_KEY_FILE` (where the key goes,
/// mode 0600, for the driver to prove with a meeting create). No Keychain item is written and nothing is printed.
#[test]
#[ignore]
fn connect_against_the_local_stack() {
    let var = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"));
    let (site, url_file, key_file) = (var("ARVID_CONNECT_SITE"), var("ARVID_CONNECT_URL_FILE"), var("ARVID_CONNECT_KEY_FILE"));
    assert!(crate::ai::arvid::address_ok(&site, true).is_some(), "the site is the stack's http://localhost:<port>");
    let private = |path: &str, text: &str| -> Result<(), String> {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
        opts.open(path).and_then(|mut f| f.write_all(text.as_bytes())).map_err(|e| e.kind().to_string())
    };
    let e = AccountEndpoints::new(&site, "Kari's MacBook");
    let client = connect_client(&site);
    let got = connect_flow(&e, &AtomicBool::new(false), Instant::now() + CONNECT_DEADLINE, |url| private(&url_file, url), |grant| {
        tauri::async_runtime::block_on(exchange_for_key(&client, &e, grant))
    });
    let key = got.expect("the exchange answered").expect("Allow, not Cancel");
    assert!(crate::ai::arvid::key_ok(&key));
    private(&key_file, &key).unwrap();
}
