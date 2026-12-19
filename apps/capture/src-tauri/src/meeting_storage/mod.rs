//! Copies the team's finished meeting folders to the team's storage (open Arvid), with the team sign-in. Rust only:
//! no token reaches a webview. The decisions are pure and live in `plan.rs`, `put.rs` and `run.rs`; `http.rs` holds the
//! requests, `folder.rs` the disk and `app_io.rs` the glue to the team connection. This file holds the shared state,
//! the status and the four commands.
//!
//! Server mode (the full build) never gets here: the team connection answers off before any file is read, so the
//! status says `configured: false` and the other commands do nothing.

mod app_io;
mod folder;
pub(crate) mod http;
pub(crate) mod list;
mod list_lex;
pub(crate) mod names;
mod own;
pub(crate) mod page_line;
pub(crate) mod plan;
pub(crate) mod put;
pub(crate) mod request;
pub(crate) mod run;
pub(crate) mod sharing;
pub(crate) mod take_back;

use serde::Serialize;
use tauri::{AppHandle, Manager};

pub use run::FolderResult;
use request::Requests;
use run::StorageIo;

pub(crate) use folder::{resolve_folder, restart_since};
pub(crate) use own::own_names_here;
pub(crate) use run::safe_code;
#[cfg(test)]
pub(crate) use folder::{ensure_since, read_since};

use app_io::{ready, since_of, status_for};
use crate::shell::ShellState;
use crate::team::connection;

/// The managed state: a lock so only one pass runs at a time.
#[derive(Default)]
pub struct StorageState {
    pass: tauri::async_runtime::Mutex<()>,
}

