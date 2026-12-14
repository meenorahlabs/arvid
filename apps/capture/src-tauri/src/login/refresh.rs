//! The ID token a call needs (`ensure_id_token`), decided from one small trait
//! so the table is unit-tested without a keychain, a network or an AppHandle.
//! Plainly: signed out → no token (the request goes without a bearer); a token
//! that expires more than `REFRESH_MARGIN` from now → that token; else refresh
//! from the keychain's refresh token, re-check the claims, and store the new
//! token only if the row is still SignedIn under the same email (the stale-
//! write guard, the calendar's `is_current`). A dead refresh token is
//! NeedsSignIn with the reason and the item deleted; a network failure keeps
//! the old token while it is valid, else `offline`. No background refresh
//! thread: refresh happens when a call needs it.
//!
//! This is the ID-token path of `spec_fetch` (the design-spec module, a full-build file in server mode). A Microsoft
//! sign-in gets no token here and never refreshes, so this path keeps no rotated refresh token (Google sends none).
//! Entra's rotation is kept by `access.rs`; a provider that rotates and reached this path would have to keep it the
//! same way, behind the gate.

use tauri::{AppHandle, Manager};

use super::gate::{self, Keychain};
use super::secrets::{self, StoredLogin};
use super::setup::LoginProvider;
use super::status::{emit_status, Status};
use super::{LoginInner, LoginState, NO_SETUP, REFRESH_MARGIN};
use crate::calendar::{lock, now_unix};
use crate::oauth::{self, claims_of, AuthError, IdClaims, Tokens};

/// Why a call cannot go as the person: the module shows one of two messages.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Denied {
    /// The refresh token is dead, or there is none: "Sign in again — your session expired".
    NeedsSignIn,
    /// A transient failure with no valid token to fall back on: "Offline — can't refresh your sign-in".
    Offline(String),
}

/// The sign-in's outside dependencies. `stored` and `refresh` block (the keychain, the network): the app calls
/// `ensure_id_token` on the runtime's blocking pool.
pub(crate) trait TokenSource {
    fn now(&self) -> i64;
    /// The row as it is now: the status and the in-memory token.
    fn current(&self) -> (Status, Option<(String, i64)>);
    fn stored(&self) -> Result<Option<StoredLogin>, String>;
    /// The provider of the setup in force, if there is one.
    fn provider(&self) -> Option<LoginProvider>;
    fn refresh(&self, refresh_token: &str) -> Result<Tokens, AuthError>;
    /// The account a refreshed ID token may name — (name, email) — or why not: the setup's pin.
    fn accept(&self, claims: &IdClaims) -> Result<(String, String), String>;
    /// Keep a fresh token — only if the row is still SignedIn under `email`. Returns whether it was kept.
    fn store(&self, email: &str, token: (String, i64)) -> bool;
    /// The refresh token is dead: NeedsSignIn with the reason, the keychain item deleted, the row emitted — only if
    /// the row is still SignedIn under `email`; a sign-out (or a newer sign-in) meanwhile changes and deletes nothing.
    fn needs_sign_in(&self, email: &str, reason: String);
    /// A transient failure, shown on the row — only if the row is still SignedIn under `email`.
    fn set_last_error(&self, email: &str, msg: String);
}

/// Is the row still the sign-in a refresh started under? A sign-out (or a new sign-in under another account)
/// while the network call was in flight makes the answer stale: the token is dropped, never written back.
pub(crate) fn is_current(status: &Status, email: &str) -> bool {
    matches!(status, Status::SignedIn { email: e, .. } if e == email)
}

