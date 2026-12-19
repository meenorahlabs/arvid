//! The app's side of the uploader: the team connection as `StorageIo`, the storage address and the events folder, and
//! the status the window reads. The token, the refusal state and every report go through `team::connection`.

use std::path::{Path, PathBuf};
use std::time::Duration;

use tauri::{AppHandle, Manager, Url};

use super::folder::{ensure_since, list_dir, read_marker_file, read_meeting_json, remove_marker_file, resolve_folder, write_marker_file};
use super::http::{send_delete, send_get, send_put};
use super::list;
use super::plan;
use super::request::Requests;
use super::run::StorageIo;
use super::take_back::TakeBackIo;
use super::StorageStatus;
use crate::ai::storage_config::MeetingStorage;
use crate::calendar::now_unix;
use crate::identity;
use crate::login::access::{Issued, StorageDenied};
use crate::team::connection::{self, Conn};
use crate::team::refusal::Answer;

/// The app's side of `StorageIo`.
pub(super) struct AppIo {
    app: AppHandle,
    pub(super) events: PathBuf,
}

impl Requests for AppIo {
    fn refused_before(&self) -> bool {
        connection::refused_before(&self.app)
    }
    fn record(&self, answer: Answer) {
        connection::report(&self.app, answer);
    }
    async fn token(&self, force: bool) -> Result<Issued, StorageDenied> {
        connection::token(&self.app, force).await
    }
    async fn sleep(&self, d: Duration) {
        tokio::time::sleep(d).await;
    }
    fn trace(&self, line: &str) {
        eprintln!("{line}");
    }
}

impl TakeBackIo for AppIo {
    async fn get(&self, url: &Url, token: &str, headers: &[(&'static str, String)]) -> (Option<u16>, Option<String>, Vec<u8>) {
        send_get(url, token, headers, list::MAX_PAGE_BYTES).await
    }
    async fn delete(&self, url: &Url, token: &str, headers: &[(&'static str, String)]) -> (Option<u16>, Option<String>) {
        send_delete(url, token, headers).await
    }
    fn place(&self) -> (String, String) {
        StorageIo::place(self)
    }
    fn resolve(&self, name: &str) -> Result<PathBuf, String> {
        resolve_folder(&self.events, name)
    }
    fn meeting_json(&self, folder: &Path) -> Option<(String, i64)> {
        read_meeting_json(folder)
    }
    fn read_marker(&self, folder: &Path) -> plan::Marker {
        read_marker_file(folder)
    }
    fn remove_marker(&self, folder: &Path) -> Result<(), String> {
        remove_marker_file(folder)
    }
    fn rewrite_marker(&self, folder: &Path, marker: &plan::Marker) -> Result<(), String> {
        write_marker_file(folder, marker)
    }
}

impl StorageIo for AppIo {
    async fn put(&self, url: &Url, file: &Path, token: &str) -> (Option<u16>, Option<String>) {
        send_put(url, file, token).await
    }
    fn resolve(&self, name: &str) -> Result<PathBuf, String> {
        resolve_folder(&self.events, name)
    }
    fn meeting_json(&self, folder: &Path) -> Option<(String, i64)> {
        read_meeting_json(folder)
    }
    async fn list(&self, folder: &Path) -> Result<Vec<(String, String)>, String> {
        let folder = folder.to_path_buf();
        tauri::async_runtime::spawn_blocking(move || list_dir(&folder)).await.map_err(|e| e.to_string())?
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
    fn place(&self) -> (String, String) {
        match connection::now(&self.app) {
            Conn::Connected(h) | Conn::Lost(h) => (h.account, h.container),
            _ => (String::new(), String::new()),
        }
    }
    fn by_name(&self) -> Option<String> {
        match connection::now(&self.app) {
            Conn::Connected(h) | Conn::Lost(h) => h.name,
            _ => None,
        }
    }
}

/// The team's storage and the events folder, or nothing: server mode, team meetings off, no team connection, or no
/// Documents folder.
pub(super) fn ready(app: &AppHandle) -> Option<(MeetingStorage, AppIo)> {
    let (Conn::Connected(here) | Conn::Lost(here)) = connection::now(app) else { return None };
    let events = app.path().document_dir().ok()?.join(identity::meetings_root(identity::BUILD)).join("events");
    Some((MeetingStorage { account: here.account, container: here.container }, AppIo { app: app.clone(), events }))
}

pub(super) fn since_of(app: &AppHandle) -> i64 {
    match app.path().app_data_dir() {
        Ok(dir) => ensure_since(&dir, now_unix()),
        Err(_) => now_unix(),
    }
}

/// What the window reads: configured for a connected or lost team connection, signed in while the team sign-in is,
/// and `retry` (the team state holds a refusal) only where a pass can run.
pub(super) fn status_for(conn: &Conn, retry: bool) -> StorageStatus {
    match conn {
        Conn::Off | Conn::NotConnected => StorageStatus::default(),
        Conn::Connected(h) | Conn::Lost(h) => {
            let signed_in = h.email.is_some();
            StorageStatus { configured: true, signed_in, latched: None, retry: retry && signed_in, account: Some(h.account.clone()), container: Some(h.container.clone()) }
        }
    }
}
