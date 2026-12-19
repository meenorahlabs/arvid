//! The commands about one meeting's storage: the page's line, the choice between Team and Private, and take back from
//! the page. They sit beside the uploader because what they read is the uploader's (the marker, the sweep's rule, the
//! pass lock); of the team part they use only `team::connection`. Take back runs under the one-pass lock, like every
//! pass. Nothing here formats a storage refusal into an answer.

use tauri::{AppHandle, Manager, Window};

use super::app_io::{ready, since_of};
use super::folder::{folder_names, read_marker_file, read_meeting_json, resolve_folder};
use super::names::segment_ok;
use super::page_line::{meeting_line, Facts, PageLine, Vis};
use super::plan::{self, Sent};
use super::take_back::{self, TakeBack};
use super::StorageState;
use crate::direct_mode;
use crate::meeting_name::events_of;
use crate::meeting_visibility::{set_visibility, visibility_for};
use crate::meeting_visibility_edit::Visibility;
use crate::team::connection::{self, Conn};

const NOTHING: PageLine = PageLine { line: None, action: None };

/// Whether Disconnect has anything to try: with a connection (kept, or lost) meetings made private may still wait.
pub(crate) fn tries_take_backs(conn: &Conn) -> bool {
    matches!(conn, Conn::Connected(_) | Conn::Lost(_))
}

/// How many meetings made private still wait to be taken back: local reads only.
pub(crate) fn waiting_now(app: &AppHandle) -> u32 {
    let Some((_, io)) = ready(app) else { return 0 };
    take_back::waiting(&io, &folder_names(&io.events))
}

/// Takes back what waits, under the pass lock, and answers how many still wait.
pub(crate) async fn finish_waiting_take_backs(app: &AppHandle) -> u32 {
    if !tries_take_backs(&connection::now(app)) {
        return 0;
    }
    let Some((cfg, io)) = ready(app) else { return 0 };
    let state = app.state::<StorageState>();
    let _one_at_a_time = state.pass.lock().await;
    take_back::finish_waiting(&io, &cfg.base_url(), folder_names(&io.events)).await
}

fn failed(_: tauri::Error) -> String {
    "failed".to_string()
}

/// The facts of one meeting from disk, or none when it has no readable `meeting.json`.
fn facts_of(events: &std::path::Path, id: &str, email: Option<&str>, since: i64) -> Option<Facts> {
    let folder = resolve_folder(events, id).ok()?;
    let (text, mtime) = read_meeting_json(&folder)?;
    let marker = read_marker_file(&folder);
    let sent = marker.sent_to();
    Some(Facts {
        vis: Vis::of(&text),
        complete: matches!(sent, Sent::To(_)) && !marker.blob_stale(),
        swept: plan::sweep_includes(plan::started_at(&text, mtime), since, !marker.files.is_empty()),
        name_ok: segment_ok(id) && email.map_or(true, segment_ok),
        sent,
    })
}

#[tauri::command]
pub async fn team_meeting_get(app: AppHandle, window: Window, id: String) -> Result<PageLine, String> {
    if connection::allowed(direct_mode::on(), window.label()).is_err() {
        return Ok(NOTHING);
    }
    let conn = connection::now(&app);
    let email = match &conn {
        Conn::Connected(h) | Conn::Lost(h) => h.email.clone(),
        Conn::Off | Conn::NotConnected => return Ok(NOTHING),
    };
    let events = events_of(&window).map_err(|r| r.word().to_string())?;
    let app = app.clone();
    let facts = tauri::async_runtime::spawn_blocking(move || facts_of(&events, &id, email.as_deref(), since_of(&app))).await.map_err(failed)?;
    Ok(facts.map_or(NOTHING, |f| meeting_line(&conn, &f)))
}

/// The most ids one ask reads (the list's own cap).
pub(crate) const SHARED_IDS_MAX: usize = 500;

/// Of the first `SHARED_IDS_MAX` ids, in the given order, those whose page word is `shared`. Off and Not connected read
/// nothing, not even `since`; otherwise `since` is read once.
pub(crate) fn shared_ids(conn: &Conn, events: &std::path::Path, ids: &[String], since: impl FnOnce() -> i64) -> Vec<String> {
    let email = match conn {
        Conn::Connected(h) | Conn::Lost(h) => h.email.clone(),
        Conn::Off | Conn::NotConnected => return Vec::new(),
    };
    let since = since();
    ids.iter()
        .take(SHARED_IDS_MAX)
        .filter(|id| facts_of(events, id, email.as_deref(), since).is_some_and(|f| meeting_line(conn, &f).line == Some("shared")))
        .cloned()
        .collect()
}

#[tauri::command]
pub async fn team_meetings_shared_get(app: AppHandle, window: Window, ids: Vec<String>) -> Result<Vec<String>, String> {
    if connection::allowed(direct_mode::on(), window.label()).is_err() {
        return Ok(Vec::new());
    }
    let conn = connection::now(&app);
    match &conn {
        Conn::Off | Conn::NotConnected => return Ok(Vec::new()),
        Conn::Connected(_) | Conn::Lost(_) => {}
    }
    let events = events_of(&window).map_err(|r| r.word().to_string())?;
    tauri::async_runtime::spawn_blocking(move || shared_ids(&conn, &events, &ids, || since_of(&app))).await.map_err(failed)
}

#[tauri::command]
pub async fn meeting_visibility_set(app: AppHandle, window: Window, id: String, visibility: String) -> Result<(), String> {
    connection::allowed(direct_mode::on(), window.label()).map_err(String::from)?;
    let team_ok = matches!(connection::now(&app), Conn::Connected(_));
    let label = window.label().to_string();
    let events = events_of(&window).map_err(|r| r.word().to_string())?;
    tauri::async_runtime::spawn_blocking(move || visibility_for(&label, &events, &id, &visibility, team_ok))
        .await
        .map_err(failed)?
        .map_err(|r| r.word().to_string())
}

/// What a take back answers when no team connection is there: the file is Private, and the meeting still waits when
/// its marker says anything was sent.
fn without_connection(events: &std::path::Path, id: &str) -> &'static str {
    match resolve_folder(events, id) {
        Ok(folder) if read_marker_file(&folder).sent_to() != Sent::Nothing => "waiting",
        _ => "done",
    }
}

#[tauri::command]
pub async fn team_take_back(app: AppHandle, window: Window, id: String) -> Result<String, String> {
    connection::allowed(direct_mode::on(), window.label()).map_err(String::from)?;
    let events = events_of(&window).map_err(|r| r.word().to_string())?;
    let (e, i) = (events.clone(), id.clone());
    tauri::async_runtime::spawn_blocking(move || set_visibility(&e, &i, Visibility::Private)).await.map_err(failed)?.map_err(|r| r.word().to_string())?;
    let Some((cfg, io)) = ready(&app) else {
        return tauri::async_runtime::spawn_blocking(move || without_connection(&events, &id).to_string()).await.map_err(failed);
    };
    let state = app.state::<StorageState>();
    let _one_at_a_time = state.pass.lock().await;
    let answer = match take_back::take_back(&io, &cfg.base_url(), &id).await {
        TakeBack::Done => "done",
        TakeBack::Waiting => "waiting",
        TakeBack::Elsewhere => "elsewhere",
        TakeBack::Shared => "shared",
    };
    Ok(answer.to_string())
}
