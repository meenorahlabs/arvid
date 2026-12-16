//! The floating meeting panel WINDOW (MEE-212). A second webview (`panel.html`
//! → `src/modules/capture/panel/`) shows a live view of the meeting that the MAIN webview owns;
//! this module owns only the window: creation, NSPanel conversion, geometry,
//! show/hide, width memory. Nothing about the meeting lives here — the bridge
//! is `src/modules/capture/hooks/usePanelBridge.ts` (main) and
//! `src/modules/capture/panel/usePanelSnapshot.ts`.
//! Whether anything is BUSY is not this module's either: the close rule for
//! main (S9, below) reads the shell's registry (`shell.rs`), which the webview
//! shell sets; `panel_show` / `panel_hide` are pure window operations.
//!
//! Why an NSPanel and not a plain always-on-top window: the panel has to sit
//! over a full-screened Zoom/Teams space WITHOUT activating Capture (the menu
//! bar stays the call's), and take keyboard focus for its note field only when
//! clicked. That is `NSWindowStyleMaskNonactivatingPanel` + `canBecomeKeyWindow`
//! + `FullScreenAuxiliary`, which an NSWindow cannot express. `tauri-nspanel`
//! swaps the window's class to the subclass declared below.
//!
//! Threading: every AppKit call here runs on the main thread — `create` runs in
//! setup, the window-event handler runs on the event loop, and the two commands
//! are deliberately NOT `async` (Tauri runs non-async commands on the main
//! thread). Do not make them async.

use tauri::{
    AppHandle, Emitter, LogicalUnit, Manager, Monitor, PhysicalPosition, PhysicalSize,
    PhysicalUnit, PixelUnit, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent,
    WindowSizeConstraints,
};
use tauri_nspanel::{
    tauri_panel, CollectionBehavior, ManagerExt, PanelLevel, StyleMask, WebviewWindowExt,
};
use tauri_plugin_store::StoreExt;

use crate::identity;
use crate::shell::ShellState;

/// The panel's window label — also the `windows` entry of `capabilities/panel.json`.
pub const PANEL_LABEL: &str = "panel";
/// Tauri's default label for the one window declared in `tauri.conf.json`.
/// shell.rs emits the update's progress to it (MEE-238).
pub(crate) const MAIN_LABEL: &str = "main";

/// Width memory: `<app data dir>/panel.json`, key `width`, in LOGICAL pixels
/// so it survives a move between displays of different scale.
const STORE_FILE: &str = "panel.json";
const WIDTH_KEY: &str = "width";
const DEFAULT_WIDTH: f64 = 320.0;
const MIN_WIDTH: f64 = 240.0;
const MAX_WIDTH: f64 = 640.0;

// The NSPanel subclass the window is swapped to. `can_become_key_window` lets
// the note field take typing; `is_floating_panel` + `hides_on_deactivate: false`
// keep it up when the user clicks back into the call.
tauri_panel! {
    MeetingPanel {
        config: {
            can_become_key_window: true,
            is_floating_panel: true,
            hides_on_deactivate: false
        }
    }
}

/// Create the panel at setup, hidden. One window for the app's whole life —
/// shown and hidden per meeting — so there is no label reuse across meetings
/// and no creation latency at Start. Cost: one idle webview.
pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let window = WebviewWindowBuilder::new(app, PANEL_LABEL, WebviewUrl::App("panel.html".into()))
        .title(identity::app_name(identity::BUILD))
        .visible(false)
        .decorations(true)
        .resizable(true)
        // S13: no close / minimize buttons, so the Window menu's Close and
        // Minimize (which act on the key window) beep instead of acting.
        .closable(false)
        .minimizable(false)
        // The cursor arrives from the call: the first click must land on
        // the note field or Stop, not merely focus the panel.
        .accept_first_mouse(true)
        .always_on_top(true)
        .inner_size(DEFAULT_WIDTH, 600.0)
        .build()?;

    let panel = window.to_panel::<MeetingPanel>()?;
    // Titled + resizable so the left edge can be dragged for width; NO
    // Closable / Miniaturizable bits (S13); non-activating is the whole point.
    panel.set_style_mask(
        StyleMask::empty()
            .nonactivating_panel()
            .titled()
            .resizable()
            .into(),
    );
    panel.set_collection_behavior(
        CollectionBehavior::new()
            .can_join_all_spaces()
            .full_screen_auxiliary()
            .ignores_cycle()
            .into(),
    );
    panel.set_level(PanelLevel::Floating.into());
    panel.set_hides_on_deactivate(false);
    // App-level Hide (⌘H) takes down every window whose `canHide` is YES —
    // the AppKit default — which would hide the panel along with the main
    // window and strand a live meeting with no visible surface at all. ⌘H is
    // precisely how the main window is meant to get out of the way while the
    // meeting keeps running, so the panel must survive it.
    panel.as_panel().setCanHide(false);
    Ok(())
}

