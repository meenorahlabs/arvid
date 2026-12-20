//! Meeting detection (MEE-276) — the app's half. capture-core's
//! `meeting_detect` decides WHEN to ask (a pure state machine over who holds
//! the microphone); this file is everything around it: the poll thread, the
//! busy gate read LIVE from the shell's registry and the tap sidecar, the
//! settings on disk, the card's events, and the one entrance the card's
//! [Start recording] uses — `shell:record-meeting`, which the shell answers by
//! invoking the registered `home.primaryAction`, which opens the setup box.
//!
//! The card WINDOW is `detect_card.rs` (macOS only). Off macOS nothing polls,
//! no window exists, and `detect_settings_get` says `supported: false`.
//!
//! Threading: the poller is its own thread; every window call hops to the main
//! thread with `run_on_main_thread` (panel.rs's rule). The two commands are
//! non-`async` like the panel's. The detector sits behind one mutex that the
//! poller holds only for `observe`; nothing inside it calls back out.

// Off macOS the card, its events and the poller do not exist, and the
// constants and helpers that serve them would warn. One attribute here rather
// than a `cfg` on each item — the file reads as one thing.
#![cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports))]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use capture_core::meeting_detect::{read_mic_users, AppKind, DetectSettings, Detector};
use capture_core::system_audio::SystemAudioState;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Listener, Manager, Window, WindowEvent};
use tauri_plugin_store::StoreExt;

use crate::calendar::{self, CalendarState};
use crate::detect_calendar::{self, CardSource, EventSummary};
use crate::panel;
use crate::shell::ShellState;
use crate::{identity, index};

// The app's own name for each microphone user, and the detection log: one file each under `detect/`.
pub(crate) mod names;
mod log;

/// Rust → main: the card's [Start recording]. Payload-free; the shell invokes the
/// registered primary action, telling it the card asked, and the setup box
/// opens with the calendar's event and the last choices already in it.
pub const RECORD_MEETING_EVENT: &str = "shell:record-meeting";
/// Rust → main: the menu bar icon's Start meeting. Payload-free; the shell runs the primary action, which opens the
/// setup box, as Home's Start meeting does.
pub const START_MEETING_EVENT: &str = "shell:start-meeting";
/// Rust → card, payload `CardPayload`.
pub const CARD_SHOW_EVENT: &str = "detect:show";
/// Card → Rust (global emits, `listen_any`, like the panel's `panel:show-main`).
pub const CARD_READY_EVENT: &str = "detect:ready";
pub const CARD_RECORD_EVENT: &str = "detect:record";
pub const CARD_NOT_NOW_EVENT: &str = "detect:not-now";
pub const CARD_MUTE_EVENT: &str = "detect:mute";
pub const CARD_CLOSED_EVENT: &str = "detect:closed";
/// Rust → card: take it down now (the app let go, Arvid got busy, Settings
/// switched detection off) — the webview drops its payload and its timer.
pub const CARD_HIDE_EVENT: &str = "detect:hide";

pub const POLL_INTERVAL: Duration = Duration::from_secs(1);
/// The webview's own timer is 15 s; this is Rust's belt should it never fire.
pub const CARD_BELT_TIMEOUT: Duration = Duration::from_secs(30);
/// A release shorter than this keeps the card up: a device switch is one tick,
/// not the end of the call.
pub const CARD_STALE_AFTER: Duration = Duration::from_secs(3);

// `tauri dev` shares the installed Arvid's identifier and app-data dir, so a
// debug build reading `detect.json` would inherit the installed app's
// `enabled: true` and defeat the dev default of OFF.
#[cfg(not(debug_assertions))]
const STORE_FILE: &str = "detect.json";
#[cfg(debug_assertions)]
const STORE_FILE: &str = "detect.dev.json";
const SETTINGS_KEY: &str = "settings";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardPayload {
    pub kind: AppKind,
    pub key: String,
    pub name: String,
    pub source: CardSource,
    pub event: Option<EventSummary>,
}

/// What Settings shows. `supported` is false off macOS and on macOS < 14.2.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectSettingsView {
    pub supported: bool,
    #[serde(flatten)]
    pub settings: DetectSettings,
}

/// Every card → Rust emit names the app the card was showing, so a late emit
/// from a card Rust has already replaced cannot act on the next one.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CardEvent {
    key: String,
    #[serde(default)]
    name: String,
    /// The event the card named, if any — "Not now" declines it for both signals.
    #[serde(default)]
    event_id: Option<String>,
}

/// The card's bookkeeping behind ONE mutex: "is the webview ready" and "is a
/// prompt waiting" must be decided together, and `present` / `hide_card` must
/// not interleave. Lock order: `card` before `detector`, never the reverse.
#[derive(Default)]
struct CardState {
    /// The card on screen: for which app, since when. `None` = hidden.
    shown: Option<(String, Instant)>,
    ready: bool,
    /// A prompt that arrived before the card's webview said `detect:ready`.
    pending: Option<CardPayload>,
}

/// Is the card on screen the one `key` names? A late emit or a queued show for
/// a card Rust already replaced or hidden must not act.
fn card_matches(shown: &Option<(String, Instant)>, key: &str) -> bool {
    shown.as_ref().is_some_and(|(k, _)| k == key)
}

