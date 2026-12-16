//! The calendar connections (MEE-275) — the app's half, one connection per
//! `Provider`. capture-core's `calendar` decides WHAT an event is and WHEN to
//! ask; `oauth/` signs in; a provider file (`google.rs`) talks to its API; this
//! folder owns the CONNECTIONS: their status (`status.rs`), the refresh token
//! in the macOS keychain, one item per provider (`secrets.rs`; the access token
//! lives in memory only — no token touches a file, the store, localStorage or
//! a webview), the two switches on disk (`settings.rs`), the OAuth client per
//! provider (`client_config.rs`), the sign-in thread (`sign_in.rs`), the sync
//! thread per connected provider that keeps a window of events in memory
//! (`sync.rs`, which also holds `start`, the launch side of that lifecycle), the
//! record meeting.json carries (`record.rs`) and which event a started meeting
//! belongs to (`choose.rs`), the six `calendar_*` commands
//! (`commands.rs`), and Home's next meeting (`next.rs`, `calendar_next_meeting`). `provider.rs` is the ONE place that names a provider file:
//! a second provider is its file, its `Provider` variant, and the arms the
//! compiler then demands there and in `client_config.rs` — nothing else in this
//! folder changes.
//!
//! Every status change is emitted to main as `calendar:status` — a connection
//! that dies quietly is the failure mode this exists to prevent (MEE-84,
//! MEE-274): `invalid_grant` becomes "needs reconnecting" with the reason,
//! visible on the provider's row in Settings and as a sidebar line.
//!
//! Off macOS nothing runs: `supported: false`, no threads, no keychain.
//! Threading: the sign-in, the syncs, the launch-time keychain load and the
//! disconnect's keychain delete are plain threads (detect.rs's shape).
//! Network calls (through `tauri::async_runtime::block_on`) AND keychain calls
//! run on those threads only — never on the main thread, where `setup` and the
//! sync commands run: a dev build's keychain "Allow" prompt would hold the
//! launch or freeze the UI (commands return at once; the status event is the
//! answer). A keychain call also never runs under the `inner` lock, so a prompt
//! cannot hold the lock main's `calendar_status_get` and the detect tick take.
//! Window calls hop to the main thread.
//! Lock order (with detect.rs): card → detector → `inner` → `prompter`.

#![cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports))]

mod choose;
// shared with login/: the same Desktop client, a separate grant
pub(crate) mod client_config;
mod commands;
mod next;
mod provider;
mod record;
mod secrets;
mod settings;
mod sign_in;
mod status;
mod sync;

use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use capture_core::calendar::{CalendarEvent, CalendarPrompter, Provider};

use crate::oauth::OAuthClient;
use settings::CalendarSettings;
use status::Status;

// A glob, not a name list: `generate_handler!` also needs each command's `__cmd__…` companion.
pub use commands::*;
pub use next::*;
pub(crate) use choose::choose_for_meeting;
pub use sync::start;

pub const STATUS_EVENT: &str = "calendar:status";
pub const POLL_INTERVAL: Duration = Duration::from_secs(300);

/// One provider's connection. `events` is this provider's slice of the cache;
/// `Inner::events` is the merged cache the tick reads.
#[derive(Default)]
pub(crate) struct Connection {
    pub status: Status,
    /// (access token, expires_at unix). Memory only.
    pub access: Option<(String, i64)>,
    pub events: Vec<CalendarEvent>,
    pub last_sync_at: Option<i64>,
    pub last_error: Option<String>,
    /// A sync thread is alive for this provider (it exits when the status leaves Connected).
    pub syncing: bool,
}

impl std::fmt::Debug for Connection {
    /// The live access token never prints.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Connection")
            .field("status", &self.status)
            .field("access", &self.access.as_ref().map(|(_, exp)| ("<redacted>", exp)))
            .field("events", &self.events.len())
            .field("last_sync_at", &self.last_sync_at)
            .field("last_error", &self.last_error)
            .field("syncing", &self.syncing)
            .finish()
    }
}

#[derive(Debug)]
pub(crate) struct Inner {
    pub settings: CalendarSettings,
    pub clients: BTreeMap<Provider, OAuthClient>,
    /// One entry per `Provider::ALL`, from the start.
    pub connections: BTreeMap<Provider, Connection>,
    /// Every provider's events, merged — what `detect_calendar` reads each tick, cheap to clone.
    pub events: Arc<Vec<CalendarEvent>>,
}

impl Default for Inner {
    fn default() -> Self {
        Self {
            settings: CalendarSettings::default(),
            clients: BTreeMap::new(),
            connections: Provider::ALL.iter().map(|p| (*p, Connection::default())).collect(),
            events: Arc::new(Vec::new()),
        }
    }
}

impl Inner {
    pub fn connection(&mut self, p: Provider) -> &mut Connection {
        self.connections.entry(p).or_default()
    }

