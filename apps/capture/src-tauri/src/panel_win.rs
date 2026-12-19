//! The floating meeting panel WINDOW on Windows (MEE-266). The same webview as
//! on macOS (`panel.html` → `src/modules/capture/panel/`), the same job for
//! this module: creation, geometry, show/hide, width memory, the close rules
//! for both windows. `panel.rs` is the macOS original (an NSPanel); this file
//! has the same names so `lib.rs` and `shell.rs` compile unchanged.
//!
//! The window is a plain `WebviewWindow`; every flag in `create` is there for
//! one reason:
//! - `always_on_top`: stays over the call's window, windowed or full-screen.
//! - `focusable(false)`: tao maps it to `WS_EX_NOACTIVATE`, so a click on Stop
//!   or a tab does not take activation from the call. It is the only lever
//!   that survives: tao rebuilds the whole style and ex-style from its own
//!   flags on every flag change, so an ex-style bit set by hand would be lost.
//! - `skip_taskbar`: no taskbar button of its own; main is Arvid's.
//! - `closable(false)` / `minimizable(false)`: the Mac panel's S13 — no way
//!   to close or minimise it (once the inherited menu is removed, below); it
//!   lives and dies with the meeting.
//! - `maximizable(false)`: Windows only. Without it Win+Up, a title-bar
//!   double-click or Aero Snap would maximise the panel and fight `pin`.
//! - No `WS_EX_TOOLWINDOW`: tao's wholesale style rebuild would drop a
//!   hand-set bit.
//! - No owner: an owned window hides when its owner is minimised, and main
//!   WILL be minimised behind a call.
//!
//! Typing. Windows delivers keys only to the ACTIVE window, and a
//! non-activating window never becomes one — there is no macOS-style key
//! window inside an inactive app. So the panel asks: a `pointerdown` on one
//! of its two text fields emits `panel:keyboard`, and `take_keyboard` makes
//! the window focusable and activates it. Not the DOM `focus` event: Chromium
//! dispatches `focus` only while the page has focus, which a never-activated
//! window's page never has. The reset is `Focused(false)` from the OS, not a
//! DOM `blur`: Alt+Tab, an input unmounting on a tab switch or the window
//! hiding leave with no blur, and a missed reset would let every later click
//! on Stop steal the call's focus. `panel_show` / `panel_hide` reset too.
//! What Windows cannot match: while a note or a question is being typed,
//! Arvid is the active window and the call's is not until clicked.
//!
//! Main's close. Windows has no Dock, and a hidden main has no taskbar
//! button, so main is never hidden here: close while busy ASKS (`menu:quit`),
//! close while idle exits — explicitly, because the hidden panel keeps the
//! window map non-empty and Tauri's "last window gone → exit" never fires.
//!
//! Geometry is `panel_geometry.rs`'s, shared with `panel.rs`: both panels need
//! the same rescue and button rules, and Windows CI only compiles, so one
//! tested copy of the numbers and the rules serves both. The store file, key
//! and clamp are `panel.rs`'s too, with the width an argument to the pin. The
//! panel moves and resizes freely: its window events only push a wait, and
//! the check after the last one (mouse button up) brings back a panel whose
//! title bar can no longer be grabbed. Cosmetic: the frame has an invisible
//! DWM resize border, so the visible edge can sit a few pixels short of the
//! screen edge and the taskbar.
//!
//! Threading: every window call here runs on the main thread — `create` runs
//! in setup, the window-event handler on the event loop, the keyboard handler
//! hops there with `run_on_main_thread`, and the commands are deliberately NOT
//! `async` (Tauri runs non-async commands on the main thread).

use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::Instant;

use tauri::{
    AppHandle, Emitter, Listener, LogicalUnit, Manager, Monitor, PhysicalPosition, PhysicalSize,
    PixelUnit, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent,
    WindowSizeConstraints,
};
use tauri_plugin_store::StoreExt;
use windows_sys::Win32::Foundation::HWND;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, ShowWindow, SM_SWAPBUTTON, SW_SHOWMINNOACTIVE, SW_SHOWNOACTIVATE,
};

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

/// Global event the panel emits on a pointerdown in a text field. Only this
/// platform listens; on macOS the NSPanel takes typing on its own.
const PANEL_KEYBOARD_EVENT: &str = "panel:keyboard";

