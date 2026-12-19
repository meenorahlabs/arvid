//! The team sign-in: one browser sign-in (loopback redirect, PKCE) into the team file's directory, asking the storage
//! scope only. Its refresh token is its own keychain item; its status lives in `TeamInner`, never in the AI sign-in's
//! row. Every write and delete of the item takes the one secrets gate, first, and the state lock is taken for a moment
//! after it, never the other way round. A session that ended, or a sign-in that did not sign in, is answered by changing
//! `TeamInner` only.

use std::sync::Mutex;

use crate::calendar::lock;
use crate::login::access::STORAGE_SCOPE;
use crate::login::{Status, StoredLogin};
use crate::microsoft;
use crate::oauth::{IdClaims, LoginConfig, OAuthClient};

use super::file::TeamFile;
use super::TeamInner;

#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::time::{Duration, Instant};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use tauri::{AppHandle, Manager};

/// The sign-in asks for the team's storage and the account's name, nothing else.
pub(crate) const TEAM_SCOPE: &str = "openid profile email offline_access https://storage.azure.com/.default";

/// Why a session ended, kept on the status for the part to read.
pub(crate) const ENDED_REASON: &str = "Sign in to team storage again";

const NOT_YOURS: &str = "This account does not belong to your company's storage";
const NOT_SAVED: &str = "The sign-in could not be saved";
#[cfg(any(target_os = "macos", target_os = "windows"))]
const NOT_FINISHED: &str = "The sign-in did not finish";
#[cfg(any(target_os = "macos", target_os = "windows"))]
const NOT_ACCEPTED: &str = "The sign-in was not accepted";
#[cfg(any(target_os = "macos", target_os = "windows"))]
const NO_BROWSER: &str = "The browser could not be opened";
#[cfg(any(target_os = "macos", target_os = "windows"))]
const UNREADABLE: &str = "The saved sign-in could not be read";

#[cfg(any(target_os = "macos", target_os = "windows"))]
const DEADLINE: Duration = Duration::from_secs(300);

#[cfg(any(target_os = "macos", target_os = "windows"))]
const PAGES: crate::oauth::loopback::Pages = crate::oauth::loopback::Pages {
    done: "<!doctype html><meta charset=utf-8><title>Arvid</title><body style=\"font:15px -apple-system,sans-serif;padding:40px\">You're signed in to team storage. You can close this tab and go back to Arvid.</body>",
    denied: "<!doctype html><meta charset=utf-8><title>Arvid</title><body style=\"font:15px -apple-system,sans-serif;padding:40px\">Arvid was not signed in to team storage. You can close this tab.</body>",
};

/// The client and endpoints for the team file's directory: a public client, no secret, the storage scope on the sign-in
/// and on every refresh.
pub(crate) fn config(file: &TeamFile) -> Result<(OAuthClient, LoginConfig), String> {
    let mut c = microsoft::sign_in_config(&file.tenant_id)?;
    c.scope = TEAM_SCOPE.into();
    c.refresh_scope = Some(STORAGE_SCOPE.into());
    Ok((OAuthClient { client_id: file.client_id.clone(), client_secret: None }, c))
}

/// The account a team sign-in may keep: (name, email). The directory must be the team file's. The email is the `email`
/// claim, else the sign-in name, in lower case; the name is the `name` claim, else the email. The refusal names nothing.
pub(crate) fn accept_team(claims: &IdClaims, tenant: &str) -> Result<(String, String), String> {
    if !claims.tid.as_deref().is_some_and(|t| t.eq_ignore_ascii_case(tenant)) {
        return Err(NOT_YOURS.into());
    }
    let email = claims
        .email
        .iter()
        .chain(claims.preferred_username.iter())
        .map(|e| e.trim())
        .find(|e| !e.is_empty())
        .map(str::to_lowercase)
        .ok_or_else(|| "The sign-in carries no account name".to_string())?;
    let name = claims.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| email.clone());
    Ok((name, email))
}

/// The team's keychain item, as the sign-in sees it.
pub(crate) trait TeamStore: Send + Sync {
    fn read(&self) -> Result<Option<StoredLogin>, String>;
    fn write(&self, login: &StoredLogin) -> Result<(), String>;
    fn delete(&self) -> Result<(), String>;
}

/// The real keychain.
pub(crate) struct Keychain;

impl TeamStore for Keychain {
    fn read(&self) -> Result<Option<StoredLogin>, String> {
        crate::login::read_team()
    }
    fn write(&self, login: &StoredLogin) -> Result<(), String> {
        crate::login::write_team(login)
    }
    fn delete(&self) -> Result<(), String> {
        crate::login::delete_team()
    }
}

