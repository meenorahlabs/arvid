//! A colleague's photo on this computer: which photo Arvid may fetch for a request, where its address comes from, and
//! what its first bytes must say before anything keeps or shows it. The rules are pure functions over the team area's
//! records and over bytes, so every hostile input can be tried without a network. The folder also holds the photo
//! cache, the fetch that fills it, and the door: the local connection the index helper uses to ask Arvid for a photo.
//!
//! Direction: this folder may call, of `meeting_storage/`, `put::name_url`, `names::segment_ok`, `plan::allowed` and
//! `safe_code`, and the uploader's `request`, `put::{classify, list_headers}`; of `team_area/`, the area's disk reads
//! and writes, `app_io`, `backup` and `fetch::FetchIo`; of `team/`, `connection`, `refusal::Answer` and
//! `switch::on`; of `index/`, the team rule. `door.rs` holds the connection's request and answer and its start;
//! `listen.rs` the Mac's socket and the Windows pipe. `meeting_storage/` and `team_area/` never name this folder, but
//! the team area's removals.

pub(crate) mod app;
pub(crate) mod ask;
pub(crate) mod cache;
pub(crate) mod door;
pub(crate) mod fetch;
pub(crate) mod header;
pub(crate) mod listen;

pub(crate) use cache::follow;

use tauri::{AppHandle, Window};

use crate::direct_mode;
use crate::meeting_storage::safe_code;

/// A photo's bytes and the form they are in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Picture {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
}

/// A colleague's photo for the meeting's page: the main window only, Direct mode only. The window gets the bytes, never a path.
#[tauri::command]
pub async fn team_picture_get(app: AppHandle, window: Window, id: String, name: String) -> Result<tauri::ipc::Response, String> {
    crate::team::connection::allowed(direct_mode::on(), window.label()).map_err(String::from)?;
    match app::for_app(&app, &id, &name, app::Why::Page).await {
        Ok(picture) => Ok(tauri::ipc::Response::new(picture.bytes)),
        Err(code) => Err(code.word()),
    }
}

/// Why a photo was not handed over; `word` is the one short word a log line or an answer may carry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Code {
    Off,
    NotFound,
    TooLarge,
    Md5,
    Header,
    Form,
    Gone,
    Timeout,
    Storage(String),
}

impl Code {
    pub(crate) fn word(&self) -> String {
        match self {
            Code::Off => "off".to_string(),
            Code::NotFound => "not_found".to_string(),
            Code::TooLarge => "too_large".to_string(),
            Code::Md5 => "md5".to_string(),
            Code::Header => "header".to_string(),
            Code::Form => "form".to_string(),
            Code::Gone => "gone".to_string(),
            Code::Timeout => "timeout".to_string(),
            Code::Storage(c) => safe_code(c),
        }
    }
}
