//! The command the main window's webview calls. Every way it ends is an outcome; only an `origin` that is not one of
//! the three words rejects the call.

use tauri::ipc::Response;
use tauri::AppHandle;

use super::outcome::{answer, Origin, Outcome};

/// Takes a screenshot of an area and answers as `answer` describes.
#[tauri::command]
pub async fn screenshot_take(app: AppHandle, origin: Origin) -> Response {
    answer(take(&app, origin).await)
}

/// The command's body, for a Rust caller. A system without a tool wired in answers `unavailable`.
pub(crate) async fn take(app: &AppHandle, origin: Origin) -> Outcome {
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;

        use super::mac::{take_mac, ProcessRunner, TEMP_FOLDER};
        use super::mac_os::CoreGraphicsPermission;
        use super::slot::ScreenshotState;
        use crate::screenshot_aside::AppAside;

        let Ok(base) = app.path().app_data_dir() else { return Outcome::Unavailable };
        let state = app.state::<ScreenshotState>();
        take_mac(&state, origin, &CoreGraphicsPermission, &ProcessRunner, &base.join(TEMP_FOLDER), &AppAside(app.clone())).await
    }
    #[cfg(windows)]
    {
        use tauri::{Emitter, Manager};

        use super::slot::ScreenshotState;
        use super::steps::STEPS_EVENT;
        use super::win::take_windows;
        use super::win_os::{WinClipboard, WinLauncher};
        use crate::screenshot_aside::AppAside;

        let Some(main) = app.get_webview_window(crate::panel::MAIN_LABEL) else { return Outcome::Unavailable };
        let Ok(hwnd) = main.hwnd() else { return Outcome::Unavailable };
        let state = app.state::<ScreenshotState>();
        let (outcome, steps) =
            take_windows(&state, origin, &WinLauncher { hwnd: hwnd.0 as isize }, &WinClipboard(app.clone()), &AppAside(app.clone())).await;
        let _ = app.emit_to(crate::panel::MAIN_LABEL, STEPS_EVENT, &steps);
        outcome
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (app, origin);
        Outcome::Unavailable
    }
}