/// Keeps the refresh token the provider just rotated: behind the gate, and only while the status is still signed in under
/// `email` in sign-in `session`. `Ok(false)`: nothing was written.
pub(crate) fn save_rotated(gate: &Mutex<()>, inner: &Mutex<TeamInner>, store: &impl TeamStore, session: u64, email: &str, refresh_token: &str) -> Result<bool, String> {
    let _held = lock(gate);
    let name = {
        let i = lock(inner);
        match &i.status {
            Status::SignedIn { name, email: e } if e == email && i.session == session => name.clone(),
            _ => return Ok(false),
        }
    };
    store.write(&StoredLogin { email: email.into(), name, refresh_token: refresh_token.into(), id: None, company: None })?;
    Ok(true)
}

/// The session is over (the provider says sign in again): the item goes, the status says so, the cached token goes.
/// Only when `inner` still has that `session`; the item is deleted before the status changes, so a delete that is
/// running still reads as signed in.
pub(crate) fn end_session(gate: &Mutex<()>, inner: &Mutex<TeamInner>, store: &impl TeamStore, session: u64) {
    let _held = lock(gate);
    {
        let i = lock(inner);
        if i.session != session || !matches!(i.status, Status::SignedIn { .. }) {
            return;
        }
    }
    let _ = store.delete();
    let mut i = lock(inner);
    if i.session != session {
        return;
    }
    if let Status::SignedIn { email, .. } = i.status.clone() {
        i.status = Status::NeedsSignIn { email, reason: ENDED_REASON.into() };
        i.access = None;
    }
}

/// Disconnect's end of the sign-in: the item goes, the status is signed out, the counter moves, the token goes.
pub(crate) fn sign_out(gate: &Mutex<()>, inner: &Mutex<TeamInner>, store: &impl TeamStore) {
    let _held = lock(gate);
    let _ = store.delete();
    let mut i = lock(inner);
    i.status = Status::SignedOut;
    i.session = i.session.wrapping_add(1);
    i.access = None;
    i.last_error = None;
}

/// A sign-in that ends: the one that is still running becomes signed out, with `error` as its one line (none for a
/// Cancel). An older sign-in's end, or one that already signed in, changes nothing.
fn end_signing_in(inner: &Mutex<TeamInner>, session: u64, error: Option<String>) {
    let mut i = lock(inner);
    if i.session == session && i.status == Status::SigningIn {
        i.status = Status::SignedOut;
        i.last_error = error;
    }
}

/// A team sign-in ended without signing in; `why` is one line that names no account, id or email.
pub(crate) fn failed(inner: &Mutex<TeamInner>, session: u64, why: String) {
    end_signing_in(inner, session, Some(why));
}

/// May a team sign-in start: refused while one runs or the saved one is being read, or while signed in. Starts it and
/// answers its `session`.
pub(crate) fn begin(inner: &Mutex<TeamInner>) -> Result<u64, String> {
    let mut i = lock(inner);
    match i.status {
        Status::Unavailable => return Err("unsupported".into()),
        Status::SigningIn => return Err("a sign-in is already running".into()),
        Status::Loading => return Err("still reading the saved sign-in".into()),
        Status::SignedIn { .. } => return Err("already signed in".into()),
        Status::SignedOut | Status::NeedsSignIn { .. } => {}
    }
    i.session = i.session.wrapping_add(1);
    i.status = Status::SigningIn;
    i.access = None;
    i.last_error = None;
    Ok(i.session)
}

/// The sign-in's result, kept: the item is written behind the gate, then the status is signed in, for the sign-in that is
/// still running. `Ok(false)`: it was cancelled or replaced meanwhile and nothing was written.
pub(crate) fn persist(gate: &Mutex<()>, inner: &Mutex<TeamInner>, store: &impl TeamStore, session: u64, name: &str, email: &str, refresh_token: &str) -> Result<bool, String> {
    let _held = lock(gate);
    {
        let i = lock(inner);
        if i.session != session || i.status != Status::SigningIn {
            return Ok(false);
        }
    }
    store
        .write(&StoredLogin { email: email.into(), name: name.into(), refresh_token: refresh_token.into(), id: None, company: None })
        .map_err(|_| NOT_SAVED.to_string())?;
    let mut i = lock(inner);
    i.status = Status::SignedIn { name: name.into(), email: email.into() };
    i.access = None;
    i.last_error = None;
    Ok(true)
}

