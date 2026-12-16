//! Taking a screenshot of an area of the screen with the operating system's own tool, as one command the main
//! window's webview calls. The command answers one of six outcomes (`outcome.rs`), one screenshot runs at a time
//! (`slot.rs`), and Arvid's own windows step aside while the tool is open and come back after it (`aside.rs`).
//! `command.rs` is the command itself.

mod aside;
mod command;
mod mac;
#[cfg(target_os = "macos")]
mod mac_os;
mod outcome;
mod slot;
mod steps;
mod win;
mod win_steps;
#[cfg(windows)]
mod win_os;

use std::time::Duration;

/// The longest a screenshot may stay open, on either system.
pub(crate) const LIMIT: Duration = Duration::from_secs(120);

#[allow(unused_imports)]
pub(crate) use mac::{sweep, take_mac, Permission, ProcessRunner, ToolExit, ToolRunner, SCREENCAPTURE, TEMP_FOLDER};

#[allow(unused_imports)]
pub(crate) use win::{
    take_windows, Clipboard, Launcher, AT_ONCE, CANCEL_GRACE, CLIPBOARD_POLL, CLIPBOARD_WINDOW, RETRY_PAUSE, SCREENCLIP_URI, SNIPPING_TOOL_FAMILY,
};

#[allow(unused_imports)] // the platform flows and the shortcut name these as they are wired in
pub(crate) use aside::{aside_while, Aside, MainWindow, SETTLE};
// A glob: `#[tauri::command]` also generates hidden items beside the function, and `generate_handler!` needs them here.
#[allow(unused_imports)]
pub use command::*;
#[allow(unused_imports)]
pub(crate) use outcome::{answer, Image, Origin, Outcome, Platform, RGBA_MAGIC};
#[allow(unused_imports)]
pub(crate) use slot::{Running, ScreenshotState};
#[allow(unused_imports)]
pub(crate) use steps::{
    fit_i32, hresult_hex, shape_formats, shape_keys, shape_reason, Attempt, Foreground, ImageError, MainAside, Seen, Steps, TookFrom,
    FORMATS_CAP, FORMAT_NAME_CAP, KEYS_CAP, KEY_CAP, REASON_CAP, STEPS_EVENT,
};

use tauri::{AppHandle, Manager};

/// Empties the temp folder at start: a crash can leave a half-written file there.
pub(crate) fn sweep_temp(app: &AppHandle) {
    if let Ok(base) = app.path().app_data_dir() {
        sweep(&base.join(TEMP_FOLDER));
    }
}

/// The person hid the panel (`true`) or it is up again (`false`): a screenshot's step-aside does not undo a hide.
pub(crate) fn panel_by_hand(app: &AppHandle, hidden: bool) {
    if let Some(state) = app.try_state::<ScreenshotState>() {
        state.set_panel_by_hand(hidden);
    }
}

/// The panel was put away (the meeting ended): a screenshot that is running must not bring it back.
pub(crate) fn panel_put_away(app: &AppHandle) {
    if let Some(state) = app.try_state::<ScreenshotState>() {
        state.panel_put_away();
    }
}
