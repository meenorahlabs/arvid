//! The `login_*` commands (every platform; the work is macOS and Windows). The four status
//! commands return at once — `login:status` carries the rest. No command touches
//! the keychain or the network on the calling (main) thread: `login_sign_out`
//! hands the delete to `forget`, on a thread.

use std::sync::atomic::Ordering;

use tauri::{AppHandle, Manager};

use super::browser::{BrowserTurn, BUSY};
use super::platform;
use super::status::{emit_status, view_of, LoginView, Status};
use super::setup::LoginSetup;
use super::gate::{self, Doomed, Keychain};
use super::{sign_in, LoginInner, LoginState, NO_SETUP};
use crate::calendar::lock;
use crate::direct_mode;

#[tauri::command]
pub fn login_status_get(state: tauri::State<'_, LoginState>) -> LoginView {
    view_of(&lock(&state.inner), platform::here(), direct_mode::on())
}

/// The pure half of `login_sign_in`: may a sign-in start now, and with which setup? Refused while one is
/// running, while the launch-time load is in flight, and while signed in (the row offers Sign out then; a second
/// grant on top of a live one would leave the item and the status disagreeing), and while the team sign-in holds the
/// browser. The turn at the browser comes with the setup and is held until the sign-in thread ends.
pub(crate) fn begin_sign_in(state: &LoginState, direct: bool) -> Result<(LoginSetup, BrowserTurn), String> {
    let mut i = lock(&state.inner);
    let setup = i.setup.clone().ok_or_else(|| if direct { NO_SETUP } else { "no OAuth client in this build" }.to_string())?;
    match i.status {
        Status::Unavailable => return Err("unsupported".into()),
        Status::SigningIn => return Err("a sign-in is already running".into()),
        Status::Loading => return Err("still reading the saved sign-in".into()),
        Status::SignedIn { .. } => return Err("already signed in".into()),
        Status::SignedOut | Status::NeedsSignIn { .. } => {}
    }
    let turn = state.browser.take().ok_or_else(|| BUSY.to_string())?;
    i.status = Status::SigningIn;
    i.last_error = None;
    // A Cancel left over from an earlier attempt must not end this one.
    state.cancel.store(false, Ordering::Relaxed);
    Ok((setup, turn))
}

/// Starts the sign-in and returns at once.
#[tauri::command]
pub fn login_sign_in(app: AppHandle, state: tauri::State<'_, LoginState>) -> Result<(), String> {
    if !platform::here() {
        return Err("unsupported".into());
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let (setup, turn) = begin_sign_in(&state, direct_mode::on())?;
        emit_status(&app);
        sign_in::spawn_sign_in(app, setup, turn);
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, state);
        Err("unsupported".into())
    }
}

#[tauri::command]
pub fn login_cancel(state: tauri::State<'_, LoginState>) -> Result<(), String> {
    // The thread sees the flag within 200 ms and settles the row itself.
    state.cancel.store(true, Ordering::Relaxed);
    Ok(())
}

/// The pure half of `login_sign_out`: `false` while a sign-in or the load is in flight (then it is a Cancel).
/// Sign-in: the thread settles the row, and marking it SignedOut here would be overwritten. Load: `spawn_load`
/// settles the row whatever the flag says. Also `false` on `Unavailable`, as `begin_sign_in` refuses it. Else
/// the row is SignedOut and the in-memory token gone, and the keychain delete follows on a thread. The answer is
/// `None` for a cancel and `Some(provider)` for a sign-out, the provider of the setup in force AT THIS MOMENT: a
/// setup swapped later must not make the delete hit the new provider's item.
pub(crate) fn begin_sign_out(i: &mut LoginInner) -> Option<Doomed> {
    if matches!(i.status, Status::SigningIn | Status::Loading | Status::Unavailable) {
        return None;
    }
    i.status = Status::SignedOut;
    i.id_token = None;
    i.last_error = None;
    Some(i.doomed())
}