/// A prompt arrives. Nothing when detection was switched off meanwhile;
/// otherwise the card is marked shown and the payload is returned for delivery
/// now, or parked until the webview is ready.
fn present_decision(card: &mut CardState, enabled: bool, payload: CardPayload, now: Instant) -> Option<CardPayload> {
    if !enabled {
        return None;
    }
    card.shown = Some((payload.key.clone(), now));
    if card.ready {
        Some(payload)
    } else {
        card.pending = Some(payload);
        None
    }
}

/// The webview said `detect:ready`: the parked prompt, if any, to deliver.
fn mark_ready(card: &mut CardState) -> Option<CardPayload> {
    card.ready = true;
    card.pending.take()
}

pub struct DetectState {
    detector: Mutex<Detector>,
    supported: AtomicBool,
    /// The person's choice: true = Every app, false = Only calls. Every app until the file is read.
    every_app: AtomicBool,
    card: Mutex<CardState>,
}

impl DetectState {
    pub fn new() -> Self {
        Self {
            detector: Mutex::new(Detector::new(DetectSettings::default())),
            supported: AtomicBool::new(cfg!(target_os = "macos")),
            every_app: AtomicBool::new(true),
            card: Mutex::new(CardState::default()),
        }
    }
}

impl Default for DetectState {
    fn default() -> Self {
        Self::new()
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Setup: settings from disk, Arvid's own PID excluded, the card created
/// hidden, its events wired, the poller started. macOS only past the settings.
/// A card that cannot be created leaves detection unsupported; it never stops
/// Arvid from launching.
pub fn start(app: &AppHandle) -> tauri::Result<()> {
    let state = app.state::<DetectState>();
    let (settings, every_app) = load_settings(app);
    {
        let mut d = lock(&state.detector);
        d.set_settings(settings);
        state.every_app.store(every_app, Ordering::Relaxed);
        d.exclude_pid(std::process::id());
    }
    #[cfg(target_os = "macos")]
    match crate::detect_card::create(app) {
        Ok(()) => {
            register_card_events(app);
            spawn_poller(app.clone());
        }
        Err(e) => {
            eprintln!("meeting detection: the card window could not be created: {e}");
            state.supported.store(false, Ordering::Relaxed);
        }
    }
    #[cfg(not(target_os = "macos"))]
    state.supported.store(false, Ordering::Relaxed);
    Ok(())
}

/// The card is stale — take it down — when the app has let go of the mic for
/// longer than `CARD_STALE_AFTER` (a one-tick release is a device switch, not
/// the end of the call), Arvid became busy, or the webview's own timer never
/// fired. `absent` is `Detector::absent_for`: None while the app is present,
/// and None again once its session is forgotten (> GRACE, long past the belt).
fn card_is_stale(absent: Option<Duration>, busy: bool, age: Duration) -> bool {
    absent.is_some_and(|gap| gap > CARD_STALE_AFTER) || busy || age > CARD_BELT_TIMEOUT
}

/// `kAudioHardwareUnknownPropertyError` (`'who?'`): what the HAL answers for a
/// selector it does not know, which is how macOS < 14.2 refuses the process list.
const HAL_UNKNOWN_PROPERTY: i32 = 0x7768_6f3f;

/// Whether a failed FIRST read means this macOS has no process list. Any other
/// status (a list that grew between the size call and the data call, a
/// coreaudiod hiccup) is one skipped tick, like a later failure.
fn first_read_means_unsupported(status: i32) -> bool {
    status == HAL_UNKNOWN_PROPERTY
}

#[cfg(target_os = "macos")]
fn spawn_poller(app: AppHandle) {
    std::thread::Builder::new()
        .name("meeting-detect".into())
        .spawn(move || {
            let logs = app.path().document_dir().ok().map(|docs| index::logs_dir(&docs, identity::BUILD));
            let home = app.path().home_dir().ok();
            let mut known = names::AppNames::new();
            let mut first_read_done = false;
            loop {
                std::thread::sleep(POLL_INTERVAL);
                let state = app.state::<DetectState>();
                if !state.supported.load(Ordering::Relaxed) {
                    return;
                }
                let users = match read_mic_users() {
                    Ok(users) => {
                        first_read_done = true;
                        users
                    }
                    // The FIRST read refused the selector: macOS < 14.2. Say so in Settings and stop.
                    Err(status) if !first_read_done && first_read_means_unsupported(status) => {
                        state.supported.store(false, Ordering::Relaxed);
                        return;
                    }
                    // Any other refusal (coreaudiod restarting, a list that moved) is one skipped tick.
                    Err(_status) => continue,
                };
                let asking = names::asking(lock(&state.detector).settings().enabled, state.every_app.load(Ordering::Relaxed));
                let (users, held) = known.rewrite(&users, asking, |pid| names::app_of(pid, home.as_deref()));
                if let Some(dir) = logs.as_deref() {
                    for h in &held {
                        log::append(dir, chrono::Utc::now().timestamp_millis(), &log::Entry::Held(h));
                    }
                }
                // Busy is read HERE, every tick — never cached: the registry is
                // replaced on every status change, and the tap sidecar is the belt
                // for a main-webview reload that emptied it.
                let busy = app.state::<ShellState>().any_busy() || app.state::<SystemAudioState>().is_running();
                let now = Instant::now();
                let shown = lock(&state.card).shown.clone();
                let (prompt, stale) = {
                    let mut d = lock(&state.detector);
                    let prompt = d.observe(&users, now, busy, detect_calendar::mic_may_prompt(shown.as_ref().map(|(key, _)| key.as_str())));
                    let stale = shown
                        .as_ref()
                        .is_some_and(|(key, since)| card_is_stale(d.absent_for(key, now), busy, now.duration_since(*since)));
                    (prompt, stale)
                };
                if stale {
                    hide_card(&app);
                }
                if let Some(p) = detect_calendar::choose(&app.state::<CalendarState>(), prompt, shown.is_some(), busy, calendar::now_unix()) {
                    if let (CardSource::Mic, Some(dir)) = (p.source, logs.as_deref()) {
                        log::append(dir, chrono::Utc::now().timestamp_millis(), &log::Entry::Card(&p));
                    }
                    present(&app, p, now);
                }
            }
        })
        .expect("spawn the meeting-detect thread");
}

/// Show the card for `payload` — now, or as soon as the webview is ready.
#[cfg(target_os = "macos")]
fn present(app: &AppHandle, payload: CardPayload, now: Instant) {
    let state = app.state::<DetectState>();
    let ready = {
        let mut card = lock(&state.card);
        let enabled = lock(&state.detector).settings().enabled;
        present_decision(&mut card, enabled, payload, now)
    };
    if let Some(p) = ready {
        deliver(app, p);
    }
}

#[cfg(target_os = "macos")]
fn deliver(app: &AppHandle, payload: CardPayload) {
    let key = payload.key.clone();
    // Content first, then the window: the webview renders the right words
    // before the panel is ordered front.
    let _ = app.emit_to(crate::detect_card::CARD_LABEL, CARD_SHOW_EVENT, payload);
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        // A hide that ran after this was queued has cleared `shown`: skip, or
        // the card would appear with nothing tracking it.
        let still = card_matches(&lock(&h.state::<DetectState>().card).shown, &key);
        if still {
            let _ = crate::detect_card::show(&h);
        }
    });
}