impl StorageState {
    /// The lock every pass holds, so only one runs at a time.
    pub(crate) async fn one_pass(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.pass.lock().await
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageStatus {
    pub configured: bool,
    pub signed_in: bool,
    /// Always empty: a refusal is kept in the team state, not as a latch.
    pub latched: Option<String>,
    /// The team state holds a refusal: a meeting's end makes the whole sweep.
    pub retry: bool,
    pub account: Option<String>,
    pub container: Option<String>,
}

/// Whether sync is configured and signed in, and whether a refusal is recorded. The first look at a connected team
/// records `since`.
#[tauri::command]
pub async fn storage_sync_status(app: AppHandle) -> StorageStatus {
    let status = status_for(&connection::now(&app), connection::refused_before(&app) || sharing::waiting_now(&app) > 0);
    if status.configured {
        since_of(&app);
    }
    status
}

/// One finished meeting, by its folder name under the open build's events folder.
#[tauri::command]
pub async fn storage_sync_folder(app: AppHandle, folder: String) -> FolderResult {
    let Some((cfg, io)) = ready(&app) else { return FolderResult::off(None) };
    let state = app.state::<StorageState>();
    let _one_at_a_time = state.pass.lock().await;
    match io.resolve(&folder) {
        Ok(path) => run::sync_folder(&io, &cfg.base_url(), &folder, &path).await,
        Err(why) => {
            io.trace(&format!("storage sync: skipped ({why})"));
            FolderResult { status: "skipped", uploaded: 0, failed: 0, code: Some("not-ours".into()) }
        }
    }
}

/// The launch sweep (and the trailing pass): every own folder newer than `since`, except `exclude`.
#[tauri::command]
pub async fn storage_sync_sweep(app: AppHandle, exclude: Option<String>) -> FolderResult {
    let Some((cfg, io)) = ready(&app) else { return FolderResult::off(None) };
    let state = app.state::<StorageState>();
    let _one_at_a_time = state.pass.lock().await;
    let names = folder::folder_names(&io.events);
    let result = run::sweep(&io, &cfg.base_url(), names.clone(), since_of(&app), exclude.as_deref()).await;
    take_back::finish_waiting(&io, &cfg.base_url(), names.clone()).await;
    take_back::delete_again(&io, &cfg.base_url(), names).await;
    result
}

/// Settings opened on a storage refusal asks the storage once more: only while a refusal is recorded and no meeting
/// runs, and then as the whole sweep, which starts with a fresh token and reports its answer like any pass.
#[tauri::command]
pub async fn storage_sync_retry(app: AppHandle) -> FolderResult {
    if !connection::refused_before(&app) || app.state::<ShellState>().any_busy() {
        return FolderResult::off(None);
    }
    storage_sync_sweep(app, None).await
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::time::Duration;

    use tauri::Url;

    use super::app_io::status_for;
    use super::folder::{list_dir, read_marker_file, read_meeting_json, write_marker_file};
    use super::http::{client_for, send_delete, send_get, send_put};
    use super::*;
    use crate::team::connection::{Conn, Here};

    /// A file's own code, without its tests.
    fn prod(src: &'static str) -> &'static str {
        src.split_once(concat!("#[cfg(test)]\n", "mod tests {")).map_or(src, |(p, _)| p)
    }

    /// The team connection's where, and as whom while the team sign-in is signed in.
    fn here(email: Option<&str>) -> Here {
        Here { account: "acmearvidmeetings".into(), container: "meetings".into(), name: email.map(|_| "Kari Nordmann".to_string()), email: email.map(String::from) }
    }

    /// Server mode, team meetings off and no team connection are all `Conn::Off` or `NotConnected`: no pass at all.
    #[test]
    fn the_status_follows_the_team_connection_and_off_is_not_configured() {
        let off = StorageStatus { configured: false, signed_in: false, latched: None, retry: false, account: None, container: None };
        for c in [Conn::Off, Conn::NotConnected] {
            assert_eq!(status_for(&c, true), off, "{c:?}: no pass at all");
        }
        let kari = here(Some("kari@example.com"));
        let s = status_for(&Conn::Connected(kari.clone()), false);
        assert_eq!(s, StorageStatus { configured: true, signed_in: true, latched: None, retry: false, account: Some("acmearvidmeetings".into()), container: Some("meetings".into()) });
        // A refusal in the team state: the window's pass at a meeting's end is the whole sweep.
        let lost = status_for(&Conn::Lost(kari), true);
        assert!(lost.configured && lost.signed_in && lost.retry);
        let out = status_for(&Conn::Lost(here(None)), true);
        assert!(out.configured && !out.signed_in && !out.retry, "signed out of team storage: no pass at all");
        assert_eq!(serde_json::to_value(&lost).unwrap()["retry"], true);
        let json = serde_json::to_value(&s).unwrap();
        assert!(json.get("signedIn").is_some() && json.get("signed_in").is_none(), "camelCase for the webview");
    }

    #[test]
    fn only_the_team_sign_in_counts_as_signed_in_for_sync() {
        assert!(status_for(&Conn::Connected(here(Some("kari@example.com"))), false).signed_in);
        assert!(!status_for(&Conn::Lost(here(None)), false).signed_in, "signed out of team storage, or its sign-in ran out");
        assert!(!status_for(&Conn::NotConnected, false).signed_in, "after Continue, before the team sign-in");
        for src in [include_str!("mod.rs"), include_str!("app_io.rs")] {
            assert!(!prod(src).contains(concat!("LoginState", ">()")), "the AI sign-in plays no part in the uploader");
        }
    }

    #[test]
    fn folders_that_climb_out_or_alias_are_refused() {
        let root = tempfile::tempdir().unwrap();
        let events = root.path().join("events");
        std::fs::create_dir_all(events.join("good_2026-01-01_100000")).unwrap();
        std::fs::create_dir_all(root.path().join("elsewhere")).unwrap();
        std::fs::write(root.path().join("elsewhere/meeting.json"), r#"{"recordedBy":"arvid-open"}"#).unwrap();
        let ok = resolve_folder(&events, "good_2026-01-01_100000").unwrap();
        assert_eq!(ok.file_name().unwrap(), "good_2026-01-01_100000");
        for bad in ["..", "../elsewhere", "good_2026-01-01_100000/..", ".hidden", "", "a\\b", "missing"] {
            assert!(resolve_folder(&events, bad).is_err(), "{bad:?}");
        }
        #[cfg(unix)]
        {
            // A plain name that is a link to a folder outside: the name passes `folder_ok`, the canonical parent does not.
            std::os::unix::fs::symlink(root.path().join("elsewhere"), events.join("linked")).unwrap();
            assert_eq!(resolve_folder(&events, "linked"), Err("outside the events folder".into()));
            // The same, with the outside folder carrying the same name: only the parent tells them apart.
            std::fs::create_dir_all(root.path().join("elsewhere/same")).unwrap();
            std::os::unix::fs::symlink(root.path().join("elsewhere/same"), events.join("same")).unwrap();
            assert_eq!(resolve_folder(&events, "same"), Err("outside the events folder".into()));
            // A link to another folder inside the events folder is an alias, not a second name for it.
            std::os::unix::fs::symlink(events.join("good_2026-01-01_100000"), events.join("alias")).unwrap();
            assert_eq!(resolve_folder(&events, "alias"), Err("outside the events folder".into()));
        }
    }

    #[test]
    fn since_is_written_once_and_then_kept() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path().join("data");
        assert_eq!(read_since(&app_data), None);
        assert_eq!(ensure_since(&app_data, 100), 100, "created with the folder");
        assert_eq!(ensure_since(&app_data, 200), 100, "the first time stays");
        assert_eq!(read_since(&app_data), Some(100));
        assert!(!app_data.join("meeting-storage.json.tmp").exists());
    }

    #[test]
    fn the_listing_has_allowed_regular_files_with_their_md5() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path();
        std::fs::write(f.join("notes.txt"), "hello").unwrap();
        std::fs::write(f.join("assist.txt"), "no").unwrap();
        std::fs::write(f.join("audio_you.mp3"), "a").unwrap();
        std::fs::write(f.join(".DS_Store"), "x").unwrap();
        std::fs::create_dir(f.join("photo_01.jpg")).unwrap(); // a folder with an allowed name is not a file
        let mut got = list_dir(f).unwrap();
        got.sort();
        assert_eq!(got, [("notes.txt".to_string(), "XUFAKrxLKna5cZ2REBfFkg==".to_string())], "md5('hello') in base64; no sound, no assist.txt");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc/hosts", f.join("transcript.txt")).unwrap();
            assert!(list_dir(f).unwrap().iter().all(|(n, _)| n != "transcript.txt"), "a link is never followed");
        }
    }

    #[test]
    fn the_thumbnails_folder_is_never_listed_for_upload() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path();
        std::fs::write(f.join("photo_04.png"), "p").unwrap();
        std::fs::create_dir(f.join(".thumbnails")).unwrap();
        std::fs::write(f.join(".thumbnails").join("photo_04.png.jpg"), "j").unwrap();
        std::fs::write(f.join(".thumbnails").join("photo_04.png.jpg.tmp"), "t").unwrap();
        let got: Vec<String> = list_dir(f).unwrap().into_iter().map(|(n, _)| n).collect();
        assert_eq!(got, ["photo_04.png"], "the smaller copies of the pictures stay on this computer");
    }

