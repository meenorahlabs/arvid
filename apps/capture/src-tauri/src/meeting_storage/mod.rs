//! Copies finished meeting folders to the company's Blob container (open Arvid), with the person's own Microsoft
//! sign-in. Rust only: no token reaches a webview. The decisions are pure and live in `plan.rs`, `put.rs` and `run.rs`;
//! this file is the part that touches the app: the folder, the disk, the request and the three commands.
//!
//! Server mode (the full build) never gets here: the status says `configured: false` before `ai.json` is read, and
//! the folder and sweep commands answer `off` and do nothing.

mod plan;
mod put;
mod run;

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use md5::{Digest, Md5};
use serde::Serialize;
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_http::reqwest;

pub use run::FolderResult;
use run::{Latch, StorageIo};

use crate::ai::storage_config::MeetingStorage;
use crate::ai::AiState;
use crate::calendar::{lock, now_unix};
use crate::direct_mode;
use crate::identity;
use crate::login::access::{storage_token, Issued, StorageDenied};
use crate::login::setup::LoginProvider;
use crate::login::{LoginState, Status};

/// `{ "since": <unix> }` in the app-data folder: when sync was first configured on this computer.
const SINCE_FILE: &str = "meeting-storage.json";

/// The managed state: the latch (off until the next sign-in) and a lock so only one pass runs at a time.
#[derive(Default)]
pub struct StorageState {
    latch: Mutex<Option<Latch>>,
    pass: tauri::async_runtime::Mutex<()>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageStatus {
    pub configured: bool,
    pub signed_in: bool,
    /// The code the uploader was switched off with, for this sign-in.
    pub latched: Option<String>,
    pub account: Option<String>,
    pub container: Option<String>,
}

/// The `meetingStorage` block, or nothing. Server mode answers `None` without calling `read`.
pub(crate) fn config_for(direct: bool, read: impl FnOnce() -> Option<MeetingStorage>) -> Option<MeetingStorage> {
    if direct { read() } else { None }
}

pub(crate) fn status_for(direct: bool, read: impl FnOnce() -> Option<MeetingStorage>, signed_in: bool, latched: Option<String>) -> StorageStatus {
    match config_for(direct, read) {
        Some(c) => StorageStatus { configured: true, signed_in, latched, account: Some(c.account), container: Some(c.container) },
        None => StorageStatus::default(),
    }
}

/// Signed in for sync: only a Microsoft (Entra) sign-in can get a Storage token. A Google sign-in is a sign-in, but not
/// one this uploader can use, so the webview must not start passes for it.
pub(crate) fn signed_in_for(direct: bool, status: &Status, provider: Option<LoginProvider>) -> bool {
    direct && matches!(status, Status::SignedIn { .. }) && provider == Some(LoginProvider::Microsoft)
}

/// The folder a name under the events folder stands for: a plain name, and after `canonicalize` a directory that sits
/// directly in the events folder under that very name. A symlink or a junction that leads elsewhere fails here.
pub(crate) fn resolve_folder(events: &Path, name: &str) -> Result<PathBuf, String> {
    if !plan::folder_ok(name) {
        return Err("not a plain folder name".into());
    }
    let events = events.canonicalize().map_err(|_| "no events folder".to_string())?;
    let folder = events.join(name).canonicalize().map_err(|_| "no such folder".to_string())?;
    if folder.parent() != Some(events.as_path()) || folder.file_name().and_then(|n| n.to_str()) != Some(name) {
        return Err("outside the events folder".into());
    }
    Ok(folder)
}

pub(crate) fn read_since(dir: &Path) -> Option<i64> {
    let text = std::fs::read_to_string(dir.join(SINCE_FILE)).ok()?;
    serde_json::from_str::<serde_json::Value>(&text).ok()?["since"].as_i64()
}

/// `since`, written the first time it is asked for.
pub(crate) fn ensure_since(dir: &Path, now: i64) -> i64 {
    if let Some(s) = read_since(dir) {
        return s;
    }
    let _ = std::fs::create_dir_all(dir);
    let tmp = dir.join(format!("{SINCE_FILE}.tmp"));
    if std::fs::write(&tmp, format!("{{ \"since\": {now} }}\n")).and_then(|_| std::fs::rename(&tmp, dir.join(SINCE_FILE))).is_err() {
        eprintln!("storage sync: the first-configured time could not be saved");
    }
    now
}

/// The md5 (base64) and the length of a file, read in chunks.
fn md5_and_len(path: &Path) -> std::io::Result<(String, u64)> {
    use std::io::Read;
    let mut f = std::fs::File::open(path)?;
    let (mut h, mut buf, mut len) = (Md5::new(), vec![0u8; 64 * 1024], 0u64);
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        len += n as u64;
    }
    Ok((STANDARD.encode(h.finalize()), len))
}