fn hide_card(app: &AppHandle) {
    let state = app.state::<DetectState>();
    {
        let mut card = lock(&state.card);
        card.shown = None;
        card.pending = None;
    }
    #[cfg(target_os = "macos")]
    {
        // The webview too: its payload and its 15 s timer go with the window,
        // or a late `detect:closed` would act on the NEXT card and the next
        // show would flash the old app's name for a frame.
        let _ = app.emit_to(crate::detect_card::CARD_LABEL, CARD_HIDE_EVENT, ());
        let h = app.clone();
        let _ = app.run_on_main_thread(move || crate::detect_card::hide(&h));
    }
}

/// Hide only if the card on screen is the one the webview means — a late emit
/// from a card Rust already replaced is ignored.
#[cfg(target_os = "macos")]
fn hide_card_if_shown(app: &AppHandle, key: &str) {
    let state = app.state::<DetectState>();
    let matches = card_matches(&lock(&state.card).shown, key);
    if matches {
        hide_card(app);
    }
}

/// The card's five global emits. Ready → deliver anything pending; Record → the
/// one entrance, `shell:record-meeting`; Not now / closed → hide; mute →
/// remember + hide.
#[cfg(target_os = "macos")]
fn register_card_events(app: &AppHandle) {
    let h = app.clone();
    app.listen_any(CARD_READY_EVENT, move |_| {
        let state = h.state::<DetectState>();
        let pending = mark_ready(&mut lock(&state.card));
        if let Some(p) = pending {
            deliver(&h, p);
        }
    });
    let h = app.clone();
    app.listen_any(CARD_RECORD_EVENT, move |event| {
        if let Ok(e) = serde_json::from_str::<CardEvent>(event.payload()) {
            let is_shown = card_matches(&lock(&h.state::<DetectState>().card).shown, &e.key);
            if is_shown {
                h.state::<CalendarState>().set_picked(e.event_id.clone());
                start_meeting(&h, RECORD_MEETING_EVENT);
            }
        }
    });
    let h = app.clone();
    app.listen_any(CARD_NOT_NOW_EVENT, move |event| {
        if let Ok(e) = serde_json::from_str::<CardEvent>(event.payload()) {
            detect_calendar::decline(&h.state::<CalendarState>(), e.event_id.as_deref());
            hide_card_if_shown(&h, &e.key);
        }
    });
    let h = app.clone();
    app.listen_any(CARD_CLOSED_EVENT, move |event| {
        if let Ok(e) = serde_json::from_str::<CardEvent>(event.payload()) {
            hide_card_if_shown(&h, &e.key);
        }
    });
    let h = app.clone();
    app.listen_any(CARD_MUTE_EVENT, move |event| {
        if let Ok(e) = serde_json::from_str::<CardEvent>(event.payload()) {
            let state = h.state::<DetectState>();
            if detect_calendar::mutable_key(&e.key) {
                let settings = {
                    let mut d = lock(&state.detector);
                    d.mute(&e.key, &e.name);
                    d.settings().clone()
                };
                let _ = save_settings(&h, &settings);
            }
            hide_card_if_shown(&h, &e.key);
        }
    });
}

