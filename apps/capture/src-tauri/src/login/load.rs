//! Launch: the sign-in setup (`setup.rs`: the build's own Google client in server mode, the setup files in Direct
//! mode), then the keychain read on its own thread, and what that read makes of the status row.

use tauri::{AppHandle, Manager};

use super::platform;
use super::secrets::{self, StoredLogin};
use super::owner::owner_of_item;
use super::setup::{setup_from, LoginProvider, SetupOutcome};
#[cfg(feature = "full")]
use super::spec_address;
use super::status::{emit_status, Status};
use super::{LoginInner, LoginState};
use crate::ai::config as ai_config;
use crate::calendar::{client_config, lock};
use crate::direct_mode;

/// Setup, on the main thread: the sign-in setup from the files (or the build), and the hosted spec address
/// (`spec_address.rs`) on every platform: a platform with no sign-in still reads the hosted service's 401 and says why.
pub fn start(app: &AppHandle) {
    #[cfg(feature = "full")]
    {
        let hosts = spec_address::load(app);
        lock(&app.state::<LoginState>().inner).spec_hosts = hosts;
    }
    reload(app);
}

/// Builds the setup from the files again and settles the row: no setup, or no sign-in on this platform: Unavailable and nothing runs.
/// Otherwise Loading while a `login-load` thread reads the keychain item — never this thread: a dev build's keychain
/// prompt would hold the launch. Launch calls it through `start`; importing new setup files will call it again.
pub(crate) fn reload(app: &AppHandle) {
    reload_under(app, lock(&app.state::<LoginState>().inner));
}

