//! The small Arvid mark in the Mac menu bar and the Windows tray, with a short menu: Start meeting, Stop meeting, Open,
//! Settings and Quit. What the menu says and when is the shell's: the window sends the whole menu, words and state, with
//! `tray_set`, and Rust keeps no meeting state of its own. This file turns that into rows, a hover text and a picture,
//! makes the icon once (only on the Mac and Windows, only with the edition's `MENU_BAR_ICON` line on, only when main asks)
//! and changes it afterwards. Each item runs the path the window's own button runs; the app menu's dispatcher in
//! `lib.rs` routes the `tray-` ids here.

use serde::Deserialize;
use tauri::image::Image;
use tauri::tray::{MouseButton, MouseButtonState};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use tauri::tray::TrayIconBuilder;
#[cfg(target_os = "windows")]
use tauri::tray::TrayIconEvent;
use tauri::{AppHandle, Emitter};

use crate::{detect, edition_settings, identity, panel};

pub(crate) const START_ID: &str = "tray-start";
pub(crate) const STOP_ID: &str = "tray-stop";
pub(crate) const OPEN_ID: &str = "tray-open";
pub(crate) const SETTINGS_ID: &str = "tray-settings";
pub(crate) const QUIT_ID: &str = "tray-quit";
/// The grey line (disabled): "Recording since 14:05" and its kin.
pub(crate) const LINE_ID: &str = "tray-line";
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) const IDS: [&str; 6] = [START_ID, STOP_ID, OPEN_ID, SETTINGS_ID, QUIT_ID, LINE_ID];

/// The icon's own id, for finding it again.
#[cfg(any(target_os = "macos", target_os = "windows"))]
const TRAY_ID: &str = "arvid";

/// Rust → main, payload-free: the menu's Stop meeting. The shell calls the `stop` of each busy module that offers one.
pub(crate) const STOP_MEETING_EVENT: &str = "shell:stop-meeting";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Action {
    Start,
    Stop,
    Open,
    Settings,
    Quit,
}

/// The one table: an item's id and what it runs. The grey line and any other id run nothing.
pub(crate) fn action_for(id: &str) -> Option<Action> {
    match id {
        START_ID => Some(Action::Start),
        STOP_ID => Some(Action::Stop),
        OPEN_ID => Some(Action::Open),
        SETTINGS_ID => Some(Action::Settings),
        QUIT_ID => Some(Action::Quit),
        _ => None,
    }
}

pub(crate) fn run(app: &AppHandle, action: Action) {
    match action {
        Action::Start => detect::start_meeting(app, detect::START_MEETING_EVENT),
        Action::Stop => {
            let _ = app.emit_to(panel::MAIN_LABEL, STOP_MEETING_EVENT, ());
        }
        Action::Open => panel::show_main(app),
        Action::Settings => crate::open_settings(app),
        Action::Quit => crate::quit_from_menu(app),
    }
}

/// What the shell is doing, as the menu needs to know it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum State {
    Idle,
    Starting,
    Recording,
    Finishing,
}