    pub fn rebuild_events(&mut self) {
        self.events = Arc::new(self.connections.values().flat_map(|c| c.events.iter().cloned()).collect());
    }
}

pub struct CalendarState {
    pub(crate) inner: Mutex<Inner>,
    prompter: Mutex<CalendarPrompter>,
    /// The event on the card the person pressed Start on; `choose_for_meeting` ignores it once it ends. Never held with another lock.
    picked: Mutex<Option<String>>,
    /// One sign-in at a time, whichever provider: `calendar_cancel_connect` sets it.
    pub(crate) cancel_sign_in: AtomicBool,
}

impl CalendarState {
    pub fn new() -> Self {
        Self { inner: Mutex::new(Inner::default()), prompter: Mutex::new(CalendarPrompter::default()), picked: Mutex::new(None), cancel_sign_in: AtomicBool::new(false) }
    }
    /// The merged cache, cheap to clone per tick (an `Arc`); the guard is dropped here.
    pub fn events(&self) -> Arc<Vec<CalendarEvent>> {
        lock(&self.inner).events.clone()
    }
    pub fn prompt_enabled(&self) -> bool {
        lock(&self.inner).settings.prompt_enabled
    }
    /// The card's event. At Start it is CONSUMED (it belongs to that one meeting); a prefill only reads it.
    pub fn picked_for(&self, at_start: bool) -> Option<String> {
        let mut p = lock(&self.picked);
        if at_start { p.take() } else { p.clone() }
    }
    pub fn set_picked(&self, id: Option<String>) {
        *lock(&self.picked) = id;
    }
    pub fn prompter(&self) -> MutexGuard<'_, CalendarPrompter> {
        lock(&self.prompter)
    }
    /// A state with a seeded cache, for `detect_calendar`'s tests.
    #[cfg(test)]
    pub(crate) fn with_events(events: Vec<CalendarEvent>) -> Self {
        let s = Self::new();
        lock(&s.inner).events = Arc::new(events);
        s
    }
}

impl Default for CalendarState {
    fn default() -> Self {
        Self::new()
    }
}

pub(crate) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn now_unix() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

#[cfg(test)]
pub(crate) mod fixtures {
    use super::*;
    use capture_core::calendar::{Attendee, Conference, ConferenceKind, EventKind, Response};
    pub fn ev(id: &str, start: i64) -> CalendarEvent {
        CalendarEvent {
            provider: Provider::Google, id: id.into(), title: "T".into(), start, end: start + 1800,
            all_day: false, cancelled: false, transparent: false, kind: EventKind::Default,
            attendees: vec![
                Attendee { email: "me@example.com".into(), name: None, is_self: true, optional: false, response: Response::Accepted },
                Attendee { email: "ann@example.com".into(), name: Some("Ann".into()), is_self: false, optional: false, response: Response::Tentative },
            ],
            conference: Some(Conference { kind: ConferenceKind::Meet, url: "https://meet.google.com/x".into() }),
            organizer: Some("ann@example.com".into()), link: Some("https://calendar.google.com/e".into()),
        }
    }
    /// The account the fixtures' connection (and every fetch in the tests) runs under.
    pub const ME: &str = "me@example.com";
    pub fn connected() -> Connection {
        Connection { status: Status::Connected { account: ME.into() }, access: Some(("at".into(), 10_000)), ..Connection::default() }
    }
}

#[cfg(test)]
mod tests {
    use super::fixtures::*;
    use super::*;

    #[test]
    fn debug_never_prints_the_access_token() {
        let c = Connection { access: Some(("s3cret-access".into(), 5)), ..Connection::default() };
        assert!(!format!("{c:?}").contains("s3cret-access"));
        let mut i = Inner::default();
        i.connection(Provider::Google).access = c.access;
        assert!(!format!("{i:?}").contains("s3cret-access"));
    }

    #[test]
    fn the_picked_event_is_read_by_a_prefill_and_consumed_at_start() {
        let s = CalendarState::new();
        s.set_picked(Some("e1".into()));
        assert_eq!(s.picked_for(false).as_deref(), Some("e1"));
        assert_eq!(s.picked_for(false).as_deref(), Some("e1"), "a prefill leaves it");
        assert_eq!(s.picked_for(true).as_deref(), Some("e1"));
        assert_eq!(s.picked_for(false), None, "used once");
    }

    #[test]
    fn the_merged_cache_is_every_providers_events_and_one_entry_exists_per_provider() {
        let mut i = Inner::default();
        assert_eq!(i.connections.len(), Provider::ALL.len(), "a row per provider from the start, so a new variant needs no setup code");
        i.connection(Provider::Google).events = vec![ev("a", 1), ev("b", 2)];
        i.rebuild_events();
        assert_eq!(i.events.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        let s = CalendarState::with_events(vec![ev("x", 1)]);
        assert_eq!(s.events().len(), 1);
        assert!(s.prompt_enabled());
    }
}