pub(crate) fn ensure_id_token<S: TokenSource>(s: &S, force: bool) -> Result<Option<String>, Denied> {
    // Entra rotates its refresh tokens and this path cannot keep the new one, so a Microsoft sign-in sends no bearer here.
    if s.provider().is_some_and(|p| !p.serves_id_token()) {
        return Ok(None);
    }
    let (status, token) = s.current();
    let email = match status {
        Status::SignedIn { email, .. } => email,
        Status::NeedsSignIn { .. } => return Err(Denied::NeedsSignIn),
        _ => return Ok(None),
    };
    let now = s.now();
    if !force {
        if let Some((t, exp)) = &token {
            if exp - now > REFRESH_MARGIN {
                return Ok(Some(t.clone()));
            }
        }
    }
    // The old token covers a transient failure while it is valid — never on a forced refresh: the service refused that token.
    let fallback = if force { None } else { token.filter(|(_, exp)| *exp > now).map(|(t, _)| t) };
    let stored = match s.stored() {
        Ok(Some(st)) => st,
        Ok(None) => {
            s.needs_sign_in(&email, "no saved sign-in in the keychain".into());
            return Err(Denied::NeedsSignIn);
        }
        Err(e) => return offline(s, &email, e, fallback),
    };
    let tokens = match s.refresh(&stored.refresh_token) {
        Ok(t) => t,
        Err(AuthError::InvalidGrant(d)) => {
            s.needs_sign_in(&email, format!("invalid_grant: {d}"));
            return Err(Denied::NeedsSignIn);
        }
        Err(AuthError::ClientRejected(m)) => {
            s.needs_sign_in(&email, format!("the OAuth client was rejected: {m}"));
            return Err(Denied::NeedsSignIn);
        }
        Err(AuthError::Other(m)) => return offline(s, &email, m, fallback),
    };
    let Some(id_token) = tokens.id_token else { return offline(s, &email, "no id_token on refresh".into(), fallback) };
    let claims = match claims_of(&id_token) {
        Ok(c) => c,
        Err(e) => return offline(s, &email, e, fallback),
    };
    let refreshed_email = match s.accept(&claims) {
        Ok((_, e)) => e,
        Err(e) => {
            s.needs_sign_in(&email, e);
            return Err(Denied::NeedsSignIn);
        }
    };
    if refreshed_email != email {   // Google answered for another account than the one signed in
        s.needs_sign_in(&email, format!("the refreshed token names {refreshed_email}"));
        return Err(Denied::NeedsSignIn);
    }
    if !s.store(&email, (id_token.clone(), claims.exp)) {
        return Ok(None);   // a sign-out meanwhile won: the token is dropped, the request goes without a bearer
    }
    Ok(Some(id_token))
}

fn offline<S: TokenSource>(s: &S, email: &str, msg: String, fallback: Option<String>) -> Result<Option<String>, Denied> {
    s.set_last_error(email, msg.clone());
    match fallback {
        Some(t) => Ok(Some(t)),
        None => Err(Denied::Offline(msg)),
    }
}

/// Keep a fresh token — only if the row is still SignedIn under `email`; else `inner` is left as it was.
pub(crate) fn apply_token(i: &mut LoginInner, email: &str, token: (String, i64)) -> bool {
    if !is_current(&i.status, email) {
        return false;
    }
    i.id_token = Some(token);
    i.last_error = None;
    true
}

/// The refresh token is dead: NeedsSignIn with the reason — only if the row is still SignedIn under `email`;
/// else `inner` is left as it was (and the caller deletes nothing from the keychain).
pub(crate) fn apply_needs_sign_in(i: &mut LoginInner, email: &str, reason: String) -> bool {
    if !is_current(&i.status, email) {
        return false;
    }
    i.status = Status::NeedsSignIn { email: email.into(), reason };
    i.id_token = None;
    i.last_error = None;
    true
}

/// `apply_needs_sign_in`, and on success the provider of the setup in force under the same lock: the keychain delete
/// that follows takes that provider, so a setup swapped meanwhile cannot redirect it.
pub(crate) fn apply_needs_sign_in_for(i: &mut LoginInner, email: &str, reason: String) -> Option<super::gate::Doomed> {
    apply_needs_sign_in(i, email, reason).then(|| i.doomed())
}

