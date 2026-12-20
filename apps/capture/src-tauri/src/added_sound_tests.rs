//! The sound of an added file goes up from its meeting folder: the one `audio_source.*`, whole, with the headers it was
//! given and nothing else. Everything goes through `put_for`, against a listener on this computer; made-up meetings in
//! temp folders only.

use std::collections::BTreeMap;
use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use tauri::async_runtime::block_on;

use crate::added_sound::{self, Ask};
use crate::panel::MAIN_LABEL;
use crate::shell::ShellState;

const ID: &str = "supplier-meeting_2026-11-12_130500";
const SOUND: &[u8] = b"made-up sound";

fn meeting() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let events = tmp.path().join("events");
    fs::create_dir_all(events.join(ID)).unwrap();
    fs::write(events.join(ID).join("audio_source.m4a"), SOUND).unwrap();
    fs::write(events.join(ID).join("photo_01.jpg"), "not the sound").unwrap();
    (tmp, events)
}

fn listener() -> (TcpListener, String) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://localhost:{}/sounds/x?X-Amz-Signature=sig-marker", l.local_addr().unwrap().port());
    (l, url)
}

fn ask(url: &str) -> Ask {
    let headers = BTreeMap::from([("content-type".to_string(), "audio/mp4".to_string()), ("x-amz-acl".to_string(), "private".to_string())]);
    Ask { folder: ID.into(), url: url.into(), headers, bytes: SOUND.len() as u64, limit_s: 30 }
}

async fn put_for(label: &str, direct: bool, dev: bool, events: &Path, ask: Ask) -> Result<(), String> {
    added_sound::put_for(label, direct, dev, events, ask, |_| {}).await
}

/// Takes one request to the end of its body and answers it.
fn serve(l: TcpListener, answer: String) -> JoinHandle<(String, Vec<u8>)> {
    std::thread::spawn(move || {
        let (mut s, _) = l.accept().unwrap();
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let (mut got, mut buf) = (Vec::new(), [0u8; 4096]);
        let split = loop {
            if let Some(i) = got.windows(4).position(|w| w == b"\r\n\r\n") {
                if got.len() >= i + 4 + SOUND.len() {
                    break i + 4;
                }
            }
            let n = s.read(&mut buf).unwrap();
            assert!(n > 0, "the request ended before its body");
            got.extend_from_slice(&buf[..n]);
        };
        s.write_all(answer.as_bytes()).unwrap();
        (String::from_utf8_lossy(&got[..split]).to_lowercase(), got[split..].to_vec())
    })
}

