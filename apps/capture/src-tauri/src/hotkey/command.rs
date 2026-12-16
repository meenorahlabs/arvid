//! The two commands main calls, the press that tells main, and the registrar this computer has.
//!
//! Neither command is `async`: Tauri runs a command that is not async on the main thread, and Carbon's hotkey calls
//! must be made there.

use tauri::{AppHandle, Emitter, Manager};

use super::{
    platform_key, platform_panel_key, HotkeyState, OnPress, Registrar, Registration, HOTKEY_ID, PANEL_HOTKEY_ID,
    PANEL_PRESS_EVENT, PRESS_EVENT,
};

/// A press tells main's webview only; the panel's webview never hears it.
pub(crate) fn press_to_main(app: &AppHandle, event: &'static str) -> OnPress {
    let app = app.clone();
    Box::new(move || {
        let _ = app.emit_to(crate::panel::MAIN_LABEL, event, ());
    })
}

#[cfg(target_os = "macos")]
fn system_registrar() -> Option<Box<dyn Registrar>> {
    use super::mac::MacRegistrar;
    use super::mac_os::SystemCarbon;
    Some(Box::new(MacRegistrar(SystemCarbon)))
}

#[cfg(windows)]
fn system_registrar() -> Option<Box<dyn Registrar>> {
    use super::win::WinRegistrar;
    use super::win_os::SystemWinOs;
    Some(Box::new(WinRegistrar::new(SystemWinOs)))
}

#[cfg(not(any(target_os = "macos", windows)))]
fn system_registrar() -> Option<Box<dyn Registrar>> {
    None
}

/// Registers the screenshot key for the meeting that just went live.
#[tauri::command]
pub fn hotkey_register(app: AppHandle) -> Registration {
    app.state::<HotkeyState>().register(system_registrar().as_deref(), platform_key(), press_to_main(&app, PRESS_EVENT))
}

/// Lets the key go when the meeting ends; nothing held is nothing to do.
#[tauri::command]
pub fn hotkey_unregister(app: AppHandle) {
    app.state::<HotkeyState>().unregister(HOTKEY_ID);
}

/// Registers the panel's hide/show key for the meeting that just went live.
#[tauri::command]
pub fn hotkey_panel_register(app: AppHandle) -> Registration {
    app.state::<HotkeyState>().register(system_registrar().as_deref(), platform_panel_key(), press_to_main(&app, PANEL_PRESS_EVENT))
}

/// Lets the panel's key go when the meeting ends.
#[tauri::command]
pub fn hotkey_panel_unregister(app: AppHandle) {
    app.state::<HotkeyState>().unregister(PANEL_HOTKEY_ID);
}
