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
//! thread). Do not make them async. Every window call stays on the main thread;
//! the one read made off it is the mouse button's state
//! (`NSEvent::pressedMouseButtons`), from the wait's task.

use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::Instant;

use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, LogicalUnit, Manager, Monitor, PixelUnit,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent, WindowSizeConstraints,
};
use tauri_nspanel::objc2_app_kit::NSScreen;
use tauri_nspanel::{
    tauri_panel, CollectionBehavior, ManagerExt, PanelLevel, StyleMask, WebviewWindowExt,
};
use tauri_plugin_store::StoreExt;

use crate::identity;
use crate::panel_geometry::{
    at_scale, button_target, docked_frame, min_inner_height, reachable, Act, Area, Due, Placed, Rect,
    Settle, Wanted, DEFAULT_WIDTH, GRIP, MAX_WIDTH, MIN_WIDTH,
};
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
    let monitor = target_monitor(&window).ok_or_else(|| "no monitor".to_string())?;
    place_panel(&app, &window, &monitor, stored_width(&window))?;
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
/// (never `WebviewWindow::show`, which would activate Arvid), at the place it left. A panel
/// whose title bar can no longer be reached is brought back to the screen edge first.
pub fn show_after_screenshot(app: &AppHandle) {
    rescue_if_lost(app);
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
        // The panel moves freely. A move or a scale change only pushes the
        // settle wait; the check that follows the last one leaves the panel
        // where it is, finishes a placement of our own that did not land, or
        // brings back a panel whose title bar cannot be grabbed. `Resized`
        // needs nothing.
        (PANEL_LABEL, WindowEvent::Moved(_))
        | (PANEL_LABEL, WindowEvent::ScaleFactorChanged { .. }) => settle_after_move(app),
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
/// button (`panel:show-main`), or the menu bar icon's Open Arvid. Checks `is_visible` on MAIN itself — Reopen's
/// `has_visible_windows` is useless here because the panel is a visible
/// window, so that flag reads true exactly when main is the one hidden.
/// Unminimises first: tao's `set_focus` does nothing while the window is minimised, and the menu bar icon is
/// reachable then.
pub fn show_main(app: &AppHandle) {
    let Some(main) = app.get_webview_window(MAIN_LABEL) else {
        return;
    };
    if main.is_minimized().unwrap_or(false) {
        let _ = main.unminimize();
    }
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

/// S14: the screen button. A panel off its edge goes back to the edge of its own
/// display, a panel at the edge goes to the next display (wrapping), at the width
/// it has now. Remembers nothing — the next meeting starts from the cursor's
/// display again.
pub fn move_to_next_display(app: &AppHandle) {
    let Ok(window) = panel_window(app) else {
        return;
    };
    let Ok(monitors) = window.available_monitors() else {
        return;
    };
    let current = window.current_monitor().ok().flatten();
    let idx = current
        .and_then(|c| monitors.iter().position(|m| m.position() == c.position()))
        .unwrap_or(0);
    let works: Vec<Area> = monitors.iter().map(area_of).collect();
    let (Some(now), Some(chrome)) = (placed_now(&window), chrome_now(&window)) else {
        return;
    };
    if let Some(i) = button_target(now, &works, idx, chrome, 0) {
        let _ = place_panel(app, &window, &monitors[i], current_width(&window));
    }
}

fn panel_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window(PANEL_LABEL)
        .ok_or_else(|| "panel window missing".to_string())
}

/// The display a meeting starts on, and the one a lost panel goes back to: the
/// cursor's, else the panel's own, else the primary.
fn target_monitor(window: &WebviewWindow) -> Option<Monitor> {
    window
        .cursor_position()
        .ok()
        .and_then(|p| window.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten())
}

/// A display's work area as the geometry's `Area` (physical pixels, y down).
fn area_of(monitor: &Monitor) -> Area {
    let wa = monitor.work_area();
    Area { x: wa.position.x, y: wa.position.y, w: wa.size.width, h: wa.size.height }
}

/// Where the panel is now: its outer position and its inner size.
fn placed_now(window: &WebviewWindow) -> Option<Placed> {
    let p = window.outer_position().ok()?;
    let s = window.inner_size().ok()?;
    Some(Placed { x: p.x, y: p.y, inner_w: s.width, inner_h: s.height })
}

/// The title bar's height now, in physical pixels: outer minus inner height.
fn chrome_now(window: &WebviewWindow) -> Option<u32> {
    let outer = window.outer_size().ok()?.height;
    Some(outer.saturating_sub(window.inner_size().ok()?.height))
}

/// The inner width now in logical px, within the allowed range.
fn current_width(window: &WebviewWindow) -> f64 {
    match (window.inner_size(), window.scale_factor()) {
        (Ok(size), Ok(scale)) => (size.width as f64 / scale).clamp(MIN_WIDTH, MAX_WIDTH),
        _ => DEFAULT_WIDTH,
    }
}

/// Pin the panel to the right edge of `monitor`'s work area at full height and
/// `logical_width`. Only a smallest height is set (no largest), so the height
/// can be dragged shorter. Idempotent: returns without touching the window when
/// it is already there, which is what stops a move event from placing again.
///
/// The size and the position go in points, not physical pixels: tao turns a
/// physical value into points with the scale of the display the window is on
/// when the setter runs, not the target's, while a logical value passes through
/// unchanged and AppKit places frames in points in one space for every display.
/// So one pass lands on a display of another scale.
fn pin(window: &WebviewWindow, monitor: &Monitor, logical_width: f64) -> Result<(), String> {
    let scale = monitor.scale_factor();
    // The title bar is the same in points on every display: read it where the
    // panel is now and turn it into the target's pixels.
    let chrome = at_scale(chrome_now(window).ok_or("no window size")?, window.scale_factor().map_err(err)?, scale);
    let target = docked_frame(area_of(monitor), scale, logical_width, chrome, 0);
    if placed_now(window) == Some(target) {
        return Ok(());
    }
    window
        .set_size_constraints(WindowSizeConstraints {
            min_width: Some(PixelUnit::Logical(LogicalUnit::new(MIN_WIDTH))),
            max_width: Some(PixelUnit::Logical(LogicalUnit::new(MAX_WIDTH))),
            min_height: Some(PixelUnit::Logical(LogicalUnit::new(min_inner_height(target.inner_h, scale)))),
            max_height: None,
        })
        .map_err(err)?;
    window
        .set_size(LogicalSize::new(target.inner_w as f64 / scale, target.inner_h as f64 / scale))
        .map_err(err)?;
    window
        .set_position(LogicalPosition::new(target.x as f64 / scale, target.y as f64 / scale))
        .map_err(err)?;
    Ok(())
}

/// A placement our own code starts (meeting start, the screen button, the
/// rescue): remembered, made, and followed by the wait, so the settled check can
/// finish it if it did not land.
fn place_panel(app: &AppHandle, window: &WebviewWindow, monitor: &Monitor, logical_width: f64) -> Result<(), String> {
    settle().want(Wanted { work: area_of(monitor), logical_width });
    let placed = pin(window, monitor, logical_width);
    settle_after_move(app);
    placed
}

/// The one settle state of the app's life.
static SETTLE: LazyLock<Mutex<Settle>> = LazyLock::new(|| Mutex::new(Settle::default()));

/// The lock, never held across an await and never while the check's arms run.
fn settle() -> MutexGuard<'static, Settle> {
    SETTLE.lock().unwrap_or_else(|e| e.into_inner())
}

