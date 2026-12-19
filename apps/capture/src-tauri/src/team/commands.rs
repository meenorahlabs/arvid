//! Every command of the team part. Each asks `connection::allowed` on its first line, before anything is read.

use tauri::{AppHandle, Manager, Window};

use serde::Serialize;

use super::disconnect::{self, Step};
use super::sign_in::{self, Keychain};
use super::status::{self, TeamView};
use super::{connection, file, link, link_open, switch, TeamState};
use crate::calendar::{lock, now_unix};
use crate::direct_mode;
use crate::identity;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use crate::login::browser;
use crate::login::setup::Pin;
use crate::login::{LoginState, Status};
use crate::shell::ShellState;

/// The directory the AI sign-in is pinned to, when it is a Microsoft one.
fn ai_tenant(app: &AppHandle) -> Option<String> {
    let state = app.state::<LoginState>();
    let inner = lock(&state.inner);
    match inner.setup.as_ref().map(|s| &s.pin) {
        Some(Pin::MicrosoftTenant(t)) => Some(t.clone()),
        _ => None,
    }
}

/// Whether a team sign-in stands in the way of a new connection: it is being read, running or signed in. A delete of the
/// item runs while the status still reads signed in, so a delete still pending counts too.
fn team_live(app: &AppHandle) -> bool {
    matches!(lock(&app.state::<TeamState>().inner).status, Status::Loading | Status::SigningIn | Status::SignedIn { .. })
}

/// Refused in order before a file is read.
fn admit(app: &AppHandle) -> Result<(), String> {
    file::admitted(switch::on(app), app.state::<ShellState>().any_busy(), team_live(app))
}

/// Starts the team sign-in and returns at once; the browser opens from its own thread.
#[tauri::command]
pub async fn team_sign_in(app: AppHandle, window: Window) -> Result<(), String> {
    connection::allowed(direct_mode::on(), window.label()).map_err(String::from)?;
    tauri::async_runtime::spawn_blocking(move || {
        if !switch::on(&app) {
            return Err("Team meetings are off".to_string());
        }
        if app.state::<ShellState>().any_busy() {
            return Err("Stop the meeting first, then sign in to team storage".into());
        }
        let Some(Ok(_file)) = file::read(app.path().app_data_dir().ok()) else {
            return Err("Connect team storage first".into());
        };
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            let team = app.state::<TeamState>();
            let turn = app.state::<LoginState>().browser.take().ok_or_else(|| browser::BUSY.to_string())?;
            let session = sign_in::begin(&team.inner)?;
            team.cancel.store(false, std::sync::atomic::Ordering::Relaxed);
            status::announce(&app);
            sign_in::spawn(app.clone(), _file, session, turn);
            Ok(())
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        Err("unsupported".into())
    })
    .await
    .map_err(|_| "The sign-in was interrupted".to_string())?
}

/// Cancels the browser step of a running team sign-in; the thread settles the status.
#[tauri::command]
pub fn team_cancel(app: AppHandle, window: Window) {
    if connection::allowed(direct_mode::on(), window.label()).is_err() {
        return;
    }
    app.state::<TeamState>().cancel.store(true, std::sync::atomic::Ordering::Relaxed);
}

#[tauri::command]
pub async fn team_check(window: Window, text: String) -> Result<file::TeamPreview, String> {
    connection::allowed(direct_mode::on(), window.label()).map_err(String::from)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        admit(&app)?;
        file::check(&text, ai_tenant(&app).as_deref())
    })
    .await
    .map_err(|_| "team.json: the check was interrupted".to_string())?
}

/// What the confirm screen needs for a team link: the team file's text and its preview.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkCheck {
    pub text: String,
    pub preview: file::TeamPreview,
}

