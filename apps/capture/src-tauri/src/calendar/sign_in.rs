//! The sign-in, on its own thread (macOS): bind the loopback, open the
//! provider's consent page in the system browser, wait for the redirect
//! (`oauth::loopback` ignores anything else that knocks), exchange the code,
//! read the account, store the refresh token, start the sync. Cancel =
//! `cancel_sign_in` set by `calendar_cancel_connect`. Nothing provider-specific
//! here: the config comes from `provider::oauth`, the account from
//! `provider::account`. Every way out lands on the row: a failure after the
//! browser already showed its "connected" page is a `last_error` on a
//! Disconnected row, never silence; a Cancel is the person's choice and leaves
//! no error.

use std::time::{Duration, Instant};

use capture_core::calendar::Provider;
use tauri::{AppHandle, Manager};

use super::secrets::StoredConnection;
use super::status::{emit_status, Status};
use super::{lock, now_unix, provider, secrets, sync, CalendarState};
use crate::oauth::{self, loopback::{Loopback, Pages, CANCELLED}, AuthError, OAuthClient, Tokens};
use crate::panel;

const SIGN_IN_DEADLINE: Duration = Duration::from_secs(300);

/// The listener's two pages for a calendar connection (the login's are in `login/sign_in.rs`).
pub(crate) const CALENDAR_PAGES: Pages = Pages {
    done: "<!doctype html><meta charset=utf-8><title>Arvid</title><body style=\"font:15px -apple-system,sans-serif;padding:40px\">Arvid is connected to your calendar. You can close this tab and go back to Arvid.</body>",
    denied: "<!doctype html><meta charset=utf-8><title>Arvid</title><body style=\"font:15px -apple-system,sans-serif;padding:40px\">Arvid was not connected. You can close this tab.</body>",
};

/// What a finished sign-in hands the row: the account and the access token (with its expiry).
type Signed = (String, (String, i64));

#[cfg(target_os = "macos")]
pub(crate) fn spawn_sign_in(app: AppHandle, p: Provider, client: OAuthClient) {
    std::thread::Builder::new()
        .name("calendar-signin".into())
        .spawn(move || {
            let outcome = run_sign_in(&app, p, &client);
            finish_sign_in(&app, p, outcome);
        })
        .expect("spawn the calendar-signin thread");
}

#[cfg(target_os = "macos")]
fn run_sign_in(app: &AppHandle, p: Provider, client: &OAuthClient) -> Result<(Tokens, String), String> {
    use tauri_plugin_opener::OpenerExt;
    let cfg = provider::oauth(p);
    let lb = Loopback::bind(CALENDAR_PAGES)?;
    let redirect_uri = lb.redirect_uri();
    let mut random = [0u8; 64];
    oauth::fill_random(&mut random)?;
    let verifier = oauth::verifier_from(random[..32].try_into().expect("32 bytes"));
    let state = oauth::verifier_from(random[32..].try_into().expect("32 bytes"));
    let url = oauth::auth_url(cfg, &client.client_id, &redirect_uri, &oauth::challenge_for(&verifier), &state);
    app.opener().open_url(url, None::<&str>).map_err(|e| format!("browser: {e}"))?;

    let cancel = &app.state::<CalendarState>().cancel_sign_in;
    let code = lb.wait_for_code(&state, cancel, Instant::now() + SIGN_IN_DEADLINE)?;
    let http = oauth::http_client();
    let tokens = tauri::async_runtime::block_on(oauth::exchange_code(&http, cfg, client, &code, &verifier, &redirect_uri))
        .map_err(|e| match e {
            // At sign-in an invalid_grant is the provider refusing THIS code, not a dead connection to reconnect.
            AuthError::InvalidGrant(d) => format!("the provider refused the code: {d}"),
            AuthError::ClientRejected(m) => format!("the OAuth client was rejected: {m}"),
            AuthError::Other(m) => m,
        })?;
    let account = tauri::async_runtime::block_on(provider::account(p, &http, &tokens.access_token)).map_err(|e| format!("calendar: {e:?}"))?;
    Ok((tokens, account))
}

/// Settles the row. The keychain write comes first and holds no lock: a prompt
/// must not hold up `calendar_status_get` on the main thread.
#[cfg(target_os = "macos")]
fn finish_sign_in(app: &AppHandle, p: Provider, outcome: Result<(Tokens, String), String>) {
    let stored: Result<Signed, String> = outcome.and_then(|(tokens, account)| {
        // Google: `prompt=consent` + `access_type=offline` always mint one; Microsoft: `offline_access`.
        // Without it the connection would die when the access token expires and could not be refreshed.
        let refresh_token = tokens.refresh_token.ok_or_else(|| "the provider sent no refresh token".to_string())?;
        secrets::write(p, &StoredConnection { account: account.clone(), refresh_token })?;
        Ok((account, (tokens.access_token, now_unix() + tokens.expires_in)))
    });
    let connected = stored.is_ok();
    let state = app.state::<CalendarState>();
    let spawn = {
        let mut i = lock(&state.inner);
        let c = i.connection(p);
        match stored {
            Ok((account, access)) => {
                c.status = Status::Connected { account };
                c.access = Some(access);
                c.last_error = None;
                c.last_sync_at = None; // the sync thread fetches at once
                !std::mem::replace(&mut c.syncing, true)
            }
            Err(e) => {
                c.status = Status::Disconnected;
                // A Cancel is the person's choice, not an error: the row shows no "Last error" for it.
                c.last_error = (e != CANCELLED).then_some(e);
                false
            }
        }
    };
    emit_status(app);
    if spawn {
        sync::spawn_sync(app.clone(), p);
    }
    if connected {
        // The browser is in front; bring Arvid back to where the person was (Settings).
        let h = app.clone();
        let _ = app.run_on_main_thread(move || panel::show_main(&h));
    }
}
