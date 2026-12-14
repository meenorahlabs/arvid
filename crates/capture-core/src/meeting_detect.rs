//! Meeting detection (MEE-276): who is using the microphone, and whether to
//! offer to start Arvid. Two halves, one file (system_audio.rs's shape):
//!
//! - PLATFORM-NEUTRAL: `MicUser` (what any OS reports), `classify` (bundle id →
//!   app), `DetectSettings`, and `Detector` — a pure state machine over
//!   snapshots of mic users. Everything here is `cargo test`ed and compiled on
//!   every platform; Windows (MEE-278) reuses it unchanged.
//! - macOS ONLY: `read_mic_users`, the Core Audio HAL read of the process
//!   objects (macOS 14.2+), through hand-declared C calls — no listener blocks
//!   (the `IsRunningInput` listener never fires; the app POLLS), so no objc2
//!   binding crate and no `Cargo.lock` movement. Elsewhere it is `Err(UNSUPPORTED)`.
//!
//! The rules (MEE-276 "Rule", v1):
//! - A SESSION is one app holding the mic, keyed by the classifier's `key`, not
//!   by PID: Chrome's helper PIDs churn and Zoom/Teams move the mic between
//!   processes. A session survives a release shorter than `GRACE` (mute/unmute,
//!   a device switch) with its answer intact — that is what stops re-prompt
//!   storms and what makes "Not now" stick.
//! - ASK once the app has held the mic for `DEBOUNCE` continuously. While Arvid
//!   is busy, or within `BUSY_COOLDOWN` after, nobody is asked: a session that
//!   overlaps that time is postponed and asked once Arvid is clear, with the
//!   `DEBOUNCE` counted from the end of the cooldown (a back-to-back call gets
//!   its card). Two kinds of session are instead closed: one whose
//!   presence began at or before the START of the busy period (the call Arvid
//!   is recording), and Safari (Arvid's own webview holds the mic through
//!   WebKit's GPU process — the same bundle id as Safari, a PID that is not
//!   ours — and `set_busy` can land after the mic is taken). Any session
//!   already answered (asked, seeded, muted…) that holds the mic on a busy tick
//!   is the recorded call too; a Pending one follows the postpone rule above.
//!   A recorded call's session stays closed while it holds the mic without a
//!   gap. When it returns within `GRACE` after an absence of at least
//!   `RESET_MIN_GAP`, on a tick when Arvid is not busy, it is a new call and is
//!   asked like any other (postponed through the cooldown, then the
//!   `DEBOUNCE`), subject to the usual checks (muted app, settings off). Not
//!   reopened: a return while Arvid is busy (a mute inside the recording), a
//!   blip shorter than `RESET_MIN_GAP` (a device switch after Stop), and Safari
//!   (Arvid's own webview must never produce a card after a recording — so a
//!   real Safari call within `GRACE` after a recording is not asked). A new
//!   call that starts while Arvid is still finishing the previous meeting
//!   counts as the same call. A session never held during a busy tick keeps
//!   its answer across a gap ("Not now").
//! - ONE ask per session; the FIRST snapshot seeds silently (a call already
//!   running at launch is one the user is already looking at Arvid for); one
//!   card at a time, Meeting before Browser before Other, the rest dropped.
//! - Never for System processes (daemons, Arvid itself); Other apps only when
//!   `ask_other_apps`; never for a muted key; nothing when `enabled` is off.
//!   A session held back only by those two switches is not closed for good: when the switch
//!   allowing it is turned on, it is asked `DEBOUNCE` later if the app still holds the mic, so
//!   switching detection on mid-call asks about the call already running. Muted, seeded, asked,
//!   dropped and busy-closed sessions stay closed. If Arvid is busy at that moment the busy rules
//!   apply as to any pending session.
//!
//! `Instant` excludes sleep on macOS: a session's grace spans a lid close.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// One process holding an active input stream — what macOS's process objects
/// and (MEE-278) Windows' capture sessions both produce.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MicUser {
    pub pid: u32,
    pub bundle_id: Option<String>,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AppKind {
    Meeting,
    Browser,
    Other,
    System,
}

/// The classifier's verdict. `key` is the canonical id every helper/PID of the
/// app maps to — muting "Chrome" covers every `com.google.Chrome.helper*`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AppInfo {
    pub kind: AppKind,
    pub key: String,
    pub name: String,
}

struct Rule {
    kind: AppKind,
    key: &'static str,
    name: &'static str,
    /// Bundle-id prefixes (a helper's id starts with its app's).
    bundles: &'static [&'static str],
    /// Process names, for daemons with no bundle id (FaceTime's `avconferenced`).
    names: &'static [&'static str],
}

/// Exact apps FIRST, then the `com.apple.` catch-all below — or FaceTime would
/// be a System process.
/// The classifier's key for Safari — also what Arvid's own webview looks like (WebKit's GPU process).
const SAFARI_KEY: &str = "com.apple.Safari";

const RULES: &[Rule] = &[
    Rule { kind: AppKind::Meeting, key: "us.zoom.xos", name: "Zoom", bundles: &["us.zoom.xos"], names: &["zoom.us"] },
    // A prefix matches `<prefix>` and `<prefix>.<anything>` — so `teams2` and
    // `webexmeetingsapp` are listed on their own; they are not dotted children.
    Rule { kind: AppKind::Meeting, key: "com.microsoft.teams", name: "Teams", bundles: &["com.microsoft.teams", "com.microsoft.teams2"], names: &[] },
    Rule { kind: AppKind::Meeting, key: "com.tinyspeck.slackmacgap", name: "Slack", bundles: &["com.tinyspeck.slackmacgap"], names: &[] },
    Rule { kind: AppKind::Meeting, key: "com.apple.FaceTime", name: "FaceTime", bundles: &["com.apple.FaceTime", "com.apple.avconferenced"], names: &["avconferenced"] },
    Rule { kind: AppKind::Meeting, key: "com.cisco.webex", name: "Webex", bundles: &["com.cisco.webex", "com.cisco.webexmeetingsapp", "com.webex"], names: &[] },
    // The spec's list ends here (Zoom, Teams, Slack, FaceTime, Webex). Discord
    // and the like are "other apps" until someone adds them (O3).
    Rule { kind: AppKind::Browser, key: "com.google.Chrome", name: "Chrome", bundles: &["com.google.Chrome"], names: &[] },
    // Every WebKit-embedding app shows as the GPU process — Safari is the honest guess (decision 10, O3).
    Rule { kind: AppKind::Browser, key: SAFARI_KEY, name: "Safari", bundles: &["com.apple.WebKit.GPU", "com.apple.Safari"], names: &[] },
    Rule { kind: AppKind::Browser, key: "com.microsoft.edgemac", name: "Edge", bundles: &["com.microsoft.edgemac"], names: &[] },
    Rule { kind: AppKind::Browser, key: "com.brave.Browser", name: "Brave", bundles: &["com.brave.Browser"], names: &[] },
    Rule { kind: AppKind::Browser, key: "company.thebrowser.Browser", name: "Arc", bundles: &["company.thebrowser.Browser"], names: &[] },
    Rule { kind: AppKind::Browser, key: "org.mozilla.firefox", name: "Firefox", bundles: &["org.mozilla.firefox"], names: &[] },
];

/// Arvid's own bundle ids, closed, open and staging (AGENTS.md): never a prompt, whatever holds the mic. Exact matches only.
const OWN_BUNDLES: &[&str] = &["com.meenorah.arvid.capture", "com.meenorah.arvid.open", "com.meenorah.arvid.staging"];

pub fn classify(bundle_id: Option<&str>, name: Option<&str>) -> AppInfo {
    let bundle = bundle_id.unwrap_or("");
    let proc_name = name.unwrap_or("");
    let system = |key: &str, name: &str| AppInfo { kind: AppKind::System, key: key.into(), name: name.into() };
    if OWN_BUNDLES.contains(&bundle) {
        return system(bundle, proc_name);
    }
    for rule in RULES {
        let by_bundle = !bundle.is_empty() && rule.bundles.iter().any(|b| bundle == *b || bundle.starts_with(&format!("{b}.")));
        let by_name = !proc_name.is_empty() && rule.names.contains(&proc_name);
        if by_bundle || by_name {
            return AppInfo { kind: rule.kind, key: rule.key.into(), name: rule.name.into() };
        }
    }
    // Daemons and Apple's own processes: no bundle id, or Apple's namespace.
    if bundle.is_empty() && proc_name.is_empty() {
        return system("", "");
    }
    if bundle.is_empty() && proc_name.ends_with('d') && !proc_name.contains(' ') {
        // `historicalaudiod`, `corespeechd`, `coreaudiod`… — a bundle-less daemon.
        return system("", proc_name);
    }
    if bundle.starts_with("com.apple.") {
        return system(bundle, proc_name);
    }
    if bundle.is_empty() {
        return AppInfo { kind: AppKind::Other, key: proc_name.into(), name: proc_name.into() };
    }
    let display = if proc_name.is_empty() { bundle.rsplit('.').next().unwrap_or(bundle) } else { proc_name };
    AppInfo { kind: AppKind::Other, key: bundle.into(), name: display.into() }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MutedApp {
    pub key: String,
    pub name: String,
}

/// Persisted by the app (tauri-plugin-store `detect.json`, or `detect.dev.json` in a
/// debug build; key `settings`).
/// `default` on every field: an older file, or `{}`, still loads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DetectSettings {
    pub enabled: bool,
    pub ask_other_apps: bool,
    pub muted: Vec<MutedApp>,
}