#[tauri::command]
pub async fn team_link_check(window: Window, link: String) -> Result<LinkCheck, String> {
    connection::allowed(direct_mode::on(), window.label()).map_err(String::from)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        admit(&app).map_err(|why| {
            let connected = file::read(app.path().app_data_dir().ok()).and_then(Result::ok);
            link::refusal(why, &link, &identity::LINK_SCHEMES, connected.as_ref())
        })?;
        let text = link::file_text(&link, &identity::LINK_SCHEMES).map_err(String::from)?;
        let preview = file::check(&text, ai_tenant(&app).as_deref())?;
        Ok(LinkCheck { text, preview })
    })
    .await
    .map_err(|_| link::REFUSED.to_string())?
}

/// The link for the saved team file, with this build's own scheme.
#[tauri::command]
pub async fn team_link_get(app: AppHandle, window: Window) -> Result<String, String> {
    connection::allowed(direct_mode::on(), window.label()).map_err(String::from)?;
    tauri::async_runtime::spawn_blocking(move || {
        if !switch::on(&app) {
            return Err("Team meetings are off".to_string());
        }
        let Some(scheme) = identity::link_scheme(identity::BUILD) else {
            return Err("Team meetings are off".to_string());
        };
        let Some(Ok(saved)) = file::read(app.path().app_data_dir().ok()) else {
            return Err("Connect team storage first".to_string());
        };
        link::link_of(&saved, scheme).ok_or_else(|| link::REFUSED.to_string())
    })
    .await
    .map_err(|_| link::REFUSED.to_string())?
}

/// The link a click handed to Arvid, once; `None` when none waits or team meetings are not available to this window.
#[tauri::command]
pub async fn team_link_take(app: AppHandle, window: Window) -> Option<String> {
    if connection::allowed(direct_mode::on(), window.label()).is_err() {
        return None;
    }
    link_open::take(&app.state::<TeamState>().link)
}

#[tauri::command]
pub async fn team_save(window: Window, text: String) -> Result<(), String> {
    connection::allowed(direct_mode::on(), window.label()).map_err(String::from)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        admit(&app)?;
        file::check(&text, ai_tenant(&app).as_deref())?;
        let dir = app.path().app_data_dir().map_err(|_| "Arvid cannot find its own folder on this computer".to_string())?;
        file::save_in(&dir, &text, now_unix())?;
        status::announce(&app);
        Ok(())
    })
    .await
    .map_err(|_| "team.json: the save was interrupted".to_string())?
}

/// The team part's state. The off view, with nothing read, when the caller is not admitted or team meetings are off.
#[tauri::command]
pub async fn team_status_get(app: AppHandle, window: Window) -> TeamView {
    if connection::allowed(direct_mode::on(), window.label()).is_err() {
        return TeamView::off();
    }
    tauri::async_runtime::spawn_blocking(move || status::current(&app)).await.unwrap_or_else(|_| TeamView::off())
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisconnectAnswer {
    pub waiting: Option<u32>,
    pub done: bool,
}

/// Disconnect: asks while take backs wait, then ends the team connection. The team sign-in ends with it.
#[tauri::command]
pub async fn team_disconnect(app: AppHandle, window: Window, anyway: bool) -> Result<DisconnectAnswer, String> {
    connection::allowed(direct_mode::on(), window.label()).map_err(String::from)?;
    if app.state::<ShellState>().any_busy() {
        return Err("Stop the meeting first, then disconnect team storage".into());
    }
    let waiting = disconnect::finish_take_backs(&app).await;
    if let Step::Ask(n) = disconnect::step(waiting, anyway) {
        return Ok(DisconnectAnswer { waiting: Some(n), done: false });
    }
    let _passes = disconnect::hold_passes(&app).await;
    let held = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = held.path().app_data_dir().map_err(|_| "Arvid cannot find its own folder on this computer".to_string())?;
        let login = held.state::<LoginState>();
        let area = disconnect::area_of(&held);
        disconnect::remove_all(&login.secrets_gate, &Keychain, &dir, area.as_deref())?;
        sign_in::sign_out(&login.secrets_gate, &held.state::<TeamState>().inner, &Keychain);
        Ok::<(), String>(())
    })
    .await
    .map_err(|_| "Team storage could not be disconnected".to_string())??;
    status::announce(&app);
    Ok(DisconnectAnswer { waiting: None, done: true })
}