/// The files of a folder that may go up, each with its md5. Only regular files: a link inside the folder is not followed.
fn list_dir(folder: &Path, audio: bool) -> Result<Vec<(String, String)>, String> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(folder).map_err(|e| e.kind().to_string())? {
        let entry = entry.map_err(|e| e.kind().to_string())?;
        let Some(name) = entry.file_name().to_str().map(String::from) else { continue };
        if !plan::allowed(&name, audio) || !entry.file_type().map_or(false, |t| t.is_file()) {
            continue;
        }
        if let Ok((md5, _)) = md5_and_len(&entry.path()) {
            out.push((name, md5));
        }
    }
    Ok(out)
}

fn read_marker_file(folder: &Path) -> plan::Marker {
    std::fs::read_to_string(folder.join(plan::MARKER)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn write_marker_file(folder: &Path, marker: &plan::Marker) -> Result<(), String> {
    let tmp = folder.join(format!("{}.tmp", plan::MARKER));
    // Temp file, then rename: a crash mid-write must never leave half a marker.
    let text = serde_json::to_string_pretty(marker).map_err(|e| e.to_string())? + "\n";
    std::fs::write(&tmp, text).and_then(|_| std::fs::rename(&tmp, folder.join(plan::MARKER))).map_err(|e| e.kind().to_string())
}

/// One Put Blob: the md5 first (a chunked read on the blocking pool), then the file streamed from disk as the body.
/// `(None, _)` is a network error. An unreadable file answers `(Some(0), FileUnreadable)`, which fails that file only.
/// The service's body is never read: only the status and `x-ms-error-code` leave this function.
async fn send_put(url: &Url, file: &Path, token: &str) -> (Option<u16>, Option<String>) {
    let path = file.to_path_buf();
    let Ok(Ok((md5, len))) = tauri::async_runtime::spawn_blocking(move || md5_and_len(&path)).await else {
        return (Some(0), Some("FileUnreadable".into()));
    };
    let Ok(f) = tokio::fs::File::open(file).await else { return (Some(0), Some("FileUnreadable".into())) };
    let name = file.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    let Ok(client) = reqwest::Client::builder().timeout(put::timeout_for(len)).build() else { return (None, None) };
    let mut req = client.put(url.clone()).bearer_auth(token).body(reqwest::Body::wrap_stream(tokio_util::io::ReaderStream::new(f)));
    for (k, v) in put::headers(&md5, len, name, &put::http_date(now_unix())) {
        req = req.header(k, v);
    }
    match req.send().await {
        Ok(r) => (Some(r.status().as_u16()), r.headers().get("x-ms-error-code").and_then(|v| v.to_str().ok()).map(String::from)),
        Err(_) => (None, None),
    }
}

/// `meeting.json` as text with its modification time (unix seconds). A regular file only: a link to some other file is
/// not this meeting's record, so it cannot carry the mark.
fn read_meeting_json(folder: &Path) -> Option<(String, i64)> {
    let path = folder.join("meeting.json");
    if !std::fs::symlink_metadata(&path).ok()?.is_file() {
        return None;
    }
    let text = std::fs::read_to_string(&path).ok()?;
    let mtime = std::fs::metadata(&path).and_then(|m| m.modified()).ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs() as i64;
    Some((text, mtime))
}

/// The app's side of `StorageIo`.
struct AppIo {
    app: AppHandle,
    events: PathBuf,
}

impl StorageIo for AppIo {
    fn session(&self) -> u64 {
        lock(&self.app.state::<LoginState>().inner).session
    }
    fn latch(&self) -> Option<Latch> {
        lock(&self.app.state::<StorageState>().latch).clone()
    }
    fn set_latch(&self, latch: Latch) {
        *lock(&self.app.state::<StorageState>().latch) = Some(latch);
    }
    fn clear_latch(&self) {
        *lock(&self.app.state::<StorageState>().latch) = None;
    }
    async fn token(&self, force: bool) -> Result<Issued, StorageDenied> {
        storage_token(&self.app, force).await
    }
    async fn put(&self, url: &Url, file: &Path, token: &str) -> (Option<u16>, Option<String>) {
        send_put(url, file, token).await
    }
    fn resolve(&self, name: &str) -> Result<PathBuf, String> {
        resolve_folder(&self.events, name)
    }
    fn meeting_json(&self, folder: &Path) -> Option<(String, i64)> {
        read_meeting_json(folder)
    }
    async fn list(&self, folder: &Path, audio: bool) -> Result<Vec<(String, String)>, String> {
        let folder = folder.to_path_buf();
        tauri::async_runtime::spawn_blocking(move || list_dir(&folder, audio)).await.map_err(|e| e.to_string())?
    }
    fn read_marker(&self, folder: &Path) -> plan::Marker {
        read_marker_file(folder)
    }
    fn write_marker(&self, folder: &Path, marker: &plan::Marker) -> Result<(), String> {
        write_marker_file(folder, marker)
    }
    fn now(&self) -> String {
        chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
    }
    async fn sleep(&self, d: Duration) {
        tokio::time::sleep(d).await;
    }
    fn trace(&self, line: &str) {
        eprintln!("{line}");
    }
}

/// The block and the events folder, or nothing: server mode, no block, a bad `ai.json`, or no Documents folder.
fn ready(app: &AppHandle) -> Option<(MeetingStorage, AppIo)> {
    let cfg = config_for(direct_mode::on(), || app.state::<AiState>().file(app).ok().and_then(|f| f.meeting_storage))?;
    let events = app.path().document_dir().ok()?.join(identity::meetings_root(identity::BUILD)).join("events");
    Some((cfg, AppIo { app: app.clone(), events }))
}

fn since_of(app: &AppHandle) -> i64 {
    match app.path().app_data_dir() {
        Ok(dir) => ensure_since(&dir, now_unix()),
        Err(_) => now_unix(),
    }
}

/// Whether sync is configured and signed in, and what the latch says. The first look at a valid block records `since`.
#[tauri::command]
pub async fn storage_sync_status(app: AppHandle) -> StorageStatus {
    let direct = direct_mode::on();
    let signed_in = {
        let state = app.state::<LoginState>();
        let inner = lock(&state.inner);
        signed_in_for(direct, &inner.status, inner.provider())
    };
    let latched = {
        let (latch, session) = (lock(&app.state::<StorageState>().latch).clone(), lock(&app.state::<LoginState>().inner).session);
        latch.filter(|l| l.session == session).map(|l| l.code)
    };
    let status = status_for(direct, || ready(&app).map(|(c, _)| c), signed_in, latched);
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
        Ok(path) => run::sync_folder(&io, &cfg.base_url(), &folder, &path, cfg.audio).await,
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
    let names: Vec<String> = std::fs::read_dir(&io.events)
        .map(|rd| rd.filter_map(|e| e.ok()).filter(|e| e.file_type().map_or(false, |t| t.is_dir())).filter_map(|e| e.file_name().to_str().map(String::from)).collect())
        .unwrap_or_default();
    run::sweep(&io, &cfg.base_url(), names, since_of(&app), cfg.audio, exclude.as_deref()).await
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    use super::*;

    fn storage() -> MeetingStorage {
        MeetingStorage { account: "acmearvidmeetings".into(), container: "meetings".into(), audio: false }
    }

    #[test]
    fn server_mode_status_is_not_configured_and_reads_nothing() {
        let s = status_for(false, || panic!("server mode never reads ai.json"), true, Some("X".into()));
        assert_eq!(s, StorageStatus { configured: false, signed_in: false, latched: None, account: None, container: None });
        assert_eq!(config_for(false, || panic!("never")), None);
        let s = status_for(true, || Some(storage()), true, None);
        assert_eq!(s, StorageStatus { configured: true, signed_in: true, latched: None, account: Some("acmearvidmeetings".into()), container: Some("meetings".into()) });
        assert!(!status_for(true, || None, true, None).configured, "direct mode without a block: off");
        let json = serde_json::to_value(&s).unwrap();
        assert!(json.get("signedIn").is_some() && json.get("signed_in").is_none(), "camelCase for the webview");
    }

    #[test]
    fn only_a_microsoft_sign_in_counts_as_signed_in_for_sync() {
        let me = || Status::SignedIn { name: "Kari".into(), email: "kari@example.com".into() };
        assert!(signed_in_for(true, &me(), Some(LoginProvider::Microsoft)));
        assert!(!signed_in_for(true, &me(), Some(LoginProvider::Google)), "a Google sign-in cannot get a Storage token");
        assert!(!signed_in_for(true, &me(), None));
        assert!(!signed_in_for(false, &me(), Some(LoginProvider::Microsoft)), "server mode never");
        assert!(!signed_in_for(true, &Status::SignedOut, Some(LoginProvider::Microsoft)));
        assert!(!signed_in_for(true, &Status::NeedsSignIn { email: "kari@example.com".into(), reason: "x".into() }, Some(LoginProvider::Microsoft)));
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
        let mut got = list_dir(f, false).unwrap();
        got.sort();
        assert_eq!(got, [("notes.txt".to_string(), "XUFAKrxLKna5cZ2REBfFkg==".to_string())], "md5('hello') in base64; no audio, no assist.txt");
        assert_eq!(list_dir(f, true).unwrap().len(), 2);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc/hosts", f.join("transcript.txt")).unwrap();
            assert!(list_dir(f, false).unwrap().iter().all(|(n, _)| n != "transcript.txt"), "a link is never followed");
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
        for audio in [false, true] {
            let got: Vec<String> = list_dir(f, audio).unwrap().into_iter().map(|(n, _)| n).collect();
            assert_eq!(got, ["photo_04.png"], "the smaller copies of the pictures stay on this computer");
        }
    }

    #[test]
    fn meeting_json_must_be_a_regular_file() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read_meeting_json(dir.path()), None, "none yet");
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
    fn the_direct_mode_check_is_how_ready_reads_the_block() {
        let src = include_str!("mod.rs");
        let prod = src.split_once(concat!("#[cfg(test)]\n", "mod tests {")).expect("the test module").0;
        assert!(prod.contains(concat!("config_for(", "direct_mode::on(), ||")), "ready() asks direct mode, never `true`");
        assert!(prod.contains(concat!("status_for(", "direct,")), "the status asks the same flag");
        assert!(prod.contains(concat!("signed_in_for(", "direct, &inner.status, inner.provider())")), "the status asks signed_in_for with the real provider");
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
}
