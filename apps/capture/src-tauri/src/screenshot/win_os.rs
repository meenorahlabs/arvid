//! The real Windows seams: the Snipping Tool launched through the Windows Runtime on a thread of its own, the window
//! in front read as a handle, and the clipboard (its picture and its format list) read through `ffi::clipboard`.
//! They only call; every decision is in `win.rs`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::AppHandle;
use tokio::sync::oneshot;
use windows_sys::Win32::Foundation::E_FAIL;
use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

use super::steps::{Foreground, ImageError};
use super::win::{Clipboard, Launcher, SNIPPING_TOOL_FAMILY};
use crate::ffi::clipboard::{self, Pixels};
use crate::ffi::launched::{FailedAt, LaunchFailure, LaunchResult};
use crate::ffi::winrt::launch_for_results;

/// Launches for the result from `hwnd`'s window (main's).
pub(crate) struct WinLauncher {
    pub hwnd: isize,
}

/// Tells the launch's thread to cancel its operation when the wait ends, however it ends.
struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

impl Launcher for WinLauncher {
    fn foreground(&self) -> Foreground {
        // SAFETY: no arguments; the call only reads which window is in front, and only its handle is used.
        let in_front = unsafe { GetForegroundWindow() };
        Foreground::of(in_front as isize, self.hwnd)
    }

    async fn launch(&self, uri: &str) -> Result<LaunchResult, LaunchFailure> {
        let lost = LaunchFailure { hresult: E_FAIL, failed_at: FailedAt::Init };
        let cancel = Arc::new(AtomicBool::new(false));
        let _cancel_on_drop = CancelOnDrop(cancel.clone());
        let (tx, rx) = oneshot::channel();
        let (hwnd, uri) = (self.hwnd, uri.to_owned());
        // A fresh thread: the call joins the multithreaded apartment there, whatever the caller's thread is.
        let started = std::thread::Builder::new().spawn(move || {
            let _ = tx.send(launch_for_results(hwnd, &uri, SNIPPING_TOOL_FAMILY, &cancel));
        });
        if started.is_err() {
            return Err(lost);
        }
        rx.await.unwrap_or(Err(lost))
    }
}

/// The clipboard of the app's own process.
pub(crate) struct WinClipboard(pub AppHandle);

impl Clipboard for WinClipboard {
    fn sequence(&self) -> u32 {
        clipboard::sequence()
    }

    async fn image(&self) -> Result<Pixels, ImageError> {
        let app = self.0.clone();
        match tokio::task::spawn_blocking(move || clipboard::image(&app)).await {
            Ok(read) => read.map_err(|text| ImageError::from_text(&text)),
            Err(_) => Err(ImageError::Unknown),
        }
    }

    async fn formats(&self) -> Option<Vec<(u32, Option<String>)>> {
        tokio::task::spawn_blocking(|| clipboard::formats()).await.ok().flatten()
    }
}