/// The menu as the shell sends it: the state and every word, `{app}` not yet filled in.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Menu {
    pub(crate) state: State,
    pub(crate) start: Option<String>,
    pub(crate) stop: String,
    pub(crate) open: String,
    pub(crate) settings: String,
    pub(crate) quit: String,
    pub(crate) line: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Row {
    Item { id: &'static str, text: String, enabled: bool },
    Separator,
}

/// Every `{app}` in `text` becomes `app`; nothing else changes.
pub(crate) fn fill(text: &str, app: &str) -> String {
    text.replace("{app}", app)
}

fn item(id: &'static str, text: &str, app: &str) -> Row {
    Row::Item { id, text: fill(text, app), enabled: true }
}

fn grey(menu: &Menu, app: &str) -> Row {
    Row::Item { id: LINE_ID, text: fill(&menu.line, app), enabled: false }
}

/// The menu's rows for its state. Finishing offers neither Start nor Stop: the meeting is already ending.
pub(crate) fn rows(menu: &Menu, app: &str) -> Vec<Row> {
    let mut out = Vec::new();
    match menu.state {
        State::Idle => {
            if let Some(start) = menu.start.as_deref().filter(|s| !s.is_empty()) {
                out.push(item(START_ID, start, app));
                out.push(Row::Separator);
            }
        }
        State::Starting | State::Recording => {
            out.push(grey(menu, app));
            out.push(item(STOP_ID, &menu.stop, app));
            out.push(Row::Separator);
        }
        State::Finishing => {
            out.push(grey(menu, app));
            out.push(Row::Separator);
        }
    }
    out.push(item(OPEN_ID, &menu.open, app));
    out.push(item(SETTINGS_ID, &menu.settings, app));
    out.push(Row::Separator);
    out.push(item(QUIT_ID, &menu.quit, app));
    out
}

/// The hover text: the name, and while recording also the grey line.
pub(crate) fn tooltip(menu: &Menu, app: &str) -> String {
    if menu.state == State::Recording {
        format!("{app} · {}", menu.line)
    } else {
        app.to_string()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Icon {
    MenuBar,
    Tray,
    TrayStaging,
}

/// The Mac's mark is one colour for every edition; Windows' tile is slate, and orange for Arvid Staging.
pub(crate) fn icon_for(build: identity::Build, mac: bool) -> Icon {
    if mac {
        Icon::MenuBar
    } else if build == identity::Build::Staging {
        Icon::TrayStaging
    } else {
        Icon::Tray
    }
}

/// The icon's file, taken into the program when it is compiled.
pub(crate) fn image(icon: Icon) -> Image<'static> {
    match icon {
        Icon::MenuBar => tauri::include_image!("icons-tray/menu-bar.png"),
        Icon::Tray => tauri::include_image!("icons-tray/tray.png"),
        Icon::TrayStaging => tauri::include_image!("icons-tray/tray-staging.png"),
    }
}

/// The recording dot: a centre, a radius, the clear ring around it, and its colour.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Dot {
    pub(crate) cx: f64,
    pub(crate) cy: f64,
    pub(crate) r: f64,
    pub(crate) ring: f64,
    pub(crate) rgb: [u8; 3],
}

/// Black, so the Mac can still paint the whole icon as a template.
pub(crate) const MAC_DOT: Dot = Dot { cx: 25.0, cy: 30.0, r: 5.5, ring: 7.5, rgb: [0, 0, 0] };
/// The app's recording red.
pub(crate) const WINDOWS_DOT: Dot = Dot { cx: 25.0, cy: 25.0, r: 6.5, ring: 8.5, rgb: [215, 40, 40] };

pub(crate) fn dot_for(icon: Icon) -> Dot {
    match icon {
        Icon::MenuBar => MAC_DOT,
        Icon::Tray | Icon::TrayStaging => WINDOWS_DOT,
    }
}

/// A copy of `image` with the dot drawn in. Each pixel is sampled 4 × 4 times: where any sample lies inside the dot the
/// pixel takes the dot's colour with the share of samples inside as its opacity (what lay under it is cleared); other
/// pixels keep their colour and lose opacity by the share of samples inside the ring, so the ring around the dot is
/// fully clear and a pixel the ring does not touch is unchanged.
pub(crate) fn with_dot(image: &Image<'_>, dot: &Dot) -> Image<'static> {
    const AT: [f64; 4] = [0.125, 0.375, 0.625, 0.875];
    let (w, h) = (image.width(), image.height());
    let mut out = image.rgba().to_vec();
    for y in 0..h {
        for x in 0..w {
            let (mut d, mut k) = (0u32, 0u32);
            for j in AT {
                for i in AT {
                    let (dx, dy) = (f64::from(x) + i - dot.cx, f64::from(y) + j - dot.cy);
                    let near = dx * dx + dy * dy;
                    if near <= dot.r * dot.r {
                        d += 1;
                    }
                    if near <= dot.ring * dot.ring {
                        k += 1;
                    }
                }
            }
            let o = ((y * w + x) * 4) as usize;
            if d > 0 {
                out[o..o + 3].copy_from_slice(&dot.rgb);
                out[o + 3] = ((255 * d + 8) / 16) as u8;
            } else {
                out[o + 3] = ((u32::from(out[o + 3]) * (16 - k) + 8) / 16) as u8;
            }
        }
    }
    Image::new_owned(out, w, h)
}

/// The icon's picture for a state: the dot only while recording.
pub(crate) fn picture(icon: Icon, state: State) -> Image<'static> {
    if state == State::Recording {
        with_dot(&image(icon), &dot_for(icon))
    } else {
        image(icon)
    }
}

/// Whether the menu may be set: the window asked first, then the edition's line.
pub(crate) fn refusal(label: &str, on: bool) -> Option<&'static str> {
    if label != panel::MAIN_LABEL {
        Some("wrong_window")
    } else if !on {
        Some("off")
    } else {
        None
    }
}

/// Windows: only the left button's release brings the window forward.
#[cfg_attr(not(any(test, target_os = "windows")), allow(dead_code))]
pub(crate) fn opens_window(button: MouseButton, state: MouseButtonState) -> bool {
    button == MouseButton::Left && state == MouseButtonState::Up
}

/// The shell sends its menu here at start and at every change. Not async: the menu bar and the tray are touched on the
/// main thread. Answers `ok`, `off` (the line is off, or this system has no such icon) or `wrong_window`.
#[tauri::command]
pub fn tray_set(app: tauri::AppHandle, window: tauri::Window, menu: Menu) -> Result<&'static str, String> {
    if let Some(why) = refusal(window.label(), edition_settings::menu_bar_icon(identity::BUILD)) {
        return Ok(why);
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        show(&app, &menu).map_err(|e| e.to_string())?;
        Ok("ok")
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (&app, &menu);
        Ok("off")
    }
}

/// Makes the icon the first time and sets its menu, hover text and picture every time after.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn show(app: &AppHandle, menu: &Menu) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder};
    let name = identity::app_name(identity::BUILD);
    let mut native = MenuBuilder::new(app);
    for row in rows(menu, name) {
        native = match row {
            Row::Item { id, text, enabled } => native.item(&MenuItemBuilder::with_id(id, text).enabled(enabled).build(app)?),
            Row::Separator => native.separator(),
        };
    }
    let native = native.build()?;
    let hover = tooltip(menu, name);
    let image = picture(icon_for(identity::BUILD, cfg!(target_os = "macos")), menu.state);
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(native))?;
        tray.set_tooltip(Some(hover))?;
        tray.set_icon_with_as_template(Some(image), true)?;
        return Ok(());
    }
    let builder = TrayIconBuilder::with_id(TRAY_ID).icon(image).icon_as_template(true).menu(&native).tooltip(hover);
    #[cfg(target_os = "windows")]
    let builder = builder.show_menu_on_left_click(false).on_tray_icon_event(|tray, event| {
        if let TrayIconEvent::Click { button, button_state, .. } = event {
            if opens_window(button, button_state) {
                panel::show_main(tray.app_handle());
            }
        }
    });
    builder.build(app)?;
    Ok(())
}