/// Show a transient failure — only if the row is still SignedIn under `email`; else `inner` is left as it was.
pub(crate) fn apply_last_error(i: &mut LoginInner, email: &str, msg: String) -> bool {
    if !is_current(&i.status, email) {
        return false;
    }
    i.last_error = Some(msg);
    true
}

/// The app's source: the managed state, the keychain, Google.
pub(crate) struct AppSource {
    app: AppHandle,
}

impl AppSource {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
    /// The managed state as a plain borrow (`State::inner`), so a lock guard taken through it is not tied to a
    /// temporary `State` value (E0716 otherwise).
    fn state(&self) -> &LoginState {
        self.app.state::<LoginState>().inner()
    }
}

impl TokenSource for AppSource {
    fn now(&self) -> i64 {
        now_unix()
    }
    fn current(&self) -> (Status, Option<(String, i64)>) {
        let i = lock(&self.state().inner);
        (i.status.clone(), i.id_token.clone())
    }
    fn provider(&self) -> Option<LoginProvider> {
        lock(&self.state().inner).provider()
    }
    fn stored(&self) -> Result<Option<StoredLogin>, String> {
        let provider = lock(&self.state().inner).provider().ok_or_else(|| NO_SETUP.to_string())?;
        secrets::read(provider)
    }
    fn refresh(&self, refresh_token: &str) -> Result<Tokens, AuthError> {
        let setup = lock(&self.state().inner).setup.clone().ok_or_else(|| AuthError::ClientRejected("no OAuth client in this build".into()))?;
        tauri::async_runtime::block_on(oauth::refresh(&oauth::http_client(), &setup.config, &setup.client, refresh_token))
    }
    fn accept(&self, claims: &IdClaims) -> Result<(String, String), String> {
        let setup = lock(&self.state().inner).setup.clone().ok_or_else(|| NO_SETUP.to_string())?;
        setup.accept(claims)
    }
    fn store(&self, email: &str, token: (String, i64)) -> bool {
        let kept = apply_token(&mut lock(&self.state().inner), email, token);
        if kept {
            emit_status(&self.app);   // after the lock is released: the row drops a stale "Last error"
        }
        kept
    }
    fn needs_sign_in(&self, email: &str, reason: String) {
        let Some(doomed) = apply_needs_sign_in_for(&mut lock(&self.state().inner), email, reason) else {
            return;   // the row moved on: leave the status and the newer keychain item alone
        };
        let deleted = gate::delete(&self.state().secrets_gate, &self.state().inner, &Keychain, doomed);   // never under the lock, behind the gate
        if let Err(e) = deleted {
            lock(&self.state().inner).last_error = Some(e);
        }
        emit_status(&self.app);
    }
    fn set_last_error(&self, email: &str, msg: String) {
        if apply_last_error(&mut lock(&self.state().inner), email, msg) {
            emit_status(&self.app);
        }
    }
}

#[cfg(test)]
pub(crate) mod fixtures {
    use std::cell::{Cell, RefCell};

    use super::*;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine;

    /// A three-segment token whose payload is `payload`; the reader checks no signature.
    pub fn jwt(payload: &str) -> String {
        format!("eyJhbGciOiJSUzI1NiJ9.{}.sig", URL_SAFE_NO_PAD.encode(payload))
    }