/// [Start recording]: the card goes, main comes forward (it may be
/// hidden — S9 hid it at a live close, or ⌘H did), and the shell is told. All on the main
/// thread; `show_main` is `show` + `set_focus` on MAIN, never on the card.
pub(crate) fn start_meeting(app: &AppHandle, main_event: &'static str) {
    hide_card(app);
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        panel::show_main(&h);
        let _ = h.emit_to(panel::MAIN_LABEL, main_event, ());
    });
}

/// Window events for the card and for main's end. Registered beside
/// `panel::on_window_event` (Tauri pushes handlers; it does not replace them).
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    #[cfg(target_os = "macos")]
    if window.label() == crate::detect_card::CARD_LABEL {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
        }
        return;
    }
    // Main destroyed = the app is going (quit, the updater's restart). The card
    // is DESTROYED, not hidden — panel.rs destroys the panel for the same
    // reason: a hidden window keeps Tauri's window map non-empty, and the
    // process would survive as a zombie with nothing on screen (M12).
    if window.label() == panel::MAIN_LABEL {
        if let WindowEvent::Destroyed = event {
            let app = window.app_handle();
            app.state::<DetectState>().supported.store(false, Ordering::Relaxed);
            #[cfg(target_os = "macos")]
            if let Some(card) = app.get_webview_window(crate::detect_card::CARD_LABEL) {
                let _ = card.destroy();
            }
        }
    }
}

// ---- Settings ------------------------------------------------------------------

#[tauri::command]
pub fn detect_settings_get(state: tauri::State<'_, DetectState>) -> DetectSettingsView {
    let d = lock(&state.detector);
    DetectSettingsView {
        supported: state.supported.load(Ordering::Relaxed),
        settings: stored(d.settings(), state.every_app.load(Ordering::Relaxed)),
    }
}

/// The switch and the person's choice (Every app or Only calls) — NOT the whole
/// object: a "Don't ask for ‹app›" chosen on the card while Settings is open
/// must not be written over by Settings' stale copy, so the muted list changes
/// only through the card and `detect_unmute`. Switching detection off takes a
/// visible card down.
#[tauri::command]
pub fn detect_settings_set(app: AppHandle, state: tauri::State<'_, DetectState>, enabled: bool, ask_other_apps: bool) -> Result<(), String> {
    let settings = {
        let mut d = lock(&state.detector);
        let s = with_switch(d.settings(), enabled);
        d.set_settings(s.clone());
        s
    };
    state.every_app.store(ask_other_apps, Ordering::Relaxed);
    if !enabled {
        hide_card(&app);
    }
    save_settings(&app, &settings)
}

/// Settings' "Ask again": drop one muted app by key.
#[tauri::command]
pub fn detect_unmute(app: AppHandle, state: tauri::State<'_, DetectState>, key: String) -> Result<(), String> {
    let settings = {
        let mut d = lock(&state.detector);
        let mut s = d.settings().clone();
        s.muted.retain(|m| m.key != key);
        d.set_settings(s.clone());
        s
    };
    save_settings(&app, &settings)
}

/// Arvid asks for any app: the same settings with the second switch on.
fn any_app(settings: DetectSettings) -> DetectSettings {
    DetectSettings { ask_other_apps: true, ..settings }
}

/// What a stored value reads as (the default when nothing is stored or it does
/// not read), asking for any app.
fn settings_from_store(value: Option<serde_json::Value>) -> DetectSettings {
    any_app(value.and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default())
}

/// `current` with the switch set, asking for any app; the muted list as it is.
fn with_switch(current: &DetectSettings, enabled: bool) -> DetectSettings {
    any_app(DetectSettings { enabled, ..current.clone() })
}

/// The person's choice, read from the stored value's own `askOtherApps`: only the boolean `false` is Only calls.
/// Nothing stored, no field or any other value is Every app.
fn every_app_from_store(value: Option<&serde_json::Value>) -> bool {
    value.and_then(|v| v.get("askOtherApps")) != Some(&serde_json::Value::Bool(false))
}

/// What the file holds: `settings` with `askOtherApps` set to the person's choice (the detector's own copy always asks
/// for every app).
fn stored(settings: &DetectSettings, every_app: bool) -> DetectSettings {
    DetectSettings { ask_other_apps: every_app, ..settings.clone() }
}

fn load_settings(app: &AppHandle) -> (DetectSettings, bool) {
    let value = app.store(STORE_FILE).ok().and_then(|s| s.get(SETTINGS_KEY));
    (settings_from_store(value.clone()), every_app_from_store(value.as_ref()))
}

