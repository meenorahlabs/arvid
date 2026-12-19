//! The app's side of a pass: the team connection as the requests' owner, the storage address, the person's own names
//! and the clock. The token, the refusal state and every report go through the team's connection door; every
//! request goes through the uploader's client.

use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::time::Duration;

use tauri::{AppHandle, Manager, Url};

use super::area;
use super::fetch::FetchIo;
use super::AreaState;
use crate::ai::storage_config::MeetingStorage;
use crate::identity;
use crate::login::access::{Issued, StorageDenied};
use crate::meeting_storage::request::Requests;
use crate::team::connection::Conn;
use crate::team::refusal::Answer;

pub(crate) struct AppIo {
    app: AppHandle,
    events: PathBuf,
    account: String,
    container: String,
}

impl AppIo {
    /// The pass's side for the connection as it is now; nothing without a Documents folder or a team connection.
    pub(crate) fn of(app: &AppHandle) -> Option<AppIo> {
        let (Conn::Connected(here) | Conn::Lost(here)) = crate::team::connection::now(app) else { return None };
        let events = app.path().document_dir().ok()?.join(identity::meetings_root(identity::BUILD)).join("events");
        Some(AppIo { app: app.clone(), events, account: here.account, container: here.container })
    }

    pub(crate) fn base(&self) -> String {
        base_of(&self.account, &self.container)
    }
}

impl Requests for AppIo {
    fn refused_before(&self) -> bool {
        crate::team::connection::refused_before(&self.app)
    }
    fn record(&self, answer: Answer) {
        crate::team::connection::report(&self.app, answer);
    }
    async fn token(&self, force: bool) -> Result<Issued, StorageDenied> {
        crate::team::connection::token(&self.app, force).await
    }
    async fn sleep(&self, d: Duration) {
        tokio::time::sleep(d).await;
    }
    fn trace(&self, line: &str) {
        eprintln!("{line}");
    }
}

impl FetchIo for AppIo {
    async fn get(&self, url: &Url, token: &str, headers: &[(&'static str, String)], max_bytes: usize) -> (Option<u16>, Option<String>, Vec<u8>) {
        crate::meeting_storage::http::send_get(url, token, headers, max_bytes).await
    }
    fn own(&self, today: &str) -> Vec<String> {
        crate::meeting_storage::own_names_here(&self.events, &self.account, &self.container, today)
    }
    fn still(&self) -> bool {
        if self.app.state::<AreaState>().stop.load(Ordering::SeqCst) || !crate::index::stored_enabled(&self.app) {
            return false;
        }
        match crate::team::connection::now(&self.app) {
            Conn::Connected(_) => true,
            Conn::Lost(h) => h.email.is_some(),
            _ => false,
        }
    }
    fn ended(&self) -> bool {
        crate::team::connection::ended(&self.app)
    }
    fn now_ms(&self) -> i64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
    }
}

/// `<app local data>/team`, or `team-dev` in a debug build; nothing when the folder cannot be had.
pub(crate) fn area_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_local_data_dir().ok().map(|d| area::dir(&d, identity::DEBUG))
}

/// The storage address, built as the uploader builds it.
pub(crate) fn base_of(account: &str, container: &str) -> String {
    MeetingStorage { account: account.to_string(), container: container.to_string() }.base_url()
}
