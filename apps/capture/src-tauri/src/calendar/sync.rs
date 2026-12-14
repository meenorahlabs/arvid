//! One sync thread per connected provider (macOS): a usable access token (the
//! one in memory, or a fresh one from the refresh token in the keychain), one
//! fetch per `POLL_INTERVAL`, every outcome recorded by the pure reducer
//! `apply_fetch`. The due check is wall-clock, so the first tick after a sleep
//! fetches at once. The thread exits when its connection leaves Connected; a
//! reconnect spawns a new one. A fetch's outcome is written back only into the
//! connection it started under (`is_current`): a Disconnect mid-fetch wins. At
//! launch `start` (this lifecycle's launch side) sets the rows up on the main
//! thread and `spawn_load` reads the saved connections (the keychain) off it
//! and starts these threads.

use std::time::Duration;

use capture_core::calendar::{CalendarEvent, Provider};
use tauri::{AppHandle, Manager};
use tauri_plugin_http::reqwest;

use super::secrets::StoredConnection;
use super::status::{emit_status, Status};
use super::{client_config, lock, now_unix, provider, secrets, settings, CalendarState, Connection, POLL_INTERVAL};
use crate::oauth::{self, AuthError, FetchError};

/// The sync thread wakes this often to see whether a fetch is due.
const SYNC_TICK: Duration = Duration::from_secs(15);
/// Refresh the access token when it expires within this (the last 300 s of a 3600 s token).
pub const REFRESH_MARGIN: i64 = 300;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum SyncError {
    /// The refresh token is dead: revoked, expired, the account gone.
    NeedsReconnect(String),
    /// Network, 5xx, a bad page: try again at the next poll, say so meanwhile.
    Transient(String),
}

// ---- reducers (pure; the tests) -------------------------------------------------

/// Is this connection still the one a fetch or a refresh started under? A
/// Disconnect (or a reconnect under another account) while the network call was
/// in flight makes the answer stale: it is dropped, never written back.
pub(crate) fn is_current(c: &Connection, account: &str) -> bool {
    matches!(&c.status, Status::Connected { account: a } if a == account)
}

/// Records a fetch's outcome — only into the connection it started under. A
/// transient error keeps the cache (stale beats blind) and records the error.
pub(crate) fn apply_fetch(c: &mut Connection, account: &str, outcome: Result<Vec<CalendarEvent>, SyncError>, now: i64) {
    if !is_current(c, account) {
        return;
    }
    match outcome {
        Ok(events) => {
            c.events = events;
            c.last_sync_at = Some(now);
            c.last_error = None;
        }
        Err(SyncError::Transient(msg)) => c.last_error = Some(msg),
        Err(SyncError::NeedsReconnect(reason)) => {
            let account = c.status.account().unwrap_or("").to_string();
            c.status = Status::NeedsReconnect { account, reason };
            c.events.clear();
            c.access = None;
            c.last_error = None; // the reason is the status now; a stale transient would contradict it
        }
    }
}

/// A refused refresh, classified: a dead token or a rejected client is a
/// reconnect the person must see; anything else is a transient.
pub(crate) fn refresh_error(e: AuthError) -> SyncError {
    match e {
        AuthError::InvalidGrant(d) => SyncError::NeedsReconnect(format!("invalid_grant: {d}")),
        AuthError::ClientRejected(m) => SyncError::NeedsReconnect(format!("the OAuth client was rejected: {m}")),
        AuthError::Other(m) => SyncError::Transient(m),
    }
}

/// What the launch-time keychain read makes of a row that was Connecting: an
/// item is a connection; no item is Disconnected; a read that FAILED is
/// Disconnected with the reason on the row, never a silent "nothing saved".
pub(crate) fn load_outcome(stored: Result<Option<StoredConnection>, String>) -> (Status, Option<String>) {
    match stored {
        Ok(Some(s)) => (Status::Connected { account: s.account }, None),
        Ok(None) => (Status::Disconnected, None),
        Err(e) => (Status::Disconnected, Some(e)),
    }
}

pub(crate) fn needs_refresh(expires_at: Option<i64>, now: i64) -> bool {
    expires_at.is_none_or(|t| t - now <= REFRESH_MARGIN)
}

