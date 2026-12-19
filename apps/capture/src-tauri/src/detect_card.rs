//! The meeting-detected CARD window (MEE-276): a third webview (`detect.html`
//! → `src/shell/detect-card/`) swapped to an NSPanel — `panel.rs`'s recipe
//! (MEE-212, proven over a full-screen Zoom) with three differences, each the
//! spec's: it can NEVER become key (`can_become_key_window: false` — no text
//! field, and the card must never take typing from the call), it is
//! borderless (no title bar, no resize), and it is pinned top-right of the
//! cursor's display at a fixed size, just under the menu bar, where macOS's
//! own banners appear. Level Floating: `full_screen_auxiliary` is what
//! joins the panel to a full-screen app's Space, not the level. Shown with
//! `Panel::show` (orderFrontRegardless) — never `WebviewWindow::show`, never `set_focus`: either would activate Arvid over
//! the call. Created at setup, hidden, for the app's life (the panel's
//! precedent: no creation latency, no ready race on the prompt path).
//!
//! Opaque and square in v1: a transparent panel (rounded corners, vibrancy)
//! needs `macOSPrivateApi` in tauri.conf.json and is unmeasured here
//! (contingency C3). `set_has_shadow(true)` gives the native window shadow.
//!
//! Threading: main thread only — `create` in setup, `show`/`hide` through
//! `run_on_main_thread` from detect.rs.

use tauri::{AppHandle, Manager, Monitor, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_nspanel::{tauri_panel, CollectionBehavior, ManagerExt, PanelLevel, StyleMask, WebviewWindowExt};

use crate::identity;

/// The card's window label — also the `windows` entry of `capabilities/detect.json`
/// and the `label` in `src/shell/windows.ts`.
pub const CARD_LABEL: &str = "detect";

/// Logical points. The webview lays itself out to this box (detect-card CSS): the card's three lines of words and its row of buttons.
const WIDTH: f64 = 360.0;
const HEIGHT: f64 = 132.0;
/// From the work area's top and right edges — under the menu bar, where a banner sits.
const MARGIN: f64 = 12.0;

// Never key, never main; floats; survives Arvid going inactive (it is only ever
// shown while Arvid is inactive).
tauri_panel! {
    DetectCardPanel {
        config: {
            can_become_key_window: false,
            is_floating_panel: true,
            hides_on_deactivate: false
        }
    }
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let window = WebviewWindowBuilder::new(app, CARD_LABEL, WebviewUrl::App("detect.html".into()))
        .title(identity::app_name(identity::BUILD))
        .visible(false)
        .decorations(false)
        .resizable(false)
        .closable(false)
        .minimizable(false)
        // The cursor arrives from the call: the first click must press the
        // button, not merely land on the panel.
        .accept_first_mouse(true)
        .always_on_top(true)
        .inner_size(WIDTH, HEIGHT)
        .build()?;

    let panel = window.to_panel::<DetectCardPanel>()?;
    // Borderless (no `titled()`) + non-activating: the whole point.
    panel.set_style_mask(StyleMask::empty().nonactivating_panel().into());
    panel.set_collection_behavior(
        CollectionBehavior::new()
            .can_join_all_spaces()
            .full_screen_auxiliary()
            .stationary()
            .ignores_cycle()
            .into(),
    );
    // After `is_floating_panel` (which resets the level) — Floating on purpose:
    // `PanelLevel::Status` is the next level up if a full-screen app covers it.
    panel.set_level(PanelLevel::Floating.into());
    panel.set_hides_on_deactivate(false);
    panel.set_has_shadow(true);
    // ⌘H on Arvid must not take the card down with main (panel.rs, same reason).
    panel.as_panel().setCanHide(false);
    Ok(())
}

/// Pin to the cursor's display and order front. Content was emitted first
/// (detect.rs `deliver`), so the words are right by the time it appears.
pub fn show(app: &AppHandle) -> Result<(), String> {
    let window = card_window(app)?;
    let monitor = window
        .cursor_position()
        .ok()
        .and_then(|p| window.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or_else(|| "no monitor".to_string())?;
    pin(&window, &monitor)?;
    app.get_webview_panel(CARD_LABEL).map_err(|e| format!("{e:?}"))?.show();
    Ok(())
}

pub fn hide(app: &AppHandle) {
    if let Ok(panel) = app.get_webview_panel(CARD_LABEL) {
        panel.hide();
    }
}

fn card_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window(CARD_LABEL).ok_or_else(|| "detect card window missing".to_string())
}

/// Top-right of the monitor's WORK AREA (= NSScreen.visibleFrame: below the
/// menu bar, so clear of the notch strip; above the Dock), `MARGIN` in.
fn pin(window: &WebviewWindow, monitor: &Monitor) -> Result<(), String> {
    let wa = *monitor.work_area();
    let scale = monitor.scale_factor();
    let width_px = (WIDTH * scale).round() as i32;
    let margin_px = (MARGIN * scale).round() as i32;
    let position = PhysicalPosition::new(
        wa.position.x + wa.size.width as i32 - width_px - margin_px,
        wa.position.y + margin_px,
    );
    window.set_position(position).map_err(|e| e.to_string())
}