/// Width memory: `<app data dir>/panel.json`, key `width`, in LOGICAL pixels
/// so it survives a move between displays of different scale.
const STORE_FILE: &str = "panel.json";
const WIDTH_KEY: &str = "width";

/// Create the panel at setup, hidden. One window for the app's whole life —
/// shown and hidden per meeting — so there is no label reuse across meetings
/// and no creation latency at Start. Cost: one idle webview.
pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let window = WebviewWindowBuilder::new(app, PANEL_LABEL, WebviewUrl::App("panel.html".into()))
        .title(identity::app_name(identity::BUILD))
        .visible(false)
        .decorations(true)
        .resizable(true)
        .closable(false)
        .minimizable(false)
        .maximizable(false)
        .always_on_top(true)
        .focusable(false)
        // tao sets its don't-focus marker once, here, and never clears it, so
        // no `show()` of this window ever activates it (SW_SHOWNOACTIVATE).
        .focused(false)
        .skip_taskbar(true)
        .inner_size(DEFAULT_WIDTH, 600.0)
        .build()?;
    // A builder without a menu inherits the app-wide one, which on Windows is
    // a menu bar the Mac panel has not — and its Minimize bypasses
    // `minimizable(false)`, stranding a panel with no taskbar button.
    window.remove_menu()?;

    let handle = app.clone();
    app.listen_any(PANEL_KEYBOARD_EVENT, move |_| {
        let h = handle.clone();
        let _ = handle.run_on_main_thread(move || take_keyboard(&h));
    });
    Ok(())
}

/// Make the panel activatable and activate it, so the text field that was
/// clicked receives the keys. Undone by the panel's `Focused(false)`.
fn take_keyboard(app: &AppHandle) {
    if let Ok(w) = panel_window(app) {
        let _ = w.set_focusable(true);
        let _ = w.set_focus();
    }
}

/// Main → Rust when a meeting starts (`state` leaves `disconnected`). A window
/// operation only: it sets no flag — busy is the shell's registry (`shell.rs`).
#[tauri::command]
pub fn panel_show(app: AppHandle) -> Result<(), String> {
    crate::screenshot::panel_by_hand(&app, false);
    let window = panel_window(&app)?;
    let monitor = target_monitor(&window).ok_or_else(|| "no monitor".to_string())?;
    // Belt: guarantees the NOACTIVATE style at show time — so the first click
    // cannot steal the call's focus after a missed reset, and the window stays
    // off the taskbar (a WS_EX_NOACTIVATE window gets no button unless
    // WS_EX_APPWINDOW).
    let _ = window.set_focusable(false);
    place_panel(&app, &window, &monitor, stored_width(&window))?;
    window.show().map_err(err)
}

/// Whether the panel is on screen now.
pub fn panel_on_screen(app: &AppHandle) -> bool {
    panel_window(app).and_then(|w| w.is_visible().map_err(err)).unwrap_or(false)
}

/// Takes the panel off the screen for a screenshot, still non-activating, without
/// remembering the width and without bringing main forward.
pub fn hide_for_screenshot(app: &AppHandle) {
    if let Ok(window) = panel_window(app) {
        let _ = window.set_focusable(false);
        let _ = window.hide();
    }
}