impl Default for DetectSettings {
    fn default() -> Self {
        // A dev build (`tauri dev`) beside the installed Arvid would prompt for
        // the same call and see the other's WebKit process: OFF in debug, ON in
        // release. The tester turns it on in Settings.
        Self { enabled: !cfg!(debug_assertions), ask_other_apps: false, muted: Vec::new() }
    }
}

/// What the detector asks the app to show.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prompt {
    pub kind: AppKind,
    pub key: String,
    pub name: String,
}

/// Held the mic this long, continuously, before we ask.
pub const DEBOUNCE: Duration = Duration::from_secs(5);
/// A release shorter than this continues the same session (the longest mic gap treated as the same call).
pub const GRACE: Duration = Duration::from_secs(90);
/// After Arvid stops being busy, nobody is asked for this long (Arvid's own tail: the mic
/// release / re-acquire around a stop). A session that overlaps busy or this window is
/// postponed, not dropped, except the recorded call and Safari (see the module doc): its
/// `DEBOUNCE` counts from the end of the window.
pub const BUSY_COOLDOWN: Duration = Duration::from_secs(10);

/// The shortest absence after which a recorded call's session returns as a NEW call (a blip or a
/// device switch right after Stop is the same call).
const RESET_MIN_GAP: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Answer {
    /// Not asked yet.
    Pending,
    /// Asked (the card was shown, whatever the user did with it).
    Asked,
    /// Will never be asked in this session: seeded, dropped, muted.
    Suppressed,
    /// Held back only by the settings switch (detection off, or an Other app while Other apps are
    /// off). Turning the switch on makes it `Pending` again; every other reason stays closed.
    SuppressedBySettings,
    /// The call Arvid recorded: closed by the busy rule, or answered/suppressed and then present on a
    /// busy tick. Like `Suppressed`, except that a revival on a tick when Arvid is not busy makes it
    /// `Pending` again (the eligibility check still applies muted / enabled / other-apps).
    SuppressedByBusy,
}

#[derive(Debug)]
struct Session {
    app: AppInfo,
    present: bool,
    /// Start of the current CONTINUOUS presence (reset when it comes back after a gap).
    present_since: Instant,
    last_seen: Instant,
    answer: Answer,
    /// Set when the settings switch revived this session: the next tick restarts its continuous
    /// presence (`set_settings` has no clock), so the card comes `DEBOUNCE` after the switch.
    restart: bool,
}

pub struct Detector {
    settings: DetectSettings,
    excluded: HashSet<u32>,
    sessions: HashMap<String, Session>,
    seeded: bool,
    /// The latest tick on which Arvid was busy.
    last_busy_at: Option<Instant>,
    /// When the current or most recent busy period began (kept after it ends).
    busy_since: Option<Instant>,
    /// Was the previous tick busy? (Marks the start of a busy period.)
    was_busy: bool,
}

impl Detector {
    pub fn new(settings: DetectSettings) -> Self {
        Self { settings, excluded: HashSet::new(), sessions: HashMap::new(), seeded: false, last_busy_at: None, busy_since: None, was_busy: false }
    }

    pub fn settings(&self) -> &DetectSettings {
        &self.settings
    }

    pub fn set_settings(&mut self, settings: DetectSettings) {
        let old = std::mem::replace(&mut self.settings, settings);
        let s = &self.settings;
        if (s.enabled && !old.enabled) || (s.ask_other_apps && !old.ask_other_apps) {
            for sess in self.sessions.values_mut() {
                let allowed = s.enabled && (sess.app.kind != AppKind::Other || s.ask_other_apps);
                if sess.answer == Answer::SuppressedBySettings && allowed {
                    sess.answer = Answer::Pending;
                    sess.restart = true;
                }
            }
        }
    }

    /// A PID never counted: Arvid's own. (The tap helper and Arvid's WebKit
    /// process are not excluded by PID: the tap helper is covered by the busy gate,
    /// the webview by the Safari rule.)
    pub fn exclude_pid(&mut self, pid: u32) {
        self.excluded.insert(pid);
    }

    /// Is this app holding the mic in the LAST snapshot?
    pub fn is_active(&self, key: &str) -> bool {
        self.sessions.get(key).is_some_and(|s| s.present)
    }

    /// How long this app has been absent: `None` while present, or once the
    /// session is forgotten. The app's hide reads it with hysteresis.
    pub fn absent_for(&self, key: &str, now: Instant) -> Option<Duration> {
        self.sessions.get(key).and_then(|s| (!s.present).then(|| now.duration_since(s.last_seen)))
    }

    /// "Don't ask for ‹app›": remembered in the settings (the app persists them)
    /// and closed for the current session too.
    pub fn mute(&mut self, key: &str, name: &str) {
        if !self.settings.muted.iter().any(|m| m.key == key) {
            self.settings.muted.push(MutedApp { key: key.into(), name: name.into() });
        }
        if let Some(s) = self.sessions.get_mut(key) {
            s.answer = Answer::Suppressed;
        }
    }

    /// One tick. `busy` is the app's live answer (the shell's registry OR the tap
    /// sidecar alive); `can_prompt` is false while a card is up. Returns at
    /// most one prompt and marks it asked.
    pub fn observe(&mut self, users: &[MicUser], now: Instant, busy: bool, can_prompt: bool) -> Option<Prompt> {
        if busy {
            if !self.was_busy {
                self.busy_since = Some(now);
            }
            self.last_busy_at = Some(now);
        }
        self.was_busy = busy;
        // Who holds the mic now, by app.
        let mut present: HashMap<String, AppInfo> = HashMap::new();
        for u in users {
            if self.excluded.contains(&u.pid) {
                continue;
            }
            let app = classify(u.bundle_id.as_deref(), u.name.as_deref());
            if app.kind == AppKind::System {
                continue;
            }
            present.entry(app.key.clone()).or_insert(app);
        }
        // FIRST forget sessions absent longer than the grace — before matching
        // the present users, or an app returning after a long absence would
        // revive its old session (and its old answer: a "Don't ask" that
        // Settings has since undone) instead of starting a new one.
        // A session PRESENT on the last snapshot is never expired by a long
        // tick gap (a stalled poller, 90 s of skipped ticks while coreaudiod
        // restarts): only an ABSENCE longer than the grace ends a session.
        self.sessions.retain(|_, s| s.present || now.duration_since(s.last_seen) <= GRACE);
        let was_present: HashSet<String> =
            self.sessions.iter().filter(|(_, s)| s.present).map(|(k, _)| k.clone()).collect();
        for s in self.sessions.values_mut() {
            s.present = false;
        }
        // Sessions: continue, revive (a fresh continuous window), or start.
        for (key, app) in present {
            match self.sessions.get_mut(&key) {
                Some(s) => {
                    let gap = now.duration_since(s.last_seen);
                    s.present = true;
                    s.last_seen = now;
                    if !was_present.contains(&key) {
                        s.present_since = now;
                        // A new call in the same app after the recorded one ended: not on a busy
                        // tick, not after a blip shorter than RESET_MIN_GAP, never Safari.
                        if s.answer == Answer::SuppressedByBusy && !busy && gap >= RESET_MIN_GAP && s.app.key != SAFARI_KEY {
                            s.answer = Answer::Pending;
                        }
                    }
                }
                None => {
                    let answer = if self.seeded { Answer::Pending } else { Answer::Suppressed };
                    self.sessions.insert(key, Session { app, present: true, present_since: now, last_seen: now, answer, restart: false });
                }
            }
        }
        self.seeded = true;
        // A session the settings switch just revived counts its debounce from now.
        for s in self.sessions.values_mut() {
            if s.restart {
                s.present_since = now;
                s.restart = false;
            }
        }
        // On a busy tick every session that already has its answer is the call being
        // recorded: it can be asked again if the app returns after a gap once Arvid is clear.
        if busy {
            for s in self.sessions.values_mut() {
                if s.present && s.answer != Answer::Pending {
                    s.answer = Answer::SuppressedByBusy;
                }
            }
        }

        // Eligibility.
        let mut candidates: Vec<&mut Session> = Vec::new();
        for s in self.sessions.values_mut() {
            if s.answer != Answer::Pending || !s.present {
                continue;
            }
            // Overlaps a busy period or its cooldown: closed (until the app returns after a gap) if it is the
            // call Arvid was recording (or looks like Arvid itself), else postponed.
            let mut debounce_from = s.present_since;
            if let Some(b) = self.last_busy_at.filter(|b| s.present_since < *b + BUSY_COOLDOWN) {
                let clear_at = b + BUSY_COOLDOWN;
                if self.busy_since.is_some_and(|since| s.present_since <= since) || s.app.key == SAFARI_KEY {
                    s.answer = Answer::SuppressedByBusy;
                    continue;
                }
                debounce_from = clear_at;
            }
            // `now < debounce_from` is a belt: `duration_since` saturates to zero today.
            if now < debounce_from || now.duration_since(debounce_from) < DEBOUNCE {
                continue;
            }
            if self.settings.muted.iter().any(|m| m.key == s.app.key) || s.app.kind == AppKind::System {
                s.answer = Answer::Suppressed;
                continue;
            }
            if !self.settings.enabled || (s.app.kind == AppKind::Other && !self.settings.ask_other_apps) {
                s.answer = Answer::SuppressedBySettings;
                continue;
            }
            candidates.push(s);
        }
        if candidates.is_empty() {
            return None;
        }
        // Meeting before Browser before Other; earliest first. One is asked; the
        // rest are dropped, not queued (decision 5).
        let rank = |k: AppKind| match k { AppKind::Meeting => 0, AppKind::Browser => 1, AppKind::Other => 2, AppKind::System => 3 };
        candidates.sort_by_key(|s| (rank(s.app.kind), s.present_since));
        let mut prompt = None;
        for (i, s) in candidates.into_iter().enumerate() {
            if i == 0 && can_prompt {
                s.answer = Answer::Asked;
                prompt = Some(Prompt { kind: s.app.kind, key: s.app.key.clone(), name: s.app.name.clone() });
            } else {
                s.answer = Answer::Suppressed;
            }
        }
        prompt
    }
}