/// Main → Rust when a meeting starts (`state` leaves `disconnected`). A window
/// operation only: it sets no flag — busy is the shell's registry (`shell.rs`).
#[tauri::command]
pub fn panel_show(app: AppHandle) -> Result<(), String> {
    crate::screenshot::panel_by_hand(&app, false);
    let window = panel_window(&app)?;
    // The cursor's display: that is where the call the user is looking at is.
    let monitor = window
        .cursor_position()
        .ok()
        .and_then(|p| window.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or_else(|| "no monitor".to_string())?;
    pin(&window, &monitor)?;
    // `Panel::show` is orderFrontRegardless — NOT `WebviewWindow::show`, which
    // is makeKeyAndOrderFront and would activate Capture over the call.
    app.get_webview_panel(PANEL_LABEL)
        .map_err(|e| format!("{e:?}"))?
        .show();
    Ok(())
}

/// Whether the panel is on screen now.
pub fn panel_on_screen(app: &AppHandle) -> bool {
    panel_window(app).and_then(|w| w.is_visible().map_err(err)).unwrap_or(false)
}

/// Takes the panel off the screen for a screenshot: the same orderOut `panel_hide`
/// uses, without remembering the width and without bringing main forward.
pub fn hide_for_screenshot(app: &AppHandle) {
    if let Ok(panel) = app.get_webview_panel(PANEL_LABEL) {
        panel.hide();
    }
}

/// Puts the panel back after a screenshot: orderFrontRegardless like `panel_show`
/// (never `WebviewWindow::show`, which would activate Arvid), at the place it left.
pub fn show_after_screenshot(app: &AppHandle) {
    if let Ok(panel) = app.get_webview_panel(PANEL_LABEL) {
        panel.show();
    }
}

/// The person hides the panel (its Hide button or the shortcut): the same quiet take-off as a screenshot's, with
/// main left where it is.
#[tauri::command]
pub fn panel_conceal(app: AppHandle) {
    crate::screenshot::panel_by_hand(&app, true);
    hide_for_screenshot(&app);
}

/// The person shows the panel again: the quiet put-back, never activating Arvid over the call.
#[tauri::command]
pub fn panel_reveal(app: AppHandle) {
    crate::screenshot::panel_by_hand(&app, false);
    show_after_screenshot(&app);
}

/// Main → Rust when the meeting ends (`state` returns to `disconnected`). A
/// window operation only, like `panel_show`.
#[tauri::command]
pub fn panel_hide(app: AppHandle) -> Result<(), String> {
    crate::screenshot::panel_put_away(&app);
    crate::screenshot::panel_by_hand(&app, false);
    if let Ok(window) = panel_window(&app) {
        remember_width(&window);
    }
    app.get_webview_panel(PANEL_LABEL)
        .map_err(|e| format!("{e:?}"))?
        .hide();
    // Stop brings main back to the front for the recap; harmless when it
    // was never hidden.
    if let Some(main) = app.get_webview_window(MAIN_LABEL) {
        let _ = main.show();
        let _ = main.set_focus();
    }
    Ok(())
}

/// MEE-226. The camera viewfinder has to open in MAIN, because main's webview
/// owns the meeting microphone: a camera acquired in the PANEL webview
/// permanently mutes it (`MediaStreamTrack.muted` → true, `readyState` still
/// `live`, no recovery when the camera is released — five live meetings lost
/// their own-voice audio to it before this was found). But the button that
/// opens it is ON the panel, and main may not be on screen: ⌘H hid it, or S9
/// below did.
///
/// `show_main` handles both — MEASURED 2026-09-09, not read off a source tree.
/// The panel's own Show Capture button calls bare `show_main`, and it brings
/// the app back from ⌘H. An earlier reading of tao's `set_focus` concluded
/// that `AppHandle::show` (NSApp unhide) had to come first; the hand check
/// refuted it, so that call is not made here.
///
/// Returns whether main was ALREADY visible. `is_visible()` reads NO after ⌘H
/// — measured the same day, by the only observable that depends on it: main
/// hides itself again after Keep, which happens only when this returns false.
/// Taken BEFORE anything is presented, it is the one predicate `main_restore`
/// has.
#[tauri::command]
pub fn main_present(app: AppHandle) -> Result<bool, String> {
    let main = app
        .get_webview_window(MAIN_LABEL)
        .ok_or_else(|| "main window missing".to_string())?;
    let was_visible = main.is_visible().map_err(err)?;
    show_main(&app);
    Ok(was_visible)
}

/// MEE-226. Put main away again after the shot, but only if `main_present` was
/// the thing that raised it.
///
/// The danger being guarded: `panel_hide` brings main up FOR THE RECAP when a
/// meeting ends, so a `main_restore` arriving after that would hide the recap
/// inside an invisible window — the MEE-212 hang shape, no way out but
/// force-quit.
///
/// 🔴 The panel check below is a PARTIAL brace, not the whole one. It covers a
/// user-stopped meeting, where `panel_hide` really has run. It does NOT cover
/// an AUTO-end (`event_end` over SSE — STT death, max duration): the panel is
/// gated on the RELAY state (`usePanelBridge.ts`, `state !== "disconnected"`)
/// while the recap is gated on the CAPTIONS phase (`CaptureSession.tsx`,
/// `phase === "ended"`), and nothing stops the relay on `ended`. On that path
/// the panel is still visible, this check passes, and the ONLY thing stopping
/// a hide is the JS belt — `useCamera` refuses to restore once `enabled` has
/// gone false. Do not read this function as sufficient on its own.
#[tauri::command]
pub fn main_restore(app: AppHandle, was_visible: bool) -> Result<(), String> {
    if was_visible {
        return Ok(());
    }
    if !panel_window(&app)?.is_visible().map_err(err)? {
        return Ok(());
    }
    app.hide().map_err(err)
}

/// Window events for BOTH windows, registered once via `Builder::on_window_event`.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    let app = window.app_handle();
    match (window.label(), event) {
        // S13, belt and braces: the panel has no Closable bit, so this only
        // catches a programmatic close request — and refuses it the same way.
        (PANEL_LABEL, WindowEvent::CloseRequested { api, .. }) => api.prevent_close(),
        // Re-pin. Dragging the title bar snaps back; a display change reaches
        // us either as `Moved` (macOS relocates the window when its display
        // is unplugged — there is no disconnect event) or as
        // `ScaleFactorChanged`, and both re-pin to whatever display the panel
        // is on now. `Resized` needs nothing: the height is locked and the
        // right edge is on the screen boundary where the cursor cannot grab it.
        (PANEL_LABEL, WindowEvent::Moved(_))
        | (PANEL_LABEL, WindowEvent::ScaleFactorChanged { .. }) => {
            if let Ok(w) = panel_window(app) {
                if let Some(monitor) = w.current_monitor().ok().flatten() {
                    let _ = pin(&w, &monitor);
                }
            }
        }
        // S9. Busy (a module reports it — a live meeting lives in main's
        // webview): its window must not close — it HIDES instead (orderOut:,
        // the same AppKit state as ⌘H, which Gate A measured at full recording
        // rate for 91 s: hiding stalls nothing). The panel stays up; Dock
        // click, the Window menu's "Show Capture" or the panel's button bring
        // main back (S11). Idle: close means quit, and it has to be EXPLICIT
        // now: the hidden panel keeps the window map non-empty, so Tauri's
        // "last window destroyed → exit" no longer fires on its own, and an
        // idle close would leave a zombie process with an invisible panel.
        (MAIN_LABEL, WindowEvent::CloseRequested { api, .. }) => {
            let shell = app.state::<ShellState>();
            if shell.any_busy() {
                api.prevent_close();
                let _ = window.hide();
                // Only Rust sees this hide, so the camera hook (MEE-226)
                // cancels on it — otherwise the webview never learns main went
                // away and leaves a live viewfinder in an invisible window.
                let _ = app.emit_to(MAIN_LABEL, "main:hidden", ());
            } else if shell.asks_first() {
                // Nothing runs, but something is not added yet: main stays up and asks, as the Quit item does.
                api.prevent_close();
                let _ = app.emit(crate::QUIT_MENU_EVENT, ());
            } else {
                app.exit(0);
            }
        }
        // Main gone for any other reason → take the panel with it, so the app
        // exits instead of surviving as a panel-only zombie.
        (MAIN_LABEL, WindowEvent::Destroyed) => {
            if let Ok(w) = panel_window(app) {
                let _ = w.destroy();
            }
        }
        _ => {}
    }
}

