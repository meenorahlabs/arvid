//! The `panel` module on every platform but macOS and Windows (Linux today;
//! MEE-177). The real ones are `panel.rs` (an NSPanel) and `panel_win.rs`
//! (MEE-266); no panel window exists here — a meeting runs in the main window
//! alone. This file carries the same names so `lib.rs` and `shell.rs` compile
//! unchanged: the commands the webview invokes answer as if the panel had
//! done its job, and the one close rule that still matters without a panel —
//! main's close while a module is busy — is kept below.

use tauri::{AppHandle, Emitter, Manager, Window, WindowEvent};

use crate::shell::ShellState;

/// Tauri's default label for the one window declared in `tauri.conf.json`.
/// shell.rs emits the update's progress to it (MEE-238).
pub(crate) const MAIN_LABEL: &str = "main";

/// No panel to create.
pub fn create(_app: &AppHandle) -> tauri::Result<()> {
    Ok(())
}

/// Main's close while a module is busy, or something is not added yet. On macOS (S9) main HIDES and the panel
/// stays up as the way back; here there is no panel, so hiding the only window
/// would strand the app with no way back. Instead ASK: the same `menu:quit`
/// the Quit item emits, so main's webview shows its quit confirmation, ends
/// whatever is busy and calls `quit_app`. Idle: nothing to do — Tauri's
/// default destroys the only window and the app exits.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if window.label() != MAIN_LABEL {
        return;
    }
    if let WindowEvent::CloseRequested { api, .. } = event {
        let app = window.app_handle();
        if app.state::<ShellState>().asks_first() {
            api.prevent_close();
            let _ = app.emit(crate::QUIT_MENU_EVENT, ());
        }
    }
}

/// Bring the main window forward — the Window menu's "Show Capture" and the
/// updater (shell.rs) call it. Same body as panel.rs: plain Tauri API.
pub fn show_main(app: &AppHandle) {
    let Some(main) = app.get_webview_window(MAIN_LABEL) else {
        return;
    };
    if !main.is_visible().unwrap_or(true) {
        let _ = main.show();
    }
    let _ = main.set_focus();
}

/// No panel, so none is on screen.
pub fn panel_on_screen(_app: &AppHandle) -> bool {
    false
}

/// No panel to take off the screen.
pub fn hide_for_screenshot(_app: &AppHandle) {}

/// No panel to put back.
pub fn show_after_screenshot(_app: &AppHandle) {}

/// No Spaces here: main is always on the one the user sees.
pub fn main_on_active_space(_app: &AppHandle) -> bool {
    true
}

/// Not used here: main is minimised, never hidden.
pub fn show_main_quietly(_app: &AppHandle) {}

/// Not used here: main steps aside by hiding.
pub fn minimize_main_quietly(_app: &AppHandle) {}

/// Not used here: main steps aside by hiding.
pub fn restore_main_quietly(_app: &AppHandle) {}

/// No panel to move.
pub fn move_to_next_display(_app: &AppHandle) {}

/// No panel to hide.
#[tauri::command]
pub fn panel_conceal(_app: AppHandle) {}

/// No panel to show.
#[tauri::command]
pub fn panel_reveal(_app: AppHandle) {}

/// No panel to show.
#[tauri::command]
pub fn panel_show(_app: AppHandle) -> Result<(), String> {
    Ok(())
}

/// No panel to hide.
#[tauri::command]
pub fn panel_hide(_app: AppHandle) -> Result<(), String> {
    Ok(())
}

/// "Was main already visible": always, main is never hidden on this platform,
/// so the webview's follow-up `main_restore(true)` is the right one.
#[tauri::command]
pub fn main_present(_app: AppHandle) -> Result<bool, String> {
    Ok(true)
}

/// Nothing to put away. `was_visible` keeps its name: the webview sends
/// `{ wasVisible }` and the argument must still deserialize.
#[tauri::command]
pub fn main_restore(_app: AppHandle, was_visible: bool) -> Result<(), String> {
    let _ = was_visible;
    Ok(())
}