// ---- launch ---------------------------------------------------------------------

/// Setup, on the main thread: the clients (override file, then the build) and
/// the switches; no client (or not macOS) means Unavailable. A configured
/// provider starts as Connecting while a short-lived `calendar-load` thread
/// (`spawn_load`) reads its keychain item — never this thread: a dev build's
/// keychain "Allow" prompt would hold the launch. Never blocks on the keychain
/// or the network.
///
/// Why Connecting for the load (an existing variant, no new status string in
/// the view, the TS union or the section): the read is normally one
/// `SecItemCopyMatching`, too short to see; on a dev build with the prompt up,
/// the row's "Waiting for ‹provider›…" is honest — Arvid IS waiting. Disconnected
/// would offer a Connect that races the load; Unavailable would say "Not
/// available in this build.". `calendar_connect` refuses while any row is
/// Connecting, so no sign-in starts mid-load; a Cancel clicked meanwhile only
/// sets `cancel_sign_in`, which the next Connect resets.
pub fn start(app: &AppHandle) {
    let state = app.state::<CalendarState>();
    let clients = client_config::load_clients(app);
    let settings = settings::load(app);
    let mut to_load = Vec::new();
    {
        let mut i = lock(&state.inner);
        i.settings = settings;
        i.clients = clients;
        for p in Provider::ALL {
            let configured = i.clients.contains_key(p);
            let status = if !cfg!(target_os = "macos") || !configured {
                Status::Unavailable
            } else {
                to_load.push(*p);
                Status::Connecting
            };
            i.connection(*p).status = status;
        }
    }
    #[cfg(target_os = "macos")]
    if !to_load.is_empty() {
        spawn_load(app.clone(), to_load);
    }
    #[cfg(not(target_os = "macos"))]
    drop(to_load);
}

// ---- the threads (macOS) --------------------------------------------------------

/// Launch: `start` set every configured row to Connecting; this thread reads
/// the keychain item per provider — off the main thread, outside the lock — and
/// settles each row: a saved connection means Connected and a sync thread
/// (which fetches at once); none means Disconnected. A row that left
/// Connecting meanwhile is left alone.
#[cfg(target_os = "macos")]
pub(crate) fn spawn_load(app: AppHandle, providers: Vec<Provider>) {
    std::thread::Builder::new()
        .name("calendar-load".into())
        .spawn(move || {
            let state = app.state::<CalendarState>();
            for p in providers {
                let stored = secrets::read(p);
                let spawn = {
                    let mut i = lock(&state.inner);
                    let c = i.connection(p);
                    if matches!(c.status, Status::Connecting) {
                        let (status, error) = load_outcome(stored);
                        let connected = matches!(status, Status::Connected { .. });
                        c.status = status;
                        c.last_error = error;
                        connected && !std::mem::replace(&mut c.syncing, true)
                    } else {
                        false
                    }
                };
                if spawn {
                    spawn_sync(app.clone(), p);
                }
            }
            emit_status(&app);
        })
        .expect("spawn the calendar-load thread");
}

#[cfg(target_os = "macos")]
pub(crate) fn spawn_sync(app: AppHandle, p: Provider) {
    std::thread::Builder::new()
        .name(format!("calendar-sync-{}", p.id()))
        .spawn(move || {
            let http = oauth::http_client();
            loop {
                // When a fetch is due: the account it runs under (the write-back checks it).
                let due = {
                    let state = app.state::<CalendarState>();
                    let mut i = lock(&state.inner);
                    let c = i.connection(p);
                    let Status::Connected { account } = &c.status else {
                        c.syncing = false;
                        return; // disconnected or dead: a reconnect spawns a new thread
                    };
                    let account = account.clone();
                    c.last_sync_at.is_none_or(|t| now_unix() - t >= POLL_INTERVAL.as_secs() as i64).then_some(account)
                };
                if let Some(account) = due {
                    sync_once(&app, p, &account, &http);
                }
                std::thread::sleep(SYNC_TICK);
            }
        })
        .expect("spawn the calendar-sync thread");
}

