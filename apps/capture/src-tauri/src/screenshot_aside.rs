//! The real window controller for a screenshot: every window call runs on the main thread (AppKit and Win32 windows
//! belong to it) and the async caller waits for it.
#![allow(dead_code)] // the platform flows build it

use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;

use crate::panel;
use crate::screenshot::{Aside, MainWindow, ScreenshotState};

pub(crate) struct AppAside(pub AppHandle);

impl AppAside {
    /// Runs `f` on the main thread and hands back what it returned; `None` when the app is going away.
    async fn on_main<R: Send + 'static>(&self, f: impl FnOnce(&AppHandle) -> R + Send + 'static) -> Option<R> {
        let (tx, rx) = oneshot::channel();
        let app = self.0.clone();
        self.0
            .run_on_main_thread(move || {
                let _ = tx.send(f(&app));
            })
            .ok()?;
        rx.await.ok()
    }

    /// One main-thread step that makes `step`'s move only while the meeting still has `epoch`, and answers whether it
    /// did. No state, another epoch or an app going away is a no.
    async fn on_main_if(&self, epoch: u64, step: impl FnOnce(&AppHandle) + Send + 'static) -> bool {
        self.on_main(move |app| {
            let same = app.try_state::<ScreenshotState>().is_some_and(|state| state.panel_epoch() == epoch);
            if same {
                step(app);
            }
            same
        })
        .await
        .unwrap_or(false)
    }
}

impl Aside for AppAside {
    async fn panel_visible(&self) -> bool {
        self.on_main(|app| panel::panel_on_screen(app)).await.unwrap_or(false)
    }
    async fn main_window(&self) -> MainWindow {
        self.on_main(|app| match app.get_webview_window(panel::MAIN_LABEL) {
            Some(main) => MainWindow {
                shown: main.is_visible().unwrap_or(false),
                minimized: main.is_minimized().unwrap_or(true),
                on_active_space: panel::main_on_active_space(app),
                focused: main.is_focused().unwrap_or(false),
            },
            None => MainWindow::AWAY,
        })
        .await
        .unwrap_or(MainWindow::AWAY)
    }
    async fn hide_panel_if(&self, epoch: u64) -> bool {
        self.on_main_if(epoch, |app| panel::hide_for_screenshot(app)).await
    }
    async fn show_panel_if(&self, epoch: u64) -> bool {
        self.on_main_if(epoch, |app| panel::show_after_screenshot(app)).await
    }
    async fn hide_main_if(&self, epoch: u64) -> bool {
        self.on_main_if(epoch, |app| {
            if let Some(main) = app.get_webview_window(panel::MAIN_LABEL) {
                let _ = main.hide();
            }
        })
        .await
    }
    async fn show_main(&self) {
        self.on_main(|app| panel::show_main(app)).await;
    }
    async fn show_main_quietly_if(&self, epoch: u64) -> bool {
        self.on_main_if(epoch, |app| panel::show_main_quietly(app)).await
    }
    async fn minimize_main_quietly_if(&self, epoch: u64) -> bool {
        self.on_main_if(epoch, |app| panel::minimize_main_quietly(app)).await
    }
    async fn restore_main(&self) {
        self.on_main(|app| panel::show_main(app)).await;
    }
    async fn restore_main_quietly_if(&self, epoch: u64) -> bool {
        self.on_main_if(epoch, |app| panel::restore_main_quietly(app)).await
    }
}
