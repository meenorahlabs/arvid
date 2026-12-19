//! The team link from outside Arvid: a click on `arvid://connect-team?…` (or `arvid-staging://…`) in a mail or a page.
//!
//! Two plugins receive it. The single-instance plugin is registered first: a second launch hands its arguments, a link
//! among them, to the Arvid already running and exits, and the running Arvid brings its main window to the front. The
//! link plugin passes a link the system hands over to the app.
//!
//! A build registers them exactly when it has a link scheme and its `TEAM_MEETINGS` line is on; the full build has no
//! scheme and registers nothing. The scheme itself is written by the installer from the edition's Tauri config and is
//! never claimed while Arvid runs. Nothing here writes a log line.

use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_deep_link::DeepLinkExt;

use super::{link, switch, TeamState};
use crate::{direct_mode, edition_settings, identity};

/// Tells the main window that a link waits. Carries nothing; the window takes the link with `team_link_take`.
pub(crate) const EVENT: &str = "team:link";

/// Whether a link from outside is kept: team meetings on here and a link at this build's own address. A damaged link at
/// that address is kept so that Settings can say why it cannot be used; anything else is not.
pub(crate) fn keep(direct: bool, on: bool, scheme: Option<&str>, link: &str) -> bool {
    direct && on && scheme.is_some_and(|s| link::addressed(link, s))
}

/// Holds a link for the window; the newest replaces one still waiting.
pub(crate) fn put(slot: &Mutex<Option<String>>, link: String) {
    *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some(link);
}

/// The waiting link, once.
pub(crate) fn take(slot: &Mutex<Option<String>>) -> Option<String> {
    slot.lock().unwrap_or_else(|e| e.into_inner()).take()
}

/// Whether a build with this scheme and this `TEAM_MEETINGS` line registers the plugins. Pure.
pub(crate) fn registers_for(scheme: Option<&str>, line: bool) -> bool {
    scheme.is_some() && line
}

/// Whether this build registers the plugins.
pub(crate) fn registers(build: identity::Build) -> bool {
    registers_for(identity::link_scheme(build), edition_settings::team_meetings(build))
}

/// The builder with the two plugins, or the builder as it came when this build registers none. Called before any other
/// plugin is added, so a second launch is answered first.
pub(crate) fn plugins(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    if !registers(identity::BUILD) {
        return builder;
    }
    builder
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| second_launch(app)))
        .plugin(tauri_plugin_deep_link::init())
}

/// Starts receiving links the system hands over: those that arrive while Arvid runs, and then the one that started it.
/// Listening comes first, so a link that arrives before the second step is still the current one and is taken.
pub(crate) fn listen(app: &AppHandle) {
    if !registers(identity::BUILD) {
        return;
    }
    let handle = app.clone();
    app.deep_link().on_open_url(move |event| {
        for url in event.urls() {
            received(&handle, url.as_str());
        }
    });
    if let Ok(Some(urls)) = app.deep_link().get_current() {
        for url in urls {
            received(app, url.as_str());
        }
    }
}

fn received(app: &AppHandle, link: &str) {
    if !keep(direct_mode::on(), switch::on(app), identity::link_scheme(identity::BUILD), link) {
        return;
    }
    put(&app.state::<TeamState>().link, link.to_string());
    let _ = app.emit_to(crate::panel::MAIN_LABEL, EVENT, ());
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || crate::panel::show_main(&handle));
}

/// A second launch: the running Arvid's main window comes to the front (shown again if it was hidden).
fn second_launch(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || crate::panel::show_main(&handle));
}