/// Reading the platform failed for want of a platform: `read_mic_users` off macOS.
pub const UNSUPPORTED: i32 = -1;

// ---- macOS: the HAL read (14.2+) ----------------------------------------------
// Hand-declared, not a binding crate: three C functions and six constants from
// AudioHardware.h. Polling only — the process objects' `IsRunningInput`
// listener never fires (Apple forums 770348; home-assistant/iOS#5635), so no
// listener blocks and no block2.
#[cfg(target_os = "macos")]
pub(crate) mod hal {
    use std::ffi::{c_char, c_void};

    pub type AudioObjectID = u32;
    pub type OSStatus = i32;

    /// `AudioObjectPropertyAddress`: three UInt32s.
    #[repr(C)]
    pub struct PropertyAddress {
        pub selector: u32,
        pub scope: u32,
        pub element: u32,
    }

    pub const fn fourcc(b: &[u8; 4]) -> u32 {
        u32::from_be_bytes(*b)
    }
    /// kAudioObjectSystemObject
    pub const SYSTEM_OBJECT: AudioObjectID = 1;
    /// kAudioObjectPropertyScopeGlobal
    pub const SCOPE_GLOBAL: u32 = fourcc(b"glob");
    /// kAudioObjectPropertyElementMain
    pub const ELEMENT_MAIN: u32 = 0;
    /// kAudioHardwarePropertyProcessObjectList — one AudioObjectID per client process
    pub const PROCESS_OBJECT_LIST: u32 = fourcc(b"prs#");
    /// kAudioProcessPropertyPID — pid_t
    pub const PROCESS_PID: u32 = fourcc(b"ppid");
    /// kAudioProcessPropertyBundleID — CFStringRef, caller releases
    pub const PROCESS_BUNDLE_ID: u32 = fourcc(b"pbid");
    /// kAudioProcessPropertyIsRunningInput — UInt32, 1 = ≥ 1 active input stream
    pub const PROCESS_IS_RUNNING_INPUT: u32 = fourcc(b"piri");
    /// kCFStringEncodingUTF8
    pub const CF_UTF8: u32 = 0x0800_0100;

    #[link(name = "CoreAudio", kind = "framework")]
    extern "C" {
        pub fn AudioObjectGetPropertyDataSize(
            id: AudioObjectID,
            address: *const PropertyAddress,
            qualifier_size: u32,
            qualifier: *const c_void,
            out_size: *mut u32,
        ) -> OSStatus;
        pub fn AudioObjectGetPropertyData(
            id: AudioObjectID,
            address: *const PropertyAddress,
            qualifier_size: u32,
            qualifier: *const c_void,
            io_size: *mut u32,
            out_data: *mut c_void,
        ) -> OSStatus;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        pub fn CFStringGetCString(s: *const c_void, buffer: *mut c_char, buffer_size: isize, encoding: u32) -> u8;
        pub fn CFRelease(cf: *const c_void);
    }
    extern "C" {
        /// libproc (in libSystem): the process's executable name.
        pub fn proc_name(pid: i32, buffer: *mut c_void, buffer_size: u32) -> i32;
    }

    pub fn address(selector: u32) -> PropertyAddress {
        PropertyAddress { selector, scope: SCOPE_GLOBAL, element: ELEMENT_MAIN }
    }
}

/// The HAL's client process objects. `Err(status)` when the selector is
/// unknown (macOS < 14.2).
#[cfg(target_os = "macos")]
fn process_object_ids() -> Result<Vec<u32>, i32> {
    use hal::*;
    use std::ffi::c_void;
    use std::mem::size_of;

    let list = address(PROCESS_OBJECT_LIST);
    let mut size: u32 = 0;
    let status = unsafe { AudioObjectGetPropertyDataSize(SYSTEM_OBJECT, &list, 0, std::ptr::null(), &mut size) };
    if status != 0 {
        return Err(status);
    }
    let mut ids = vec![0u32; size as usize / size_of::<u32>()];
    if !ids.is_empty() {
        let status = unsafe {
            AudioObjectGetPropertyData(SYSTEM_OBJECT, &list, 0, std::ptr::null(), &mut size, ids.as_mut_ptr() as *mut c_void)
        };
        if status != 0 {
            return Err(status);
        }
        ids.truncate(size as usize / size_of::<u32>());
    }
    Ok(ids)
}

/// Every process holding an active input stream right now. `Err(status)` when
/// the HAL refuses the selector (`'who?'`, macOS < 14.2) or a call fails
/// for another reason. The app reads only the `'who?'` answer on its FIRST read
/// as "detection unavailable"; every other error is one skipped tick.
#[cfg(target_os = "macos")]
pub fn read_mic_users() -> Result<Vec<MicUser>, i32> {
    use hal::*;
    // The 4-byte flag first; the PID and the CFString only for the few running.
    let mut users = Vec::new();
    for id in process_object_ids()? {
        if read_u32(id, PROCESS_IS_RUNNING_INPUT) != Some(1) {
            continue;
        }
        let Some(pid) = read_u32(id, PROCESS_PID) else { continue };
        users.push(MicUser { pid, bundle_id: read_bundle_id(id), name: proc_name_of(pid) });
    }
    Ok(users)
}

#[cfg(target_os = "macos")]
fn read_u32(id: u32, selector: u32) -> Option<u32> {
    let addr = hal::address(selector);
    let mut value: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        hal::AudioObjectGetPropertyData(id, &addr, 0, std::ptr::null(), &mut size, &mut value as *mut u32 as *mut std::ffi::c_void)
    };
    (status == 0 && size as usize == std::mem::size_of::<u32>()).then_some(value)
}

#[cfg(target_os = "macos")]
fn read_bundle_id(id: u32) -> Option<String> {
    use std::ffi::c_void;
    let addr = hal::address(hal::PROCESS_BUNDLE_ID);
    let mut cf: *const c_void = std::ptr::null();
    let mut size = std::mem::size_of::<*const c_void>() as u32;
    let status = unsafe {
        hal::AudioObjectGetPropertyData(id, &addr, 0, std::ptr::null(), &mut size, &mut cf as *mut *const c_void as *mut c_void)
    };
    if status != 0 || cf.is_null() {
        return None;
    }
    let mut buf = vec![0u8; 512];
    let ok = unsafe { hal::CFStringGetCString(cf, buf.as_mut_ptr() as *mut std::ffi::c_char, buf.len() as isize, hal::CF_UTF8) };
    unsafe { hal::CFRelease(cf) }; // the header: the caller releases it
    if ok == 0 {
        return None;
    }
    let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    Some(String::from_utf8_lossy(&buf[..end]).into_owned())
}

#[cfg(target_os = "macos")]
fn proc_name_of(pid: u32) -> Option<String> {
    let mut buf = vec![0u8; 256];
    let n = unsafe { hal::proc_name(pid as i32, buf.as_mut_ptr() as *mut std::ffi::c_void, buf.len() as u32) };
    (n > 0).then(|| String::from_utf8_lossy(&buf[..n as usize]).into_owned())
}