/// Bring the main window back: after a live close (S9 hides it), from the
/// Dock (`RunEvent::Reopen`), the Window menu's "Show Capture", or the panel's
/// button (`panel:show-main`). Checks `is_visible` on MAIN itself — Reopen's
/// `has_visible_windows` is useless here because the panel is a visible
/// window, so that flag reads true exactly when main is the one hidden.
pub fn show_main(app: &AppHandle) {
    let Some(main) = app.get_webview_window(MAIN_LABEL) else {
        return;
    };
    if !main.is_visible().unwrap_or(true) {
        let _ = main.show();
    }
    let _ = main.set_focus();
}

/// Whether main's window is on the Space the user sees. No main, an error or a null window answers false, so main is
/// left alone. Main thread only.
pub fn main_on_active_space(app: &AppHandle) -> bool {
    let Some(main) = app.get_webview_window(MAIN_LABEL) else {
        return false;
    };
    match main.ns_window() {
        // SAFETY: a live NSWindow from Tauri, read on the main thread.
        Ok(window) if !window.is_null() => unsafe { crate::ffi::appkit::is_on_active_space(window) },
        _ => false,
    }
}

/// Bring main back above the app's other windows without taking the keyboard or the app's focus: a plain `orderFront:`.
/// Main thread only.
pub fn show_main_quietly(app: &AppHandle) {
    let Some(main) = app.get_webview_window(MAIN_LABEL) else {
        return;
    };
    if let Ok(window) = main.ns_window() {
        if !window.is_null() {
            // SAFETY: a live NSWindow from Tauri, messaged on the main thread.
            unsafe { crate::ffi::appkit::order_front(window) };
        }
    }
}

