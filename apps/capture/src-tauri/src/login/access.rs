//! The access tokens (Direct mode): the sign-in's refresh token, turned into a one-hour access token for the AI
//! resource (Vertex or Azure, `access_token`) and, for a Microsoft sign-in, for Azure Storage (`storage_with`, asked by the team sign-in). Rust only; no token reaches a webview. Decided from one small trait so the table is
//! unit-tested without a keychain, a network or an AppHandle, as `refresh.rs` does, but async: the callers are tokio
//! tasks, where `block_on` would panic.
//!
//! The cached token lives in `LoginInner::access`, tagged with the email it was issued under, and never outlives the
//! sign-in it came from: a new sign-in (`apply_sign_in`), a dead sign-in (`apply_dead`) and any look at a row that
//! is not SignedIn all drop it. Email alone is not enough: sign out, sign in again as the same person with Google
//! Cloud now allowed, and an email-keyed cache would hand back the old token without the scope.
//!
//! One refresh at a time (`Gate`), over both resources: a second caller waits for the first and takes its result,
//! token or failure, only when it was a refresh of ITS resource, so two refreshes never race (an `invalid_grant` on one would delete the keychain item the other is using). The
//! `inner` lock is never held across the refresh, and no std lock is held across an `.await`.
//!
//! A Storage failure never ends the sign-in: it is `StorageDenied`, and no Storage outcome calls `needs_sign_in`,
//! changes the row, sets `last_error` or touches the saved sign-in. Only the AI path may end the session. A Storage
//! answer that says the session is over is `StorageDenied::Ended`; the team sign-in ends its own session on it.
//!
//! Server mode: `access_token` answers "Direct mode off" before it reads the keychain or the network.

use std::sync::atomic::{AtomicU64, Ordering};

use tauri::async_runtime::Mutex as AsyncMutex;
use tauri::{AppHandle, Manager};

use super::gate::{self, Doomed, Keychain};
use super::refresh::{apply_needs_sign_in_for, is_current};
use super::secrets::{self, StoredLogin};
use super::status::{emit_status, Status};
use super::{LoginInner, LoginState, NO_SETUP, REFRESH_MARGIN};
use crate::calendar::{lock, now_unix};
use crate::direct_mode;
use crate::oauth::{self, claims_of, AuthError, IdClaims, Tokens};

/// What a token is for. The value is the slot in `LoginInner::access` and in the `Gate`.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Resource {
    Ai = 0,
    Storage = 1,
}

/// The scope of a Storage refresh: the same sign-in, a second resource (one resource per request).
pub(crate) const STORAGE_SCOPE: &str = "offline_access https://storage.azure.com/.default";


/// The reason shown when the organisation's re-login rule ends the session (Google's `invalid_rapt`, Entra's company-rule codes).
pub(crate) const RELOGIN_REASON: &str = "Your organisation asks you to sign in again";

/// The cached access token, the unix time it expires, and the email it was issued under. `Debug` is hand-written.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct AccessToken {
    pub token: String,
    pub expires_at: i64,
    pub email: String,
}

impl std::fmt::Debug for AccessToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AccessToken").field("token", &"<redacted>").field("expires_at", &self.expires_at).field("email", &self.email).finish()
    }
}

/// A token for a call, with the email and sign-in it was issued under, so a later scope failure can name them (`mark_needs_sign_in`).
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Issued {
    pub token: String,
    pub email: String,
    /// The sign-in (`LoginInner::session`) it was issued under.
    pub session: u64,
}

impl std::fmt::Debug for Issued {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Issued").field("token", &"<redacted>").field("email", &self.email).field("session", &self.session).finish()
    }
}

/// Why there is no token.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum AccessDenied {
    /// Server mode: the full build never asks for `cloud-platform`.
    DirectOff,
    /// Signed out, loading, signing in, or no OAuth client.
    NotSignedIn,
    /// The sign-in is dead (or Google Cloud access was refused): "Sign in again".
    NeedsSignIn,
    /// A transient failure with no valid token to fall back on.
    Offline(String),
}

/// Why there is no Storage token. Never ends the sign-in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum StorageDenied {
    /// Server mode.
    DirectOff,
    /// Signed out, loading, signing in, no OAuth client, or the sign-in is dead (the AI path says so on the row).
    NotSignedIn,
    /// The sign-in is Google's: no Storage token is asked for.
    NotMicrosoft,
    /// The provider refused (the Entra code such as AADSTS65001, or the reason): the uploader latches.
    Refused(String),
    /// The provider ended the session (`invalid_grant`, with its code or reason). Nothing here ends anything: the caller
    /// decides what a dead session means for it.
    Ended(String),
    /// A transient failure with no valid Storage token to fall back on.
    Offline(String),
}

/// What a gate slot remembers: the AI answer or the Storage answer.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Denied {
    Ai(AccessDenied),
    Storage(StorageDenied),
}

/// The single-flight gate: per resource, `seq` counts finished refreshes and `last` is the newest one's result. One
/// lock covers both, so the rotating refresh token is never used twice at once.
#[derive(Default)]
pub(crate) struct Gate {
    seq: [AtomicU64; 2],
    last: AsyncMutex<[Option<Result<Issued, Denied>>; 2]>,
}

impl Gate {
    fn slot(r: Resource) -> usize {
        r as usize
    }
}

/// The outside dependencies. `needs_sign_in` and `store` are guarded: they change nothing unless the row is still
/// SignedIn under `email`, in the same sign-in (`session`).
pub(crate) trait AccessSource {
    fn now(&self) -> i64;
    /// The row as it is now, with the cached token of resource `r` and the sign-in counter.
    fn current(&self, r: Resource) -> (Status, Option<AccessToken>, u64);
    /// Forget the cached tokens (both resources: they were issued under one sign-in).
    fn drop_cache(&self, r: Resource);
    /// Whether the setup in force is Microsoft's (Storage tokens exist only there).
    fn is_microsoft(&self) -> bool;
    async fn stored(&self) -> Result<Option<StoredLogin>, String>;
    async fn refresh(&self, refresh_token: &str, r: Resource) -> Result<Tokens, AuthError>;
    /// The account a refreshed ID token may name — (name, email) — or why not: the setup's pin.
    fn accept(&self, claims: &IdClaims) -> Result<(String, String), String>;
    /// Keep the token — only if the row is still SignedIn under `email`, in sign-in `session`. Returns whether it was kept.
    fn store(&self, email: &str, session: u64, r: Resource, token: AccessToken) -> bool;
    /// NeedsSignIn with the reason, the keychain item deleted, the row emitted — only if the row is still SignedIn
    /// under `email` in sign-in `session`; a sign-out (or a newer sign-in) meanwhile changes and deletes nothing.
    async fn needs_sign_in(&self, email: &str, session: u64, reason: String);
    /// A transient failure, shown on the row — only if the row is still SignedIn under `email`.
    fn set_last_error(&self, email: &str, msg: String);
    /// Why a refused refresh ended the session, in the words of the provider of the setup in force.
    fn dead_reason(&self, description: &str) -> String;
    /// The provider rotated the refresh token: keep it in the keychain — behind the gate, and only if the row is still
    /// SignedIn under `email` in sign-in `session` (else nothing is written, and that is `Ok`). `Err` is the keychain's
    /// words; the old token still works.
    async fn keep_refresh_token(&self, email: &str, session: u64, refresh_token: String) -> Result<(), String>;
}

/// Keep the token — only if the row is still SignedIn under `email` in sign-in `session`; else `inner` is left as it was.
pub(crate) fn apply_access(i: &mut LoginInner, email: &str, session: u64, r: Resource, token: AccessToken) -> bool {
    if !is_current(&i.status, email) || i.session != session {
        return false;
    }
    i.access[Gate::slot(r)] = Some(token);
    if r == Resource::Ai {
        i.last_error = None;   // a Storage token never touches the row
    }
    true
}

/// `apply_needs_sign_in_for`, and the cached access token goes with the session. `None` when nothing was applied;
/// else the provider of the setup in force under the same lock, which the keychain delete takes.
pub(crate) fn apply_dead(i: &mut LoginInner, email: &str, session: u64, reason: String) -> Option<Doomed> {
    if i.session != session {
        return None;
    }
    let applied = apply_needs_sign_in_for(i, email, reason);
    if applied.is_some() {
        i.access = [None, None];
    }
    applied
}

/// The email the row is signed in under, the sign-in counter, and the cached token if it belongs to that sign-in. A
/// row that is not SignedIn, or a token issued under another email, drops the cache before the answer.
fn signed_in<S: AccessSource>(s: &S, r: Resource) -> Result<(String, u64, Option<AccessToken>), AccessDenied> {
    let (status, cached, session) = s.current(r);
    match status {
        Status::SignedIn { email, .. } => {
            let had = cached.is_some();
            let own = cached.filter(|c| c.email == email);
            if had && own.is_none() {   // another email's token: both slots go. A missing token is no reason to drop the other's.
                s.drop_cache(r);
            }
            Ok((email, session, own))
        }
        other => {
            s.drop_cache(r);
            Err(if matches!(other, Status::NeedsSignIn { .. }) { AccessDenied::NeedsSignIn } else { AccessDenied::NotSignedIn })
        }
    }
}

/// A token for Vertex, valid for more than `REFRESH_MARGIN`, and the email it was issued under. `force` refreshes a
/// token the service refused (a 401) or the Start check.
pub(crate) async fn access_with<S: AccessSource>(s: &S, gate: &Gate, direct: bool, force: bool) -> Result<Issued, AccessDenied> {
    token_with(s, gate, direct, Resource::Ai, force).await.map_err(|d| match d {
        Denied::Ai(d) => d,
        Denied::Storage(_) => AccessDenied::NotSignedIn,   // the AI slot never holds a Storage answer
    })
}