    pub fn id_token_for(email: &str, exp: i64) -> String {
        jwt(&format!(r#"{{"iss":"https://accounts.google.com","aud":"cid","sub":"103","exp":{exp},"email":"{email}","email_verified":true,"hd":"example.com","name":"Kari"}}"#))
    }

    pub const ME: &str = "kari@example.com";

    /// A sign-in with every dependency scripted and every effect recorded.
    pub struct Fake {
        pub now: i64,
        pub status: RefCell<Status>,
        pub token: RefCell<Option<(String, i64)>>,
        pub stored: RefCell<Result<Option<StoredLogin>, String>>,
        pub refresh: RefCell<Result<Tokens, AuthError>>,
        pub refreshes: Cell<u32>,
        /// Simulates a sign-out that finishes while the refresh call is in flight.
        pub sign_out_during_refresh: Cell<bool>,
        pub needs_sign_in: RefCell<Option<(String, String)>>,
        pub last_error: RefCell<Option<String>>,
        pub provider: Cell<Option<LoginProvider>>,
    }

    impl Fake {
        /// Signed in as ME with a token expiring at `exp`; a refresh answers with a fresh token "new" valid for an hour.
        pub fn signed_in(now: i64, exp: i64) -> Self {
            Self {
                now,
                status: RefCell::new(Status::SignedIn { name: "Kari".into(), email: ME.into() }),
                token: RefCell::new(Some(("old".into(), exp))),
                stored: RefCell::new(Ok(Some(StoredLogin { email: ME.into(), name: "Kari".into(), refresh_token: "rt".into(), id: None, company: None }))),
                refresh: RefCell::new(Ok(Tokens { access_token: "at".into(), expires_in: 3600, refresh_token: None, id_token: Some(id_token_for(ME, now + 3600)) })),
                refreshes: Cell::new(0),
                sign_out_during_refresh: Cell::new(false),
                needs_sign_in: RefCell::new(None),
                last_error: RefCell::new(None),
                provider: Cell::new(Some(crate::login::setup::test_setup().provider)),
            }
        }
        pub fn signed_out() -> Self {
            let f = Self::signed_in(1000, 0);
            *f.status.borrow_mut() = Status::SignedOut;
            *f.token.borrow_mut() = None;
            f
        }
        pub fn with_refresh(self, r: Result<Tokens, AuthError>) -> Self {
            *self.refresh.borrow_mut() = r;
            self
        }
        /// Scripts the refresh's answer: `id_token` when given, else a 200 without one.
        pub fn answering(self, id_token: Option<String>) -> Self {
            self.with_refresh(Ok(Tokens { access_token: "at".into(), expires_in: 3600, refresh_token: None, id_token }))
        }
    }

    impl TokenSource for Fake {
        fn now(&self) -> i64 {
            self.now
        }
        fn current(&self) -> (Status, Option<(String, i64)>) {
            (self.status.borrow().clone(), self.token.borrow().clone())
        }
        fn stored(&self) -> Result<Option<StoredLogin>, String> {
            self.stored.borrow().clone()
        }
        fn provider(&self) -> Option<LoginProvider> {
            self.provider.get()
        }
        fn accept(&self, claims: &IdClaims) -> Result<(String, String), String> {
            crate::login::setup::accept_google(claims, "example.com")
        }
        fn refresh(&self, refresh_token: &str) -> Result<Tokens, AuthError> {
            assert_eq!(refresh_token, "rt", "the keychain's refresh token is the one sent");
            self.refreshes.set(self.refreshes.get() + 1);
            if self.sign_out_during_refresh.get() {
                *self.status.borrow_mut() = Status::SignedOut;
                *self.token.borrow_mut() = None;
            }
            self.refresh.borrow().clone()
        }
        fn store(&self, email: &str, token: (String, i64)) -> bool {
            if !is_current(&self.status.borrow(), email) {
                return false;
            }
            *self.token.borrow_mut() = Some(token);
            *self.last_error.borrow_mut() = None;
            true
        }
        fn needs_sign_in(&self, email: &str, reason: String) {
            if !is_current(&self.status.borrow(), email) {
                return;
            }
            *self.status.borrow_mut() = Status::NeedsSignIn { email: email.into(), reason: reason.clone() };
            *self.token.borrow_mut() = None;
            *self.stored.borrow_mut() = Ok(None);   // the item is deleted
            *self.needs_sign_in.borrow_mut() = Some((email.into(), reason));
        }
        fn set_last_error(&self, email: &str, msg: String) {
            if !is_current(&self.status.borrow(), email) {
                return;
            }
            *self.last_error.borrow_mut() = Some(msg);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fixtures::*;
    use super::*;

    /// A row that moved on (signed out, or signed in under another account) refuses every write-back and stays as it was.
    fn rows_that_moved_on() -> Vec<LoginInner> {
        [Status::SignedOut, Status::SignedIn { name: "Other".into(), email: "other@example.com".into() }]
            .into_iter()
            .map(|status| LoginInner { status, id_token: Some(("tok".into(), 7)), last_error: Some("e".into()), ..LoginInner::default() })
            .collect()
    }

    fn current_row() -> LoginInner {
        LoginInner {
            status: Status::SignedIn { name: "Kari".into(), email: ME.into() },
            id_token: Some(("old".into(), 1)),
            last_error: Some("e".into()),
            ..LoginInner::default()
        }
    }

    fn unchanged(i: &LoginInner, before: &LoginInner) -> bool {
        i.status == before.status && i.id_token == before.id_token && i.last_error == before.last_error
    }

    #[test]
    fn apply_token_writes_only_to_the_current_row() {
        for mut i in rows_that_moved_on() {
            let before = LoginInner { status: i.status.clone(), id_token: i.id_token.clone(), last_error: i.last_error.clone(), ..LoginInner::default() };
            assert!(!apply_token(&mut i, ME, ("new".into(), 9)));
            assert!(unchanged(&i, &before));
        }
        let mut i = current_row();
        assert!(apply_token(&mut i, ME, ("new".into(), 9)));
        assert_eq!(i.id_token, Some(("new".into(), 9)));
        assert_eq!(i.last_error, None);
    }

    #[test]
    fn apply_needs_sign_in_marks_only_the_current_row() {
        for mut i in rows_that_moved_on() {
            let before = LoginInner { status: i.status.clone(), id_token: i.id_token.clone(), last_error: i.last_error.clone(), ..LoginInner::default() };
            assert!(!apply_needs_sign_in(&mut i, ME, "r".into()));
            assert!(unchanged(&i, &before));
        }
        let mut i = current_row();
        assert!(apply_needs_sign_in(&mut i, ME, "r".into()));
        assert_eq!(i.status, Status::NeedsSignIn { email: ME.into(), reason: "r".into() });
        assert_eq!((i.id_token.clone(), i.last_error.clone()), (None, None));
    }

    #[test]
    fn a_dead_id_token_session_hands_back_the_provider_under_the_same_lock() {
        let mut i = LoginInner { setup: Some(crate::login::setup::test_setup()), ..current_row() };
        assert_eq!(apply_needs_sign_in_for(&mut i, ME, "r".into()), Some(crate::login::gate::Doomed { provider: Some(crate::login::setup::LoginProvider::Google), persisted: 0 }));
        assert_eq!(apply_needs_sign_in_for(&mut i, ME, "r".into()), None, "already NeedsSignIn: nothing applied, nothing to delete");
    }

    #[test]
    fn apply_last_error_sets_only_on_the_current_row() {
        for mut i in rows_that_moved_on() {
            let before = LoginInner { status: i.status.clone(), id_token: i.id_token.clone(), last_error: i.last_error.clone(), ..LoginInner::default() };
            assert!(!apply_last_error(&mut i, ME, "boom".into()));
            assert!(unchanged(&i, &before));
        }
        let mut i = current_row();
        assert!(apply_last_error(&mut i, ME, "boom".into()));
        assert_eq!(i.last_error, Some("boom".into()));
        assert_eq!(i.id_token, Some(("old".into(), 1)), "the token is kept");
    }

    #[test]
    fn signed_out_means_no_bearer_and_no_refresh() {
        let f = Fake::signed_out();
        assert_eq!(ensure_id_token(&f, false), Ok(None));
        assert_eq!(f.refreshes.get(), 0);
        for s in [Status::Unavailable, Status::Loading, Status::SigningIn] {
            *f.status.borrow_mut() = s;
            assert_eq!(ensure_id_token(&f, false), Ok(None));
        }
        *f.status.borrow_mut() = Status::NeedsSignIn { email: ME.into(), reason: "r".into() };
        assert_eq!(ensure_id_token(&f, false), Err(Denied::NeedsSignIn), "a dead sign-in asks to sign in again, it does not send a bare request");
    }

    #[test]
    fn a_microsoft_sign_in_gets_no_id_token_and_never_refreshes() {
        // Made-up person; the fake's refresh would count, and the keychain read would show as a changed `stored`.
        let who = "kari@example.com";
        for (now, exp, force) in [(1000, 1000, false), (1000, 9000, false), (1000, 1000, true)] {
            let f = Fake::signed_in(now, exp);
            f.provider.set(Some(LoginProvider::Microsoft));
            *f.status.borrow_mut() = Status::SignedIn { name: "Kari".into(), email: who.into() };
            *f.stored.borrow_mut() = Err("the keychain must not be read".into());
            assert_eq!(ensure_id_token(&f, force), Ok(None));
            assert_eq!(f.refreshes.get(), 0, "Entra's rotated refresh token cannot be kept on this path");
            assert_eq!(*f.needs_sign_in.borrow(), None);
            assert_eq!(*f.last_error.borrow(), None);
        }
    }

    #[test]
    fn a_fresh_token_is_returned_and_an_expiring_one_is_refreshed() {
        let f = Fake::signed_in(1000, 1000 + REFRESH_MARGIN + 1);
        assert_eq!(ensure_id_token(&f, false), Ok(Some("old".into())));
        assert_eq!(f.refreshes.get(), 0);
        let f = Fake::signed_in(1000, 1000 + REFRESH_MARGIN);
        let new = ensure_id_token(&f, false).unwrap().unwrap();
        assert_eq!(new, id_token_for(ME, 1000 + 3600));
        assert_eq!(f.refreshes.get(), 1);
        assert_eq!(f.token.borrow().as_ref().map(|(_, exp)| *exp), Some(1000 + 3600), "stored with the token's own exp");
        assert_eq!(*f.last_error.borrow(), None);
        let f = Fake::signed_in(1000, 9000);
        assert!(ensure_id_token(&f, true).is_ok() && f.refreshes.get() == 1, "force refreshes a fresh token (the 401 retry)");
    }

    #[test]
    fn a_dead_refresh_token_is_needs_sign_in_with_the_reason_and_the_item_deleted() {
        let f = Fake::signed_in(1000, 1000).with_refresh(Err(AuthError::InvalidGrant("Token has been expired or revoked.".into())));
        assert_eq!(ensure_id_token(&f, false), Err(Denied::NeedsSignIn));
        assert_eq!(*f.needs_sign_in.borrow(), Some((ME.into(), "invalid_grant: Token has been expired or revoked.".into())));
        assert_eq!(*f.stored.borrow(), Ok(None));
        let f = Fake::signed_in(1000, 1000).with_refresh(Err(AuthError::ClientRejected("deleted_client".into())));
        assert_eq!(ensure_id_token(&f, false), Err(Denied::NeedsSignIn));
        assert!(f.needs_sign_in.borrow().as_ref().unwrap().1.starts_with("the OAuth client was rejected"));
        let f = Fake::signed_in(1000, 1000);
        *f.stored.borrow_mut() = Ok(None);
        assert_eq!(ensure_id_token(&f, false), Err(Denied::NeedsSignIn));
        assert_eq!(f.needs_sign_in.borrow().as_ref().unwrap().1, "no saved sign-in in the keychain");
    }

    #[test]
    fn a_transient_failure_uses_the_old_token_while_valid_else_offline() {
        let f = Fake::signed_in(1000, 1100).with_refresh(Err(AuthError::Other("token: 503".into())));
        assert_eq!(ensure_id_token(&f, false), Ok(Some("old".into())), "inside the margin but not expired: the old token still works");
        assert_eq!(*f.last_error.borrow(), Some("token: 503".into()));
        assert!(matches!(*f.status.borrow(), Status::SignedIn { .. }), "status unchanged");
        let f = Fake::signed_in(1000, 999).with_refresh(Err(AuthError::Other("token: 503".into())));
        assert_eq!(ensure_id_token(&f, false), Err(Denied::Offline("token: 503".into())));
        assert_eq!(*f.last_error.borrow(), Some("token: 503".into()));
        let f = Fake::signed_in(1000, 999).answering(None);
        assert_eq!(ensure_id_token(&f, false), Err(Denied::Offline("no id_token on refresh".into())));
        let f = Fake::signed_in(1000, 1100).answering(None);
        assert_eq!(ensure_id_token(&f, false), Ok(Some("old".into())));
        let f = Fake::signed_in(1000, 999);
        *f.stored.borrow_mut() = Err("keychain: locked".into());
        assert_eq!(ensure_id_token(&f, false), Err(Denied::Offline("keychain: locked".into())), "a keychain read error is transient, as the calendar treats it");
        assert_eq!(f.refreshes.get(), 0);
        let f = Fake::signed_in(1000, 1100);
        *f.stored.borrow_mut() = Err("keychain: locked".into());
        assert_eq!(ensure_id_token(&f, false), Ok(Some("old".into())), "a keychain read error while the token is still valid keeps that token");
        let f = Fake::signed_in(1000, 9000).with_refresh(Err(AuthError::Other("token: 503".into())));
        assert_eq!(ensure_id_token(&f, true), Err(Denied::Offline("token: 503".into())), "a forced refresh never falls back to the token the service refused");
    }

    #[test]
    fn a_sign_out_during_the_refresh_wins_and_the_new_token_is_dropped() {
        let f = Fake::signed_in(1000, 1000);
        f.sign_out_during_refresh.set(true);
        assert_eq!(ensure_id_token(&f, false), Ok(None), "the request goes without a bearer");
        assert_eq!(*f.token.borrow(), None, "not stored");
        assert_eq!(*f.status.borrow(), Status::SignedOut);
    }

    /// A sign-out during the refresh followed by a dead refresh token: the table still answers `NeedsSignIn`, but
    /// the row stays SignedOut and the stored item (which a newer sign-in may own) is untouched.
    #[test]
    fn a_dead_refresh_token_after_a_sign_out_changes_nothing() {
        let f = Fake::signed_in(1000, 1000).with_refresh(Err(AuthError::InvalidGrant("revoked".into())));
        f.sign_out_during_refresh.set(true);
        assert_eq!(ensure_id_token(&f, false), Err(Denied::NeedsSignIn));
        assert_eq!(*f.status.borrow(), Status::SignedOut);
        assert_eq!(*f.needs_sign_in.borrow(), None);
        assert!(matches!(*f.stored.borrow(), Ok(Some(_))), "the keychain item is not deleted");
    }

    /// Google answered for another account than the one signed in, or one that fails the domain pin: the token is
    /// neither stored nor used, the row asks to sign in again and the item is deleted.
    #[test]
    fn a_refreshed_token_for_another_account_is_neither_used_nor_stored() {
        let f = Fake::signed_in(1000, 1000).answering(Some(id_token_for("other@example.com", 5000)));
        assert_eq!(ensure_id_token(&f, false), Err(Denied::NeedsSignIn));
        assert_eq!(*f.token.borrow(), None);
        assert_eq!(f.needs_sign_in.borrow().as_ref().unwrap().1, "the refreshed token names other@example.com");
        let gmail = jwt(r#"{"iss":"https://accounts.google.com","aud":"cid","sub":"7","exp":5000,"email":"x@gmail.com","email_verified":true}"#);
        let f = Fake::signed_in(1000, 1000).answering(Some(gmail));
        assert_eq!(ensure_id_token(&f, false), Err(Denied::NeedsSignIn), "a token that fails the domain pin is a sign-in to redo");
        assert_eq!(f.needs_sign_in.borrow().as_ref().unwrap().1, "Use your example.com account");
    }
}