/// Not used here: main steps aside by hiding.
pub fn minimize_main_quietly(_app: &AppHandle) {}

/// Not used here: main steps aside by hiding.
pub fn restore_main_quietly(_app: &AppHandle) {}

/// S14: re-pin the panel to the NEXT display after the one it is on now
/// (wrapping). Remembers nothing — the next meeting starts from the cursor's
/// display again. A single display is a no-op.
pub fn move_to_next_display(app: &AppHandle) {
    let Ok(window) = panel_window(app) else {
        return;
    };
    let Ok(monitors) = window.available_monitors() else {
        return;
    };
    if monitors.len() < 2 {
        return;
    }
    let current = window.current_monitor().ok().flatten();
    let idx = current
        .and_then(|c| monitors.iter().position(|m| m.position() == c.position()))
        .unwrap_or(0);
    let _ = pin(&window, &monitors[(idx + 1) % monitors.len()]);
}

fn panel_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window(PANEL_LABEL)
        .ok_or_else(|| "panel window missing".to_string())
}

/// Pin the panel to the right edge of `monitor`'s work area at full height and
/// the remembered width. The height is locked by min == max on the INNER size,
/// so a corner drag can only change width; the right edge sits on the screen
/// boundary where the cursor cannot grab it. Idempotent: returns without
/// touching the window when it is already there, which is what stops the
/// `Moved` → `set_position` → `Moved` loop.
fn pin(window: &WebviewWindow, monitor: &Monitor) -> Result<(), String> {
    let wa = *monitor.work_area();
    let width_px = (stored_width(window) * monitor.scale_factor()).round() as u32;
    // Title-bar chrome = outer minus inner. The FRAME must fit the work area,
    // so the inner height is the work area minus the chrome.
    let chrome = window
        .outer_size()
        .map_err(err)?
        .height
        .saturating_sub(window.inner_size().map_err(err)?.height);
    let inner_h = wa.size.height.saturating_sub(chrome);
    let size = PhysicalSize::new(width_px, inner_h);
    let position = PhysicalPosition::new(
        wa.position.x + wa.size.width as i32 - width_px as i32,
        wa.position.y,
    );
    let at_target = window.outer_position().map_err(err)? == position
        && window.inner_size().map_err(err)? == size;
    if at_target {
        return Ok(());
    }
    window
        .set_size_constraints(WindowSizeConstraints {
            min_width: Some(PixelUnit::Logical(LogicalUnit::new(MIN_WIDTH))),
            max_width: Some(PixelUnit::Logical(LogicalUnit::new(MAX_WIDTH))),
            min_height: Some(PixelUnit::Physical(PhysicalUnit::new(inner_h as i32))),
            max_height: Some(PixelUnit::Physical(PhysicalUnit::new(inner_h as i32))),
        })
        .map_err(err)?;
    window.set_size(size).map_err(err)?;
    window.set_position(position).map_err(err)?;
    Ok(())
}

fn stored_width(window: &WebviewWindow) -> f64 {
    window
        .store(STORE_FILE)
        .ok()
        .and_then(|s| s.get(WIDTH_KEY))
        .and_then(|v| v.as_f64())
        .unwrap_or(DEFAULT_WIDTH)
        .clamp(MIN_WIDTH, MAX_WIDTH)
}

/// Persist the current width (logical px) — called on hide, not per resize.
fn remember_width(window: &WebviewWindow) {
    let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) else {
        return;
    };
    let width = (size.width as f64 / scale).clamp(MIN_WIDTH, MAX_WIDTH);
    if let Ok(store) = window.store(STORE_FILE) {
        store.set(WIDTH_KEY, width);
        let _ = store.save();
    }
}

fn err(e: tauri::Error) -> String {
    e.to_string()
}