/// A token for Azure Storage, under the same rules; its failures are `StorageDenied` and end nothing.
pub(crate) async fn storage_with<S: AccessSource>(s: &S, gate: &Gate, direct: bool, force: bool) -> Result<Issued, StorageDenied> {
    token_with(s, gate, direct, Resource::Storage, force).await.map_err(|d| match d {
        Denied::Storage(d) => d,
        Denied::Ai(_) => StorageDenied::NotSignedIn,   // the Storage slot never holds an AI answer
    })
}

async fn token_with<S: AccessSource>(s: &S, gate: &Gate, direct: bool, r: Resource, force: bool) -> Result<Issued, Denied> {
    let deny = |d: AccessDenied| match r {
        Resource::Ai => Denied::Ai(d),
        Resource::Storage => Denied::Storage(match d {
            AccessDenied::DirectOff => StorageDenied::DirectOff,
            _ => StorageDenied::NotSignedIn,
        }),
    };
    if !direct {
        return Err(deny(AccessDenied::DirectOff));
    }
    let slot = Gate::slot(r);
    let seen = gate.seq[slot].load(Ordering::SeqCst);
    let (email, session, cached) = signed_in(s, r).map_err(deny)?;
    if r == Resource::Storage && !s.is_microsoft() {
        return Err(Denied::Storage(StorageDenied::NotMicrosoft));
    }
    if !force {
        if let Some(c) = &cached {
            if c.expires_at - s.now() > REFRESH_MARGIN {
                return Ok(Issued { token: c.token.clone(), email, session });
            }
        }
    }
    let mut last = gate.last.lock().await;
    if gate.seq[slot].load(Ordering::SeqCst) != seen {
        // A refresh of this resource finished while this call waited: take its result, token or failure.
        if let Some(res) = last[slot].clone() {
            if res.as_ref().map_or(true, |i| i.email == email) {
                return res;
            }
        }
    }
    let res = match r {
        Resource::Ai => refresh_once(s, force).await.map_err(Denied::Ai),
        Resource::Storage => refresh_storage(s, force).await.map_err(Denied::Storage),
    };
    last[slot] = Some(res.clone());
    gate.seq[slot].fetch_add(1, Ordering::SeqCst);
    res
}

async fn refresh_once<S: AccessSource>(s: &S, force: bool) -> Result<Issued, AccessDenied> {
    let (email, session, cached) = signed_in(s, Resource::Ai)?;   // the row may have moved on while this call waited for the gate
    let now = s.now();
    // The cached token covers a transient failure while it is valid — never on a forced refresh: the service refused it.
    let fallback = if force { None } else { cached.filter(|c| c.expires_at > now) };
    let stored = match s.stored().await {
        Ok(Some(st)) => st,
        Ok(None) => {
            s.needs_sign_in(&email, session, "no saved sign-in in the keychain".into()).await;
            return Err(AccessDenied::NeedsSignIn);
        }
        Err(e) => return offline(s, &email, session, e, fallback),
    };
    let tokens = match s.refresh(&stored.refresh_token, Resource::Ai).await {
        Ok(t) => t,
        Err(AuthError::InvalidGrant(d)) => {
            let reason = s.dead_reason(&d);
            s.needs_sign_in(&email, session, reason).await;
            return Err(AccessDenied::NeedsSignIn);
        }
        Err(AuthError::ClientRejected(m)) => {
            s.needs_sign_in(&email, session, format!("the OAuth client was rejected: {m}")).await;
            return Err(AccessDenied::NeedsSignIn);
        }
        Err(AuthError::Other(m)) => return offline(s, &email, session, m, fallback),
    };
    if let Some(id_token) = &tokens.id_token {
        // Google answered for another account than the one signed in, or one that fails the domain pin.
        let claims = match claims_of(id_token) {
            Ok(c) => c,
            Err(why) => return offline(s, &email, session, why, fallback),
        };
        match s.accept(&claims) {
            Ok((_, e)) if e == email => {}
            Ok((_, e)) => {
                s.needs_sign_in(&email, session, format!("the refreshed token names {e}")).await;
                return Err(AccessDenied::NeedsSignIn);
            }
            Err(why) => {
                s.needs_sign_in(&email, session, why).await;
                return Err(AccessDenied::NeedsSignIn);
            }
        }
    }
    // Entra replaces the refresh token on every use: the new one is the only one that lives its full time. Kept after the
    // checks above (a token the pin refused is not saved) and before the row is touched, so the next refresh reads it; the
    // keychain side re-checks the row behind the gate. A failed write leaves the old token, which still works.
    let write_failed = match tokens.refresh_token {
        Some(rt) => s.keep_refresh_token(&email, session, rt).await.err(),
        None => None,
    };
    let token = AccessToken { token: tokens.access_token, expires_at: now + tokens.expires_in, email: email.clone() };
    if !s.store(&email, session, Resource::Ai, token.clone()) {
        let _ = signed_in(s, Resource::Ai);   // a sign-out meanwhile won: the token is dropped, and the old cache goes with the row
        return Err(AccessDenied::NotSignedIn);
    }
    if let Some(why) = write_failed {
        s.set_last_error(&email, why);   // after `store`, which clears the row's error
    }
    Ok(Issued { token: token.token, email, session })
}

/// The Storage twin of `refresh_once`. It never calls `needs_sign_in`, never sets `last_error` and never touches the
/// saved sign-in: a refusal is `Refused`, a transient failure `Offline` (the cached Storage token covers it while valid).
async fn refresh_storage<S: AccessSource>(s: &S, force: bool) -> Result<Issued, StorageDenied> {
    let (email, session, cached) = signed_in(s, Resource::Storage).map_err(|_| StorageDenied::NotSignedIn)?;
    let now = s.now();
    let fallback = if force { None } else { cached.filter(|c| c.expires_at > now) };
    let covered = |msg: String| match fallback.clone() {
        Some(c) => Ok(Issued { token: c.token, email: c.email, session }),
        None => Err(StorageDenied::Offline(msg)),
    };
    let stored = match s.stored().await {
        Ok(Some(st)) => st,
        Ok(None) => return Err(StorageDenied::NotSignedIn),
        Err(e) => return covered(e),
    };
    let tokens = match s.refresh(&stored.refresh_token, Resource::Storage).await {
        Ok(t) => t,
        Err(AuthError::InvalidGrant(d)) => return Err(StorageDenied::Ended(entra_code(&d))),
        Err(AuthError::ClientRejected(m)) => return Err(StorageDenied::Refused(entra_code(&m))),
        Err(AuthError::Other(m)) => return match storage_refusal(&m) {
            Some(code) => Err(StorageDenied::Refused(code)),
            None => covered(m),
        },
    };
    if let Some(id_token) = &tokens.id_token {
        let claims = match claims_of(id_token) {
            Ok(c) => c,
            Err(why) => return covered(why),
        };
        match s.accept(&claims) {
            Ok((_, e)) if e == email => {}
            Ok((_, e)) => return Err(StorageDenied::Refused(format!("the refreshed token names {e}"))),
            Err(why) => return Err(StorageDenied::Refused(why)),
        }
    }
    // The rotated refresh token is kept after the checks; a failed write is not shown (the old token still works).
    if let Some(rt) = tokens.refresh_token {
        let _ = s.keep_refresh_token(&email, session, rt).await;
    }
    let token = AccessToken { token: tokens.access_token, expires_at: now + tokens.expires_in, email: email.clone() };
    if !s.store(&email, session, Resource::Storage, token.clone()) {
        let _ = signed_in(s, Resource::Storage);
        return Err(StorageDenied::NotSignedIn);
    }
    Ok(Issued { token: token.token, email, session })
}

/// A general error from the token endpoint (`AuthError::Other`, written `token: <status> <error> <description>`) that
/// carries an HTTP 4xx status is the provider saying no to this request (an unknown resource such as AADSTS500011, a
/// bad request such as AADSTS70011): a refusal for the uploader, with the AADSTS code or a short reason. A network error,
/// a 5xx, a body that is not JSON under a 5xx, 408/429 and Entra's `temporarily_unavailable` under any status (the
/// provider says "try again") are not: they stay transient.
/// Only the Storage path asks; the AI path treats every `Other` as transient, as it always did.
fn storage_refusal(message: &str) -> Option<String> {
    let rest = message.strip_prefix("token: ")?;
    if message.contains("temporarily_unavailable") {
        return None;
    }
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    let status: u16 = digits.parse().ok().filter(|s| (400..=499).contains(s) && !matches!(s, 408 | 429))?;
    if message.contains("AADSTS") {
        return Some(entra_code(message));
    }
    let error: String = rest[digits.len()..].trim_start().chars().take_while(|c| c.is_ascii_lowercase() || *c == '_').collect();
    Some(if error.is_empty() { format!("HTTP {status}") } else { format!("HTTP {status} {error}") })
}

/// The `AADSTS<digits>` code in an Entra description, else the description's first line.
fn entra_code(description: &str) -> String {
    description
        .find("AADSTS")
        .map(|at| description[at..].chars().take_while(|c| c.is_ascii_alphanumeric()).collect())
        .unwrap_or_else(|| description.lines().next().unwrap_or("").chars().take(120).collect())
}

fn offline<S: AccessSource>(s: &S, email: &str, session: u64, msg: String, fallback: Option<AccessToken>) -> Result<Issued, AccessDenied> {
    s.set_last_error(email, msg.clone());
    match fallback {
        Some(c) => Ok(Issued { token: c.token, email: c.email, session }),
        None => Err(AccessDenied::Offline(msg)),
    }
}