/// A usable access token: the one in memory, or a fresh one from the refresh token in the keychain.
/// A fresh one is kept in memory only if the connection is still `Connected { account }`.
#[cfg(target_os = "macos")]
fn ensure_access(app: &AppHandle, p: Provider, account: &str, http: &reqwest::Client, force: bool) -> Result<String, SyncError> {
    let state = app.state::<CalendarState>();
    let (client, current) = {
        let mut i = lock(&state.inner);
        (i.clients.get(&p).cloned(), i.connection(p).access.clone())
    };
    let client = client.ok_or_else(|| SyncError::NeedsReconnect("no OAuth client in this build".into()))?;
    if !force {
        if let Some((token, expires_at)) = &current {
            if !needs_refresh(Some(*expires_at), now_unix()) {
                return Ok(token.clone());
            }
        }
    }
    // A failed read (locked keychain, denied prompt) is transient: keep the connection, retry at the next poll.
    let stored = secrets::read(p)
        .map_err(SyncError::Transient)?
        .ok_or_else(|| SyncError::NeedsReconnect("no saved connection in the keychain".into()))?;
    let tokens = tauri::async_runtime::block_on(oauth::refresh(http, provider::oauth(p), &client, &stored.refresh_token)).map_err(refresh_error)?;
    {
        let mut i = lock(&state.inner);
        let c = i.connection(p);
        // Disconnect (or a reconnect under another account) won the race: the token is not this connection's.
        if is_current(c, account) {
            c.access = Some((tokens.access_token.clone(), now_unix() + tokens.expires_in));
        }
    }
    Ok(tokens.access_token)
}