    #[test]
    fn meeting_json_must_be_a_regular_file() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read_meeting_json(dir.path()), None, "none yet");
        std::fs::create_dir(dir.path().join("meeting.json")).unwrap();
        assert_eq!(read_meeting_json(dir.path()), None, "a folder named meeting.json carries no mark");
        std::fs::remove_dir(dir.path().join("meeting.json")).unwrap();
        std::fs::write(dir.path().join("meeting.json"), r#"{"recordedBy":"arvid-open"}"#).unwrap();
        assert!(read_meeting_json(dir.path()).is_some());
        #[cfg(unix)]
        {
            let other = tempfile::tempdir().unwrap();
            std::fs::write(other.path().join("elsewhere.json"), r#"{"recordedBy":"arvid-open"}"#).unwrap();
            std::fs::remove_file(dir.path().join("meeting.json")).unwrap();
            std::os::unix::fs::symlink(other.path().join("elsewhere.json"), dir.path().join("meeting.json")).unwrap();
            assert_eq!(read_meeting_json(dir.path()), None, "a linked meeting.json carries no mark");
        }
    }

    #[test]
    fn the_uploader_reads_the_team_connection_and_never_the_setup_files_block() {
        let glue = prod(include_str!("app_io.rs"));
        for call in ["connection::now(", "connection::token(", "connection::refused_before(", "connection::report("] {
            assert!(glue.contains(call), "the uploader asks the team connection: {call}");
        }
        let commands = prod(include_str!("mod.rs"));
        assert!(commands.contains(concat!("status_for(&", "connection::now(")), "the status is the team connection's");
        assert!(commands.contains(concat!("connection::", "refused_before(")), "the status reads the team state for retry");
        for src in [commands, glue] {
            assert!(!src.contains(concat!("meeting_", "storage)")) && !src.contains(concat!("AiState", ">()")), "the setup file's meetingStorage block has no effect");
        }
        let access = include_str!("../login/access.rs");
        assert!(!access.contains(concat!("pub(crate) async fn ", "storage_token(")), "the AI sign-in asks no Storage token");
        // mod.rs holds the four commands and no other logic: the requests, the disk and the glue have their own files.
        let fns: Vec<&str> = commands.lines().filter(|l| ["fn ", "async fn ", "pub fn ", "pub async fn ", "pub(crate) fn ", "pub(crate) async fn ", "pub(super) fn "].iter().any(|s| l.starts_with(s))).collect();
        assert_eq!(fns.len(), 4, "{fns:?}");
        for c in ["fn storage_sync_status(", "fn storage_sync_folder(", "fn storage_sync_sweep(", "fn storage_sync_retry("] {
            assert!(fns.iter().any(|f| f.contains(c)), "mod.rs lacks {c}");
        }
        // Settings opened on a storage refusal asks the storage once more: only while a refusal is recorded and no
        // meeting runs, and then as the whole sweep under the one-pass lock.
        let retry = commands.split_once("fn storage_sync_retry(").unwrap().1.split_once("\n}\n").expect("its body ends at its closing brace").0;
        let at = |w: &str| retry.find(w).unwrap_or_else(|| panic!("storage_sync_retry does not call {w}"));
        assert!(at("refused_before(") < at("storage_sync_sweep(") && at("any_busy()") < at("storage_sync_sweep("), "it asks first, then sweeps");
    }

    #[test]
    fn the_marker_is_written_whole_and_read_back() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read_marker_file(dir.path()), plan::Marker::default(), "none yet");
        let mut m = plan::Marker::default();
        m.files.insert("notes.txt".into(), plan::Uploaded { md5_b64: "X".into(), uploaded_at: "2026-11-20T10:20:00Z".into() });
        m.sent = Some(m.digest());
        write_marker_file(dir.path(), &m).unwrap();
        assert_eq!(read_marker_file(dir.path()), m);
        assert!(!dir.path().join("storage-sync.json.tmp").exists(), "renamed over, no temporary left");
        std::fs::write(dir.path().join("storage-sync.json"), "garbage").unwrap();
        assert_eq!(read_marker_file(dir.path()), plan::Marker::default(), "a damaged marker reads as none: the files go up again");
    }

    /// The real request against a loopback listener: the headers a bearer Put Blob needs, a body of exactly
    /// Content-Length bytes (not chunked), and only the status and the error code coming back.
    #[test]
    fn the_real_put_sends_a_bearer_request_with_the_file_as_the_body() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.txt");
        std::fs::write(&file, "hello").unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://127.0.0.1:{}/meetings/kari%40example.com/f/notes.txt", listener.local_addr().unwrap().port())).unwrap();
        let server = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
            let mut got = Vec::new();
            let mut buf = [0u8; 4096];
            while !String::from_utf8_lossy(&got).contains("hello") {
                let n = s.read(&mut buf).unwrap();
                assert!(n > 0, "the request ended before the body");
                got.extend_from_slice(&buf[..n]);
            }
            s.write_all(b"HTTP/1.1 403 Forbidden\r\nx-ms-error-code: AuthorizationPermissionMismatch\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").unwrap();
            String::from_utf8_lossy(&got).to_string()
        });
        let answer = tauri::async_runtime::block_on(send_put(&url, &file, "tok-123"));
        let request = server.join().unwrap().to_lowercase();
        assert_eq!(answer, (Some(403), Some("AuthorizationPermissionMismatch".into())));
        assert!(request.starts_with("put /meetings/kari%40example.com/f/notes.txt http/1.1"), "{request}");
        for h in ["authorization: bearer tok-123", "x-ms-blob-type: blockblob", "content-md5: xufakrxlkna5cz2rebffkg==", "content-length: 5", "x-ms-version: 2021-12-02", "content-type: text/plain; charset=utf-8", "x-ms-date: "] {
            assert!(request.contains(h), "missing {h}: {request}");
        }
        assert!(!request.contains("transfer-encoding"), "a sized body, not chunked");
        // A file that is not there fails that file only.
        let gone = tauri::async_runtime::block_on(send_put(&url, &dir.path().join("gone.txt"), "tok"));
        assert_eq!(gone, (Some(0), Some("FileUnreadable".into())));
        assert_eq!(put::classify(gone.0, gone.1.as_deref(), false), put::Answer::FailFile("FileUnreadable".into()));
    }

    /// No sound file goes up, whatever a setup asks: an old block with `"audio": true` loads, `keepSound` keeps the
    /// files on this computer, and the listing still has no sound name.
    #[test]
    fn a_setup_that_asks_for_sound_still_sends_none() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path();
        std::fs::write(f.join("meeting.json"), r#"{"recordedBy":"arvid-open","visibility":"team"}"#).unwrap();
        std::fs::write(f.join("transcript.txt"), "t").unwrap();
        for n in ["audio_source.mp3", "audio_you.mp3", "audio_them.mp3", "audio_source.m4a", "AUDIO_you.mp3"] {
            std::fs::write(f.join(n), "a").unwrap();
        }
        let mut names: Vec<String> = list_dir(f).unwrap().into_iter().map(|(n, _)| n).collect();
        names.sort();
        assert_eq!(names, ["meeting.json", "transcript.txt"]);
        let block = serde_json::json!({ "vendor": "azure", "account": "acmearvidmeetings", "container": "meetings", "audio": true });
        assert!(crate::ai::storage_config::parse_value(&block).is_ok(), "an old block that asks for sound still loads");
        assert!(crate::ai::config::parse_keep_sound(r#"{"keepSound":true}"#) == Some(true), "keepSound keeps the files here, and is not read by the uploader");
        for src in [include_str!("mod.rs"), include_str!("app_io.rs"), include_str!("folder.rs"), include_str!("http.rs")] {
            assert!(!prod(src).contains("keep_sound") && !prod(src).contains("audio"), "the uploader reads no sound setting");
        }
    }

    /// A request to a loopback address never goes through a system proxy, so a test against a local listener is the
    /// same on every computer; the real storage keeps the computer's proxy. No request follows a redirect: the team
    /// token goes only to the address built from the checked team file.
    #[test]
    fn the_storage_client_takes_no_proxy_on_loopback_and_follows_no_redirect() {
        for local in ["http://127.0.0.1:9/meetings/x", "http://localhost:9/meetings/x"] {
            let c = format!("{:?}", client_for(&Url::parse(local).unwrap(), 5));
            assert!(!c.contains("proxies"), "{local}");
            assert!(c.contains("Policy(None)"), "{local}: a redirect is never followed");
        }
        let real = format!("{:?}", client_for(&Url::parse("https://acmearvidmeetings.blob.core.windows.net/meetings/x").unwrap(), 5));
        assert!(real.contains("proxies"), "the check can see a proxy where there is one");
        assert!(real.contains("Policy(None)"), "a redirect is never followed");
        assert!(prod(include_str!("http.rs")).contains(concat!("client_for(", "url, len)")), "the put builds its client here");
    }

    /// The real list and delete requests: the given headers, the bearer and the date, nothing else of ours; the list
    /// body read whole up to the caller's bound and one byte over it (so the reader sees a body that is too large);
    /// both on the one client builder, so loopback skips the proxy and no redirect is followed.
    #[test]
    fn the_real_list_and_delete_send_the_given_headers_with_the_bearer() {
        const LIST: &str = "HTTP/1.1 200 OK\r\ncontent-type: application/xml\r\ncontent-length: 102\r\nconnection: close\r\n\r\n<?xml version=\"1.0\" encoding=\"utf-8\"?><EnumerationResults><Blobs /><NextMarker /></EnumerationResults>";
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let mut seen = Vec::new();
            for answer in [LIST, "HTTP/1.1 202 Accepted\r\ncontent-length: 0\r\nconnection: close\r\n\r\n", LIST] {
                let (mut s, _) = listener.accept().unwrap();
                s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
                let mut got = Vec::new();
                let mut buf = [0u8; 4096];
                while !String::from_utf8_lossy(&got).contains("\r\n\r\n") {
                    let n = s.read(&mut buf).unwrap();
                    assert!(n > 0, "the request ended before its headers");
                    got.extend_from_slice(&buf[..n]);
                }
                s.write_all(answer.as_bytes()).unwrap();
                seen.push(String::from_utf8_lossy(&got).to_lowercase());
            }
            seen
        });
        let base = format!("http://127.0.0.1:{port}/meetings/");
        let list = put::list_url(&base, "kari@example.com/f/", None);
        let (status, _, body) = tauri::async_runtime::block_on(send_get(&list, "tok-123", &put::list_headers(), list::MAX_PAGE_BYTES));
        assert_eq!(status, Some(200));
        assert_eq!(list::read_page(&body).unwrap().blobs.len(), 0);
        let gone = tauri::async_runtime::block_on(send_delete(&put::name_url(&base, "kari@example.com/f/notes.txt"), "tok-123", &put::delete_headers()));
        assert_eq!(gone.0, Some(202));
        let (_, _, cut) = tauri::async_runtime::block_on(send_get(&list, "tok-123", &put::list_headers(), 10));
        assert_eq!(cut.len(), 11, "a body over the bound is read only one byte past it");
        let seen = server.join().unwrap();
        assert!(seen[0].starts_with("get /meetings?restype=container&comp=list&prefix=kari%40example.com%2ff%2f http/1.1"), "{}", seen[0]);
        assert!(seen[1].starts_with("delete /meetings/kari@example.com/f/notes.txt http/1.1"), "{}", seen[1]);
        for (i, h) in [(0, "x-ms-version: 2021-12-02"), (1, "x-ms-version: 2021-12-02"), (1, "x-ms-delete-snapshots: include"), (0, "authorization: bearer tok-123"), (1, "authorization: bearer tok-123"), (0, "x-ms-date: "), (1, "x-ms-date: ")] {
            assert!(seen[i].contains(h), "missing {h}: {}", seen[i]);
        }
        assert!(!seen[0].contains("x-ms-delete-snapshots"), "a list asks for no delete");
        let http = prod(include_str!("http.rs"));
        for send in ["fn send_get(", "fn send_delete("] {
            let body = http.split_once(send).unwrap_or_else(|| panic!("http.rs lacks {send}")).1.split_once("\n}\n").expect("its body ends").0;
            assert!(body.contains("client_for("), "{send} builds its client with client_for");
        }
    }
}
