//! The sign-in, on its own thread (macOS and Windows): bind the loopback with the login's
//! two pages, open the provider's consent page in the system browser, wait for the
//! redirect (`oauth::loopback` ignores anything else that knocks), exchange the
//! code, then read the account from the ID token's claims — no API call — and
//! pin it (`LoginSetup::accept`: Google's domain or Microsoft's directory). Cancel = `LoginState::cancel`, set by
//! `login_cancel` or a sign-out while signing in. Every way out lands on the
//! row: a failure is a `last_error` on a SignedOut row, never silence; a Cancel
//! is the person's choice and leaves no error. On failure nothing is stored and
//! nothing is revoked.

#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::time::{Duration, Instant};

#[cfg(any(target_os = "macos", target_os = "windows"))]
use tauri::{AppHandle, Manager};

#[cfg(any(target_os = "macos", target_os = "windows"))]
use super::gate::{self, Keychain};
use super::owner::owner_of_token;
use super::setup::LoginProvider;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use super::setup::LoginSetup;
use super::status::{emit_status, Status};
use super::{LoginInner, LoginState};
use crate::oauth::{self, loopback::{Loopback, Pages, CANCELLED}, AuthError};
use crate::panel;

#[cfg(any(target_os = "macos", target_os = "windows"))]
const SIGN_IN_DEADLINE: Duration = Duration::from_secs(300);

pub(crate) const LOGIN_PAGES: Pages = Pages {
    done: "<!doctype html><meta charset=utf-8><title>Arvid</title><body style=\"font:15px -apple-system,sans-serif;padding:40px\">You're signed in to Arvid. You can close this tab and go back to Arvid.</body>",
    denied: "<!doctype html><meta charset=utf-8><title>Arvid</title><body style=\"font:15px -apple-system,sans-serif;padding:40px\">Arvid was not signed in. You can close this tab.</body>",
};

/// What the row says of a refused code or client, in the provider's own name.
pub(crate) fn auth_failure(provider: LoginProvider, e: AuthError) -> String {
    match e {
        AuthError::InvalidGrant(d) => match provider.one_line(d) {
            d if d.is_empty() => format!("{} refused the code", provider.name()),
            d => format!("{} refused the code: {d}", provider.name()),
        },
        AuthError::ClientRejected(m) => format!("the OAuth client was rejected: {}", provider.one_line(m)),
        AuthError::Other(m) => m,
    }
}

/// A token the provider should have sent and did not.
pub(crate) fn sent_no(provider: LoginProvider, what: &str) -> String {
    format!("{} sent no {what}", provider.name())
}

/// What a finished sign-in hands the row.
pub(crate) struct Signed {
    pub name: String,
    pub email: String,
    pub refresh_token: String,
    /// The ID token and its own `exp`.
    pub id_token: (String, i64),
}