/// Puts the panel back after a screenshot where it was, non-activating. A panel whose title bar can
/// no longer be reached is brought back to the screen edge first.
pub fn show_after_screenshot(app: &AppHandle) {
    if let Ok(window) = panel_window(app) {
        let _ = window.set_focusable(false);
        rescue_if_lost(app);
        let _ = window.show();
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
    let window = panel_window(&app)?;
    remember_width(&window);
    let _ = window.set_focusable(false);
    window.hide().map_err(err)?;
    // Stop brings main back to the front for the recap.
    if let Some(main) = app.get_webview_window(MAIN_LABEL) {
        let _ = main.show();
        let _ = main.set_focus();
    }
    Ok(())
}

/// MEE-226. The camera viewfinder has to open in MAIN (main's webview owns
/// the meeting microphone; `panel.rs` has the measured why), but the button
/// that opens it is on the panel, while main may be minimised or behind the
/// call — so main comes forward. Returns "was main already visible": always
/// true here, because main is never HIDDEN on Windows (a minimised window is
/// still visible), so the webview's follow-up `main_restore(true)` is right.
#[tauri::command]
pub fn main_present(app: AppHandle) -> Result<bool, String> {
    show_main(&app);
    Ok(true)
}

/// Nothing to put away: `main_present` never finds main hidden. A main that
/// was minimised stays up after the shot. `was_visible` keeps its name: the
/// webview sends `{ wasVisible }` and the argument must still deserialize.
#[tauri::command]
pub fn main_restore(_app: AppHandle, was_visible: bool) -> Result<(), String> {
    let _ = was_visible;
    Ok(())
}

/// Window events for BOTH windows, registered once via `Builder::on_window_event`.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    let app = window.app_handle();
    match (window.label(), event) {
        // S13: the panel has no close button, but once it is active for
        // typing Alt+F4 reaches it — refused.
        (PANEL_LABEL, WindowEvent::CloseRequested { api, .. }) => api.prevent_close(),
        // Focus left the panel, however it left: back to non-activating.
        // Idempotent.
        (PANEL_LABEL, WindowEvent::Focused(false)) => {
            let _ = window.set_focusable(false);
        }
        // The panel moves and resizes freely. A move, a size change or a
        // scale change only pushes the settle wait; the check that follows
        // the last one leaves the panel where it is, finishes a placement of
        // our own that did not land, or brings back a panel whose title bar
        // cannot be grabbed.
        (PANEL_LABEL, WindowEvent::Moved(_)) | (PANEL_LABEL, WindowEvent::Resized(_)) => {
            settle_after_move(app)
        }
        (PANEL_LABEL, WindowEvent::ScaleFactorChanged { .. }) => settle_after_move(app),
        // Busy, or something not added yet: ASK — the same `menu:quit` the Quit item emits, so main's
        // webview shows its quit confirmation, ends whatever is busy and calls
        // `quit_app`. Not the Mac's hide: with no Dock and the panel off the
        // taskbar, a hidden main would leave nothing of Arvid to click. Idle:
        // exit explicitly — the hidden panel keeps the window map non-empty,
        // so Tauri's default exit would never fire and leave a zombie process.
        (MAIN_LABEL, WindowEvent::CloseRequested { api, .. }) => {
            if app.state::<ShellState>().asks_first() {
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

/// Bring the main window forward: the Window menu's "Show Capture", the
/// panel's button (`panel:show-main`), the updater (shell.rs) and the camera.
/// Unminimises first: tao's `set_focus` refuses a minimised window.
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

/// Windows has no Spaces: main is always on the one the user sees.
pub fn main_on_active_space(_app: &AppHandle) -> bool {
    true
}

/// Not used here: main is minimised, never hidden.
pub fn show_main_quietly(_app: &AppHandle) {}

/// Minimise main without activating anything else: `ShowWindow(SW_SHOWMINNOACTIVE)`.
pub fn minimize_main_quietly(app: &AppHandle) {
    if let Some(hwnd) = main_hwnd(app) {
        // SAFETY: main's live window handle, called on the main thread.
        unsafe { ShowWindow(hwnd, SW_SHOWMINNOACTIVE) };
    }
}

/// Restore main at its last size without taking the keyboard: `ShowWindow(SW_SHOWNOACTIVATE)`.
pub fn restore_main_quietly(app: &AppHandle) {
    if let Some(hwnd) = main_hwnd(app) {
        // SAFETY: main's live window handle, called on the main thread.
        unsafe { ShowWindow(hwnd, SW_SHOWNOACTIVATE) };
    }
}

/// Main's own window handle, as the system's type.
fn main_hwnd(app: &AppHandle) -> Option<HWND> {
    let main = app.get_webview_window(MAIN_LABEL)?;
    main.hwnd().ok().map(|hwnd| hwnd.0 as HWND)
}

/// S14: the screen button. A panel off its edge goes back to the edge of its own
/// display, a panel at the edge goes to the next display (wrapping), at the width
/// it has now. The next meeting starts from the cursor's display again.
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
    // The width is stored here as it always was. The pin moves before it
    // sizes, so a scale change inside the move cannot rescale the size it
    // sets, and a pin that still did not land is finished by the settled check.
    remember_width(&window);
    let works: Vec<Area> = monitors.iter().map(area_of).collect();
    let (Some(now), Some((chrome, frame_w))) = (placed_now(&window), frame_now(&window)) else {
        return;
    };
    if let Some(i) = button_target(now, &works, idx, chrome, frame_w) {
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

/// The frame now, in physical pixels: outer minus inner height (title bar and
/// borders) and outer minus inner width (left and right borders).
fn frame_now(window: &WebviewWindow) -> Option<(u32, u32)> {
    let outer = window.outer_size().ok()?;
    let inner = window.inner_size().ok()?;
    Some((outer.height.saturating_sub(inner.height), outer.width.saturating_sub(inner.width)))
}

/// Pin the panel to the right edge of `monitor`'s work area at full height and
/// `logical_width`. Only a smallest height is set (no largest), so the height
/// can be dragged shorter. Idempotent: returns without touching the window when
/// it is already there, which is what stops a move event from placing again.
///
/// The move comes before the size. The position is in the virtual screen's
/// pixels, which tao never rescales; a move onto a display of another scale
/// raises a scale change that rescales the size the window has at that moment,
/// so a size set before the move would be scaled again. The size set after the
/// move is the last word, and a physical size is right whether or not the scale
/// event comes. A few pixels can stay off (the frame is not exactly
/// proportional to the scale): the settled check's second pass finishes it.
/// The limits go first, because Windows clamps a programmatic resize to the old
/// ones; the smallest height is logical, so it stays right after a hand drag to
/// a display of another scale.
fn pin(window: &WebviewWindow, monitor: &Monitor, logical_width: f64) -> Result<(), String> {
    // A minimised window's rect is the icon's; pinning against it could never
    // land.
    if window.is_minimized().map_err(err)? {
        return Ok(());
    }
    let scale = monitor.scale_factor();
    let now_scale = window.scale_factor().map_err(err)?;
    // The frame is read where the panel is now and turned into the target's
    // pixels.
    let (chrome_now, frame_w_now) = frame_now(window).ok_or("no window size")?;
    let chrome = at_scale(chrome_now, now_scale, scale);
    let frame_w = at_scale(frame_w_now, now_scale, scale);
    let target = docked_frame(area_of(monitor), scale, logical_width, chrome, frame_w);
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
    window.set_position(PhysicalPosition::new(target.x, target.y)).map_err(err)?;
    window.set_size(PhysicalSize::new(target.inner_w, target.inner_h)).map_err(err)?;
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

/// A move, a size change, a scale change or a placement of our own happened:
/// push the wait. The first push of a burst starts the one task that waits for
/// quiet and the mouse button up, then runs the check on the main thread.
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

/// Whether the primary mouse button is down now: the left one, or the right one
/// when the person has swapped the buttons.
fn mouse_button_down() -> bool {
    // SAFETY: two plain reads of system state (a metric and a key's state); no
    // pointer is passed and nothing is written.
    unsafe {
        let key = if GetSystemMetrics(SM_SWAPBUTTON) != 0 { VK_RBUTTON } else { VK_LBUTTON };
        GetAsyncKeyState(i32::from(key)) < 0
    }
}

/// The settled check (main thread), also run before the panel is shown again:
/// read the frames in physical pixels, ask the settle rule, and act on its answer.
fn rescue_if_lost(app: &AppHandle) {
    let Ok(window) = panel_window(app) else {
        return;
    };
    let (Ok(position), Ok(outer), Ok(scale), Ok(monitors)) =
        (window.outer_position(), window.outer_size(), window.scale_factor(), window.available_monitors())
    else {
        return;
    };
    let (Some(now), Some((chrome, frame_w))) = (placed_now(&window), frame_now(&window)) else {
        return;
    };
    let frame = Rect { x: position.x as f64, y: position.y as f64, w: outer.width as f64, h: outer.height as f64 };
    let usable: Vec<Rect> = monitors
        .iter()
        .map(|m| {
            let wa = m.work_area();
            Rect { x: wa.position.x as f64, y: wa.position.y as f64, w: wa.size.width as f64, h: wa.size.height as f64 }
        })
        .collect();
    let reachable = reachable(frame, chrome as f64, &usable, GRIP * scale, false);
    // The lock is taken and let go before the match: its arms take it again.
    let answer = settle().act(reachable, now, chrome, frame_w);
    match answer {
        Act::Leave => {}
        Act::Finish(w) => {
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

/// The width the window has now, in logical px — what a drag just set.
fn current_width(window: &WebviewWindow) -> f64 {
    match (window.inner_size(), window.scale_factor()) {
        (Ok(size), Ok(scale)) => (size.width as f64 / scale).clamp(MIN_WIDTH, MAX_WIDTH),
        _ => stored_width(window),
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