/// A move, a scale change or a placement of our own happened: push the wait. The
/// first push of a burst starts the one task that waits for quiet and the mouse
/// button up, then runs the check on the main thread.
fn settle_after_move(app: &AppHandle) {
    if !settle().event(Instant::now(), mouse_button_down()) {
        return;
    }
    let h = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let answer = settle().due(Instant::now(), mouse_button_down());
            match answer {
                Due::Wait(t) => tokio::time::sleep_until(tokio::time::Instant::from_std(t)).await,
                Due::Check => {
                    let inner = h.clone();
                    let _ = h.run_on_main_thread(move || rescue_if_lost(&inner));
                    break;
                }
                Due::Idle => break,
            }
        }
    });
}

/// Whether the primary mouse button is down now.
fn mouse_button_down() -> bool {
    tauri_nspanel::objc2_app_kit::NSEvent::pressedMouseButtons() & 1 != 0
}

/// The settled check (main thread), also run before the panel is shown again:
/// read AppKit's own frames, ask the settle rule, and act on its answer.
fn rescue_if_lost(app: &AppHandle) {
    let (Some(mtm), Ok(window), Ok(handle)) =
        (tauri_nspanel::objc2::MainThreadMarker::new(),panel_window(app), app.get_webview_panel(PANEL_LABEL))
    else {
        return;
    };
    let ns = handle.as_panel();
    let f = ns.frame();
    let title_h = ns.contentView().map_or(0.0, |v| f.size.height - v.frame().size.height);
    let frame = Rect { x: f.origin.x, y: f.origin.y, w: f.size.width, h: f.size.height };
    let usable: Vec<Rect> = NSScreen::screens(mtm)
        .iter()
        .map(|s| {
            let v = s.visibleFrame();
            Rect { x: v.origin.x, y: v.origin.y, w: v.size.width, h: v.size.height }
        })
        .collect();
    let reachable = reachable(frame, title_h, &usable, GRIP, true);
    let (Some(now), Some(chrome)) = (placed_now(&window), chrome_now(&window)) else {
        return;
    };
    // The lock is taken and let go before the match: its arms take it again.
    let answer = settle().act(reachable, now, chrome, 0);
    match answer {
        Act::Leave => {}
        Act::Finish(w) => {
            let monitors = window.available_monitors().unwrap_or_default();
            if let Some(m) = monitors.iter().find(|m| area_of(m) == w.work) {
                let _ = pin(&window, m, w.logical_width);
            }
            settle_after_move(app);
        }
        Act::Rescue => {
            if let Some(m) = target_monitor(&window) {
                let _ = place_panel(app, &window, &m, current_width(&window));
            }
        }
    }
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
