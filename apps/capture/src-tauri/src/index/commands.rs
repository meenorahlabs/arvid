//! The seven commands the Meetings screen calls, one per helper method, and the helper's `progress` notices as the
//! `index:progress` event. Only the main window may call them; the helper's answer or error passes through unchanged.

use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use super::{IndexError, IndexState, OnNotice, Supervisor, INTERNAL, QUERY_WAIT, RESTARTING};

pub(crate) const PROGRESS_EVENT: &str = "index:progress";
pub(crate) const SCAN_WAIT: Duration = Duration::from_secs(300);
pub(crate) const WRONG_WINDOW: i64 = -32009;
const INVALID_PARAMS: i64 = -32602;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IndexCommand {
    Status,
    Scan,
    Rebuild,
    List,
    Search,
    Meeting,
    Lines,
}

impl IndexCommand {
    /// Every command in the screen's order; the tests walk it.
    #[allow(dead_code)]
    pub(crate) const ALL:[IndexCommand; 7] = [
        IndexCommand::Status,
        IndexCommand::Scan,
        IndexCommand::Rebuild,
        IndexCommand::List,
        IndexCommand::Search,
        IndexCommand::Meeting,
        IndexCommand::Lines,
    ];

    pub(crate) fn method(self) -> &'static str {
        match self {
            IndexCommand::Status => "status",
            IndexCommand::Scan => "scan",
            IndexCommand::Rebuild => "rebuild",
            IndexCommand::List => "list_meetings",
            IndexCommand::Search => "search",
            IndexCommand::Meeting => "get_meeting",
            IndexCommand::Lines => "read_lines",
        }
    }

    pub(crate) fn wait(self) -> Duration {
        match self {
            IndexCommand::Scan => SCAN_WAIT,
            _ => QUERY_WAIT,
        }
    }
}

fn invalid_params() -> IndexError {
    IndexError::new(INVALID_PARAMS, "invalid_params")
}

/// Checks the window and the shape of `params`, then asks the helper; the helper checks the fields.
pub(crate) fn call(
    sup: Option<&Arc<Supervisor>>,
    label: &str,
    cmd: IndexCommand,
    params: Option<Value>,
) -> Result<Value, IndexError> {
    if label != crate::panel::MAIN_LABEL {
        return Err(IndexError::new(WRONG_WINDOW, "wrong_window"));
    }
    // Before the helper is set up every command answers `restarting`, whatever its params are.
    let Some(sup) = sup else { return Err(IndexError::new(RESTARTING, "restarting")) };
    let shape_ok = match cmd {
        IndexCommand::Status | IndexCommand::Scan | IndexCommand::Rebuild => params.is_none(),
        IndexCommand::List => matches!(params, None | Some(Value::Object(_))),
        IndexCommand::Search | IndexCommand::Meeting | IndexCommand::Lines => matches!(params, Some(Value::Object(_))),
    };
    if !shape_ok {
        return Err(invalid_params());
    }
    sup.request(cmd.method(), params, cmd.wait())
}

/// What the screen hears of a helper notice: only `progress` with whole numbers and `0 <= done <= total`.
pub(crate) fn forward_notice(method: &str, params: &Value) -> Option<Value> {
    if method != "progress" {
        return None;
    }
    let done = params.get("done")?.as_u64()?;
    let total = params.get("total")?.as_u64()?;
    (done <= total).then(|| json!({"done": done, "total": total}))
}

pub(crate) fn notice_to_main(app: AppHandle) -> OnNotice {
    Box::new(move |method, params| {
        if let Some(payload) = forward_notice(method, params) {
            let _ = app.emit_to(crate::panel::MAIN_LABEL, PROGRESS_EVENT, payload);
        }
    })
}

async fn run(app: AppHandle, window: tauri::Window, cmd: IndexCommand, params: Option<Value>) -> Result<Value, IndexError> {
    let label = window.label().to_string();
    let sup = app.try_state::<IndexState>().and_then(|s| s.get().cloned());
    tauri::async_runtime::spawn_blocking(move || call(sup.as_ref(), &label, cmd, params))
        .await
        .unwrap_or_else(|_| Err(IndexError::new(INTERNAL, "internal")))
}

#[tauri::command]
pub async fn index_status(app: AppHandle, window: tauri::Window) -> Result<Value, IndexError> {
    run(app, window, IndexCommand::Status, None).await
}

#[tauri::command]
pub async fn index_scan(app: AppHandle, window: tauri::Window) -> Result<Value, IndexError> {
    run(app, window, IndexCommand::Scan, None).await
}

#[tauri::command]
pub async fn index_rebuild(app: AppHandle, window: tauri::Window) -> Result<Value, IndexError> {
    run(app, window, IndexCommand::Rebuild, None).await
}

#[tauri::command]
pub async fn index_list(app: AppHandle, window: tauri::Window, params: Option<Value>) -> Result<Value, IndexError> {
    run(app, window, IndexCommand::List, params).await
}

#[tauri::command]
pub async fn index_search(app: AppHandle, window: tauri::Window, params: Value) -> Result<Value, IndexError> {
    run(app, window, IndexCommand::Search, Some(params)).await
}

#[tauri::command]
pub async fn index_meeting(app: AppHandle, window: tauri::Window, params: Value) -> Result<Value, IndexError> {
    run(app, window, IndexCommand::Meeting, Some(params)).await
}

#[tauri::command]
pub async fn index_lines(app: AppHandle, window: tauri::Window, params: Value) -> Result<Value, IndexError> {
    run(app, window, IndexCommand::Lines, Some(params)).await
}