/// Launch: read the team item once, only where team meetings are on, and settle the status.
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn start(app: &AppHandle) {
    use super::TeamState;
    if !super::switch::on(app) {
        return;
    }
    crate::calendar::lock(&app.state::<TeamState>().inner).status = Status::Loading;
    let app = app.clone();
    let _ = std::thread::Builder::new().name("team-load".into()).spawn(move || {
        let read = Keychain.read();
        let state = app.state::<TeamState>();
        let mut i = lock(&state.inner);
        if i.status != Status::Loading {
            return;
        }
        match read {
            Ok(Some(l)) => i.status = Status::SignedIn { name: l.name, email: l.email },
            Ok(None) => i.status = Status::SignedOut,
            Err(_) => {
                i.status = Status::SignedOut;
                i.last_error = Some(UNREADABLE.into());
            }
        }
        drop(i);
        super::status::announce(&app);
    });
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn start(_app: &tauri::AppHandle) {}

/// The sign-in thread. The browser is this sign-in's until the thread ends.
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) fn spawn(app: AppHandle, file: TeamFile, session: u64, turn: crate::login::browser::BrowserTurn) {
    let spawned = std::thread::Builder::new().name("team-signin".into()).spawn({
        let app = app.clone();
        move || {
            let _turn = turn;
            let outcome = run(&app, &file);
            finish(&app, session, outcome);
            super::status::announce(&app);
        }
    });
    if spawned.is_err() {
        failed(&app.state::<super::TeamState>().inner, session, NOT_FINISHED.into());
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn run(app: &AppHandle, file: &TeamFile) -> Result<(String, String, String), String> {
    use crate::oauth::{self, loopback::{Loopback, CANCELLED}};
    use tauri_plugin_opener::OpenerExt;
    let (client, cfg) = config(file).map_err(|_| NOT_ACCEPTED.to_string())?;
    let lb = Loopback::bind(PAGES).map_err(|_| NOT_FINISHED.to_string())?;
    let redirect_uri = lb.redirect_uri();
    let mut random = [0u8; 64];
    oauth::fill_random(&mut random).map_err(|_| NOT_FINISHED.to_string())?;
    let verifier = oauth::verifier_from(random[..32].try_into().expect("32 bytes"));
    let state = oauth::verifier_from(random[32..].try_into().expect("32 bytes"));
    let url = oauth::auth_url(&cfg, &client.client_id, &redirect_uri, &oauth::challenge_for(&verifier), &state);
    app.opener().open_url(url, None::<&str>).map_err(|_| NO_BROWSER.to_string())?;
    let cancel = &app.state::<super::TeamState>().cancel;
    let code = lb
        .wait_for_code(&state, cancel, Instant::now() + DEADLINE)
        .map_err(|e| if e == CANCELLED { e } else { NOT_FINISHED.to_string() })?;
    let tokens = tauri::async_runtime::block_on(oauth::exchange_code(&oauth::http_client(), &cfg, &client, &code, &verifier, &redirect_uri)).map_err(|_| NOT_ACCEPTED.to_string())?;
    let refresh_token = tokens.refresh_token.ok_or_else(|| NOT_ACCEPTED.to_string())?;
    let id_token = tokens.id_token.ok_or_else(|| NOT_ACCEPTED.to_string())?;
    let claims = oauth::claims_of(&id_token).map_err(|_| NOT_ACCEPTED.to_string())?;
    let (name, email) = accept_team(&claims, &file.tenant_id)?;
    Ok((name, email, refresh_token))
}

/// Settles the status after the thread's work. A Cancel leaves no line.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn finish(app: &AppHandle, session: u64, outcome: Result<(String, String, String), String>) {
    use crate::login::LoginState;
    use crate::oauth::loopback::CANCELLED;
    let team = app.state::<super::TeamState>();
    match outcome {
        Ok((name, email, refresh_token)) => {
            let login = app.state::<LoginState>();
            match persist(&login.secrets_gate, &team.inner, &Keychain, session, &name, &email, &refresh_token) {
                Ok(true) => {
                    if let Ok(dir) = app.path().app_data_dir() {
                        super::record::update(&dir, |r| r.signed_in = true);
                    }
                    let h = app.clone();
                    let _ = app.run_on_main_thread(move || crate::panel::show_main(&h));
                }
                Ok(false) => {}
                Err(why) => failed(&team.inner, session, why),
            }
        }
        Err(e) if e == CANCELLED => end_signing_in(&team.inner, session, None),
        Err(why) => failed(&team.inner, session, why),
    }
}
