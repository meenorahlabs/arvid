//! The team area: the colleagues' meetings fetched onto this computer. It is a copy of what the team's storage holds,
//! read from there and never sent back. Its rules are pure functions over names, listings and markers, so every
//! hostile input can be tried without a disk or a network.
//!
//! Direction: this folder may call, of `meeting_storage/`, `StorageState`, `list`, `put::{list_url, list_headers,
//! name_url, classify}`, `request`, `http::send_get`, `names`, `plan::{allowed, started_at, MARKER}`, `safe_code` and
//! `own_names_here`; of `team/`, `connection` and `refusal::Answer`; of `index/`, `stored_enabled` and `team_scan`.
//! `meeting_storage/` never names this folder; `team/` names it only in `disconnect.rs`, `index/` only in
//! `settings.rs`.

pub(crate) mod app_io;
pub(crate) mod area;
pub(crate) mod backup;
pub(crate) mod caps;
pub(crate) mod fetch;
pub(crate) mod listing;
pub(crate) mod marker;
pub(crate) mod names;
pub(crate) mod pull;
pub(crate) mod remove;
pub(crate) mod run;
pub(crate) mod steps;

use tauri::{AppHandle, Window};

use crate::direct_mode;

/// The event the main window hears when the area or what Settings shows about it changed.
pub(crate) const AREA_EVENT: &str = "team:area";

/// The managed state of the team area.
#[derive(Default)]
pub struct AreaState {
    /// True while a removal waits for the pass lock; a running pass ends at its next file.
    pub(crate) stop: std::sync::atomic::AtomicBool,
    /// When the last pass of this run ended (Unix milliseconds); 0 until one has.
    pub(crate) last_pass_end_ms: std::sync::atomic::AtomicI64,
}

/// Fetches, keeps or removes the team area by the team state. The main window only, Direct mode only.
#[tauri::command]
pub async fn team_fetch(app: AppHandle, window: Window, why: String) -> Result<(), String> {
    crate::team::connection::allowed(direct_mode::on(), window.label()).map_err(String::from)?;
    let why = fetch::Why::of(&why).ok_or_else(|| "why".to_string())?;
    run::fetch_now(&app, why).await;
    Ok(())
}

/// What Settings shows about the area; nothing where team meetings are not set up.
#[tauri::command]
pub async fn team_area_get(app: AppHandle, window: Window) -> steps::AreaView {
    if crate::team::connection::allowed(direct_mode::on(), window.label()).is_err() {
        return steps::AreaView::default();
    }
    run::view_now(&app)
}