/// One fetch under `account` (the one the loop saw Connected). The outcome is
/// written back only if the connection is still that one (`apply_fetch`).
#[cfg(target_os = "macos")]
fn sync_once(app: &AppHandle, p: Provider, account: &str, http: &reqwest::Client) {
    let now = now_unix();
    let fetch = |access: &str| tauri::async_runtime::block_on(provider::fetch_events(p, http, access, now));
    let outcome = (|| {
        let access = ensure_access(app, p, account, http, false)?;
        match fetch(&access) {
            Ok(events) => Ok(events),
            Err(FetchError::Transient(m)) => Err(SyncError::Transient(m)),
            // A 401 on a token we thought fresh: one forced refresh, one retry; a second 401 is a dead connection.
            Err(FetchError::Unauthorized) => match fetch(&ensure_access(app, p, account, http, true)?) {
                Ok(events) => Ok(events),
                Err(FetchError::Transient(m)) => Err(SyncError::Transient(m)),
                Err(FetchError::Unauthorized) => Err(SyncError::NeedsReconnect("the provider refused a fresh token".into())),
            },
        }
    })();
    let changed = {
        let state = app.state::<CalendarState>();
        let mut i = lock(&state.inner);
        let c = i.connection(p);
        let before = (c.status.clone(), c.last_error.clone(), c.last_sync_at);
        apply_fetch(c, account, outcome, now);
        let after = (c.status.clone(), c.last_error.clone(), c.last_sync_at);
        i.rebuild_events();
        before != after
    };
    if changed {
        emit_status(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar::fixtures::*;

    #[test]
    fn a_successful_fetch_swaps_the_cache_and_clears_the_last_error() {
        let mut c = connected();
        c.last_error = Some("old".into());
        apply_fetch(&mut c, ME, Ok(vec![ev("a", 5000)]), 4000);
        assert_eq!(c.events.len(), 1);
        assert_eq!((c.last_sync_at, c.last_error.as_deref()), (Some(4000), None));
        assert!(matches!(c.status, Status::Connected { .. }));
    }

    #[test]
    fn a_transient_error_keeps_the_cache_and_the_status_and_records_the_error() {
        let mut c = connected();
        apply_fetch(&mut c, ME, Ok(vec![ev("a", 5000)]), 4000);
        apply_fetch(&mut c, ME, Err(SyncError::Transient("503: busy".into())), 4300);
        assert_eq!(c.events.len(), 1, "stale is better than blind for a transient");
        assert_eq!(c.last_sync_at, Some(4000), "a failed fetch is not a sync");
        assert_eq!(c.last_error.as_deref(), Some("503: busy"));
        assert!(matches!(c.status, Status::Connected { .. }));
    }

    #[test]
    fn a_refused_refresh_is_needs_reconnect_with_the_reason_and_clears_the_cache() {
        let mut c = connected();
        apply_fetch(&mut c, ME, Ok(vec![ev("a", 5000)]), 4000);
        apply_fetch(&mut c, ME, Err(SyncError::NeedsReconnect("invalid_grant: Token has been expired or revoked.".into())), 4300);
        assert_eq!(c.status, Status::NeedsReconnect { account: ME.into(), reason: "invalid_grant: Token has been expired or revoked.".into() });
        assert!(c.events.is_empty(), "a dead connection names no meetings");
        assert_eq!(c.access, None);
    }

    #[test]
    fn a_rejected_client_on_refresh_is_needs_reconnect_not_transient() {
        assert_eq!(refresh_error(AuthError::InvalidGrant("revoked".into())), SyncError::NeedsReconnect("invalid_grant: revoked".into()));
        assert_eq!(
            refresh_error(AuthError::ClientRejected("deleted_client The OAuth client was deleted.".into())),
            SyncError::NeedsReconnect("the OAuth client was rejected: deleted_client The OAuth client was deleted.".into()),
            "a deleted client would otherwise read Connected forever with a last error"
        );
        assert_eq!(refresh_error(AuthError::Other("token: 503".into())), SyncError::Transient("token: 503".into()));
    }

    /// A fetch (or a refresh) that finishes after Disconnect — or after a reconnect under
    /// another account — must not write into the connection it no longer belongs to.
    #[test]
    fn a_fetch_that_finishes_after_a_disconnect_or_under_another_account_is_dropped() {
        let mut gone = Connection { status: Status::Disconnected, ..Connection::default() };
        apply_fetch(&mut gone, ME, Ok(vec![ev("a", 5000)]), 4000);
        assert!(gone.events.is_empty() && gone.last_sync_at.is_none() && gone.last_error.is_none(), "Disconnect won: nothing written back");
        apply_fetch(&mut gone, ME, Err(SyncError::NeedsReconnect("x".into())), 4000);
        assert_eq!(gone.status, Status::Disconnected, "a late failure does not turn it into needs-reconnect either");
        let mut other = Connection { status: Status::Connected { account: "other@example.com".into() }, ..Connection::default() };
        apply_fetch(&mut other, ME, Ok(vec![ev("a", 5000)]), 4000);
        assert!(other.events.is_empty() && other.last_sync_at.is_none(), "not the account this fetch started under");
        assert!(is_current(&connected(), ME) && !is_current(&other, ME) && !is_current(&gone, ME));
    }

    #[test]
    fn a_refused_refresh_clears_the_stale_transient_error() {
        let mut c = connected();
        apply_fetch(&mut c, ME, Err(SyncError::Transient("503".into())), 1);
        apply_fetch(&mut c, ME, Err(SyncError::NeedsReconnect("invalid_grant: x".into())), 2);
        assert_eq!(c.last_error, None);
    }

    #[test]
    fn the_launch_read_shows_a_failed_keychain_never_a_silent_nothing_saved() {
        let item = StoredConnection { account: ME.into(), refresh_token: "rt".into() };
        assert_eq!(load_outcome(Ok(Some(item))), (Status::Connected { account: ME.into() }, None));
        assert_eq!(load_outcome(Ok(None)), (Status::Disconnected, None));
        assert_eq!(load_outcome(Err("keychain: locked".into())), (Status::Disconnected, Some("keychain: locked".into())));
    }

    #[test]
    fn the_access_token_is_refreshed_inside_the_margin_and_not_before() {
        assert!(needs_refresh(None, 1000));
        assert!(needs_refresh(Some(1000 + REFRESH_MARGIN), 1000));
        assert!(!needs_refresh(Some(1000 + REFRESH_MARGIN + 1), 1000));
        assert!(needs_refresh(Some(900), 1000), "already expired");
    }
}