/// The reducer (pure, tested): a success is SignedIn with the ID token in memory; any outcome drops the cached Vertex
/// access token, which never outlives the sign-in it was issued under; a failure is SignedOut with the
/// reason — except a Cancel, which leaves no error.
pub(crate) fn apply_sign_in(i: &mut LoginInner, outcome: Result<Signed, String>) {
    i.session = i.session.wrapping_add(1);
    match outcome {
        Ok(s) => {
            i.owner = i.provider().map(|p| owner_of_token(p, &s.id_token.0, &s.email));
            i.status = Status::SignedIn { name: s.name, email: s.email };
            i.id_token = Some(s.id_token);
            i.access = [None, None];
            i.last_error = None;
        }
        Err(e) => {
            i.owner = None;
            i.status = Status::SignedOut;
            i.id_token = None;
            i.access = [None, None];
            i.last_error = (e != CANCELLED).then_some(e);
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) fn spawn_sign_in(app: AppHandle, setup: LoginSetup, turn: super::browser::BrowserTurn) {
    std::thread::Builder::new()
        .name("login-signin".into())
        .spawn(move || {
            let _turn = turn;   // the browser is this sign-in's until the thread ends
            let outcome = run_sign_in(&app, &setup);
            finish_sign_in(&app, setup.provider, outcome);
        })
        .expect("spawn the login-signin thread");
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn run_sign_in(app: &AppHandle, setup: &LoginSetup) -> Result<Signed, String> {
    use tauri_plugin_opener::OpenerExt;
    let lb = Loopback::bind(LOGIN_PAGES)?;
    let redirect_uri = lb.redirect_uri();
    let mut random = [0u8; 64];
    oauth::fill_random(&mut random)?;
    let verifier = oauth::verifier_from(random[..32].try_into().expect("32 bytes"));
    let state = oauth::verifier_from(random[32..].try_into().expect("32 bytes"));
    let url = oauth::auth_url(&setup.config, &setup.client.client_id, &redirect_uri, &oauth::challenge_for(&verifier), &state);
    app.opener().open_url(url, None::<&str>).map_err(|e| format!("browser: {e}"))?;

    let cancel = &app.state::<LoginState>().cancel;
    let code = lb.wait_for_code(&state, cancel, Instant::now() + SIGN_IN_DEADLINE)?;
    let http = oauth::http_client();
    let tokens = tauri::async_runtime::block_on(oauth::exchange_code(&http, &setup.config, &setup.client, &code, &verifier, &redirect_uri)).map_err(|e| auth_failure(setup.provider, e))?;
    let refresh_token = tokens.refresh_token.ok_or_else(|| sent_no(setup.provider, "refresh token"))?;
    let id_token = tokens.id_token.ok_or_else(|| sent_no(setup.provider, "ID token"))?;
    let claims = oauth::claims_of(&id_token)?;
    let (name, email) = setup.accept(&claims)?;
    Ok(Signed { name, email, refresh_token, id_token: (id_token, claims.exp) })
}

/// Settles the row. The keychain write comes first and holds no `inner` lock: a prompt must not hold up
/// `login_status_get` on the main thread. Write and row sit behind the secrets gate, so a refresh's rotation write in
/// flight finishes first and a late one finds the new sign-in. On success the browser is in front; bring Arvid back.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn finish_sign_in(app: &AppHandle, provider: LoginProvider, outcome: Result<Signed, String>) {
    let signed_in = {
        let state = app.state::<LoginState>();
        gate::persist_sign_in(&state.secrets_gate, &state.inner, &Keychain, provider, outcome)
    };
    emit_status(app);
    if signed_in {
        let h = app.clone();
        let _ = app.run_on_main_thread(move || panel::show_main(&h));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::login::access::AccessToken;
    use crate::login::refresh::fixtures::ME;
    use crate::login::setup::accept_google;
    use crate::oauth::IdClaims;

    /// A Google pin as a table: one made-up domain through Google's rule (`accept_google`, which every Google setup uses
    /// with its own domain).
    fn accept_claims(c: &IdClaims) -> Result<(String, String), String> {
        accept_google(c, "example.com")
    }

    fn claims(email: Option<&str>, verified: bool, hd: Option<&str>, name: Option<&str>) -> IdClaims {
        IdClaims { sub: "103".into(), iss: "https://accounts.google.com".into(), aud: "cid".into(), exp: 1, email: email.map(String::from), email_verified: verified, hd: hd.map(String::from), name: name.map(String::from), tid: None, oid: None, preferred_username: None }
    }

    #[test]
    fn accept_claims_table() {
        assert_eq!(accept_claims(&claims(Some("kari@example.com"), true, Some("example.com"), Some("Kari"))), Ok(("Kari".into(), "kari@example.com".into())));
        assert_eq!(accept_claims(&claims(Some("kari@example.com"), true, Some("example.com"), None)), Ok(("kari@example.com".into(), "kari@example.com".into())), "no name: the address stands in");
        assert_eq!(accept_claims(&claims(Some("x@gmail.com"), true, None, Some("X"))), Err("Use your example.com account".into()), "hd missing: a personal account");
        assert_eq!(accept_claims(&claims(Some("x@other.com"), true, Some("other.com"), Some("X"))), Err("Use your example.com account".into()), "hd other: another Workspace");
        assert_eq!(accept_claims(&claims(Some("kari@example.com"), false, Some("example.com"), Some("Kari"))), Err("Use your example.com account".into()), "email_verified false");
        assert_eq!(accept_claims(&claims(None, true, Some("example.com"), Some("Kari"))), Err("the ID token carries no email".into()));
    }

    #[test]
    fn the_sign_in_outcome_lands_on_the_row_and_a_cancel_leaves_no_error() {
        let mut i = LoginInner { status: Status::SigningIn, ..LoginInner::default() };
        apply_sign_in(&mut i, Ok(Signed { name: "Kari".into(), email: "kari@example.com".into(), refresh_token: "rt".into(), id_token: ("idt".into(), 99) }));
        assert_eq!(i.status, Status::SignedIn { name: "Kari".into(), email: "kari@example.com".into() });
        assert_eq!(i.id_token, Some(("idt".into(), 99)));
        assert_eq!(i.last_error, None);
        let mut i = LoginInner { status: Status::SigningIn, id_token: Some(("old".into(), 1)), ..LoginInner::default() };
        apply_sign_in(&mut i, Err("Use your example.com account".into()));
        assert_eq!((i.status.clone(), i.id_token.clone(), i.last_error.clone()), (Status::SignedOut, None, Some("Use your example.com account".into())));
        apply_sign_in(&mut i, Err(CANCELLED.into()));
        assert_eq!((i.status.clone(), i.last_error.clone()), (Status::SignedOut, None), "a Cancel is the person's choice, not an error");
    }

    /// `run_sign_in` is macOS thread code no test runs: the setup tests alone would stay green if it named a config
    /// directly, so the source is pinned.
    #[test]
    fn the_sign_in_thread_takes_its_config_client_and_pin_from_the_setup() {
        let prod = include_str!("sign_in.rs").split("#[cfg(test)]\nmod tests").next().unwrap();
        assert_eq!(prod.matches("&setup.config").count(), 2, "the auth URL and the code exchange both use setup.config");
        assert_eq!(prod.matches("&setup.client,").count(), 1, "the exchange uses setup.client");
        assert_eq!(prod.matches("setup.accept(&claims)").count(), 1, "the pin is the setup's");
        let bare = prod.replace("SIGN_IN_DEADLINE", "");
        for named in ["sign_in_config", "SIGN_IN", "sign_in_direct", "sign_in_server", "accept_claims(", "accept_google", "direct_mode", "crate::google"] {
            assert_eq!(bare.matches(named).count(), 0, "sign_in.rs names {named}: the setup chooses, not this file");
        }
    }

    #[test]
    fn the_error_words_come_from_the_provider() {
        let refused = |p| auth_failure(p, AuthError::InvalidGrant("bad code".into()));
        assert_eq!(refused(LoginProvider::Google), "Google refused the code: bad code");
        assert_eq!(refused(LoginProvider::Microsoft), "Microsoft refused the code: bad code");
        assert_eq!(auth_failure(LoginProvider::Microsoft, AuthError::ClientRejected("x".into())), "the OAuth client was rejected: x");
        assert_eq!(auth_failure(LoginProvider::Google, AuthError::Other("offline".into())), "offline");
    }

    /// Entra's description carries Trace ID, Correlation ID and Timestamp lines: the one-line row gets the first sentence only.
    /// Google's texts stay byte-identical.
    #[test]
    fn entra_exchange_errors_lose_the_trace_lines_and_googles_stay_whole() {
        let d = "AADSTS70000: The provided value for the input parameter 'code' is not valid. The authorization code has expired.\r\nTrace ID: 0b1c2d3e-0000-1111-2222-333344445555\r\nCorrelation ID: 99999999-8888-7777-6666-555555555555\r\nTimestamp: 2026-10-23 10:00:00Z";
        assert_eq!(auth_failure(LoginProvider::Microsoft, AuthError::InvalidGrant(d.into())), "Microsoft refused the code: AADSTS70000: The provided value for the input parameter 'code' is not valid");
        let c = "invalid_client AADSTS7000215: Invalid client secret provided. Trace ID: t\nCorrelation ID: c\nTimestamp: x";
        assert_eq!(auth_failure(LoginProvider::Microsoft, AuthError::ClientRejected(c.into())), "the OAuth client was rejected: invalid_client AADSTS7000215: Invalid client secret provided");
        assert_eq!(auth_failure(LoginProvider::Microsoft, AuthError::InvalidGrant(String::new())), "Microsoft refused the code");
        assert_eq!(auth_failure(LoginProvider::Google, AuthError::InvalidGrant(d.into())), format!("Google refused the code: {d}"));
        assert_eq!(auth_failure(LoginProvider::Google, AuthError::ClientRejected(c.into())), format!("the OAuth client was rejected: {c}"));
        assert_eq!(sent_no(LoginProvider::Microsoft, "refresh token"), "Microsoft sent no refresh token");
        assert_eq!(sent_no(LoginProvider::Google, "ID token"), "Google sent no ID token");
    }

    #[test]
    fn every_sign_in_outcome_drops_the_cached_access_token() {
        let cached = || Some(AccessToken { token: "at".into(), expires_at: 99, email: ME.into() });
        let mut i = LoginInner { status: Status::SigningIn, access: [cached(), cached()], ..LoginInner::default() };
        apply_sign_in(&mut i, Ok(Signed { name: "Name".into(), email: ME.into(), refresh_token: "rt".into(), id_token: ("idt".into(), 99) }));
        assert_eq!(i.access, [None, None], "a new sign-in, even as the same person, never reuses the old token");
        let mut i = LoginInner { status: Status::SigningIn, access: [cached(), cached()], ..LoginInner::default() };
        apply_sign_in(&mut i, Err("Use your example.com account".to_string()));
        assert_eq!(i.access, [None, None]);
        let mut i = LoginInner { status: Status::SigningIn, access: [cached(), cached()], ..LoginInner::default() };
        apply_sign_in(&mut i, Err(CANCELLED.into()));
        assert_eq!(i.access, [None, None]);
    }

    #[test]
    fn the_pages_say_signed_in_not_connected() {
        assert!(LOGIN_PAGES.done.contains("You're signed in to Arvid. You can close this tab and go back to Arvid."));
        assert!(LOGIN_PAGES.denied.contains("Arvid was not signed in. You can close this tab."));
        assert!(!LOGIN_PAGES.done.contains("calendar") && !LOGIN_PAGES.done.contains("connected"));
    }
}
