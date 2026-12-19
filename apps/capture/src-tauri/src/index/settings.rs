//! The index's part of Settings: the switch "Index my meetings" (stored in `index.json`, `index.dev.json` in a debug
//! build), the view the Settings section reads (folder, size, when the index last read the meetings) and the
//! folder's "Open folder". The switch is saved before the helper is stopped or started. Only the main window may call
//! these.

use std::path::PathBuf;
use std::sync::Arc;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_store::StoreExt;

use super::commands::WRONG_WINDOW;
use super::{prepare_index_dir, IndexError, IndexState, SupState, Supervisor, INTERNAL, QUERY_WAIT, RESTARTING};
use crate::identity;

pub(crate) const SETTINGS_KEY: &str = "settings";

pub(crate) fn store_file(debug: bool) -> &'static str {
    if debug {
        "index.dev.json"
    } else {
        "index.json"
    }
}

/// Only a stored object whose `enabled` is the boolean `false` turns the index off.
pub(crate) fn enabled_from(stored: Option<&Value>) -> bool {
    !matches!(stored.and_then(|v| v.get("enabled")), Some(Value::Bool(false)))
}

pub(crate) fn stored_enabled(app: &AppHandle) -> bool {
    enabled_from(app.store(store_file(identity::DEBUG)).ok().and_then(|s| s.get(SETTINGS_KEY)).as_ref())
}

pub(crate) fn save_enabled(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let store = app.store(store_file(identity::DEBUG)).map_err(|e| e.to_string())?;
    store.set(SETTINGS_KEY, json!({"enabled": enabled}));
    store.save().map_err(|e| e.to_string())
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct IndexSettings {
    pub enabled: bool,
    pub folder: String,
    pub bytes: Option<u64>,
    pub last_read_at: Option<i64>,
}

fn guard<'a>(sup: Option<&'a Arc<Supervisor>>, label: &str) -> Result<&'a Arc<Supervisor>, IndexError> {
    if label != crate::panel::MAIN_LABEL {
        return Err(IndexError::new(WRONG_WINDOW, "wrong_window"));
    }
    sup.ok_or_else(|| IndexError::new(RESTARTING, "restarting"))
}

pub(crate) fn settings_get(sup: Option<&Arc<Supervisor>>, label: &str) -> Result<IndexSettings, IndexError> {
    let sup = guard(sup, label)?;
    let enabled = sup.state() != SupState::Off;
    let status = if enabled { sup.request("status", None, QUERY_WAIT).ok() } else { None };
    let bytes = status.as_ref().and_then(|v| v.get("bytes").and_then(Value::as_u64));
    let last_read_at = status.as_ref().and_then(|v| v.get("last_read_at").and_then(Value::as_i64));
    Ok(IndexSettings { enabled, folder: sup.index_folder().to_string_lossy().into_owned(), bytes, last_read_at })
}

pub(crate) fn settings_set(
    sup: Option<&Arc<Supervisor>>,
    label: &str,
    enabled: bool,
    save: impl FnOnce(bool) -> Result<(), String>,
) -> Result<IndexSettings, IndexError> {
    let sup = guard(sup, label)?;
    let _one_at_a_time = super::supervisor::lock(&sup.switching);
    save(enabled).map_err(|_| IndexError::new(INTERNAL, "internal"))?;
    if enabled {
        sup.switch_on();
    } else {
        sup.switch_off()?;
    }
    settings_get(Some(sup), label)
}

pub(crate) fn folder_to_open(sup: Option<&Arc<Supervisor>>, label: &str) -> Result<PathBuf, IndexError> {
    Ok(guard(sup, label)?.index_folder())
}

fn current(app: &AppHandle) -> Option<Arc<Supervisor>> {
    app.try_state::<IndexState>().and_then(|s| s.get().cloned())
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, IndexError> + Send + 'static) -> Result<T, IndexError> {
    tauri::async_runtime::spawn_blocking(work).await.unwrap_or_else(|_| Err(IndexError::new(INTERNAL, "internal")))
}

#[tauri::command]
pub async fn index_settings_get(app: AppHandle, window: tauri::Window) -> Result<IndexSettings, IndexError> {
    let (sup, label) = (current(&app), window.label().to_string());
    blocking(move || settings_get(sup.as_ref(), &label)).await
}

#[tauri::command]
pub async fn index_settings_set(app: AppHandle, window: tauri::Window, enabled: bool) -> Result<IndexSettings, IndexError> {
    let (sup, label) = (current(&app), window.label().to_string());
    let held = app.clone();
    let answer = blocking(move || settings_set(sup.as_ref(), &label, enabled, |on| save_enabled(&app, on))).await;
    if answer.is_ok() {
        // Spawned, so Settings never waits on a running pass.
        tauri::async_runtime::spawn(async move { crate::team_area::run::index_switched(&held, enabled).await });
    }
    answer
}

#[tauri::command]
pub async fn index_open_folder(app: AppHandle, window: tauri::Window) -> Result<(), IndexError> {
    let (sup, label) = (current(&app), window.label().to_string());
    blocking(move || {
        let folder = folder_to_open(sup.as_ref(), &label)?;
        prepare_index_dir(&folder).map_err(|_| IndexError::new(INTERNAL, "internal"))?;
        let text = folder.to_string_lossy().into_owned();
        app.opener().open_path(text, None::<&str>).map_err(|_| IndexError::new(INTERNAL, "internal"))
    })
    .await
}
