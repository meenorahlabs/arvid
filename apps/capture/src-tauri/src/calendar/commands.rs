//! The six `calendar_*` commands (every platform; the work is macOS). Each
//! returns at once — `calendar:status` carries the rest. The three that act on
//! a connection take the provider, so the webview contract does not change
//! when a second one arrives. No command touches the keychain or the network on
//! the calling (main) thread: `calendar_disconnect` hands the keychain delete to `forget`.

use std::sync::atomic::Ordering;

use capture_core::calendar::{CalendarPrompter, Provider};
use tauri::{AppHandle, Manager};

use super::record::{record_of, CalendarEventRecord};
use super::settings::{self, CalendarSettings};
use super::status::{emit_status, view_of, CalendarView, Status};
use super::{lock, now_unix, secrets, sign_in, CalendarState};

#[tauri::command]
pub fn calendar_status_get(state: tauri::State<'_, CalendarState>) -> CalendarView {
    view_of(&lock(&state.inner), cfg!(target_os = "macos"))
}

/// Starts the sign-in for `provider` and returns at once.
#[tauri::command]
pub fn calendar_connect(app: AppHandle, state: tauri::State<'_, CalendarState>, provider: Provider) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let client = {
            let mut i = lock(&state.inner);
            let client = i.clients.get(&provider).cloned().ok_or_else(|| "no OAuth client for this provider in this build".to_string())?;
            if i.connections.values().any(|c| matches!(c.status, Status::Connecting)) {
                return Err("a sign-in is already running".into());
            }
            let c = i.connection(provider);
            if matches!(c.status, Status::Connected { .. }) {
                return Err("already connected".into());
            }
            c.status = Status::Connecting;
            c.last_error = None;
            client
        };
        state.cancel_sign_in.store(false, Ordering::Relaxed);
        emit_status(&app);
        sign_in::spawn_sign_in(app, provider, client);
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, state, provider);
        Err("unsupported".into())
    }
}

#[tauri::command]
pub fn calendar_cancel_connect(app: AppHandle, state: tauri::State<'_, CalendarState>, provider: Provider) -> Result<(), String> {
    // The thread sees the flag within 200 ms and reports Disconnected itself.
    let _ = (app, provider);
    state.cancel_sign_in.store(true, Ordering::Relaxed);
    Ok(())
}

/// Forget one provider's connection. On this (the main) thread, at once: the
/// status, its slice of the cache, its access token, the prompter. On a
/// `calendar-forget` thread: the keychain delete (a keychain prompt must not
/// freeze the UI). No revoke: a Google revoke is project-wide and would sign the
/// person out of Arvid. A sync in flight finds the
/// row Disconnected and writes nothing back (`sync::is_current`).
#[tauri::command]
pub fn calendar_disconnect(app: AppHandle, state: tauri::State<'_, CalendarState>, provider: Provider) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        {
            let mut i = lock(&state.inner);
            let c = i.connection(provider);
            if matches!(c.status, Status::Connecting) {
                // A sign-in (or the launch-time keychain load) is in flight. Sign-in: its Cancel exit
                // settles the row — marking it Disconnected here would be overwritten and would let a
                // second connect start. Load: `spawn_load` settles the row whatever this flag says.
                state.cancel_sign_in.store(true, Ordering::Relaxed);
                return Ok(());
            }
            c.status = Status::Disconnected;
            c.access = None;
            c.events.clear();
            c.last_sync_at = None;
            c.last_error = None;
            i.rebuild_events();
        }
        *state.prompter() = CalendarPrompter::default();
        state.set_picked(None);
        emit_status(&app);
        std::thread::Builder::new()
            .name("calendar-forget".into())
            .spawn(move || forget(&app, provider))
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, state, provider);
        Err("unsupported".into())
    }
}

/// The disconnect's slow half, off the main thread: the keychain delete, first thing, so a reconnect (a browser
/// round trip away) cannot have written a new item yet. A delete that fails is shown on the row: the item would
/// otherwise come back as Connected at the next launch. Nothing is revoked at Google (see `calendar_disconnect`).
#[cfg(target_os = "macos")]
fn forget(app: &AppHandle, p: Provider) {
    if let Err(e) = secrets::delete(p) {
        lock(&app.state::<CalendarState>().inner).connection(p).last_error = Some(e);
        emit_status(app);
    }
}

#[tauri::command]
pub fn calendar_settings_set(app: AppHandle, state: tauri::State<'_, CalendarState>, prompt_enabled: bool, attach_attendees: bool) -> Result<(), String> {
    let s = CalendarSettings { prompt_enabled, attach_attendees };
    let saved = settings::save(&app, &s);
    if saved.is_ok() {
        lock(&state.inner).settings = s; // memory follows disk only on success
    }
    emit_status(&app); // always: on a failed save the webview's optimistic switch snaps back to the unchanged view
    saved
}

/// The meeting a capture started NOW belongs to (`choose_for_meeting` over every
/// provider's events: the card's event, else the prefilled one, else `linked`),
/// as the record the Activity writes into meeting.json. `at_start` is the
/// Start press: it consumes the card's event; a prefill leaves it.
/// None when nothing is connected or nothing matches.
#[tauri::command]
pub fn calendar_linked_event(state: tauri::State<'_, CalendarState>, prefer: Option<String>, at_start: bool) -> Option<CalendarEventRecord> {
    let events = state.events();
    let picked = state.picked_for(at_start);
    let attach = lock(&state.inner).settings.attach_attendees;
    super::choose_for_meeting(&events, now_unix(), prefer.as_deref(), picked.as_deref()).map(|e| record_of(e, attach))
}

#[cfg(test)]
mod tests {
    /// Disconnect deletes the keychain item and nothing else: a Google revoke is project-wide and would sign the
    /// person out of Arvid (the login shares the OAuth client). `oauth::revoke` is gone; this pins that no call
    /// comes back under another name.
    #[test]
    fn forget_never_revokes() {
        let src = include_str!("commands.rs");
        let needle = concat!("rev", "oke(");
        assert_eq!(src.matches(needle).count(), 0, "a revoke call crept back into the disconnect");
    }
}