/// The app's source: the managed state, the keychain, Google.
pub(crate) struct AppSource {
    app: AppHandle,
}

impl AppSource {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
    fn state(&self) -> &LoginState {
        self.app.state::<LoginState>().inner()
    }
}

impl AccessSource for AppSource {
    fn now(&self) -> i64 {
        now_unix()
    }
    fn current(&self, r: Resource) -> (Status, Option<AccessToken>, u64) {
        let i = lock(&self.state().inner);
        (i.status.clone(), i.access[Gate::slot(r)].clone(), i.session)
    }
    fn drop_cache(&self, _r: Resource) {
        lock(&self.state().inner).access = [None, None];
    }
    fn is_microsoft(&self) -> bool {
        lock(&self.state().inner).setup.as_ref().is_some_and(|s| matches!(s.pin, super::setup::Pin::MicrosoftTenant(_)))
    }
    async fn stored(&self) -> Result<Option<StoredLogin>, String> {
        let provider = lock(&self.state().inner).provider().ok_or_else(|| NO_SETUP.to_string())?;
        tauri::async_runtime::spawn_blocking(move || secrets::read(provider)).await.map_err(|e| e.to_string())?
    }
    async fn refresh(&self, refresh_token: &str, r: Resource) -> Result<Tokens, AuthError> {
        let setup = lock(&self.state().inner).setup.clone().ok_or_else(|| AuthError::ClientRejected("no OAuth client in this build".into()))?;
        match r {
            Resource::Ai => oauth::refresh(&oauth::http_client(), &setup.config, &setup.client, refresh_token).await,
            Resource::Storage => oauth::refresh_for_scope(&oauth::http_client(), &setup.config, &setup.client, refresh_token, STORAGE_SCOPE).await,
        }
    }
    fn accept(&self, claims: &IdClaims) -> Result<(String, String), String> {
        let setup = lock(&self.state().inner).setup.clone().ok_or_else(|| NO_SETUP.to_string())?;
        setup.accept(claims)
    }
    fn store(&self, email: &str, session: u64, r: Resource, token: AccessToken) -> bool {
        let (kept, had_error) = {
            let mut i = lock(&self.state().inner);
            let had_error = i.last_error.is_some();
            (apply_access(&mut i, email, session, r, token), had_error)
        };
        if kept && had_error && r == Resource::Ai {
            emit_status(&self.app);   // after the lock is released: the row drops a stale "Last error"
        }
        kept
    }
    async fn needs_sign_in(&self, email: &str, session: u64, reason: String) {
        let Some(doomed) = apply_dead(&mut lock(&self.state().inner), email, session, reason) else {
            return;   // the row moved on: leave the status and the newer keychain item alone
        };
        let app = self.app.clone();
        let deleted = tauri::async_runtime::spawn_blocking(move || {
            let state = app.state::<LoginState>();
            gate::delete(&state.secrets_gate, &state.inner, &Keychain, doomed)
        })
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);   // never under the lock
        if let Err(e) = deleted {
            lock(&self.state().inner).last_error = Some(e);
        }
        emit_status(&self.app);
    }
    fn set_last_error(&self, email: &str, msg: String) {
        let applied = super::refresh::apply_last_error(&mut lock(&self.state().inner), email, msg);
        if applied {
            emit_status(&self.app);
        }
    }
    fn dead_reason(&self, description: &str) -> String {
        let provider = lock(&self.state().inner).provider();
        provider.map_or_else(|| format!("invalid_grant: {description}"), |p| p.dead_reason(description))
    }
    async fn keep_refresh_token(&self, email: &str, session: u64, refresh_token: String) -> Result<(), String> {
        let (app, email) = (self.app.clone(), email.to_string());
        tauri::async_runtime::spawn_blocking(move || {
            let state = app.state::<LoginState>();
            gate::keep_rotated(&state.secrets_gate, &state.inner, &Keychain, &email, session, refresh_token)   // the gate, then the row, on the blocking pool: never under `inner` across the write
        })
        .await
        .map_err(|e| e.to_string())?
    }
}

/// A token for Vertex, or why not. In server mode: `DirectOff`, with no keychain read and no network call.
pub(crate) async fn access_token(app: &AppHandle, force: bool) -> Result<Issued, AccessDenied> {
    let state = app.state::<LoginState>();
    access_with(&AppSource::new(app.clone()), &state.inner().access_gate, direct_mode::on(), force).await
}