#[cfg(not(target_os = "macos"))]
pub fn read_mic_users() -> Result<Vec<MicUser>, i32> {
    Err(UNSUPPORTED)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn base() -> Instant { Instant::now() }
    fn at(b: Instant, secs: u64) -> Instant { b + Duration::from_secs(secs) }
    fn user(pid: u32, bundle: Option<&str>, name: Option<&str>) -> MicUser {
        MicUser { pid, bundle_id: bundle.map(String::from), name: name.map(String::from) }
    }
    fn zoom() -> MicUser { user(100, Some("us.zoom.xos"), Some("zoom.us")) }
    fn chrome(pid: u32) -> MicUser { user(pid, Some("com.google.Chrome.helper"), Some("Google Chrome Helper")) }
    fn daemon() -> MicUser { user(7, Some(""), Some("historicalaudiod")) }
    fn other() -> MicUser { user(300, Some("com.example.Foo"), Some("Foo")) }

    /// Tests run in debug, where `Default` is OFF (dev builds) — say `enabled` explicitly.
    fn on() -> DetectSettings { DetectSettings { enabled: true, ..DetectSettings::default() } }
    /// A detector past its silent first snapshot, idle at `b`.
    fn seeded(settings: DetectSettings, b: Instant) -> Detector {
        let mut d = Detector::new(settings);
        assert_eq!(d.observe(&[], b, false, true), None);
        d
    }
    fn prompt(kind: AppKind, key: &str, name: &str) -> Option<Prompt> {
        Some(Prompt { kind, key: key.into(), name: name.into() })
    }

    #[test]
    fn every_arvid_build_is_never_a_prompt() {
        assert_eq!(classify(Some("com.meenorah.arvid.open"), None).kind, AppKind::System);
        assert_eq!(classify(Some("com.meenorah.arvid.staging"), None).kind, AppKind::System);
        assert_ne!(classify(Some("com.meenorah.arvid.staging.helper"), None).kind, AppKind::System, "an exact match, not a prefix");
        assert_eq!(classify(Some("com.meenorah.arvid.capture"), None).kind, AppKind::System);
        assert_ne!(classify(Some("com.meenorah.arvid.open.helper"), None).kind, AppKind::System, "an exact match, not a prefix");
    }

    // ---- the classifier ------------------------------------------------------
    #[test]
    fn classify_table() {
        let cases: &[(Option<&str>, Option<&str>, AppKind, &str, &str)] = &[
            (Some("us.zoom.xos"), Some("zoom.us"), AppKind::Meeting, "us.zoom.xos", "Zoom"),
            (Some("com.microsoft.teams2"), None, AppKind::Meeting, "com.microsoft.teams", "Teams"),
            (Some("com.microsoft.teams2.helper"), None, AppKind::Meeting, "com.microsoft.teams", "Teams"),
            (Some("com.microsoft.teams2.modulehost"), None, AppKind::Meeting, "com.microsoft.teams", "Teams"),
            (Some("com.tinyspeck.slackmacgap"), None, AppKind::Meeting, "com.tinyspeck.slackmacgap", "Slack"),
            (Some("com.apple.FaceTime"), None, AppKind::Meeting, "com.apple.FaceTime", "FaceTime"),
            (Some(""), Some("avconferenced"), AppKind::Meeting, "com.apple.FaceTime", "FaceTime"),
            (Some("com.cisco.webexmeetingsapp"), None, AppKind::Meeting, "com.cisco.webex", "Webex"),
            (Some("com.google.Chrome.helper"), None, AppKind::Browser, "com.google.Chrome", "Chrome"),
            (Some("com.google.Chrome"), None, AppKind::Browser, "com.google.Chrome", "Chrome"),
            (Some("com.apple.WebKit.GPU"), None, AppKind::Browser, "com.apple.Safari", "Safari"),
            (Some("com.microsoft.edgemac.helper"), None, AppKind::Browser, "com.microsoft.edgemac", "Edge"),
            (Some("com.brave.Browser.helper"), None, AppKind::Browser, "com.brave.Browser", "Brave"),
            (Some("company.thebrowser.Browser.helper"), None, AppKind::Browser, "company.thebrowser.Browser", "Arc"),
            (Some("org.mozilla.firefox"), None, AppKind::Browser, "org.mozilla.firefox", "Firefox"),
            (Some(""), Some("historicalaudiod"), AppKind::System, "", "historicalaudiod"),
            (Some("com.apple.corespeechd"), Some("corespeechd"), AppKind::System, "com.apple.corespeechd", "corespeechd"),
            (Some("com.meenorah.arvid.capture"), Some("Arvid"), AppKind::System, "com.meenorah.arvid.capture", "Arvid"),
            (None, None, AppKind::System, "", ""),
            (Some("com.example.Foo"), Some("Foo"), AppKind::Other, "com.example.Foo", "Foo"),
            (Some("com.example.Bar"), None, AppKind::Other, "com.example.Bar", "Bar"),
            (None, Some("ffmpeg"), AppKind::Other, "ffmpeg", "ffmpeg"),
        ];
        for (bundle, name, kind, key, display) in cases {
            let got = classify(*bundle, *name);
            assert_eq!((got.kind, got.key.as_str(), got.name.as_str()), (*kind, *key, *display), "{bundle:?} / {name:?}");
        }
    }

    // ---- the state machine ---------------------------------------------------
    #[test]
    fn the_first_snapshot_seeds_without_prompting() {
        let b = base();
        let mut d = Detector::new(on());
        assert_eq!(d.observe(&[zoom()], b, false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 6), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 60), false, true), None);
    }

    #[test]
    fn a_meeting_app_prompts_once_after_five_seconds() {
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[zoom()], at(b, 1), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 5), false, true), None);       // 4 s in
        assert_eq!(d.observe(&[zoom()], at(b, 6), false, true), prompt(AppKind::Meeting, "us.zoom.xos", "Zoom"));
        assert_eq!(d.observe(&[zoom()], at(b, 7), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 600), false, true), None);    // one ask per session…
        assert_eq!(d.observe(&[zoom()], at(b, 605), false, true), None);    // …even across a tick gap longer than GRACE
    }

    #[test]
    fn sessions_are_keyed_by_app_not_pid() {
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[chrome(1)], at(b, 1), false, true), None);
        assert_eq!(d.observe(&[chrome(2)], at(b, 3), false, true), None);   // helper PID churned
        assert_eq!(d.observe(&[chrome(2)], at(b, 6), false, true), prompt(AppKind::Browser, "com.google.Chrome", "Chrome"));
    }

    #[test]
    fn busy_during_the_window_suppresses_the_session() {
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[zoom()], at(b, 1), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 3), true, true), None);       // Arvid started recording
        assert_eq!(d.observe(&[zoom()], at(b, 6), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 60), false, true), None);     // and never for this session
    }

    #[test]
    fn a_session_starting_inside_the_cooldown_after_busy_waits_for_the_cooldown_then_the_debounce() {
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[], at(b, 1), true, true), None);              // recording…
        assert_eq!(d.observe(&[], at(b, 2), false, true), None);             // …stopped at +2
        assert_eq!(d.observe(&[zoom()], at(b, 5), false, true), None);       // appears 3 s after: postponed, not suppressed
        assert_eq!(d.observe(&[zoom()], at(b, 10), false, true), None);      // last busy tick +1: cooldown ends at +11
        assert_eq!(d.observe(&[zoom()], at(b, 15), false, true), None);      // 4 s of debounce counted from +11
        assert_eq!(d.observe(&[zoom()], at(b, 16), false, true), prompt(AppKind::Meeting, "us.zoom.xos", "Zoom"));
        assert_eq!(d.observe(&[zoom()], at(b, 300), false, true), None);
        // A session that starts AFTER the cooldown prompts on the plain debounce.
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[], at(b, 1), true, true), None);
        assert_eq!(d.observe(&[], at(b, 2), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 13), false, true), None);      // 11 s after busy ended
        assert_eq!(d.observe(&[zoom()], at(b, 18), false, true), prompt(AppKind::Meeting, "us.zoom.xos", "Zoom"));
    }

    #[test]
    fn a_back_to_back_call_is_asked_once_arvid_is_clear() {
        let b = base();
        let mut d = seeded(on(), b);
        for t in 1..=30 {
            assert_eq!(d.observe(&[], at(b, t), true, true), None);          // busy +1..+30 (drain included)
        }
        assert_eq!(d.observe(&[zoom()], at(b, 35), false, true), None);      // the next call, inside the cooldown
        for t in 36..=44 {
            assert_eq!(d.observe(&[zoom()], at(b, t), false, true), None, "t={t}");
        }
        assert_eq!(d.observe(&[zoom()], at(b, 45), false, true), prompt(AppKind::Meeting, "us.zoom.xos", "Zoom")); // 30 + 10 + 5
        assert_eq!(d.observe(&[zoom()], at(b, 46), false, true), None);
    }

    #[test]
    fn a_call_that_appears_while_arvid_is_busy_is_not_asked_until_arvid_is_clear() {
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[], at(b, 1), true, true), None);
        for t in 5..=30 {
            assert_eq!(d.observe(&[zoom()], at(b, t), true, true), None, "t={t}");   // present and busy: never asked
        }
        assert_eq!(d.observe(&[zoom()], at(b, 31), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 39), false, true), None);     // cooldown until +40
        assert_eq!(d.observe(&[zoom()], at(b, 44), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 45), false, true), prompt(AppKind::Meeting, "us.zoom.xos", "Zoom"));
    }

    #[test]
    fn the_call_arvid_was_recording_is_never_asked_about() {
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[zoom()], at(b, 1), false, true), None);       // Pending, under the debounce
        for t in 3..=60 {
            assert_eq!(d.observe(&[zoom()], at(b, t), true, true), None);    // busy begins at +3
        }
        for t in [61, 70, 71, 75, 120] {
            assert_eq!(d.observe(&[zoom()], at(b, t), false, true), None, "t={t}");
        }
    }

    #[test]
    fn arvids_own_webview_looks_like_safari_and_is_never_asked_about() {
        let b = base();
        let mut d = seeded(on(), b);
        let gpu = || user(500, Some("com.apple.WebKit.GPU"), None);
        assert_eq!(d.observe(&[], at(b, 1), true, true), None);
        for t in 10..=30 {
            assert_eq!(d.observe(&[gpu()], at(b, t), true, true), None);     // appears during busy at +10
        }
        for t in [31, 45, 46, 60, 100] {
            assert_eq!(d.observe(&[gpu()], at(b, t), false, true), None, "t={t}");
        }
    }

    #[test]
    fn a_session_first_seen_on_the_tick_busy_begins_is_the_recorded_call() {
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[zoom()], at(b, 3), true, true), None);        // first sighting == busy start
        for t in 4..=30 {
            assert_eq!(d.observe(&[zoom()], at(b, t), true, true), None);
        }
        for t in [31, 40, 45, 46, 60, 200] {
            assert_eq!(d.observe(&[zoom()], at(b, t), false, true), None, "t={t}");
        }
    }

    #[test]
    fn a_later_busy_period_closes_sessions_pending_since_before_it_and_frees_later_ones() {
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[], at(b, 1), true, true), None);              // period 1
        assert_eq!(d.observe(&[zoom()], at(b, 5), false, true), None);       // postponed (due at +16)
        assert_eq!(d.observe(&[zoom()], at(b, 8), true, true), None);        // period 2 starts before the card is due
        assert_eq!(d.observe(&[zoom()], at(b, 9), true, true), None);
        for t in [10, 20, 25, 26, 40, 100] {
            assert_eq!(d.observe(&[zoom()], at(b, t), false, true), None, "t={t}");
        }
        // A different app appearing after period 2's cooldown (ends +19) is asked.
        assert_eq!(d.observe(&[zoom(), chrome(1)], at(b, 101), false, true), None);
        assert_eq!(d.observe(&[zoom(), chrome(1)], at(b, 106), false, true), prompt(AppKind::Browser, "com.google.Chrome", "Chrome"));
    }

    #[test]
    fn a_session_that_starts_and_leaves_while_arvid_is_busy_is_never_asked_about() {
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[], at(b, 1), true, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 5), true, true), None);
        assert_eq!(d.observe(&[], at(b, 8), true, true), None);              // left
        assert_eq!(d.observe(&[], at(b, 30), false, true), None);
        for t in [45, 60] {
            assert_eq!(d.observe(&[], at(b, t), false, true), None);
        }
    }

    #[test]
    fn a_gap_shorter_than_the_grace_keeps_the_session_and_its_answer() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[zoom()], at(b, 1), false, true);
        assert!(d.observe(&[zoom()], at(b, 6), false, true).is_some());
        assert_eq!(d.observe(&[], at(b, 10), false, true), None);            // muted in Zoom: mic released
        assert!(!d.is_active("us.zoom.xos"));
        assert_eq!(d.observe(&[zoom()], at(b, 40), false, true), None);      // back after 30 s (< GRACE)
        assert!(d.is_active("us.zoom.xos"));
        assert_eq!(d.observe(&[zoom()], at(b, 46), false, true), None);      // no second card
        assert_eq!(d.observe(&[zoom()], at(b, 400), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 405), false, true), None);     // a present session survives a long tick gap
    }

    #[test]
    fn an_absence_longer_than_the_grace_starts_a_new_session_that_asks_again() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[zoom()], at(b, 1), false, true);
        assert!(d.observe(&[zoom()], at(b, 6), false, true).is_some());
        assert_eq!(d.observe(&[], at(b, 10), false, true), None);
        assert_eq!(d.observe(&[], at(b, 10 + GRACE.as_secs() + 1), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 200), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 205), false, true), prompt(AppKind::Meeting, "us.zoom.xos", "Zoom"));
    }

    #[test]
    fn one_card_at_a_time_meeting_beats_browser_and_the_second_is_dropped() {
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[chrome(1), zoom()], at(b, 1), false, true), None);
        assert_eq!(d.observe(&[chrome(1), zoom()], at(b, 6), false, true), prompt(AppKind::Meeting, "us.zoom.xos", "Zoom"));
        assert_eq!(d.observe(&[chrome(1), zoom()], at(b, 7), false, false), None);   // card up
        assert_eq!(d.observe(&[chrome(1), zoom()], at(b, 30), false, true), None);   // Chrome was dropped, not queued
    }

    #[test]
    fn while_a_card_is_up_a_new_eligible_session_is_dropped() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[zoom()], at(b, 1), false, true);
        assert!(d.observe(&[zoom()], at(b, 6), false, true).is_some());
        d.observe(&[zoom(), chrome(1)], at(b, 7), false, false);
        assert_eq!(d.observe(&[zoom(), chrome(1)], at(b, 12), false, false), None);
        assert_eq!(d.observe(&[zoom(), chrome(1)], at(b, 13), false, true), None);
    }

    #[test]
    fn browsers_prompt_with_their_kind_and_other_apps_only_when_opted_in() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[chrome(1)], at(b, 1), false, true);
        assert_eq!(d.observe(&[chrome(1)], at(b, 6), false, true), prompt(AppKind::Browser, "com.google.Chrome", "Chrome"));
        let mut d = seeded(on(), b);
        d.observe(&[other()], at(b, 1), false, true);
        assert_eq!(d.observe(&[other()], at(b, 6), false, true), None);
        let mut d = seeded(DetectSettings { ask_other_apps: true, ..on() }, b);
        d.observe(&[other()], at(b, 1), false, true);
        assert_eq!(d.observe(&[other()], at(b, 6), false, true), prompt(AppKind::Other, "com.example.Foo", "Foo"));
    }

    #[test]
    fn system_processes_and_excluded_pids_never_prompt() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[daemon()], at(b, 1), false, true);
        assert_eq!(d.observe(&[daemon()], at(b, 30), false, true), None);
        assert!(!d.is_active(""));
        let mut d = seeded(on(), b);
        d.exclude_pid(100);
        d.observe(&[zoom()], at(b, 1), false, true);
        assert_eq!(d.observe(&[zoom()], at(b, 30), false, true), None);
        assert!(!d.is_active("us.zoom.xos"), "an excluded PID never even opens a session");
        // The same app under a PID that is NOT excluded is a session like any other.
        d.observe(&[user(101, Some("us.zoom.xos"), Some("zoom.us"))], at(b, 31), false, true);
        assert_eq!(d.observe(&[user(101, Some("us.zoom.xos"), Some("zoom.us"))], at(b, 36), false, true), prompt(AppKind::Meeting, "us.zoom.xos", "Zoom"));
    }

    #[test]
    fn meeting_beats_browser_even_when_it_started_later() {
        // Chrome first, Zoom two seconds later; both eligible on the +8 tick.
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[chrome(1)], at(b, 1), false, true), None);
        assert_eq!(d.observe(&[chrome(1), zoom()], at(b, 3), false, true), None);
        assert_eq!(d.observe(&[chrome(1), zoom()], at(b, 5), false, true), None);    // neither has 5 s yet (Chrome 4 s, Zoom 2 s)
        assert_eq!(d.observe(&[chrome(1), zoom()], at(b, 8), false, true), prompt(AppKind::Meeting, "us.zoom.xos", "Zoom"));
        assert_eq!(d.observe(&[chrome(1), zoom()], at(b, 30), false, true), None);
    }

    #[test]
    fn a_muted_app_never_prompts_and_mute_is_idempotent() {
        let b = base();
        let mut d = seeded(on(), b);
        d.mute("com.google.Chrome", "Chrome");
        d.mute("com.google.Chrome", "Chrome");
        assert_eq!(d.settings().muted, vec![MutedApp { key: "com.google.Chrome".into(), name: "Chrome".into() }]);
        d.observe(&[chrome(1)], at(b, 1), false, true);
        assert_eq!(d.observe(&[chrome(1)], at(b, 30), false, true), None);
        // Un-muting through settings takes effect for the NEXT session, not the current one.
        d.set_settings(on());
        assert_eq!(d.observe(&[chrome(1)], at(b, 40), false, true), None);
        d.observe(&[], at(b, 41), false, true);
        d.observe(&[chrome(1)], at(b, 41 + GRACE.as_secs() + 5), false, true);
        assert!(d.observe(&[chrome(1)], at(b, 41 + GRACE.as_secs() + 11), false, true).is_some());
    }

    #[test]
    fn disabled_prompts_nothing() {
        let b = base();
        let mut d = seeded(DetectSettings { enabled: false, ..on() }, b);
        d.observe(&[zoom()], at(b, 1), false, true);
        assert_eq!(d.observe(&[zoom()], at(b, 30), false, true), None);
    }

    fn off() -> DetectSettings { DetectSettings { enabled: false, ..on() } }
    fn chrome_prompt() -> Option<Prompt> { prompt(AppKind::Browser, "com.google.Chrome", "Chrome") }

    #[test]
    fn switching_detection_on_mid_call_asks_five_seconds_later() {
        let b = base();
        let mut d = seeded(off(), b);
        for t in 1..=19 {
            assert_eq!(d.observe(&[chrome(1)], at(b, t), false, true), None);
        }
        d.set_settings(on());
        assert_eq!(d.observe(&[chrome(1)], at(b, 20), false, true), None);
        assert_eq!(d.observe(&[chrome(1)], at(b, 24), false, true), None);
        assert_eq!(d.observe(&[chrome(1)], at(b, 25), false, true), chrome_prompt());
        assert_eq!(d.observe(&[chrome(1)], at(b, 40), false, true), None);
    }

    #[test]
    fn a_muted_app_is_not_asked_when_detection_is_switched_on() {
        let b = base();
        let mut d = seeded(off(), b);
        d.mute("com.google.Chrome", "Chrome");
        for t in 1..=19 {
            d.observe(&[chrome(1)], at(b, t), false, true);
        }
        let mut s = on();
        s.muted = d.settings().muted.clone();
        d.set_settings(s);
        assert_eq!(d.observe(&[chrome(1)], at(b, 20), false, true), None);
        assert_eq!(d.observe(&[chrome(1)], at(b, 30), false, true), None);
        // Muted before the session even started, detection off, then on.
        let mut d = seeded(DetectSettings { muted: vec![MutedApp { key: "com.google.Chrome".into(), name: "Chrome".into() }], ..off() }, b);
        for t in 1..=19 {
            d.observe(&[chrome(1)], at(b, t), false, true);
        }
        d.set_settings(DetectSettings { muted: d.settings().muted.clone(), ..on() });
        assert_eq!(d.observe(&[chrome(1)], at(b, 20), false, true), None);
        assert_eq!(d.observe(&[chrome(1)], at(b, 30), false, true), None);
    }

    #[test]
    fn an_asked_session_is_not_asked_again_when_detection_is_toggled() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[chrome(1)], at(b, 1), false, true);
        assert_eq!(d.observe(&[chrome(1)], at(b, 6), false, true), chrome_prompt());
        d.set_settings(off());
        d.observe(&[chrome(1)], at(b, 10), false, true);
        d.set_settings(on());
        assert_eq!(d.observe(&[chrome(1)], at(b, 11), false, true), None);
        assert_eq!(d.observe(&[chrome(1)], at(b, 30), false, true), None);
    }

    #[test]
    fn an_other_app_is_asked_five_seconds_after_other_apps_is_switched_on() {
        let b = base();
        let mut d = seeded(on(), b);
        for t in 1..=19 {
            assert_eq!(d.observe(&[other()], at(b, t), false, true), None);
        }
        d.set_settings(DetectSettings { ask_other_apps: true, ..on() });
        assert_eq!(d.observe(&[other()], at(b, 20), false, true), None);
        assert_eq!(d.observe(&[other()], at(b, 24), false, true), None);
        assert_eq!(d.observe(&[other()], at(b, 25), false, true), prompt(AppKind::Other, "com.example.Foo", "Foo"));
    }

    #[test]
    fn switching_detection_on_while_arvid_is_busy_asks_nothing_while_busy() {
        let b = base();
        // The session was already closed by the busy rule.
        let mut d = seeded(off(), b);
        for t in 1..=7 {
            d.observe(&[chrome(1)], at(b, t), false, true);
        }
        assert_eq!(d.observe(&[chrome(1)], at(b, 8), true, true), None);
        d.set_settings(on());
        for t in 9..=40 {
            assert_eq!(d.observe(&[chrome(1)], at(b, t), true, true), None);
        }
        // Revived by the switch, and Arvid becomes busy on the next tick: that is the recorded call.
        let mut d = seeded(off(), b);
        for t in 1..=19 {
            d.observe(&[chrome(1)], at(b, t), false, true);
        }
        d.set_settings(on());
        for t in 20..=60 {
            assert_eq!(d.observe(&[chrome(1)], at(b, t), true, true), None);
        }
        for t in 61..=90 {
            assert_eq!(d.observe(&[chrome(1)], at(b, t), false, true), None);
        }
    }

    #[test]
    fn seeded_at_launch_then_toggled_is_not_asked() {
        let b = base();
        let mut d = Detector::new(off());
        d.observe(&[chrome(1)], b, false, true); // seeds Suppressed
        for t in 1..=10 { d.observe(&[chrome(1)], at(b, t), false, true); }
        d.set_settings(on());
        for t in 11..=40 { assert_eq!(d.observe(&[chrome(1)], at(b, t), false, true), None, "t={t}"); }
    }
    #[test]
    fn dropped_then_toggled_is_not_asked() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[zoom(), chrome(1)], at(b, 1), false, true);
        assert_eq!(d.observe(&[zoom(), chrome(1)], at(b, 6), false, true), zoom_prompt());
        d.set_settings(off());
        d.observe(&[zoom(), chrome(1)], at(b, 7), false, true);
        d.set_settings(on());
        for t in 8..=40 { assert_eq!(d.observe(&[zoom(), chrome(1)], at(b, t), false, true), None, "t={t}"); }
    }
    #[test]
    fn recorded_while_off_then_on_after_stop_is_not_asked() {
        let b = base();
        let mut d = seeded(off(), b);
        for t in 1..=10 { d.observe(&[chrome(1)], at(b, t), false, true); }
        for t in 11..=30 { d.observe(&[chrome(1)], at(b, t), true, true); }
        for t in 31..=50 { d.observe(&[chrome(1)], at(b, t), false, true); }
        d.set_settings(on());
        for t in 51..=90 { assert_eq!(d.observe(&[chrome(1)], at(b, t), false, true), None, "t={t}"); }
    }
    #[test]
    fn recorded_while_off_then_on_inside_cooldown_is_not_asked() {
        let b = base();
        let mut d = seeded(off(), b);
        for t in 1..=10 { d.observe(&[chrome(1)], at(b, t), false, true); }
        for t in 11..=30 { d.observe(&[chrome(1)], at(b, t), true, true); }
        d.observe(&[chrome(1)], at(b, 31), false, true);
        d.set_settings(on());
        for t in 32..=90 { assert_eq!(d.observe(&[chrome(1)], at(b, t), false, true), None, "t={t}"); }
    }
    #[test]
    fn call_started_during_recording_while_off_then_on_inside_cooldown_is_asked_once_clear() {
        let b = base();
        let mut d = seeded(off(), b);
        for t in 1..=10 { d.observe(&[], at(b, t), true, true); }
        for t in 11..=30 { assert_eq!(d.observe(&[chrome(1)], at(b, t), true, true), None); }
        for t in 31..=34 { assert_eq!(d.observe(&[chrome(1)], at(b, t), false, true), None); }
        d.set_settings(on());
        for t in 35..=44 { assert_eq!(d.observe(&[chrome(1)], at(b, t), false, true), None, "t={t}"); }
        assert_eq!(d.observe(&[chrome(1)], at(b, 45), false, true), chrome_prompt());
    }
    #[test]
    fn call_started_during_recording_while_off_then_on_after_clear_is_asked_five_later() {
        let b = base();
        let mut d = seeded(off(), b);
        for t in 1..=10 { d.observe(&[], at(b, t), true, true); }
        for t in 11..=30 { d.observe(&[chrome(1)], at(b, t), true, true); }
        for t in 31..=60 { assert_eq!(d.observe(&[chrome(1)], at(b, t), false, true), None); }
        d.set_settings(on());
        for t in 61..=65 { assert_eq!(d.observe(&[chrome(1)], at(b, t), false, true), None, "t={t}"); }
        assert_eq!(d.observe(&[chrome(1)], at(b, 66), false, true), chrome_prompt());
    }
    #[test]
    fn muted_unmuted_while_off_then_on_is_not_asked() {
        let b = base();
        let muted = vec![MutedApp { key: "com.google.Chrome".into(), name: "Chrome".into() }];
        let mut d = seeded(DetectSettings { muted, ..off() }, b);
        for t in 1..=10 { d.observe(&[chrome(1)], at(b, t), false, true); }
        d.set_settings(off()); // unmute, still off
        d.observe(&[chrome(1)], at(b, 11), false, true);
        d.set_settings(on());
        for t in 12..=40 { assert_eq!(d.observe(&[chrome(1)], at(b, t), false, true), None, "t={t}"); }
    }
    #[test]
    fn on_then_off_before_tick_then_on() {
        let b = base();
        let mut d = seeded(off(), b);
        for t in 1..=19 { d.observe(&[chrome(1)], at(b, t), false, true); }
        d.set_settings(on());
        d.set_settings(off());
        for t in 20..=30 { assert_eq!(d.observe(&[chrome(1)], at(b, t), false, true), None); }
        d.set_settings(on());
        for t in 31..=35 { assert_eq!(d.observe(&[chrome(1)], at(b, t), false, true), None, "t={t}"); }
        assert_eq!(d.observe(&[chrome(1)], at(b, 36), false, true), chrome_prompt());
    }
    #[test]
    fn revived_while_absent_asks_on_return_within_grace() {
        let b = base();
        let mut d = seeded(off(), b);
        for t in 1..=10 { d.observe(&[chrome(1)], at(b, t), false, true); }
        d.observe(&[], at(b, 11), false, true);
        d.set_settings(on());
        for t in 12..=30 { assert_eq!(d.observe(&[], at(b, t), false, true), None); }
        for t in 31..=35 { assert_eq!(d.observe(&[chrome(1)], at(b, t), false, true), None, "t={t}"); }
        assert_eq!(d.observe(&[chrome(1)], at(b, 36), false, true), chrome_prompt());
    }

    #[test]
    fn is_active_reflects_the_last_snapshot() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[zoom()], at(b, 1), false, true);
        assert!(d.is_active("us.zoom.xos"));
        d.observe(&[], at(b, 2), false, true);
        assert!(!d.is_active("us.zoom.xos"));
        assert!(!d.is_active("never.seen"));
        // absent_for: None while present; the gap since last seen while absent; None once forgotten.
        assert_eq!(d.absent_for("us.zoom.xos", at(b, 5)), Some(Duration::from_secs(4)));
        d.observe(&[zoom()], at(b, 6), false, true);
        assert_eq!(d.absent_for("us.zoom.xos", at(b, 6)), None);
        d.observe(&[], at(b, 7), false, true);
        d.observe(&[], at(b, 7 + GRACE.as_secs() + 1), false, true);
        assert_eq!(d.absent_for("us.zoom.xos", at(b, 200)), None);
        assert_eq!(d.absent_for("never.seen", at(b, 5)), None);
    }

    #[test]
    fn a_return_after_a_gap_restarts_the_debounce() {
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[zoom()], at(b, 1), false, true), None);
        assert_eq!(d.observe(&[], at(b, 2), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 4), false, true), None);       // back: a fresh continuous window
        assert_eq!(d.observe(&[zoom()], at(b, 6), false, true), None);       // 2 s, not 5 s since the first sighting
        assert_eq!(d.observe(&[zoom()], at(b, 8), false, true), None);       // 4 s
        assert_eq!(d.observe(&[zoom()], at(b, 9), false, true), prompt(AppKind::Meeting, "us.zoom.xos", "Zoom"));
    }

    #[test]
    fn an_app_that_released_the_mic_is_never_asked_about() {
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[zoom()], at(b, 1), false, true), None);
        assert_eq!(d.observe(&[], at(b, 2), false, true), None);
        assert_eq!(d.observe(&[], at(b, 8), false, true), None);             // absent, though its first sighting is 7 s old
    }

    // ---- a new call in the same app after a recording ---------------------------
    fn zoom_prompt() -> Option<Prompt> { prompt(AppKind::Meeting, "us.zoom.xos", "Zoom") }

    #[test]
    fn a_new_call_in_the_same_app_after_the_recorded_one_is_asked() {
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[zoom()], at(b, 1), false, true), None);
        for t in 3..=40 {
            assert_eq!(d.observe(&[zoom()], at(b, t), true, true), None, "t={t}");   // the recorded call
        }
        for t in 41..=45 {
            assert_eq!(d.observe(&[], at(b, t), true, true), None, "t={t}");         // call over, Arvid still finishing
        }
        for t in 46..=59 {
            assert_eq!(d.observe(&[], at(b, t), false, true), None, "t={t}");
        }
        for t in 60..=64 {
            assert_eq!(d.observe(&[zoom()], at(b, t), false, true), None, "t={t}");  // the new call, within GRACE
        }
        assert_eq!(d.observe(&[zoom()], at(b, 65), false, true), zoom_prompt());
        assert_eq!(d.observe(&[zoom()], at(b, 66), false, true), None);
    }

    #[test]
    fn a_return_inside_the_cooldown_is_postponed_and_asked_once_clear() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[zoom()], at(b, 1), false, true);
        for t in 3..=40 { d.observe(&[zoom()], at(b, t), true, true); }
        assert_eq!(d.observe(&[], at(b, 41), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 46), false, true), None);       // back after 6 s; cooldown runs to +50
        assert_eq!(d.observe(&[zoom()], at(b, 54), false, true), None);       // 4 s of debounce from +50
        assert_eq!(d.observe(&[zoom()], at(b, 55), false, true), zoom_prompt());
    }

    #[test]
    fn safari_revived_inside_the_cooldown_is_closed_again_by_the_busy_rule() {
        let b = base();
        let mut d = seeded(on(), b);
        let gpu = || user(500, Some("com.apple.WebKit.GPU"), None);
        for t in 1..=30 { d.observe(&[gpu()], at(b, t), true, true); }
        assert_eq!(d.observe(&[], at(b, 31), false, true), None);
        for t in [33, 40, 41, 60, 100] {
            assert_eq!(d.observe(&[gpu()], at(b, t), false, true), None, "t={t}");
        }
    }

    #[test]
    fn a_return_while_busy_is_the_same_call_a_mute_inside_the_recording() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[zoom()], at(b, 1), false, true);
        for t in 3..=19 { d.observe(&[zoom()], at(b, t), true, true); }
        for t in 20..=25 { assert_eq!(d.observe(&[], at(b, t), true, true), None); }   // muted
        for t in 26..=60 { assert_eq!(d.observe(&[zoom()], at(b, t), true, true), None, "t={t}"); }
        for t in [61, 70, 71, 75, 120] {
            assert_eq!(d.observe(&[zoom()], at(b, t), false, true), None, "t={t}");
        }
    }

    #[test]
    fn a_call_that_starts_during_the_post_meeting_drain_counts_as_the_same_call_known_limit() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[zoom()], at(b, 1), false, true);
        for t in 3..=40 { d.observe(&[zoom()], at(b, t), true, true); }
        for t in 41..=44 { d.observe(&[], at(b, t), true, true); }               // call over, still busy
        for t in 45..=50 { assert_eq!(d.observe(&[zoom()], at(b, t), true, true), None); }   // a new call, still busy
        for t in [51, 60, 61, 70, 200] {
            assert_eq!(d.observe(&[zoom()], at(b, t), false, true), None, "t={t}");
        }
    }

    #[test]
    fn the_recorded_call_continuing_after_stop_without_a_gap_is_never_asked() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[zoom()], at(b, 1), false, true);
        for t in 3..=30 { d.observe(&[zoom()], at(b, t), true, true); }
        for t in [31, 40, 41, 46, 60, 300] {
            assert_eq!(d.observe(&[zoom()], at(b, t), false, true), None, "t={t}");
        }
    }

    #[test]
    fn an_asked_session_that_returns_within_the_grace_is_not_asked_again() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[zoom()], at(b, 1), false, true);
        assert_eq!(d.observe(&[zoom()], at(b, 6), false, true), zoom_prompt());   // "Not now", or a card that timed out
        assert_eq!(d.observe(&[], at(b, 10), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 30), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 60), false, true), None);
    }

    #[test]
    fn a_muted_session_that_returns_within_the_grace_is_not_asked() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[chrome(1)], at(b, 1), false, true);
        d.mute("com.google.Chrome", "Chrome");
        d.set_settings(on());                                                     // only the session's answer holds it now
        assert_eq!(d.observe(&[], at(b, 10), false, true), None);
        assert_eq!(d.observe(&[chrome(1)], at(b, 30), false, true), None);
        assert_eq!(d.observe(&[chrome(1)], at(b, 60), false, true), None);
    }

    #[test]
    fn a_session_seeded_at_launch_that_returns_within_the_grace_is_not_asked() {
        let b = base();
        let mut d = Detector::new(on());
        assert_eq!(d.observe(&[zoom()], b, false, true), None);                   // seeded
        assert_eq!(d.observe(&[], at(b, 10), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 30), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 60), false, true), None);
    }

    /// Zoom present from +1 (or seeded), busy +8..+40 while it is present, gone from +41, busy ends +45.
    fn record_then_end(d: &mut Detector, b: Instant) {
        for t in 8..=40 {
            assert_eq!(d.observe(&[zoom()], at(b, t), true, true), None, "t={t}");
        }
        for t in 41..=45 {
            assert_eq!(d.observe(&[], at(b, t), true, true), None, "t={t}");
        }
        for t in 46..=59 {
            assert_eq!(d.observe(&[], at(b, t), false, true), None, "t={t}");
        }
    }

    #[test]
    fn the_main_flow_card_start_recording_then_the_next_call_in_the_same_app_is_asked() {
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[zoom()], at(b, 1), false, true), None);
        assert_eq!(d.observe(&[zoom()], at(b, 6), false, true), zoom_prompt());   // Asked; the user clicks Start
        assert_eq!(d.observe(&[zoom()], at(b, 7), false, true), None);
        record_then_end(&mut d, b);
        for t in 60..=64 {
            assert_eq!(d.observe(&[zoom()], at(b, t), false, true), None, "t={t}");
        }
        assert_eq!(d.observe(&[zoom()], at(b, 65), false, true), zoom_prompt());
    }

    #[test]
    fn a_muted_app_that_was_recorded_is_not_asked_when_it_returns() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[zoom()], at(b, 1), false, true);
        d.mute("us.zoom.xos", "Zoom");
        record_then_end(&mut d, b);
        for t in [60, 65, 70, 100] {
            assert_eq!(d.observe(&[zoom()], at(b, t), false, true), None, "t={t}");
        }
    }

    #[test]
    fn a_seeded_call_that_is_recorded_lets_the_next_call_in_the_same_app_be_asked() {
        let b = base();
        let mut d = Detector::new(on());
        assert_eq!(d.observe(&[zoom()], b, false, true), None);                   // seeded at launch
        record_then_end(&mut d, b);
        for t in 60..=64 {
            assert_eq!(d.observe(&[zoom()], at(b, t), false, true), None, "t={t}");
        }
        assert_eq!(d.observe(&[zoom()], at(b, 65), false, true), zoom_prompt());
    }

    #[test]
    fn an_asked_session_absent_during_a_recording_is_not_the_recorded_call() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[zoom()], at(b, 1), false, true);
        assert_eq!(d.observe(&[zoom()], at(b, 6), false, true), zoom_prompt());   // "Not now"
        for t in 8..=9 { d.observe(&[], at(b, t), false, true); }
        for t in 10..=30 { assert_eq!(d.observe(&[], at(b, t), true, true), None); }   // someone else recorded; Zoom absent
        for t in 31..=50 { d.observe(&[], at(b, t), false, true); }
        for t in 51..=80 {
            assert_eq!(d.observe(&[zoom()], at(b, t), false, true), None, "t={t}");
        }
    }

    #[test]
    fn a_pending_session_closed_by_the_busy_rule_is_asked_when_it_returns_after_a_gap() {
        let b = base();
        let mut d = seeded(on(), b);
        assert_eq!(d.observe(&[zoom()], at(b, 1), false, true), None);            // Pending
        assert_eq!(d.observe(&[zoom()], at(b, 3), true, true), None);             // busy rule closes it
        for t in 4..=20 { assert_eq!(d.observe(&[], at(b, t), true, true), None); }
        for t in 21..=40 { assert_eq!(d.observe(&[], at(b, t), false, true), None); }
        for t in 41..=45 { assert_eq!(d.observe(&[zoom()], at(b, t), false, true), None, "t={t}"); }
        assert_eq!(d.observe(&[zoom()], at(b, 46), false, true), zoom_prompt());
    }

    #[test]
    fn arvids_own_webview_is_never_asked_after_a_recording_even_when_it_returns_after_a_gap() {
        let b = base();
        let mut d = seeded(on(), b);
        let gpu = || user(500, Some("com.apple.WebKit.GPU"), None);
        for t in 3..=20 { d.observe(&[gpu()], at(b, t), true, true); }
        for t in 21..=54 { assert_eq!(d.observe(&[], at(b, t), t <= 25, true), None); }   // released; clear from +26
        for t in 55..=100 {
            assert_eq!(d.observe(&[gpu()], at(b, t), false, true), None, "t={t}");   // re-taken 30 s after clear
        }
    }

    #[test]
    fn a_one_tick_blip_after_the_recording_stops_does_not_ask_about_the_recorded_call() {
        let b = base();
        let mut d = seeded(on(), b);
        d.observe(&[zoom()], at(b, 1), false, true);
        for t in 3..=30 { d.observe(&[zoom()], at(b, t), true, true); }
        for t in 31..=40 { assert_eq!(d.observe(&[zoom()], at(b, t), false, true), None, "t={t}"); }
        assert_eq!(d.observe(&[], at(b, 41), false, true), None);                 // blip / device switch
        for t in 42..=80 {
            assert_eq!(d.observe(&[zoom()], at(b, t), false, true), None, "t={t}");
        }
    }

    // ---- settings serde --------------------------------------------------------
    #[test]
    fn settings_default_and_tolerate_missing_fields() {
        let d = DetectSettings::default();
        assert_eq!(d.enabled, !cfg!(debug_assertions));   // dev builds: OFF (two Arvids would both prompt)
        assert!(!d.ask_other_apps);
        assert!(d.muted.is_empty());
        let parsed: DetectSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(parsed, d);
        let parsed: DetectSettings = serde_json::from_str(r#"{"enabled":true,"muted":[{"key":"a","name":"A"}]}"#).unwrap();
        assert!(parsed.enabled);
        assert_eq!(parsed.muted, vec![MutedApp { key: "a".into(), name: "A".into() }]);
        let json = serde_json::to_string(&parsed).unwrap();
        assert!(json.contains("\"askOtherApps\""), "camelCase on the wire: {json}");
        assert_eq!(serde_json::from_str::<DetectSettings>(&json).unwrap(), parsed);
    }

    #[test]
    fn prompt_serialises_camel_case_with_a_lowercase_kind() {
        let p = Prompt { kind: AppKind::Meeting, key: "us.zoom.xos".into(), name: "Zoom".into() };
        assert_eq!(serde_json::to_string(&p).unwrap(), r#"{"kind":"meeting","key":"us.zoom.xos","name":"Zoom"}"#);
    }

    // ---- the HAL read -----------------------------------------------------
    #[cfg(target_os = "macos")]
    #[test]
    fn the_fourcc_constants_are_the_headers() {
        // AudioHardware.h (SDK 26.2): 'prs#' 'ppid' 'pbid' 'piri' 'glob'.
        assert_eq!(hal::PROCESS_OBJECT_LIST, 0x7072_7323);
        assert_eq!(hal::PROCESS_PID, 0x7070_6964);
        assert_eq!(hal::PROCESS_BUNDLE_ID, 0x7062_6964);
        assert_eq!(hal::PROCESS_IS_RUNNING_INPUT, 0x7069_7269);
        assert_eq!(hal::SCOPE_GLOBAL, 0x676c_6f62);
        assert_eq!(hal::SYSTEM_OBJECT, 1);
        assert_eq!(std::mem::size_of::<hal::PropertyAddress>(), 12);
    }

    /// On a macOS >= 14.2 host (the laptop, CI's macos-15 runner) the read must
    /// succeed: an `Err` here is a wrong size or a missing selector, the two
    /// ways this FFI can be wrong. It asserts nothing about WHO is listed.
    #[cfg(target_os = "macos")]
    #[test]
    fn read_mic_users_succeeds_on_this_mac() {
        let users = read_mic_users().expect("process objects readable on macOS 14.2+");
        for u in &users {
            assert!(u.pid > 0, "{u:?}");
        }
    }

    /// A process that has called into the HAL is one of its clients, so the
    /// list contains this test process.
    /// It is the red path for a wrong size in `read_u32`: a size mismatch reads
    /// no PID at all, and `read_mic_users_succeeds_on_this_mac` would stay green.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_process_list_contains_this_process() {
        let ids = process_object_ids().expect("prs# readable");
        assert!(!ids.is_empty());
        let me = std::process::id();
        assert!(
            ids.iter().any(|&id| read_u32(id, hal::PROCESS_PID) == Some(me)),
            "own pid {me} not among {} HAL clients",
            ids.len()
        );
    }

    /// This process is a HAL client (asserted first, so the test holds run
    /// alone) with no input stream, so it must NOT be a mic user. Deleting the
    /// `IsRunningInput` filter in `read_mic_users` lists every audio client
    /// (Spotify, a browser playing sound) and turns this red.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_client_without_an_input_stream_is_not_a_mic_user() {
        let me = std::process::id();
        let ids = process_object_ids().expect("prs# readable");
        assert!(
            ids.iter().any(|&id| read_u32(id, hal::PROCESS_PID) == Some(me)),
            "precondition: own pid {me} is a HAL client"
        );
        let users = read_mic_users().unwrap();
        assert!(users.iter().all(|u| u.pid != me), "own pid {me} listed without an input stream: {users:?}");
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn read_mic_users_is_unsupported_elsewhere() {
        assert_eq!(read_mic_users(), Err(UNSUPPORTED));
    }

    /// `cargo test -p capture-core -- --ignored print_mic_users --nocapture`
    /// while a call runs: the by-hand check of what the app will see.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn print_mic_users() {
        for u in read_mic_users().unwrap() {
            println!("{:>6}  {:<40}  {}", u.pid, u.bundle_id.as_deref().unwrap_or("-"), u.name.as_deref().unwrap_or("-"));
        }
    }
}