#[tauri::command]
pub fn login_sign_out(app: AppHandle, state: tauri::State<'_, LoginState>) -> Result<(), String> {
    if !platform::here() {
        return Err("unsupported".into());
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let Some(doomed) = begin_sign_out(&mut lock(&state.inner)) else {
            state.cancel.store(true, Ordering::Relaxed);
            return Ok(());
        };
        emit_status(&app);
        std::thread::Builder::new().name("login-forget".into()).spawn(move || forget(&app, doomed)).map_err(|e| {
            gate::release(&state.inner);   // the delete will never run: it is no longer pending
            e.to_string()
        })?;
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, state);
        Err("unsupported".into())
    }
}

/// The sign-out's slow half, off the main thread: the keychain delete. No revoke — a Google revoke is project-wide
/// and would disconnect the calendar. The calendar's item is untouched. A delete that fails is shown on the row:
/// the item would otherwise come back as SignedIn at the next launch.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn forget(app: &AppHandle, doomed: Doomed) {
    let deleted = {
        let state = app.state::<LoginState>();
        gate::delete(&state.secrets_gate, &state.inner, &Keychain, doomed)   // behind the gate: a rotation write in flight finishes first
    };
    if let Err(e) = deleted {
        lock(&app.state::<LoginState>().inner).last_error = Some(e);
        emit_status(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::login::setup::{test_setup, LoginProvider};

    fn with(status: Status) -> LoginInner {
        LoginInner { setup: Some(test_setup()), status, id_token: Some(("t".into(), 9)), last_error: Some("old".into()), ..LoginInner::default() }
    }

    fn state_with(i: LoginInner, cancel: bool) -> LoginState {
        let s = LoginState::new();
        *lock(&s.inner) = i;
        s.cancel.store(cancel, Ordering::Relaxed);
        s
    }

    #[test]
    fn a_sign_in_starts_from_signed_out_or_needs_sign_in_only() {
        for s in [Status::SignedOut, Status::NeedsSignIn { email: "e".into(), reason: "r".into() }] {
            let st = state_with(with(s), false);
            assert!(begin_sign_in(&st, true).is_ok());
            let i = lock(&st.inner);
            assert_eq!((i.status.clone(), i.last_error.clone()), (Status::SigningIn, None));
        }
        let refused = |i: LoginInner| begin_sign_in(&state_with(i, false), true).unwrap_err();
        assert_eq!(refused(with(Status::SigningIn)), "a sign-in is already running");
        assert_eq!(refused(with(Status::Loading)), "still reading the saved sign-in");
        assert_eq!(refused(with(Status::SignedIn { name: "n".into(), email: "e".into() })), "already signed in");
        assert_eq!(refused(LoginInner { setup: None, status: Status::Unavailable, ..LoginInner::default() }), "Import the setup files first");
    }

    /// The full build has no setup files to import: its refusal keeps the text it always had.
    #[test]
    fn with_no_setup_the_refusal_follows_the_mode() {
        let none = || state_with(LoginInner { setup: None, status: Status::Unavailable, ..LoginInner::default() }, false);
        assert_eq!(begin_sign_in(&none(), true).unwrap_err(), "Import the setup files first");
        assert_eq!(begin_sign_in(&none(), false).unwrap_err(), "no OAuth client in this build");
    }

    /// The AI sign-in and the team sign-in each open the browser; only one may wait there at a time. The team's turn
    /// refuses the AI start without touching the row, and the AI sign-in holds the turn until its thread ends.
    #[test]
    fn a_sign_in_waits_for_the_other_browser_sign_in() {
        let st = state_with(with(Status::SignedOut), false);
        let team = st.browser.take().expect("the slot is free");
        assert_eq!(begin_sign_in(&st, true).unwrap_err(), "Finish the other sign-in in your browser first");
        assert_eq!(lock(&st.inner).status, Status::SignedOut, "a refused start changes nothing");
        drop(team);
        let (_, turn) = begin_sign_in(&st, true).unwrap();
        assert!(st.browser.take().is_none(), "the AI sign-in holds the slot while it runs");
        drop(turn);
        assert!(st.browser.take().is_some(), "and gives it back");
    }

    /// A Cancel clicked after the code arrived leaves the flag set; the next sign-in must start clean, and a refused start must not touch it.
    #[test]
    fn a_started_sign_in_clears_a_leftover_cancel_and_a_refused_one_leaves_it() {
        let st = state_with(with(Status::SignedOut), true);
        assert!(begin_sign_in(&st, true).is_ok());
        assert!(!st.cancel.load(Ordering::Relaxed));
        for i in [with(Status::SigningIn), with(Status::Loading), with(Status::SignedIn { name: "n".into(), email: "e".into() }), LoginInner::default()] {
            let st = state_with(i, true);
            assert!(begin_sign_in(&st, true).is_err());
            assert!(st.cancel.load(Ordering::Relaxed), "a refused start leaves the flag");
        }
    }

    #[test]
    fn a_sign_out_while_signing_in_or_loading_is_a_cancel_else_it_clears_the_row() {
        for s in [Status::SigningIn, Status::Loading, Status::Unavailable] {
            let mut i = with(s.clone());
            assert_eq!(begin_sign_out(&mut i), None);
            assert_eq!(i.status, s, "the row is left as it is");
        }
        let mut i = with(Status::SignedIn { name: "n".into(), email: "e".into() });
        assert_eq!(begin_sign_out(&mut i), Some(Doomed { provider: Some(LoginProvider::Google), persisted: 0 }), "the provider and the saved-sign-in count are taken with the status change");
        assert_eq!((i.status.clone(), i.id_token.clone(), i.last_error.clone()), (Status::SignedOut, None, None));
        // Swapping the setup afterwards cannot change which item that sign-out deletes: the answer was already given.
        i.setup = None;
        let mut j = with(Status::SignedIn { name: "n".into(), email: "e".into() });
        j.setup = None;
        assert_eq!(begin_sign_out(&mut j), Some(Doomed { provider: None, persisted: 0 }), "no setup: the delete reports it, never skips silently");
    }

    /// The first statement of each command asks the platform rule, so an unsupported machine never reaches the work.
    #[test]
    fn sign_in_and_out_ask_the_rule_first() {
        let src = include_str!("commands.rs");
        let production = src.split("#[cfg(test)]").next().unwrap();
        for sig in ["pub fn login_sign_in(", "pub fn login_sign_out("] {
            let body = production.split(sig).nth(1).unwrap_or_else(|| panic!("{sig} not found"));
            let first = body.split_once('{').unwrap().1.trim_start();
            assert!(first.starts_with("if !platform::here()"), "{sig} must ask platform::here() first");
        }
    }

    /// The three places that tell the screens whether sign-in is supported ask the platform rule, never the build target.
    #[test]
    fn status_call_sites_ask_the_rule_not_the_target() {
        for (name, src) in [("load.rs", include_str!("load.rs")), ("status.rs", include_str!("status.rs")), ("commands.rs", include_str!("commands.rs"))] {
            let production = src.split(concat!("#[cfg(", "test)]")).next().unwrap();
            assert!(!production.contains(concat!("cfg!(target", "_os")), "{name} must not read the build target itself");
            assert!(production.contains("platform::here()"), "{name} must ask platform::here()");
        }
        assert!(
            include_str!("commands.rs").split(concat!("#[cfg(", "test)]")).next().unwrap().contains("view_of(&lock(&state.inner), platform::here(), direct_mode::on())"),
            "login_status_get must pass platform::here()"
        );
    }

    /// Sign out deletes the item and nothing else; no revoke call may come back under another name.
    #[test]
    fn forget_never_revokes() {
        assert_eq!(include_str!("commands.rs").matches(concat!("rev", "oke(")).count(), 0);
    }
}