/// The Vertex call was refused for lack of the Cloud scope (or the like): the sign-in goes to "Needs signing in
/// again" with `reason`, the keychain item is deleted. `issued` is the token that failed, so a late answer to a token
/// from before a sign-out (or a re-sign-in) never marks a newer login dead.
pub(crate) async fn mark_needs_sign_in(app: &AppHandle, issued: &Issued, reason: String) {
    AppSource::new(app.clone()).needs_sign_in(&issued.email, issued.session, reason).await;
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};
    use std::future::Future;
    use std::pin::Pin;
    use std::task::{Context, Poll};

    use tauri::async_runtime::block_on;

    use super::*;
    use crate::login::commands::begin_sign_out;
    use crate::login::refresh::fixtures::{id_token_for, jwt, ME};
    use crate::login::setup::{test_setup, LoginProvider, LoginSetup};
    use crate::login::sign_in::{apply_sign_in, Signed};

    const NOW: i64 = 1000;

    /// Pending once, then ready: lets a second caller run while the first is mid-refresh.
    struct YieldOnce(bool);
    impl Future for YieldOnce {
        type Output = ();
        fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
            if self.0 {
                return Poll::Ready(());
            }
            self.0 = true;
            cx.waker().wake_by_ref();
            Poll::Pending
        }
    }

    /// Two futures polled in turn on one thread, so the second runs while the first waits.
    fn both<A: Future, B: Future>(a: A, b: B) -> (A::Output, B::Output) {
        block_on(async move {
            let (mut a, mut b) = (Box::pin(a), Box::pin(b));
            let (mut ra, mut rb) = (None, None);
            std::future::poll_fn(|cx| {
                if ra.is_none() {
                    if let Poll::Ready(v) = a.as_mut().poll(cx) {
                        ra = Some(v);
                    }
                }
                if rb.is_none() {
                    if let Poll::Ready(v) = b.as_mut().poll(cx) {
                        rb = Some(v);
                    }
                }
                if ra.is_some() && rb.is_some() { Poll::Ready(()) } else { Poll::Pending }
            })
            .await;
            (ra.unwrap(), rb.unwrap())
        })
    }

    /// The row is a real `LoginInner`, so the reducers under test are the app's own; every dependency is scripted.
    struct Fake {
        inner: RefCell<LoginInner>,
        stored: RefCell<Result<Option<StoredLogin>, String>>,
        reads: Cell<u32>,
        refresh: RefCell<Result<Tokens, AuthError>>,
        refreshes: Cell<u32>,
        sign_out_during_refresh: Cell<bool>,
        slow_refresh: Cell<bool>,
        resign_during_refresh: Cell<bool>,
        dead: RefCell<Option<(String, String)>>,
        /// Every rotated refresh token the code asked to keep and the row allowed, with the provider it went under.
        rotated: RefCell<Vec<(LoginProvider, StoredLogin)>>,
        write_error: RefCell<Option<String>>,
        /// Every refresh token sent to the provider.
        sent: RefCell<Vec<String>>,
        /// The Storage refresh's scripted answer, and which resource every refresh was for, in order.
        storage_refresh: RefCell<Result<Tokens, AuthError>>,
        log: RefCell<Vec<Resource>>,
        in_flight: Cell<u32>,
        max_in_flight: Cell<u32>,
    }

    fn cached(exp: i64) -> AccessToken {
        AccessToken { token: "old".into(), expires_at: exp, email: ME.into() }
    }

    impl Fake {
        /// Signed in as ME, with a cached token expiring at `exp`; a refresh answers "new", valid for an hour.
        fn signed_in(exp: Option<i64>) -> Self {
            Self {
                inner: RefCell::new(LoginInner { status: Status::SignedIn { name: "Name".into(), email: ME.into() }, access: [exp.map(cached), None], setup: Some(test_setup()), ..LoginInner::default() }),
                stored: RefCell::new(Ok(Some(StoredLogin { email: ME.into(), name: "Name".into(), refresh_token: "rt".into(), id: None, company: None }))),
                reads: Cell::new(0),
                refresh: RefCell::new(Ok(Tokens { access_token: "new".into(), expires_in: 3600, refresh_token: None, id_token: Some(id_token_for(ME, NOW + 3600)) })),
                refreshes: Cell::new(0),
                sign_out_during_refresh: Cell::new(false),
                slow_refresh: Cell::new(false),
                resign_during_refresh: Cell::new(false),
                dead: RefCell::new(None),
                rotated: RefCell::new(Vec::new()),
                write_error: RefCell::new(None),
                sent: RefCell::new(Vec::new()),
                storage_refresh: RefCell::new(Ok(Tokens { access_token: "storage-new".into(), expires_in: 3600, refresh_token: None, id_token: Some(id_token_for(ME, NOW + 3600)) })),
                log: RefCell::new(Vec::new()),
                in_flight: Cell::new(0),
                max_in_flight: Cell::new(0),
            }
        }
        /// Signed in through Microsoft: the setup pins `TENANT`, and refreshes answer with that directory's ID token.
        fn microsoft(exp: Option<i64>) -> Self {
            let f = Self::signed_in(exp);
            f.inner.borrow_mut().setup = Some(ms_setup());
            *f.storage_refresh.borrow_mut() = Ok(Tokens { access_token: "storage-new".into(), expires_in: 3600, refresh_token: None, id_token: Some(ms_id_token(TENANT, ME)) });
            f.answering(Some(ms_id_token(TENANT, ME)))
        }
        fn rotating(self, rt: &str) -> Self {
            let mut tokens = self.refresh.borrow().clone().expect("a scripted answer");
            tokens.refresh_token = Some(rt.into());
            *self.refresh.borrow_mut() = Ok(tokens);
            self
        }
        fn with_status(self, s: Status) -> Self {
            self.inner.borrow_mut().status = s;
            self
        }
        fn with_refresh(self, r: Result<Tokens, AuthError>) -> Self {
            *self.refresh.borrow_mut() = r;
            self
        }
        fn answering(self, id_token: Option<String>) -> Self {
            self.with_refresh(Ok(Tokens { access_token: "new".into(), expires_in: 3600, refresh_token: None, id_token }))
        }
        fn get(&self, force: bool) -> Result<Issued, AccessDenied> {
            block_on(access_with(self, &Gate::default(), true, force))
        }
        fn access(&self) -> Option<AccessToken> {
            self.inner.borrow().access[0].clone()
        }
        fn storage_cache(&self) -> Option<AccessToken> {
            self.inner.borrow().access[1].clone()
        }
        fn with_storage_cache(self, exp: i64) -> Self {
            self.inner.borrow_mut().access[1] = Some(AccessToken { token: "storage-old".into(), expires_at: exp, email: ME.into() });
            self
        }
        fn with_storage_refresh(self, r: Result<Tokens, AuthError>) -> Self {
            *self.storage_refresh.borrow_mut() = r;
            self
        }
        fn get_storage(&self, force: bool) -> Result<Issued, StorageDenied> {
            block_on(storage_with(self, &Gate::default(), true, force))
        }
        fn status(&self) -> Status {
            self.inner.borrow().status.clone()
        }
        fn last_error(&self) -> Option<String> {
            self.inner.borrow().last_error.clone()
        }
        fn session(&self) -> u64 {
            self.inner.borrow().session
        }
    }

    impl AccessSource for Fake {
        fn now(&self) -> i64 {
            NOW
        }
        fn current(&self, r: Resource) -> (Status, Option<AccessToken>, u64) {
            let i = self.inner.borrow();
            (i.status.clone(), i.access[r as usize].clone(), i.session)
        }
        fn drop_cache(&self, _r: Resource) {
            self.inner.borrow_mut().access = [None, None];
        }
        fn is_microsoft(&self) -> bool {
            self.inner.borrow().setup.as_ref().is_some_and(|s| matches!(s.pin, crate::login::setup::Pin::MicrosoftTenant(_)))
        }
        async fn stored(&self) -> Result<Option<StoredLogin>, String> {
            self.reads.set(self.reads.get() + 1);
            self.stored.borrow().clone()
        }
        fn accept(&self, claims: &IdClaims) -> Result<(String, String), String> {
            self.inner.borrow().setup.clone().ok_or_else(|| NO_SETUP.to_string())?.accept(claims)
        }
        async fn refresh(&self, refresh_token: &str, r: Resource) -> Result<Tokens, AuthError> {
            self.log.borrow_mut().push(r);
            self.in_flight.set(self.in_flight.get() + 1);
            self.max_in_flight.set(self.max_in_flight.get().max(self.in_flight.get()));
            let keychain = self.stored.borrow().clone().ok().flatten().map(|s| s.refresh_token);
            assert_eq!(Some(refresh_token), keychain.as_deref(), "the keychain's refresh token is the one sent");
            self.sent.borrow_mut().push(refresh_token.into());
            self.refreshes.set(self.refreshes.get() + 1);
            if self.slow_refresh.get() {
                YieldOnce(false).await;
            }
            self.in_flight.set(self.in_flight.get() - 1);
            if self.sign_out_during_refresh.get() {
                begin_sign_out(&mut self.inner.borrow_mut());
            }
            if self.resign_during_refresh.get() {
                begin_sign_out(&mut self.inner.borrow_mut());
                apply_sign_in(&mut self.inner.borrow_mut(), Ok(Signed { name: "Name".into(), email: ME.into(), refresh_token: "rt2".into(), id_token: ("idt".into(), NOW + 3600) }));
            }
            match r {
                Resource::Ai => self.refresh.borrow().clone(),
                Resource::Storage => self.storage_refresh.borrow().clone(),
            }
        }
        fn store(&self, email: &str, session: u64, r: Resource, token: AccessToken) -> bool {
            apply_access(&mut self.inner.borrow_mut(), email, session, r, token)
        }
        async fn needs_sign_in(&self, email: &str, session: u64, reason: String) {
            if apply_dead(&mut self.inner.borrow_mut(), email, session, reason.clone()).is_some() {
                *self.stored.borrow_mut() = Ok(None);   // the item is deleted
                *self.dead.borrow_mut() = Some((email.into(), reason));
            }
        }
        fn set_last_error(&self, email: &str, msg: String) {
            crate::login::refresh::apply_last_error(&mut self.inner.borrow_mut(), email, msg);
        }
        fn dead_reason(&self, description: &str) -> String {
            self.inner.borrow().provider().map_or_else(|| format!("invalid_grant: {description}"), |p| p.dead_reason(description))
        }
        async fn keep_refresh_token(&self, email: &str, session: u64, refresh_token: String) -> Result<(), String> {
            // The same decision the app makes behind the gate (`gate::rotation_target`), over this row.
            let Some((provider, name)) = gate::rotation_target(&self.inner.borrow(), email, session) else { return Ok(()) };
            if let Some(e) = self.write_error.borrow().clone() {
                return Err(e);
            }
            let login = StoredLogin { email: email.into(), name, refresh_token, id: None, company: None };
            *self.stored.borrow_mut() = Ok(Some(login.clone()));
            self.rotated.borrow_mut().push((provider.expect("a setup"), login));
            Ok(())
        }
    }

    /// Made-up directory id.
    const TENANT: &str = "11111111-2222-3333-4444-555555555555";
    const OTHER_TENANT: &str = "99999999-8888-7777-6666-555555555555";

    fn ms_setup() -> LoginSetup {
        LoginSetup {
            provider: LoginProvider::Microsoft,
            client: crate::oauth::OAuthClient { client_id: "app".into(), client_secret: None },
            config: crate::microsoft::sign_in_config(TENANT).unwrap(),
            pin: crate::login::setup::Pin::MicrosoftTenant(TENANT.into()),
        }
    }

    fn ms_id_token(tid: &str, email: &str) -> String {
        jwt(&format!(r#"{{"iss":"https://login.microsoftonline.com/{tid}/v2.0","aud":"app","sub":"s","exp":{},"tid":"{tid}","oid":"o","preferred_username":"{email}","name":"Name"}}"#, NOW + 3600))
    }

    fn other_email() -> String {
        "other@example.com".to_string()
    }

    #[test]
    fn server_mode_refuses_before_any_keychain_read_or_refresh() {
        let f = Fake::signed_in(None);
        assert_eq!(block_on(access_with(&f, &Gate::default(), false, false)), Err(AccessDenied::DirectOff));
        assert_eq!(block_on(access_with(&f, &Gate::default(), false, true)), Err(AccessDenied::DirectOff));
        assert_eq!((f.reads.get(), f.refreshes.get()), (0, 0));
    }

    #[test]
    fn a_row_that_is_not_signed_in_has_no_token_and_loses_the_cache() {
        for s in [Status::SignedOut, Status::Loading, Status::SigningIn, Status::Unavailable] {
            let f = Fake::signed_in(Some(NOW + 3600)).with_status(s);
            assert_eq!(f.get(false), Err(AccessDenied::NotSignedIn));
            assert_eq!(f.access(), None, "the cache is dropped before the answer");
            assert_eq!((f.reads.get(), f.refreshes.get()), (0, 0));
        }
        let f = Fake::signed_in(Some(NOW + 3600)).with_status(Status::NeedsSignIn { email: ME.into(), reason: "r".into() });
        assert_eq!(f.get(false), Err(AccessDenied::NeedsSignIn));
        assert_eq!(f.access(), None);
        assert_eq!(f.refreshes.get(), 0);
    }

    #[test]
    fn a_fresh_token_for_the_same_email_is_reused() {
        let f = Fake::signed_in(Some(NOW + REFRESH_MARGIN + 1));
        assert_eq!(f.get(false), Ok(Issued { token: "old".into(), email: ME.into(), session: 0 }));
        assert_eq!((f.reads.get(), f.refreshes.get()), (0, 0));
    }

    #[test]
    fn a_token_issued_under_another_email_is_never_returned() {
        let f = Fake::signed_in(Some(NOW + 3600)).with_refresh(Err(AuthError::Other("token: 503".into())));
        f.inner.borrow_mut().access[0] = Some(AccessToken { email: other_email(), ..cached(NOW + 3600) });
        assert_eq!(f.get(false), Err(AccessDenied::Offline("token: 503".into())), "not even as the fallback");
        let f = Fake::signed_in(None);
        f.inner.borrow_mut().access[0] = Some(AccessToken { email: other_email(), ..cached(NOW + 3600) });
        assert_eq!(f.get(false).map(|i| i.token), Ok("new".into()));
    }

    #[test]
    fn a_sign_out_then_a_sign_in_as_the_same_email_does_not_reuse_the_cache() {
        let f = Fake::signed_in(Some(NOW + 3600));
        assert!(begin_sign_out(&mut f.inner.borrow_mut()).is_some());
        apply_sign_in(&mut f.inner.borrow_mut(), Ok(Signed { name: "Name".into(), email: ME.into(), refresh_token: "rt".into(), id_token: ("idt".into(), NOW + 3600) }));
        assert_eq!(f.status(), Status::SignedIn { name: "Name".into(), email: ME.into() });
        assert_eq!(f.get(false).map(|i| i.token), Ok("new".into()), "the old token had no Cloud scope to promise");
        assert_eq!(f.refreshes.get(), 1);
        // Even when nobody looked at the row in between, the sign-out's row alone drops the cache at the next call.
        let f = Fake::signed_in(Some(NOW + 3600));
        assert!(begin_sign_out(&mut f.inner.borrow_mut()).is_some());
        assert_eq!(f.get(false), Err(AccessDenied::NotSignedIn));
        assert_eq!(f.access(), None);
    }

    #[test]
    fn a_stale_email_marks_nothing_and_deletes_nothing() {
        let f = Fake::signed_in(Some(NOW + 3600));
        block_on(f.needs_sign_in(&other_email(), f.session(), "late 403".into()));
        assert_eq!(f.status(), Status::SignedIn { name: "Name".into(), email: ME.into() });
        assert_eq!(f.access(), Some(cached(NOW + 3600)));
        assert_eq!(*f.dead.borrow(), None);
        assert!(matches!(*f.stored.borrow(), Ok(Some(_))), "the colleague's keychain item is not deleted");
        block_on(f.needs_sign_in(ME, f.session(), "Google Cloud access was not allowed".into()));
        assert_eq!(f.status(), Status::NeedsSignIn { email: ME.into(), reason: "Google Cloud access was not allowed".into() });
        assert_eq!(f.access(), None, "a dead session takes its token with it");
        assert_eq!(*f.stored.borrow(), Ok(None));
    }

    #[test]
    fn apply_access_writes_only_to_the_current_row() {
        for status in [Status::SignedOut, Status::SignedIn { name: "Name".into(), email: other_email() }] {
            let mut i = LoginInner { status, last_error: Some("e".into()), ..LoginInner::default() };
            assert!(!apply_access(&mut i, ME, 0, Resource::Ai, cached(9)));
            assert_eq!((i.access[0].clone(), i.last_error.clone()), (None, Some("e".into())));
            assert_eq!(apply_dead(&mut i, ME, 0, "r".into()), None);
        }
    }

    #[test]
    fn a_dead_session_hands_back_the_provider_it_was_under() {
        let row = |setup| LoginInner { status: Status::SignedIn { name: "Name".into(), email: ME.into() }, setup, ..LoginInner::default() };
        let mut i = row(Some(crate::login::setup::test_setup()));
        assert_eq!(apply_dead(&mut i, ME, 0, "r".into()), Some(Doomed { provider: Some(crate::login::setup::LoginProvider::Google), persisted: 0 }), "taken with the status change");
        let mut i = row(None);
        assert_eq!(apply_dead(&mut i, ME, 0, "r".into()), Some(Doomed { provider: None, persisted: 0 }), "no setup: the delete reports it");
        let mut i = row(Some(crate::login::setup::test_setup()));
        assert_eq!(apply_dead(&mut i, ME, 7, "r".into()), None, "another session: nothing applied, nothing to delete");
    }

    #[test]
    fn an_expiring_token_and_a_forced_call_refresh() {
        let f = Fake::signed_in(Some(NOW + REFRESH_MARGIN));
        assert_eq!(f.get(false), Ok(Issued { token: "new".into(), email: ME.into(), session: 0 }));
        assert_eq!(f.refreshes.get(), 1);
        assert_eq!(f.access(), Some(AccessToken { token: "new".into(), expires_at: NOW + 3600, email: ME.into() }));
        assert_eq!(f.last_error(), None);
        let f = Fake::signed_in(Some(NOW + 3000));
        assert_eq!(f.get(true).map(|i| i.token), Ok("new".into()), "force refreshes a fresh token (the 401 retry, the Start check)");
        assert_eq!(f.refreshes.get(), 1);
        let f = Fake::signed_in(None);
        assert_eq!(f.get(false).map(|i| i.token), Ok("new".into()));
    }

    #[test]
    fn a_dead_refresh_token_is_needs_sign_in_with_the_reason_and_the_item_deleted() {
        let f = Fake::signed_in(Some(NOW)).with_refresh(Err(AuthError::InvalidGrant("Token has been expired or revoked.".into())));
        assert_eq!(f.get(false), Err(AccessDenied::NeedsSignIn));
        assert_eq!(*f.dead.borrow(), Some((ME.into(), "invalid_grant: Token has been expired or revoked.".into())));
        assert_eq!(*f.stored.borrow(), Ok(None));
        assert_eq!(f.access(), None);
        let f = Fake::signed_in(Some(NOW)).with_refresh(Err(AuthError::ClientRejected("deleted_client".into())));
        assert_eq!(f.get(false), Err(AccessDenied::NeedsSignIn));
        assert!(f.dead.borrow().as_ref().unwrap().1.starts_with("the OAuth client was rejected"));
        let f = Fake::signed_in(Some(NOW));
        *f.stored.borrow_mut() = Ok(None);
        assert_eq!(f.get(false), Err(AccessDenied::NeedsSignIn));
        assert_eq!(f.dead.borrow().as_ref().unwrap().1, "no saved sign-in in the keychain");
    }

    /// Google's real answer to a refresh the organisation's re-login rule has ended is `error` `invalid_grant`, the
    /// word `invalid_rapt` in `error_description` and an `error_subtype`; the token reader keeps only the description.
    #[test]
    fn the_relogin_rule_gets_the_plain_reason() {
        let f = Fake::signed_in(Some(NOW)).with_refresh(Err(AuthError::InvalidGrant("reauth related error (invalid_rapt)".into())));
        assert_eq!(f.get(false), Err(AccessDenied::NeedsSignIn));
        assert_eq!(*f.dead.borrow(), Some((ME.into(), RELOGIN_REASON.into())));
        assert_eq!(f.status(), Status::NeedsSignIn { email: ME.into(), reason: "Your organisation asks you to sign in again".into() });
    }

    #[test]
    fn a_refreshed_id_token_for_another_account_is_neither_used_nor_stored() {
        let f = Fake::signed_in(Some(NOW)).answering(Some(id_token_for(&other_email(), NOW + 5000)));
        assert_eq!(f.get(false), Err(AccessDenied::NeedsSignIn));
        assert_eq!(f.access(), None);
        assert_eq!(f.dead.borrow().as_ref().unwrap().1, format!("the refreshed token names {}", other_email()));
        let personal = jwt(r#"{"iss":"https://accounts.google.com","aud":"cid","sub":"7","exp":5000,"email":"x@gmail.com","email_verified":true}"#);
        let f = Fake::signed_in(Some(NOW)).answering(Some(personal));
        assert_eq!(f.get(false), Err(AccessDenied::NeedsSignIn), "a token that fails the domain pin is a sign-in to redo");
        let f = Fake::signed_in(Some(NOW)).answering(Some("garbage".into()));
        assert!(matches!(f.get(false), Err(AccessDenied::Offline(_))), "an unreadable ID token is transient, not a dead sign-in");
        assert_eq!(*f.dead.borrow(), None);
    }

    #[test]
    fn a_transient_failure_uses_the_cached_token_while_valid_else_offline() {
        let f = Fake::signed_in(Some(NOW + 100)).with_refresh(Err(AuthError::Other("token: 503".into())));
        assert_eq!(f.get(false), Ok(Issued { token: "old".into(), email: ME.into(), session: 0 }), "inside the margin but not expired");
        assert_eq!(f.last_error(), Some("token: 503".into()));
        assert!(matches!(f.status(), Status::SignedIn { .. }), "status unchanged");
        let f = Fake::signed_in(None).with_refresh(Err(AuthError::Other("token: 503".into())));
        assert_eq!(f.get(false), Err(AccessDenied::Offline("token: 503".into())));
        let f = Fake::signed_in(Some(NOW - 1)).with_refresh(Err(AuthError::Other("token: 503".into())));
        assert_eq!(f.get(false), Err(AccessDenied::Offline("token: 503".into())), "an expired token is no fallback");
        let f = Fake::signed_in(Some(NOW + 3000)).with_refresh(Err(AuthError::Other("token: 503".into())));
        assert_eq!(f.get(true), Err(AccessDenied::Offline("token: 503".into())), "a forced refresh never falls back to the token the service refused");
        let f = Fake::signed_in(Some(NOW + 100));
        *f.stored.borrow_mut() = Err("keychain: locked".into());
        assert_eq!(f.get(false).map(|i| i.token), Ok("old".into()), "a keychain read error is transient too");
        assert_eq!(f.refreshes.get(), 0);
    }

    #[test]
    fn a_sign_out_during_the_refresh_wins_and_the_new_token_is_dropped() {
        let f = Fake::signed_in(Some(NOW));
        f.sign_out_during_refresh.set(true);
        assert_eq!(f.get(false), Err(AccessDenied::NotSignedIn));
        assert_eq!(f.access(), None, "not stored");
        assert_eq!(f.status(), Status::SignedOut);
        let f = Fake::signed_in(Some(NOW)).with_refresh(Err(AuthError::InvalidGrant("revoked".into())));
        f.sign_out_during_refresh.set(true);
        assert_eq!(f.get(false), Err(AccessDenied::NeedsSignIn));
        assert_eq!(f.status(), Status::SignedOut);
        assert_eq!(*f.dead.borrow(), None);
        assert!(matches!(*f.stored.borrow(), Ok(Some(_))), "the keychain item (a newer sign-in may own it) is not deleted");
    }

    #[test]
    fn a_refresh_in_flight_across_a_sign_out_and_a_sign_in_as_the_same_email_stores_nothing() {
        let f = Fake::signed_in(None);
        f.slow_refresh.set(true);
        f.resign_during_refresh.set(true);
        let gate = Gate::default();
        let (a, b) = both(access_with(&f, &gate, true, false), access_with(&f, &gate, true, false));
        assert_eq!(f.access(), None, "the old grant's token is not cached in the new session");
        assert_eq!((a, b), (Err(AccessDenied::NotSignedIn), Err(AccessDenied::NotSignedIn)), "the waiter gets no stale token either");
        assert_eq!(f.status(), Status::SignedIn { name: "Name".into(), email: ME.into() });
    }

    #[test]
    fn an_invalid_grant_for_the_old_sign_in_does_not_kill_a_new_sign_in_as_the_same_email() {
        let f = Fake::signed_in(None).with_refresh(Err(AuthError::InvalidGrant("revoked".into())));
        f.resign_during_refresh.set(true);
        assert_eq!(f.get(false), Err(AccessDenied::NeedsSignIn));
        assert_eq!(f.status(), Status::SignedIn { name: "Name".into(), email: ME.into() }, "the new sign-in stays signed in");
        assert_eq!(*f.dead.borrow(), None);
        assert!(matches!(*f.stored.borrow(), Ok(Some(_))), "the keychain item (the new sign-in owns it) is not deleted");
    }

    #[test]
    fn two_callers_at_once_make_one_refresh_and_share_its_answer() {
        let f = Fake::signed_in(None);
        f.slow_refresh.set(true);
        let gate = Gate::default();
        let (a, b) = both(access_with(&f, &gate, true, false), access_with(&f, &gate, true, false));
        assert_eq!(f.refreshes.get(), 1);
        assert_eq!((a.clone().map(|i| i.token), b.map(|i| i.token)), (Ok("new".into()), Ok("new".into())));
        let f = Fake::signed_in(None).with_refresh(Err(AuthError::Other("token: 503".into())));
        f.slow_refresh.set(true);
        let gate = Gate::default();
        let (a, b) = both(access_with(&f, &gate, true, false), access_with(&f, &gate, true, true));
        assert_eq!(f.refreshes.get(), 1, "a forced caller that queued behind a refresh takes its answer");
        assert_eq!((a, b), (Err(AccessDenied::Offline("token: 503".into())), Err(AccessDenied::Offline("token: 503".into()))));
    }

    #[test]
    fn a_late_scope_failure_from_before_a_re_sign_in_marks_nothing() {
        let f = Fake::signed_in(None);
        let issued = f.get(false).unwrap();
        assert!(begin_sign_out(&mut f.inner.borrow_mut()).is_some());
        apply_sign_in(&mut f.inner.borrow_mut(), Ok(Signed { name: "Name".into(), email: ME.into(), refresh_token: "rt2".into(), id_token: ("idt".into(), NOW + 3600) }));
        assert_ne!(f.session(), issued.session, "a sign-in is a new session");
        block_on(f.needs_sign_in(&issued.email, issued.session, "late 403".into()));
        assert_eq!(f.status(), Status::SignedIn { name: "Name".into(), email: ME.into() });
        assert_eq!(*f.dead.borrow(), None);
        assert!(matches!(*f.stored.borrow(), Ok(Some(_))), "the new sign-in's keychain item is not deleted");
        block_on(f.needs_sign_in(ME, f.session(), "now".into()));
        assert!(matches!(f.status(), Status::NeedsSignIn { .. }));
    }

    #[test]
    fn a_refresh_answer_without_an_id_token_is_kept_for_the_signed_in_account() {
        let f = Fake::signed_in(Some(NOW)).answering(None);
        assert_eq!(f.get(false), Ok(Issued { token: "new".into(), email: ME.into(), session: 0 }));
        assert_eq!(f.access(), Some(AccessToken { token: "new".into(), expires_at: NOW + 3600, email: ME.into() }));
        assert_eq!(*f.dead.borrow(), None);
    }

    fn kept(f: &Fake) -> Vec<(LoginProvider, String, String, String)> {
        f.rotated.borrow().iter().map(|(p, s)| (*p, s.email.clone(), s.name.clone(), s.refresh_token.clone())).collect()
    }

    #[test]
    fn a_rotated_refresh_token_is_written_once_for_the_signed_in_account() {
        let f = Fake::microsoft(Some(NOW)).rotating("rt2");
        assert_eq!(f.get(false).map(|i| i.token), Ok("new".into()));
        assert_eq!(kept(&f), [(LoginProvider::Microsoft, ME.to_string(), "Name".to_string(), "rt2".to_string())], "once, under the signed-in account's name");
        assert_eq!(f.access().map(|a| a.token), Some("new".into()));
        assert_eq!(f.last_error(), None);
        let f = Fake::signed_in(Some(NOW)).rotating("rt2");
        assert_eq!(f.get(false).map(|i| i.token), Ok("new".into()));
        assert_eq!(kept(&f).len(), 1, "a provider that rotates keeps it whichever it is");
    }

    #[test]
    fn the_next_refresh_sends_the_rotated_token() {
        let f = Fake::microsoft(None).rotating("rt2");
        assert!(f.get(true).is_ok());
        let next = f.refresh.borrow().clone().map(|t| Tokens { refresh_token: Some("rt3".into()), ..t });
        *f.refresh.borrow_mut() = next;
        assert!(f.get(true).is_ok());
        assert_eq!(*f.sent.borrow(), ["rt", "rt2"]);
        assert_eq!(f.stored.borrow().clone().unwrap().unwrap().refresh_token, "rt3");
    }

    #[test]
    fn an_answer_without_a_refresh_token_writes_nothing() {
        let f = Fake::signed_in(Some(NOW));
        assert!(f.get(false).is_ok());
        assert_eq!(kept(&f), []);
        assert_eq!(f.stored.borrow().clone().unwrap().unwrap().refresh_token, "rt", "Google's item is left alone");
    }

    #[test]
    fn a_sign_out_during_the_refresh_writes_nothing() {
        let f = Fake::microsoft(Some(NOW)).rotating("rt2");
        f.sign_out_during_refresh.set(true);
        assert_eq!(f.get(false), Err(AccessDenied::NotSignedIn));
        assert_eq!(kept(&f), [], "the item a sign-out deletes is not brought back");
        assert_eq!(f.stored.borrow().clone().unwrap().unwrap().refresh_token, "rt");
    }

    #[test]
    fn a_re_sign_in_during_the_refresh_writes_nothing() {
        let f = Fake::microsoft(None).rotating("rt2");
        f.resign_during_refresh.set(true);
        assert_eq!(f.get(false), Err(AccessDenied::NotSignedIn));
        assert_eq!(kept(&f), [], "the old grant's token is never written over the new sign-in's item");
        assert_eq!(f.status(), Status::SignedIn { name: "Name".into(), email: ME.into() });
    }

    #[test]
    fn a_failed_write_keeps_the_access_token_and_shows_the_error() {
        let f = Fake::microsoft(Some(NOW)).rotating("rt2");
        *f.write_error.borrow_mut() = Some("keychain: locked".into());
        assert_eq!(f.get(false).map(|i| i.token), Ok("new".into()), "the old refresh token still works, so the call goes on");
        assert_eq!(f.access().map(|a| a.token), Some("new".into()));
        assert_eq!(f.last_error(), Some("keychain: locked".into()), "shown on the row, and nothing else changes");
        assert!(matches!(f.status(), Status::SignedIn { .. }));
        assert_eq!(*f.dead.borrow(), None);
        assert_eq!(f.stored.borrow().clone().unwrap().unwrap().refresh_token, "rt");
    }

    #[test]
    fn the_company_rules_give_microsoft_the_relogin_reason() {
        for d in ["AADSTS50076: Due to a configuration change made by your administrator, you must use multi-factor authentication. Trace ID: 0a1b Correlation ID: 2c3d Timestamp: 2026-10-23 10:00:00Z",
            "AADSTS70043: The refresh token has expired due to inactivity.", "AADSTS53003: Access has been blocked by Conditional Access policies."] {
            let f = Fake::microsoft(Some(NOW)).with_refresh(Err(AuthError::InvalidGrant(d.into())));
            assert_eq!(f.get(false), Err(AccessDenied::NeedsSignIn));
            assert_eq!(f.status(), Status::NeedsSignIn { email: ME.into(), reason: RELOGIN_REASON.into() }, "{d}");
            assert_eq!(*f.stored.borrow(), Ok(None), "the item is deleted");
        }
        let f = Fake::microsoft(Some(NOW)).with_refresh(Err(AuthError::InvalidGrant("AADSTS70000: The grant is bad. Trace ID: 0a1b".into())));
        assert_eq!(f.get(false), Err(AccessDenied::NeedsSignIn));
        assert_eq!(f.dead.borrow().as_ref().unwrap().1, "invalid_grant: AADSTS70000: The grant is bad", "no trace id on the row");
    }

    #[test]
    fn a_refreshed_id_token_from_another_directory_ends_the_session_and_keeps_no_token() {
        let f = Fake::microsoft(Some(NOW)).answering(Some(ms_id_token(OTHER_TENANT, ME))).rotating("rt2");
        assert_eq!(f.get(false), Err(AccessDenied::NeedsSignIn));
        assert!(f.dead.borrow().as_ref().unwrap().1.contains("work account"), "the pin's own words");
        assert_eq!(kept(&f), [], "a token the pin refused is not saved before it is refused");
        assert_eq!(f.access(), None);
        let f = Fake::microsoft(Some(NOW)).answering(Some(ms_id_token(TENANT, "someone.else@acme.com")));
        assert_eq!(f.get(false), Err(AccessDenied::NeedsSignIn));
        assert_eq!(f.dead.borrow().as_ref().unwrap().1, "the refreshed token names someone.else@acme.com");
    }

    #[test]
    fn storage_call_site_passes_the_mode_too() {
        assert_eq!(include_str!("access.rs").matches(concat!("), gate, direct_mode", "::on(), force")).count(), 0, "the AI sign-in has no Storage token");
        assert_eq!(include_str!("../team/token.rs").matches(concat!("gate, direct_mode", "::on(), force)")).count(), 1, "the team token asks the mode");
    }

    // --- Storage: a second resource on the same sign-in ---

    fn storage_refused(code: &str) -> Result<Tokens, AuthError> {
        Err(AuthError::InvalidGrant(format!("{code}: The user or administrator has not consented to use the application. Trace ID: 0a1b")))
    }

    #[test]
    fn a_waiter_behind_an_ai_refresh_never_gets_the_ai_token_as_storage() {
        let f = Fake::microsoft(None);
        f.slow_refresh.set(true);
        let gate = Gate::default();
        let (ai, st) = both(access_with(&f, &gate, true, false), storage_with(&f, &gate, true, false));
        assert_eq!(ai.map(|i| i.token), Ok("new".into()));
        assert_eq!(st.map(|i| i.token), Ok("storage-new".into()), "the Storage caller refreshed for itself");
        assert_eq!(*f.log.borrow(), [Resource::Ai, Resource::Storage]);
        // and the reverse
        let f = Fake::microsoft(None);
        f.slow_refresh.set(true);
        let gate = Gate::default();
        let (st, ai) = both(storage_with(&f, &gate, true, false), access_with(&f, &gate, true, false));
        assert_eq!(st.map(|i| i.token), Ok("storage-new".into()));
        assert_eq!(ai.map(|i| i.token), Ok("new".into()), "the AI caller never receives the Storage token");
        assert_eq!(*f.log.borrow(), [Resource::Storage, Resource::Ai]);
    }

    #[test]
    fn ai_and_storage_refreshes_never_run_at_once() {
        let f = Fake::microsoft(None);
        f.slow_refresh.set(true);
        let gate = Gate::default();
        let (a, b) = both(access_with(&f, &gate, true, false), storage_with(&f, &gate, true, false));
        assert!(a.is_ok() && b.is_ok());
        assert_eq!(f.refreshes.get(), 2);
        assert_eq!(f.max_in_flight.get(), 1, "one lock over both resources: the rotating refresh token is never used twice at once");
    }

    #[test]
    fn two_storage_callers_at_once_make_one_refresh() {
        let f = Fake::microsoft(None);
        f.slow_refresh.set(true);
        let gate = Gate::default();
        let (a, b) = both(storage_with(&f, &gate, true, false), storage_with(&f, &gate, true, false));
        assert_eq!(f.refreshes.get(), 1);
        assert_eq!((a.map(|i| i.token), b.map(|i| i.token)), (Ok("storage-new".into()), Ok("storage-new".into())));
    }

    #[test]
    fn a_storage_invalid_grant_aadsts65001_leaves_the_ai_token_row_and_saved_sign_in_unchanged() {
        let f = Fake::microsoft(Some(NOW + 3000)).with_storage_refresh(storage_refused("AADSTS65001"));
        f.inner.borrow_mut().last_error = Some("earlier".into());
        assert_eq!(f.get_storage(false), Err(StorageDenied::Ended("AADSTS65001".into())), "a session-ending answer says so; the caller decides what it ends");
        assert_eq!(f.access(), Some(cached(NOW + 3000)), "the AI token is intact");
        assert_eq!(f.status(), Status::SignedIn { name: "Name".into(), email: ME.into() });
        assert_eq!(*f.dead.borrow(), None, "no needs_sign_in");
        assert!(matches!(*f.stored.borrow(), Ok(Some(_))), "no delete happened");
        assert_eq!(f.last_error(), Some("earlier".into()), "last_error is unchanged");
        // a client rejection is a refusal, any invalid_grant is a session-ending answer, and neither ends anything here
        for (r, ended) in [(Err(AuthError::ClientRejected("invalid_client".into())), false), (Err(AuthError::InvalidGrant("no code here".into())), true)] {
            let f = Fake::microsoft(Some(NOW + 3000)).with_storage_refresh(r);
            let got = f.get_storage(false);
            assert_eq!(matches!(got, Err(StorageDenied::Ended(_))), ended, "{got:?}");
            assert_eq!(matches!(got, Err(StorageDenied::Refused(_))), !ended, "{got:?}");
            assert_eq!((f.status(), f.access().is_some(), f.dead.borrow().clone()), (Status::SignedIn { name: "Name".into(), email: ME.into() }, true, None));
        }
    }

    #[test]
    fn a_storage_4xx_general_error_is_a_refusal_and_a_5xx_or_a_network_error_is_not() {
        use StorageDenied::{Offline, Refused};
        let aad500011 = "token: 400 invalid_resource AADSTS500011: The resource principal named https://storage.azure.com was not found in the tenant.\r\nTrace ID: 0a1b";
        let rows: [(&str, StorageDenied); 15] = [
            (aad500011, Refused("AADSTS500011".into())),
            ("token: 400 invalid_request AADSTS70011: The provided value for the input parameter 'scope' is not valid.", Refused("AADSTS70011".into())),
            ("token: 401 invalid_client AADSTS7000218: The request body must contain client_assertion.", Refused("AADSTS7000218".into())),
            ("token: 400 invalid_request something unexpected", Refused("HTTP 400 invalid_request".into())),
            ("token: 400", Refused("HTTP 400".into())),
            ("token: 404, not json: expected value at line 1 column 1", Refused("HTTP 404".into())),
            ("token: 403 access_denied", Refused("HTTP 403 access_denied".into())),
            ("token: 500 server_error AADSTS90033: a Microsoft Entra error", Offline("token: 500 server_error AADSTS90033: a Microsoft Entra error".into())),
            ("token: 503", Offline("token: 503".into())),
            ("token: 502, not json: expected value", Offline("token: 502, not json: expected value".into())),
            ("token: 429 temporarily_unavailable AADSTS50196: loop detected", Offline("token: 429 temporarily_unavailable AADSTS50196: loop detected".into())),
            ("token: 408", Offline("token: 408".into())),
            ("token: 400 temporarily_unavailable AADSTS90033: try again", Offline("token: 400 temporarily_unavailable AADSTS90033: try again".into())),
            ("token: error sending request for url (https://login.microsoftonline.com/x/oauth2/v2.0/token)", Offline("token: error sending request for url (https://login.microsoftonline.com/x/oauth2/v2.0/token)".into())),
            ("token: 200 without access_token", Offline("token: 200 without access_token".into())),
        ];
        for (msg, want) in rows {
            let f = Fake::microsoft(Some(NOW + 3000)).with_storage_refresh(Err(AuthError::Other(msg.into())));
            assert_eq!(f.get_storage(false), Err(want), "{msg}");
            // never the sign-in: the row, the AI token and the saved sign-in stay as they were
            assert_eq!((f.status(), f.access().is_some(), f.dead.borrow().clone(), f.last_error()), (Status::SignedIn { name: "Name".into(), email: ME.into() }, true, None, None));
        }
        // The AI path is unchanged: the same 4xx text is still a transient failure there.
        let f = Fake::signed_in(None).with_refresh(Err(AuthError::Other(aad500011.into())));
        assert_eq!(f.get(false), Err(AccessDenied::Offline(aad500011.into())));
    }

    #[test]
    fn a_storage_client_rejection_carries_only_the_entra_code() {
        let long = "invalid_client AADSTS7000215: bad secret.\r\nTrace ID: 0000\r\nCorrelation ID: 1111";
        let f = Fake::microsoft(Some(NOW + 3000)).with_storage_refresh(Err(AuthError::ClientRejected(long.into())));
        assert_eq!(f.get_storage(false), Err(StorageDenied::Refused("AADSTS7000215".into())));
    }

    #[test]
    fn a_storage_call_with_no_saved_sign_in_ends_nothing() {
        let f = Fake::microsoft(Some(NOW + 3000));
        *f.stored.borrow_mut() = Ok(None);
        f.inner.borrow_mut().last_error = Some("earlier".into());
        assert_eq!(f.get_storage(false), Err(StorageDenied::NotSignedIn));
        assert_eq!(f.status(), Status::SignedIn { name: "Name".into(), email: ME.into() });
        assert_eq!(*f.dead.borrow(), None, "no needs_sign_in");
        assert_eq!(f.access(), Some(cached(NOW + 3000)), "the AI token is intact");
        assert_eq!(f.last_error(), Some("earlier".into()), "last_error is unchanged");
    }

    #[test]
    fn each_resource_keeps_its_own_refresh_call_and_scope() {
        let src = include_str!("access.rs");
        let prod = src.split_once(concat!("#[cfg(test)]\n", "mod tests {")).expect("the test module").0;
        let ai = concat!("Resource::Ai => oauth::", "refresh(&oauth::http_client(), &setup.config, &setup.client, refresh_token).await,");
        let storage = concat!("Resource::Storage => oauth::", "refresh_for_scope(&oauth::http_client(), &setup.config, &setup.client, refresh_token, STORAGE_SCOPE).await,");
        assert_eq!(prod.matches(ai).count(), 1);
        assert_eq!(prod.matches(storage).count(), 1);
        assert_eq!(STORAGE_SCOPE, "offline_access https://storage.azure.com/.default");
    }

    #[test]
    fn a_storage_refresh_keeps_the_rotated_refresh_token() {
        let f = Fake::microsoft(None);
        let mut t = f.storage_refresh.borrow().clone().unwrap();
        t.refresh_token = Some("rt-s2".into());
        *f.storage_refresh.borrow_mut() = Ok(t);
        assert_eq!(f.get_storage(false).map(|i| i.token), Ok("storage-new".into()));
        assert_eq!(kept(&f), [(LoginProvider::Microsoft, ME.to_string(), "Name".to_string(), "rt-s2".to_string())]);
        assert_eq!(f.storage_cache().map(|a| a.token), Some("storage-new".into()));
        assert_eq!(f.access(), None, "the AI slot is not filled by a Storage refresh");
        // a token the pin refused is not kept
        let f = Fake::microsoft(None).with_storage_refresh(Ok(Tokens { access_token: "x".into(), expires_in: 3600, refresh_token: Some("rt-s2".into()), id_token: Some(ms_id_token(OTHER_TENANT, ME)) }));
        assert!(matches!(f.get_storage(false), Err(StorageDenied::Refused(_))));
        assert_eq!(kept(&f), []);
        assert_eq!(f.storage_cache(), None);
    }

    #[test]
    fn a_google_setup_gets_not_microsoft_without_a_request() {
        let f = Fake::signed_in(None);
        assert_eq!(f.get_storage(false), Err(StorageDenied::NotMicrosoft));
        assert_eq!(f.get_storage(true), Err(StorageDenied::NotMicrosoft));
        assert_eq!((f.reads.get(), f.refreshes.get()), (0, 0));
    }

    #[test]
    fn server_mode_storage_is_direct_off_before_any_read() {
        let f = Fake::microsoft(Some(NOW + 3000)).with_status(Status::SignedOut);
        assert_eq!(block_on(storage_with(&f, &Gate::default(), false, false)), Err(StorageDenied::DirectOff));
        assert_eq!(block_on(storage_with(&f, &Gate::default(), false, true)), Err(StorageDenied::DirectOff));
        assert_eq!((f.reads.get(), f.refreshes.get()), (0, 0));
        assert_eq!(f.access(), Some(cached(NOW + 3000)), "nothing was looked at");
    }

    #[test]
    fn a_row_that_is_not_signed_in_has_no_storage_token() {
        for s in [Status::SignedOut, Status::Loading, Status::SigningIn, Status::Unavailable, Status::NeedsSignIn { email: ME.into(), reason: "r".into() }] {
            let f = Fake::microsoft(None).with_storage_cache(NOW + 3600).with_status(s);
            assert_eq!(f.get_storage(false), Err(StorageDenied::NotSignedIn));
            assert_eq!(f.storage_cache(), None);
            assert_eq!(f.refreshes.get(), 0);
        }
    }

    #[test]
    fn a_fresh_storage_token_is_reused_and_a_forced_call_refreshes() {
        let f = Fake::microsoft(None).with_storage_cache(NOW + REFRESH_MARGIN + 1);
        assert_eq!(f.get_storage(false).map(|i| i.token), Ok("storage-old".into()));
        assert_eq!(f.refreshes.get(), 0);
        assert_eq!(f.get_storage(true).map(|i| i.token), Ok("storage-new".into()));
        assert_eq!(*f.log.borrow(), [Resource::Storage]);
    }

    #[test]
    fn a_transient_storage_failure_uses_the_cached_storage_token_while_valid_else_offline() {
        let down = || Err(AuthError::Other("token: 503".into()));
        let f = Fake::microsoft(None).with_storage_cache(NOW + 100).with_storage_refresh(down());
        assert_eq!(f.get_storage(false).map(|i| i.token), Ok("storage-old".into()));
        assert_eq!(f.last_error(), None, "a Storage failure never shows on the row");
        let f = Fake::microsoft(None).with_storage_refresh(down());
        assert_eq!(f.get_storage(false), Err(StorageDenied::Offline("token: 503".into())));
        let f = Fake::microsoft(None).with_storage_cache(NOW + 3000).with_storage_refresh(down());
        assert_eq!(f.get_storage(true), Err(StorageDenied::Offline("token: 503".into())), "never the token the service refused");
        let f = Fake::microsoft(None).with_storage_cache(NOW - 1).with_storage_refresh(down());
        assert_eq!(f.get_storage(false), Err(StorageDenied::Offline("token: 503".into())));
        let f = Fake::microsoft(None).with_storage_cache(NOW + 100);
        *f.stored.borrow_mut() = Err("keychain: locked".into());
        assert_eq!(f.get_storage(false).map(|i| i.token), Ok("storage-old".into()));
        assert_eq!((f.last_error(), f.refreshes.get()), (None, 0));
        // an unreadable ID token is transient too
        let f = Fake::microsoft(None).with_storage_refresh(Ok(Tokens { access_token: "x".into(), expires_in: 3600, refresh_token: None, id_token: Some("garbage".into()) }));
        assert!(matches!(f.get_storage(false), Err(StorageDenied::Offline(_))));
    }

    #[test]
    fn a_storage_token_from_another_email_is_never_returned() {
        let ola = "ola@example.com";
        let down = Err(AuthError::Other("token: 503".into()));
        let f = Fake::microsoft(None).with_storage_refresh(down);
        f.inner.borrow_mut().access[1] = Some(AccessToken { token: "storage-old".into(), expires_at: NOW + 3600, email: ola.into() });
        assert_eq!(f.get_storage(false), Err(StorageDenied::Offline("token: 503".into())), "not even as the fallback");
        // an ID token naming ola, or another directory, while kari is signed in
        let f = Fake::microsoft(None).with_storage_refresh(Ok(Tokens { access_token: "x".into(), expires_in: 3600, refresh_token: None, id_token: Some(ms_id_token(TENANT, ola)) }));
        assert_eq!(f.get_storage(false), Err(StorageDenied::Refused(format!("the refreshed token names {ola}"))));
        assert_eq!(f.storage_cache(), None);
        assert_eq!((f.status(), f.dead.borrow().clone()), (Status::SignedIn { name: "Name".into(), email: ME.into() }, None));
    }

    #[test]
    fn a_sign_out_during_a_storage_refresh_stores_nothing_and_writes_nothing() {
        let f = Fake::microsoft(None);
        f.sign_out_during_refresh.set(true);
        let mut t = f.storage_refresh.borrow().clone().unwrap();
        t.refresh_token = Some("rt-s2".into());
        *f.storage_refresh.borrow_mut() = Ok(t);
        assert_eq!(f.get_storage(false), Err(StorageDenied::NotSignedIn));
        assert_eq!((f.storage_cache(), kept(&f).len()), (None, 0));
    }

    #[test]
    fn a_new_sign_in_or_sign_out_drops_both_tokens() {
        let both_cached = || {
            let f = Fake::microsoft(Some(NOW + 3600)).with_storage_cache(NOW + 3600);
            assert!(f.access().is_some() && f.storage_cache().is_some());
            f
        };
        let f = both_cached();
        apply_sign_in(&mut f.inner.borrow_mut(), Ok(Signed { name: "Name".into(), email: ME.into(), refresh_token: "rt".into(), id_token: ("idt".into(), NOW + 3600) }));
        assert_eq!(f.inner.borrow().access, [None, None]);
        let f = both_cached();
        apply_sign_in(&mut f.inner.borrow_mut(), Err("nope".into()));
        assert_eq!(f.inner.borrow().access, [None, None]);
        let f = both_cached();
        block_on(f.needs_sign_in(ME, f.session(), "dead".into()));
        assert_eq!(f.inner.borrow().access, [None, None], "a dead session takes both");
        let f = both_cached();
        let f = f.with_status(Status::SignedOut);
        assert_eq!(f.get(false), Err(AccessDenied::NotSignedIn));
        assert_eq!(f.inner.borrow().access, [None, None], "a look at a row that is not SignedIn drops both");
        let f = both_cached();
        assert!(begin_sign_out(&mut f.inner.borrow_mut()).is_some());
        assert_eq!(f.get_storage(false), Err(StorageDenied::NotSignedIn));
        assert_eq!(f.inner.borrow().access, [None, None]);
    }

    #[test]
    fn a_storage_refresh_does_not_clear_the_rows_error_and_an_ai_refresh_does() {
        let f = Fake::microsoft(None);
        f.inner.borrow_mut().last_error = Some("earlier".into());
        assert!(f.get_storage(false).is_ok());
        assert_eq!(f.last_error(), Some("earlier".into()));
        assert!(f.get(false).is_ok());
        assert_eq!(f.last_error(), None);
    }

    /// The call site passes the mode, never a literal: `true` would read the Cloud item in the full build.
    #[test]
    fn access_token_passes_the_mode_not_a_literal() {
        assert_eq!(include_str!("access.rs").matches(concat!("access_gate, direct_mode", "::on(), force")).count(), 1);
    }

    #[test]
    fn debug_never_prints_a_token() {
        let t = AccessToken { token: "s3cret-at".into(), expires_at: 1, email: "t@x".into() };
        let i = Issued { token: "s3cret-at".into(), email: "t@x".into(), session: 0 };
        assert!(!format!("{t:?}{i:?}").contains("s3cret-at"));
    }

    /// Disconnect never revokes: a Google revoke is project-wide and would kill the calendar's grant too.
    #[test]
    fn access_never_revokes() {
        assert_eq!(include_str!("access.rs").matches(concat!("rev", "oke(")).count(), 0);
    }
}