fn status(line: &str) -> String {
    format!("HTTP/1.1 {line}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
}

fn nobody_came(l: &TcpListener) -> bool {
    l.set_nonblocking(true).unwrap();
    matches!(l.accept(), Err(e) if e.kind() == ErrorKind::WouldBlock)
}

#[test]
fn the_sound_goes_up_whole_with_the_given_headers_and_nothing_else() {
    let (_tmp, events) = meeting();
    let (l, url) = listener();
    let server = serve(l, status("200 OK"));
    assert_eq!(block_on(put_for(MAIN_LABEL, true, true, &events, ask(&url))), Ok(()));
    let (head, body) = server.join().unwrap();
    assert_eq!(body, SOUND);
    assert!(head.starts_with("put /sounds/x?x-amz-signature=sig-marker http/1.1"), "{head}");
    for line in ["content-type: audio/mp4\r\n", "x-amz-acl: private\r\n"] {
        assert_eq!(head.matches(line).count(), 1, "{line}: {head}");
    }
    assert_eq!(head.matches("content-length: 13\r\n").count(), 1, "{head}");
    for no in ["transfer-encoding", "authorization", "cookie", "supplier"] {
        assert!(!head.contains(no), "{no}: {head}");
    }
}

#[test]
fn a_given_length_is_sent_once_and_must_be_the_files() {
    let (_tmp, events) = meeting();
    let (l, url) = listener();
    let server = serve(l, status("200 OK"));
    let mut same = ask(&url);
    same.headers.insert("Content-Length".into(), "13".into());
    assert_eq!(block_on(put_for(MAIN_LABEL, true, true, &events, same)), Ok(()));
    assert_eq!(server.join().unwrap().0.matches("content-length").count(), 1);
    let (l, url) = listener();
    let mut other = ask(&url);
    other.headers.insert("content-length".into(), "14".into());
    assert_eq!(block_on(put_for(MAIN_LABEL, true, true, &events, other)), Err("bad_address".into()));
    assert!(nobody_came(&l));
}

#[test]
fn nothing_is_sent_for_another_window_folder_file_size_address_or_header() {
    let (tmp, events) = meeting();
    let (l, url) = listener();
    let run = |label: &str, direct: bool, dev: bool, ask: Ask| block_on(put_for(label, direct, dev, &events, ask)).unwrap_err();
    assert_eq!(run(MAIN_LABEL, false, true, ask(&url)), "off");
    assert_eq!(run("panel", true, true, ask(&url)), "wrong_window");
    for folder in ["", "..", "../events", "missing", ".hidden", "a/b", "a\\b", "C:x"] {
        assert_eq!(run(MAIN_LABEL, true, true, Ask { folder: folder.into(), ..ask(&url) }), "no_sound", "{folder:?}");
    }
    assert_eq!(run(MAIN_LABEL, true, true, Ask { bytes: 12, ..ask(&url) }), "changed");
    assert_eq!(run(MAIN_LABEL, true, false, ask(&url)), "bad_address", "this computer is an address in a dev build only");
    for bad in ["http://storage.example.test/x", "file:///etc/hosts", "https://me@storage.example.test/x", "not an address", ""] {
        assert_eq!(run(MAIN_LABEL, true, true, ask(bad)), "bad_address", "{bad:?}");
    }
    for (name, value) in [("Authorization", "Bearer x"), ("cookie", "a=b"), ("Host", "other.example.test"), ("transfer-encoding", "chunked"), ("bad name", "x"), ("x-ok", "a\nb")] {
        let mut a = ask(&url);
        a.headers.insert(name.into(), value.into());
        assert_eq!(run(MAIN_LABEL, true, true, a), "bad_address", "{name}");
    }
    // Two sounds, none, and a link to a file elsewhere.
    let sound = events.join(ID).join("audio_source.m4a");
    fs::write(events.join(ID).join("audio_source.mp3"), SOUND).unwrap();
    assert_eq!(run(MAIN_LABEL, true, true, ask(&url)), "no_sound", "two sounds");
    fs::remove_file(events.join(ID).join("audio_source.mp3")).unwrap();
    fs::remove_file(&sound).unwrap();
    assert_eq!(run(MAIN_LABEL, true, true, ask(&url)), "no_sound", "none");
    #[cfg(unix)]
    {
        fs::write(tmp.path().join("elsewhere"), SOUND).unwrap();
        std::os::unix::fs::symlink(tmp.path().join("elsewhere"), &sound).unwrap();
        assert_eq!(run(MAIN_LABEL, true, true, ask(&url)), "no_sound", "a link is never followed");
    }
    let _ = &tmp;
    assert!(nobody_came(&l), "every refusal comes before a connection");
}

#[test]
fn no_kind_of_redirect_is_followed() {
    let (_tmp, events) = meeting();
    for line in ["301 Moved Permanently", "302 Found", "303 See Other", "307 Temporary Redirect", "308 Permanent Redirect"] {
        let (second, elsewhere) = listener();
        let (l, url) = listener();
        let server = serve(l, format!("HTTP/1.1 {line}\r\nlocation: {elsewhere}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"));
        let got = block_on(put_for(MAIN_LABEL, true, true, &events, Ask { limit_s: 2, ..ask(&url) }));
        assert_eq!(got, Err(format!("refused {}", &line[..3])), "{line}");
        server.join().unwrap();
        assert!(nobody_came(&second), "{line}");
    }
}

#[test]
fn every_failed_sending_is_a_word_without_the_address() {
    let (_tmp, events) = meeting();
    for (line, word) in [("202 Accepted", "refused 202"), ("403 Forbidden", "refused 403"), ("400 Bad Request", "refused 400"), ("503 Slow Down", "refused 503")] {
        let (l, url) = listener();
        let server = serve(l, status(line));
        assert_eq!(block_on(put_for(MAIN_LABEL, true, true, &events, ask(&url))), Err(word.into()));
        server.join().unwrap();
    }
    // Nobody listens there any more.
    let (l, url) = listener();
    drop(l);
    assert_eq!(block_on(put_for(MAIN_LABEL, true, true, &events, ask(&url))), Err("network".into()));
    // A storage that takes the connection and never answers.
    let (l, url) = listener();
    assert_eq!(block_on(put_for(MAIN_LABEL, true, true, &events, Ask { limit_s: 1, ..ask(&url) })), Err("too_slow".into()));
    drop(l);
}

#[test]
fn it_says_how_far_it_has_come_in_rising_whole_percents() {
    let (_tmp, events) = meeting();
    let (l, url) = listener();
    let server = serve(l, status("200 OK"));
    let seen = Arc::new(Mutex::new(Vec::new()));
    let told = seen.clone();
    assert_eq!(block_on(added_sound::put_for(MAIN_LABEL, true, true, &events, ask(&url), move |p| told.lock().unwrap().push(p))), Ok(()));
    server.join().unwrap();
    let seen = seen.lock().unwrap().clone();
    assert_eq!(seen.last(), Some(&100));
    assert!(seen.windows(2).all(|w| w[0] < w[1]), "{seen:?}");
}

#[test]
fn something_not_added_yet_asks_before_quitting_and_is_no_running_meeting() {
    let state = ShellState::default();
    assert!(!state.asks_first());
    state.note_unsaved(true);
    assert!(state.asks_first() && !state.any_busy(), "the setup import and the updater read any_busy");
    state.note_unsaved(false);
    assert!(!state.asks_first());
    // The Quit item (the app menu's and the tray's: one function) and the close rule of every system ask.
    let lib = include_str!("lib.rs");
    let quit = lib.split("fn quit_from_menu(").nth(1).expect("the one quit path").split("\n}\n").next().unwrap();
    assert!(quit.contains(".asks_first()"), "the one quit path asks first: {quit}");
    let menu = lib.split("id == QUIT_MENU_ID").nth(1).unwrap().split("SHOW_MAIN_MENU_ID").next().unwrap();
    assert!(menu.contains("quit_from_menu(app_handle)"), "the app menu's Quit runs it: {menu}");
    for (name, src) in [("panel.rs", include_str!("panel.rs")), ("panel_win.rs", include_str!("panel_win.rs")), ("panel_stub.rs", include_str!("panel_stub.rs"))] {
        let close = src.split("WindowEvent::CloseRequested { api, .. }").last().unwrap();
        assert!(close.contains(".asks_first()"), "{name}");
    }
}

#[test]
fn the_size_of_the_sound_is_asked_for_by_the_main_window_in_direct_mode_only() {
    let (tmp, events) = meeting();
    assert_eq!(added_sound::size_for(MAIN_LABEL, true, &events, ID), Ok(SOUND.len() as u64));
    assert_eq!(added_sound::size_for(MAIN_LABEL, false, &events, ID), Err("off".to_string()));
    assert_eq!(added_sound::size_for("panel", true, &events, ID), Err("wrong_window".to_string()));
    for folder in ["", "..", "missing", "a/b"] {
        assert_eq!(added_sound::size_for(MAIN_LABEL, true, &events, folder), Err("no_sound".to_string()), "{folder:?}");
    }
    #[cfg(unix)]
    {
        let sound = events.join(ID).join("audio_source.m4a");
        fs::remove_file(&sound).unwrap();
        fs::write(tmp.path().join("elsewhere"), SOUND).unwrap();
        std::os::unix::fs::symlink(tmp.path().join("elsewhere"), &sound).unwrap();
        assert_eq!(added_sound::size_for(MAIN_LABEL, true, &events, ID), Err("no_sound".to_string()), "a link is never followed");
    }
    let _ = &tmp;
}

#[test]
fn the_commands_are_there_ask_the_mode_and_log_nothing() {
    let src = include_str!("added_sound.rs");
    assert!(src.contains("pub async fn added_sound_put(") && src.contains("pub async fn added_sound_size("));
    assert!(src.contains("direct_mode::on()") && src.contains("identity::DEBUG"), "the mode and the dev build are asked, never written in");
    for no in ["println!", "eprintln!", "print!", "dbg!", "log::"] {
        assert!(!src.contains(no), "{no}");
    }
    let lib = include_str!("lib.rs");
    assert!(lib.contains("added_sound::added_sound_put,") && lib.contains("added_sound::added_sound_size,") && lib.contains("shell::set_unsaved,"));
    assert!(!lib.contains("arvid-sound"), "no scheme gives the sound to the window");
}

#[test]
fn a_large_sound_tells_each_percent_once() {
    let (_tmp, events) = meeting();
    const SIZE: u64 = 64 * 1024 * 1024;
    fs::File::create(events.join(ID).join("audio_source.m4a")).unwrap().set_len(SIZE).unwrap();
    let (l, url) = listener();
    let server = std::thread::spawn(move || {
        let (mut s, _) = l.accept().unwrap();
        s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        let (mut buf, mut got) = (vec![0u8; 256 * 1024], 0u64);
        while got < SIZE {
            let n = s.read(&mut buf).unwrap();
            assert!(n > 0, "the request ended before its body");
            got += n as u64;
        }
        s.write_all(status("200 OK").as_bytes()).unwrap();
    });
    let seen = Arc::new(Mutex::new(Vec::new()));
    let told = seen.clone();
    assert_eq!(block_on(added_sound::put_for(MAIN_LABEL, true, true, &events, Ask { bytes: SIZE, ..ask(&url) }, move |p| told.lock().unwrap().push(p))), Ok(()));
    server.join().unwrap();
    let seen = seen.lock().unwrap().clone();
    assert_eq!(seen.last(), Some(&100));
    assert!(seen.windows(2).all(|w| w[0] < w[1]), "{} answers for 100 percents", seen.len());
}

#[test]
fn only_audio_source_with_a_plain_ending_is_the_sound() {
    let (_tmp, events) = meeting();
    let dir = events.join(ID);
    for other in ["audio_source.", "audio_source.m4a.part", "audio_source.m 4a"] {
        fs::write(dir.join(other), "another file").unwrap();
    }
    assert_eq!(added_sound::size_for(MAIN_LABEL, true, &events, ID), Ok(SOUND.len() as u64));
    fs::remove_file(dir.join("audio_source.m4a")).unwrap();
    assert_eq!(added_sound::size_for(MAIN_LABEL, true, &events, ID), Err("no_sound".to_string()));
}

#[test]
fn an_address_with_only_a_password_is_refused() {
    let (_tmp, events) = meeting();
    let (l, url) = listener();
    let with = url.replace("http://", "http://:secret@");
    assert_eq!(block_on(put_for(MAIN_LABEL, true, true, &events, Ask { limit_s: 1, ..ask(&with) })), Err("bad_address".into()));
    assert!(nobody_came(&l));
}

#[test]
fn the_windows_word_reaches_the_quit_rule_and_closing_is_held_back_while_it_asks() {
    let shell = include_str!("shell.rs");
    let command = shell.split("pub fn set_unsaved(").nth(1).unwrap().split("\n}").next().unwrap();
    assert!(command.contains("state.note_unsaved(unsaved);"), "{command}");
    for (name, src) in [("panel.rs", include_str!("panel.rs")), ("panel_win.rs", include_str!("panel_win.rs")), ("panel_stub.rs", include_str!("panel_stub.rs"))] {
        let asks = src.split(".asks_first() {").nth(1).unwrap().split('}').next().unwrap();
        let (held, asked) = (asks.find("api.prevent_close();"), asks.find("crate::QUIT_MENU_EVENT"));
        assert!(held.is_some() && asked.is_some() && held < asked, "{name}: {asks}");
    }
}