/// `reload` for a caller that already holds the login lock (the import: it checked the status under that guard, so
/// no sign-in, load or refresh can start between its check and this reload). Reads the files from disk while the
/// guard is held, settles the row, then lets go before the keychain thread starts and the emit.
pub(crate) fn reload_under(app: &AppHandle, mut guard: std::sync::MutexGuard<'_, LoginInner>) {
    let outcome = build_setup(app);
    let load = settle_setup(&mut guard, outcome, platform::here());
    drop(guard);
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if load {
        spawn_load(app.clone());
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = load;
    emit_status(app);
}

fn build_setup(app: &AppHandle) -> SetupOutcome {
    let dir = app.path().app_data_dir().ok();
    let clients = client_config::read_override(app);
    setup_from(
        direct_mode::on(),
        || match ai_config::load(dir.clone()) {
            Err(ai_config::ConfigError::Missing) => None,
            other => Some(other),
        },
        || ai_config::read_sign_in_choice(dir.clone(), ai_config::BAKED_AI_JSON),
        clients.as_deref(),
        client_config::baked_google(),
    )
}

/// Puts a new setup in force (pure, tested): the setup and what the row shows of it replace the old ones, and a
/// sign-in of the old setup leaves nothing behind (the in-memory tokens go, and the session counter moves). Returns whether the keychain is to be
/// read: only with a setup, and where there is a sign-in at all.
pub(crate) fn settle_setup(i: &mut LoginInner, outcome: SetupOutcome, can_sign_in: bool) -> bool {
    i.setup_view = outcome.view();
    i.setup = match outcome {
        SetupOutcome::Ready(setup, _) => Some(setup),
        // An Arvid account has no sign-in: no setup, so the status is Unavailable and no keychain read starts.
        SetupOutcome::None | SetupOutcome::Invalid(_) | SetupOutcome::Account(_) => None,
    };
    i.session = i.session.wrapping_add(1);   // a refresh begun under the old setup must not land on this one
    i.id_token = None;
    i.owner = None;
    i.access = [None, None];
    i.last_error = None;
    i.status = if can_sign_in && i.setup.is_some() { Status::Loading } else { Status::Unavailable };
    matches!(i.status, Status::Loading)
}

/// What the launch-time keychain read makes of the row: an item is SignedIn (its name and email are in the
/// item, so launch shows "Signed in as …" without any network); no item is SignedOut; a read that FAILED is
/// SignedOut with the reason on the row, never a silent "nothing saved".
pub(crate) fn load_outcome(stored: Result<Option<StoredLogin>, String>) -> (Status, Option<String>) {
    match stored {
        Ok(Some(s)) => (Status::SignedIn { name: s.name, email: s.email }, None),
        Ok(None) => (Status::SignedOut, None),
        Err(e) => (Status::SignedOut, Some(e)),
    }
}

/// Settles a Loading row from the keychain read; also gives the owner the saved sign-in holds. A row that left Loading
/// meanwhile is left alone.
pub(crate) fn apply_load(i: &mut LoginInner, provider: LoginProvider, stored: Result<Option<StoredLogin>, String>) {
    if !matches!(i.status, Status::Loading) {
        return;
    }
    i.owner = stored.as_ref().ok().and_then(|s| s.as_ref()).map(|s| owner_of_item(provider, s));
    let (status, error) = load_outcome(stored);
    i.status = status;
    i.last_error = error;
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn spawn_load(app: AppHandle) {
    std::thread::Builder::new()
        .name("login-load".into())
        .spawn(move || {
            let state = app.state::<LoginState>();
            let Some(provider) = lock(&state.inner).provider() else { return };
            let stored = secrets::read(provider);
            apply_load(&mut lock(&state.inner), provider, stored);
            emit_status(&app);
        })
        .expect("spawn the login-load thread");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::login::access::AccessToken;
    use crate::login::setup::{test_setup, Destination, SetupView};

    fn dest() -> Destination {
        Destination { vendor: "google", host: None, region: None, project: None, provider: "google", domain: Some("acme.example".into()), tenant_id: None, storage: None }
    }

    #[test]
    fn a_new_setup_replaces_the_old_one_and_the_row_follows_it() {
        let stale = || LoginInner {
            status: Status::SignedIn { name: "n".into(), email: "e".into() },
            id_token: Some(("t".into(), 9)),
            access: [Some(AccessToken { token: "a".into(), expires_at: 9, email: "e".into() }), Some(AccessToken { token: "s".into(), expires_at: 9, email: "e".into() })],
            last_error: Some("old".into()),
            ..LoginInner::default()
        };
        let mut i = stale();
        assert!(settle_setup(&mut i, SetupOutcome::Ready(test_setup(), dest()), true), "a setup on a Mac: read the keychain");
        assert_eq!((i.status.clone(), i.setup.is_some(), i.setup_view.clone()), (Status::Loading, true, SetupView::Ready(dest())));
        assert_eq!((i.id_token.clone(), i.access.clone(), i.last_error.clone()), (None, [None, None], None), "nothing of the old sign-in stays in memory");
        assert_eq!(i.session, 1, "a refresh begun under the old setup is no longer current");
        let mut i = stale();
        assert!(!settle_setup(&mut i, SetupOutcome::Ready(test_setup(), dest()), false), "not macOS: no sign-in, no read");
        assert_eq!((i.status.clone(), i.setup.is_some()), (Status::Unavailable, true));
        let mut i = stale();
        i.setup = Some(test_setup());
        assert!(!settle_setup(&mut i, SetupOutcome::Invalid("ai.json: x".into()), true));
        assert_eq!((i.status.clone(), i.setup.is_none(), i.setup_view.clone()), (Status::Unavailable, true, SetupView::Invalid("ai.json: x".into())), "a refused import leaves no setup in force");
        assert!(!settle_setup(&mut i, SetupOutcome::None, true));
        assert_eq!((i.status.clone(), i.setup_view.clone()), (Status::Unavailable, SetupView::None));
    }

    #[test]
    fn an_account_setup_reads_no_keychain() {
        let mut i = LoginInner { setup: Some(test_setup()), status: Status::SignedOut, ..LoginInner::default() };
        let account = Destination { vendor: "arvid", host: Some("gw.example.test".into()), region: None, project: None, provider: "none", domain: None, tenant_id: None, storage: None };
        assert!(!settle_setup(&mut i, SetupOutcome::Account(account.clone()), true), "no login-load thread for an account");
        assert_eq!((i.status.clone(), i.setup.is_none(), i.setup_view.clone()), (Status::Unavailable, true, SetupView::Account(account)));
    }

    #[test]
    fn the_launch_read_shows_a_failed_keychain_never_a_silent_nothing_saved() {
        let item = StoredLogin { email: "kari@acme.example".into(), name: "Kari".into(), refresh_token: "rt".into(), id: None, company: None };
        assert_eq!(load_outcome(Ok(Some(item))), (Status::SignedIn { name: "Kari".into(), email: "kari@acme.example".into() }, None));
        assert_eq!(load_outcome(Ok(None)), (Status::SignedOut, None));
        assert_eq!(load_outcome(Err("keychain: locked".into())), (Status::SignedOut, Some("keychain: locked".into())));
    }
}