fn save_settings(app: &AppHandle, settings: &DetectSettings) -> Result<(), String> {
    let store = app.store(STORE_FILE).map_err(|e| e.to_string())?;
    let choice = app.state::<DetectState>().every_app.load(Ordering::Relaxed);
    store.set(SETTINGS_KEY, serde_json::to_value(stored(settings, choice)).map_err(|e| e.to_string())?);
    store.save().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use capture_core::meeting_detect::{MutedApp, Prompt};

    #[test]
    fn only_the_unknown_property_status_on_the_first_read_means_unsupported() {
        assert!(first_read_means_unsupported(0x7768_6f3f), "'who?'");
        assert!(!first_read_means_unsupported(-1), "the off-macOS UNSUPPORTED value is not a HAL answer");
        assert!(!first_read_means_unsupported(0x6e6f_7065), "'nope' (a transient status)");
    }

    #[test]
    fn a_card_is_stale_when_the_app_let_go_or_arvid_got_busy_or_the_belt_ran_out() {
        let ok = Duration::from_secs(5);
        let s = Duration::from_secs;
        assert!(!card_is_stale(None, false, ok));
        assert!(!card_is_stale(Some(s(1)), false, ok), "a one-tick release is a device switch");
        assert!(!card_is_stale(Some(CARD_STALE_AFTER), false, ok));
        assert!(card_is_stale(Some(CARD_STALE_AFTER + s(1)), false, ok), "the app released the mic");
        assert!(card_is_stale(None, true, ok), "Arvid became busy");
        assert!(card_is_stale(None, false, CARD_BELT_TIMEOUT + s(1)), "the belt");
        assert!(!card_is_stale(None, false, CARD_BELT_TIMEOUT));
    }

    fn payload(key: &str) -> CardPayload {
        CardPayload { kind: AppKind::Browser, key: key.into(), name: key.into(), source: CardSource::Mic, event: None }
    }

    #[test]
    fn a_card_matches_only_the_app_it_is_showing() {
        let some = Some(("a".to_string(), Instant::now()));
        assert!(card_matches(&some, "a"));
        assert!(!card_matches(&some, "b"));
        assert!(!card_matches(&None, "a"));
    }

    #[test]
    fn a_prompt_is_delivered_now_when_ready_and_parked_until_ready_otherwise() {
        let now = Instant::now();
        let mut c = CardState::default();
        assert_eq!(present_decision(&mut c, true, payload("a"), now), None, "not ready: parked");
        assert!(card_matches(&c.shown, "a"));
        assert_eq!(mark_ready(&mut c), Some(payload("a")), "ready hands over the parked prompt");
        assert_eq!(mark_ready(&mut c), None);
        assert_eq!(present_decision(&mut c, true, payload("b"), now), Some(payload("b")), "ready: now");
        assert!(c.pending.is_none());
    }

    #[test]
    fn a_prompt_after_detection_was_switched_off_shows_nothing() {
        let mut c = CardState::default();
        assert_eq!(present_decision(&mut c, false, payload("a"), Instant::now()), None);
        assert!(c.shown.is_none() && c.pending.is_none());
    }

    #[test]
    fn the_settings_view_is_flat_camel_case_with_supported_first() {
        let v = DetectSettingsView {
            supported: true,
            settings: DetectSettings { enabled: true, ask_other_apps: false, muted: vec![MutedApp { key: "k".into(), name: "K".into() }] },
        };
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"supported":true,"enabled":true,"askOtherApps":false,"muted":[{"key":"k","name":"K"}]}"#
        );
    }

    #[test]
    fn the_card_payload_is_what_the_webview_switches_on() {
        let p = crate::detect_calendar::mic_card(Prompt { kind: AppKind::Browser, key: "com.google.Chrome".into(), name: "Chrome".into() }, None, false).unwrap();
        assert_eq!(serde_json::to_string(&p).unwrap(), r#"{"kind":"browser","key":"com.google.Chrome","name":"Chrome","source":"mic","event":null}"#);
    }

    #[test]
    fn card_events_carry_an_optional_event_id() {
        let e: CardEvent = serde_json::from_str(r#"{"key":"k","eventId":"e1"}"#).unwrap();
        assert_eq!((e.key.as_str(), e.name.as_str(), e.event_id.as_deref()), ("k", "", Some("e1")));
        let e: CardEvent = serde_json::from_str(r#"{"key":"k"}"#).unwrap();
        assert_eq!(e.event_id, None, "a v1-shaped emit still parses");
    }

    fn muted(key: &str, name: &str) -> MutedApp {
        MutedApp { key: key.into(), name: name.into() }
    }

    /// The person's choice is the file's `askOtherApps`: `false` is Only calls, `true` is Every app. The detector is
    /// always handed every app, with the switch and the muted list as stored; Arvid's own layer leaves out what Only
    /// calls does not ask for.
    #[test]
    fn a_stored_no_is_only_calls_and_a_stored_yes_every_app_while_the_detector_always_asks_for_every_app() {
        let stored = serde_json::json!({ "enabled": true, "askOtherApps": false, "muted": [{ "key": "com.hnc.Discord", "name": "Discord" }] });
        assert_eq!(
            settings_from_store(Some(stored.clone())),
            DetectSettings { enabled: true, ask_other_apps: true, muted: vec![muted("com.hnc.Discord", "Discord")] }
        );
        assert!(!every_app_from_store(Some(&stored)), "a stored no is Only calls");
        let yes = serde_json::json!({ "enabled": false, "askOtherApps": true, "muted": [] });
        assert_eq!(
            settings_from_store(Some(yes.clone())),
            DetectSettings { enabled: false, ask_other_apps: true, muted: vec![] },
            "switched off stays off"
        );
        assert!(every_app_from_store(Some(&yes)), "a stored yes is Every app");
    }

    /// Nothing stored, no field, or a value that is not true or false: Every app. Missing is read on the raw value,
    /// because the detector's own settings read a missing `askOtherApps` as false. The settings themselves keep today's
    /// rule (the default when they do not read), asking for every app.
    #[test]
    fn no_stored_settings_no_field_or_a_wrong_word_is_every_app_and_the_detector_gets_the_default_asking_for_every_app() {
        let default = DetectSettings { ask_other_apps: true, ..DetectSettings::default() };
        assert_eq!(settings_from_store(None), default, "nothing stored");
        assert_eq!(settings_from_store(Some(serde_json::json!({}))), default, "an empty object");
        assert_eq!(
            settings_from_store(Some(serde_json::json!({ "enabled": "yes", "askOtherApps": false }))),
            default,
            "a wrong word for the switch"
        );
        assert_eq!(settings_from_store(Some(serde_json::json!("on"))), default, "not an object at all");
        assert!(every_app_from_store(None), "nothing stored");
        for value in [
            serde_json::json!({}),
            serde_json::json!({ "enabled": true, "muted": [] }),
            serde_json::json!({ "askOtherApps": null }),
            serde_json::json!({ "askOtherApps": "false" }),
            serde_json::json!({ "askOtherApps": 0 }),
            serde_json::json!({ "askOtherApps": [false] }),
            serde_json::json!("on"),
            serde_json::json!(false),
        ] {
            assert!(every_app_from_store(Some(&value)), "{value}: Every app");
        }
        assert!(
            !every_app_from_store(Some(&serde_json::json!({ "enabled": "yes", "askOtherApps": false }))),
            "the choice is read from its own field, whatever the switch's word"
        );
        assert!(DetectState::new().every_app.load(Ordering::Relaxed), "Every app until the file is read");
    }

    #[test]
    fn switching_detection_on_or_off_keeps_any_app_and_the_muted_list() {
        let now = DetectSettings { enabled: true, ask_other_apps: false, muted: vec![muted("com.hnc.Discord", "Discord")] };
        assert_eq!(
            with_switch(&now, false),
            DetectSettings { enabled: false, ask_other_apps: true, muted: vec![muted("com.hnc.Discord", "Discord")] }
        );
        assert_eq!(
            with_switch(&now, true),
            DetectSettings { enabled: true, ask_other_apps: true, muted: vec![muted("com.hnc.Discord", "Discord")] }
        );
    }

    /// The webview sends the switch and the choice together; the command takes nothing else (never the muted list),
    /// hands the detector every app through the one rule, keeps the choice in Arvid's own layer before it saves, and
    /// switching off still takes a card on screen down.
    #[test]
    fn the_settings_command_takes_the_switch_and_the_choice_never_the_muted_list_and_a_switch_off_takes_the_card_down() {
        let _: for<'a> fn(AppHandle, tauri::State<'a, DetectState>, bool, bool) -> Result<(), String> = detect_settings_set;
        let src = include_str!("detect.rs");
        let start = src.find("pub fn detect_settings_set(").expect("the command");
        let body = &src[start..start + src[start..].find("\n}\n").expect("its end")];
        assert!(body.contains("with_switch(d.settings(), enabled)"), "the detector's settings come from the one rule, asking for every app: {body}");
        assert!(body.contains("if !enabled {") && body.contains("hide_card(&app);"), "switching off takes a shown card down: {body}");
        let kept = body.find("state.every_app.store(ask_other_apps, Ordering::Relaxed);").expect("the choice is kept in Arvid's own layer");
        assert!(kept < body.find("save_settings(&app, &settings)").expect("then saved"), "kept before the save, so the file gets the new choice: {body}");
        assert_eq!(body.matches("ask_other_apps").count(), 2, "the argument and where it is kept, never the detector's settings: {body}");
        assert!(!body.contains("muted"), "the muted list is never written from Settings: {body}");
    }

    /// Each tick the poller reads the switch in a short statement of its own, then names the tick's microphone users on
    /// its own thread with no lock held (nothing is looked up while the switch is off), never looks up or writes the log
    /// inside the detector's block, and logs into this build's meetings folder (Arvid Staging's own, never production's).
    #[test]
    fn the_poller_reads_the_switch_and_names_its_apps_outside_the_detector_s_lock_and_logs_into_the_build_s_own_folder() {
        let src = include_str!("detect.rs");
        let start = src.find("fn spawn_poller(").expect("the poller");
        let poller = &src[start..start + src[start..].find("fn present(").expect("the poller ends where present begins")];
        let switch = poller
            .find("let asking = names::asking(lock(&state.detector).settings().enabled, state.every_app.load(Ordering::Relaxed));")
            .expect("the switch and the person's choice, read in a statement of its own so the lock is released at once");
        let rewrite = poller.find(".rewrite(").expect("the poller rewrites the tick's microphone users");
        assert!(
            poller[rewrite..].starts_with(".rewrite(&users, asking, |pid| names::app_of(pid, home.as_deref()))"),
            "the Mac's real lookup, over the tick's users, only while the switch is on"
        );
        let block = poller.find("let mut d = lock(&state.detector);").expect("the detector's block");
        let card = poller.find("lock(&state.card)").expect("the card's lock");
        assert!(switch < rewrite && rewrite < block && rewrite < card, "the switch first, then the lookup, before either lock is held");
        let held = &poller[block..block + poller[block..].find("(prompt, stale)").expect("the block ends with its answer")];
        assert!(!held.contains(".rewrite(") && !held.contains("log::"), "no lookup and no log write while the detector's lock is held: {held}");
        assert_eq!(poller.matches("lock(&state.detector)").count(), 2, "the switch's short read and the detector's block, nothing else");
        assert_eq!(poller.matches(".observe(").count(), 1, "one tick, one observe");
        assert!(poller.contains("let home = app.path().home_dir().ok();"), "the home folder, for the places the Mac guards");
        assert!(poller.contains("index::logs_dir(&docs, identity::BUILD)"), "the log goes into this build's meetings folder");
    }

    /// What the file gets: the detector's copy with `askOtherApps` set to the person's choice. Every save goes through
    /// it, so Only calls survives the switch, a mute on the card and "Ask again", and reads back as Only calls while the
    /// detector still asks for every app.
    #[test]
    fn every_save_writes_the_person_s_choice_so_only_calls_survives_the_switch_a_mute_and_ask_again() {
        let mut d = Detector::new(settings_from_store(Some(serde_json::json!({ "enabled": true, "askOtherApps": false, "muted": [] }))));
        assert!(d.settings().ask_other_apps, "the detector asks for every app");
        let read_back = |s: &DetectSettings| {
            let v = serde_json::to_value(s).unwrap();
            (every_app_from_store(Some(&v)), settings_from_store(Some(v)))
        };
        let file = stored(d.settings(), false);
        assert!(!file.ask_other_apps, "the choice, not the detector's copy");
        assert!(!read_back(&file).0, "Only calls reads back as Only calls");
        d.set_settings(with_switch(d.settings(), false));
        d.set_settings(with_switch(d.settings(), true));
        assert!(!stored(d.settings(), false).ask_other_apps, "after the switch off and on");
        d.mute("com.hnc.Discord", "Discord");
        let file = stored(d.settings(), false);
        assert_eq!(file, DetectSettings { enabled: true, ask_other_apps: false, muted: vec![muted("com.hnc.Discord", "Discord")] }, "after a mute on the card");
        let (every, settings) = read_back(&file);
        assert!(!every, "Only calls survives the mute");
        assert_eq!(
            settings,
            DetectSettings { enabled: true, ask_other_apps: true, muted: vec![muted("com.hnc.Discord", "Discord")] },
            "and the detector still asks for every app"
        );
        let mut again = d.settings().clone();
        again.muted.retain(|m| m.key != "com.hnc.Discord");
        assert_eq!(stored(&again, false), DetectSettings { enabled: true, ask_other_apps: false, muted: vec![] }, "after Ask again");
        assert!(stored(d.settings(), true).ask_other_apps, "Every app is written as true");
        let view = DetectSettingsView { supported: true, settings: stored(d.settings(), false) };
        assert!(serde_json::to_string(&view).unwrap().contains(r#""askOtherApps":false"#), "Settings is shown the person's choice");
    }

    /// Launch keeps exactly the choice the file holds: `load_settings` reads it from the one stored value, and `start`
    /// keeps what it read, so Only calls survives a restart.
    #[test]
    fn launch_keeps_the_choice_the_stored_value_holds() {
        let src = include_str!("detect.rs");
        let code = &src[..src.find("#[cfg(test)]\nmod tests {").expect("the code ends where its tests begin")];
        let body = |name: &str| {
            let at = code.find(name).unwrap_or_else(|| panic!("{name}"));
            &code[at..at + code[at..].find("\n}\n").expect("its end")]
        };
        let load = body("fn load_settings(");
        assert!(load.contains("every_app_from_store(value.as_ref())"), "the choice is read from the stored value: {load}");
        let launch = body("pub fn start(");
        assert!(launch.contains("let (settings, every_app) = load_settings(app);"), "launch reads both: {launch}");
        assert!(launch.contains("state.every_app.store(every_app, Ordering::Relaxed);"), "and keeps the choice it read: {launch}");
    }

    /// The file is written in one place, which writes the person's choice; launch keeps the choice the file holds; and
    /// Settings is shown it.
    #[test]
    fn the_file_is_written_in_one_place_with_the_person_s_choice_and_settings_is_shown_it() {
        let src = include_str!("detect.rs");
        let code = &src[..src.find("#[cfg(test)]\nmod tests {").expect("the code ends where its tests begin")];
        let body = |name: &str| {
            let at = code.find(name).unwrap_or_else(|| panic!("{name}"));
            &code[at..at + code[at..].find("\n}\n").expect("its end")]
        };
        assert_eq!(code.matches("store.set(").count(), 1, "one place writes the file");
        let save = body("fn save_settings(");
        assert!(
            save.contains("store.set(") && save.contains("stored(settings, ") && save.contains("every_app.load(Ordering::Relaxed)"),
            "it writes the person's choice: {save}"
        );
        assert!(code.matches("save_settings(&").count() >= 3, "the switch and the choice, a mute and Ask again all save through it");
        let load = body("fn load_settings(");
        assert!(load.contains("settings_from_store(") && load.contains("every_app_from_store("), "both read from the one stored value: {load}");
        let launch = body("pub fn start(");
        assert!(launch.contains("every_app.store("), "launch keeps the choice the file holds: {launch}");
        assert!(launch.contains("d.set_settings(settings)"), "launch hands the detector the settings as read, asking for every app: {launch}");
        let get = body("pub fn detect_settings_get(");
        assert!(get.contains("stored(") && get.contains("every_app.load(Ordering::Relaxed)"), "Settings is shown the person's choice: {get}");
    }

    /// The whole rule as the poller runs it: the stored choice, the rewrite with the app's own name, then the detector.
    /// Only calls: Claude's voice mode (its helper) and Zoom's helper bring a card, a dictation app does not and writes
    /// no line. Every app (a stored yes, or no field): the dictation app brings one too.
    #[test]
    fn only_calls_asks_for_claude_and_zoom_s_helper_and_not_a_dictation_app_and_every_app_asks_for_all_three() {
        use capture_core::meeting_detect::MicUser;
        let claude = MicUser { pid: 501, bundle_id: Some("com.anthropic.claudefordesktop.helper".into()), name: Some("Claude Helper (".into()) };
        let zoom = MicUser { pid: 700, bundle_id: Some("us.zoom.ZoomCefHelper.renderer".into()), name: Some("ZoomCefHelper (".into()) };
        let dictate = MicUser { pid: 601, bundle_id: Some("com.example.dictate.helper".into()), name: Some("Dictate Helper".into()) };
        let lookup = |pid: u32| match pid {
            501 => names::Lookup::App { id: "com.anthropic.claudefordesktop".into(), name: "Claude".into() },
            700 => names::Lookup::App { id: "us.zoom.xos".into(), name: "zoom.us".into() },
            _ => names::Lookup::App { id: "com.example.dictate".into(), name: "Dictate".into() },
        };
        let first_card = |stored: serde_json::Value, user: &MicUser| {
            let every_app = every_app_from_store(Some(&stored));
            let mut d = Detector::new(settings_from_store(Some(stored)));
            let asking = names::asking(d.settings().enabled, every_app);
            let mut known = names::AppNames::new();
            let b = Instant::now();
            assert_eq!(d.observe(&[], b, false, true), None);
            let mut prompt = None;
            for s in [1, 6] {
                let (users, held) = known.rewrite(std::slice::from_ref(user), asking, lookup);
                assert!(held.is_empty(), "no line for any of these apps");
                prompt = d.observe(&users, b + Duration::from_secs(s), false, true);
            }
            prompt.map(|p| (p.kind, p.key))
        };
        let only_calls = serde_json::json!({ "enabled": true, "askOtherApps": false, "muted": [] });
        assert_eq!(first_card(only_calls.clone(), &claude), Some((AppKind::Other, "com.anthropic.claudefordesktop".to_string())), "Only calls: Claude");
        assert_eq!(first_card(only_calls.clone(), &zoom), Some((AppKind::Meeting, "us.zoom.xos".to_string())), "Only calls: Zoom, through its helper");
        assert_eq!(first_card(only_calls, &dictate), None, "Only calls: no card for a dictation app");
        for every in [serde_json::json!({ "enabled": true, "askOtherApps": true, "muted": [] }), serde_json::json!({ "enabled": true, "muted": [] })] {
            assert_eq!(first_card(every.clone(), &dictate), Some((AppKind::Other, "com.example.dictate".to_string())), "Every app: {every}");
            assert_eq!(first_card(every, &claude), Some((AppKind::Other, "com.anthropic.claudefordesktop".to_string())));
        }
    }

    /// A card on screen for an app the new choice leaves out stays for a device switch's three seconds and then goes, as
    /// when the app lets go of the microphone (the next ticks leave it out); no new card comes for it.
    #[test]
    fn a_card_for_an_app_only_calls_leaves_out_goes_as_when_the_app_lets_go() {
        use capture_core::meeting_detect::MicUser;
        let dictate = MicUser { pid: 601, bundle_id: Some("com.example.dictate.helper".into()), name: Some("Dictate Helper".into()) };
        let lookup = |_: u32| names::Lookup::App { id: "com.example.dictate".into(), name: "Dictate".into() };
        let mut d = Detector::new(settings_from_store(Some(serde_json::json!({ "enabled": true, "askOtherApps": true, "muted": [] }))));
        let mut known = names::AppNames::new();
        let b = Instant::now();
        let at = |s: u64| b + Duration::from_secs(s);
        assert_eq!(d.observe(&[], at(0), false, true), None);
        let every = names::asking(true, true);
        let (users, _) = known.rewrite(std::slice::from_ref(&dictate), every, lookup);
        assert_eq!(d.observe(&users, at(1), false, true), None);
        let (users, _) = known.rewrite(std::slice::from_ref(&dictate), every, lookup);
        let card = d.observe(&users, at(6), false, true).expect("Every app: the dictation app's card");
        assert_eq!(card.key, "com.example.dictate");
        let only = names::asking(true, false);
        for s in [7, 8, 9, 10] {
            let (users, held) = known.rewrite(std::slice::from_ref(&dictate), only, lookup);
            assert!(users.is_empty() && held.is_empty(), "left out, with no line");
            assert_eq!(d.observe(&users, at(s), false, true), None, "no new card");
        }
        assert!(!card_is_stale(d.absent_for(&card.key, at(9)), false, Duration::from_secs(3)), "within three seconds the card stays");
        assert!(card_is_stale(d.absent_for(&card.key, at(10)), false, Duration::from_secs(4)), "then it goes, as when the app lets go");
    }
}
