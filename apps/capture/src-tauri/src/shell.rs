//! Shell-owned state (arvid-shell-spec.md §4.4): the busy registry that the ⌘Q
//! router (lib.rs) and the main window's close rule (panel.rs, S9) both read,
//! and the `quit_app` command the shell invokes once nothing is busy.
//!
//! "Busy" is a MODULE's declaration (`ModuleStatus.busy`, src/shell/contract.ts):
//! the process must not exit and the main window must not be destroyed without
//! asking. It promises the module no visible surface — a module needing one
//! declares a window. The webview shell (src/shell/Shell.tsx) aggregates the
//! modules' statuses and REPLACES this set through `set_busy` on every change
//! and once on mount, so a registry gone stale — a main-webview reload, a lost
//! invoke — cannot survive the next send. Rust never infers busy from anything
//! else: the panel commands used to set a `live` flag as a side effect, and
//! that flag and the webview's own idea of "live" drifted apart (MEE-212's
//! second path: the quit prompt appeared, confirming did nothing).
//!
//! `quit_app` and the update's install step first stop the meetings index helper (`index::stop`,
//! `index::during_install`), each within a bound, so neither a quit nor an install waits on it.
//!
//! Also here (MEE-238): the in-app update, `check_update` and `apply_update`.
//! The registry is why — an update restarts the process, and a live capture
//! must never be restarted from under itself, so the same set that gates ⌘Q
//! gates the update, at two points (`apply_flow`). The webview only asks and
//! shows (src/shell/update/); it never imports the updater's JS half and no
//! window is granted `updater:*` — these two commands are the whole surface.

use std::collections::HashSet;
use std::future::Future;
use std::io::ErrorKind;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Url};
use tauri_plugin_updater::UpdaterExt;

use crate::panel;

#[derive(Default)]
pub struct ShellState {
    /// Module ids currently reporting busy.
    busy: Mutex<HashSet<String>>,
    /// Something typed or chosen that is not added yet. It is no running meeting: `any_busy` never reads it, so the
    /// setup import, Connect, the updater and the meeting detection go on as before.
    unsaved: AtomicBool,
}

impl ShellState {
    pub fn any_busy(&self) -> bool {
        !self.busy.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
    }

    pub fn note_unsaved(&self, unsaved: bool) {
        self.unsaved.store(unsaved, Ordering::SeqCst);
    }

    /// Quitting or closing the main window asks first: a module is busy, or something is not added yet.
    pub fn asks_first(&self) -> bool {
        self.any_busy() || self.unsaved.load(Ordering::SeqCst)
    }
}

/// REPLACES the set. Idempotent, so a stale registry cannot survive a re-send.
/// Only the shell invokes this; modules report status to the shell and never
/// call it. Non-async like the panel commands (panel.rs explains the
/// main-thread rule) — this touches no window, so uniformity is the only reason.
#[tauri::command]
pub fn set_busy(state: tauri::State<'_, ShellState>, modules: Vec<String>) {
    *state.busy.lock().unwrap_or_else(|e| e.into_inner()) = modules.into_iter().collect();
}

/// Whether something is not added yet. Replaces the last answer, so a stale one cannot survive the next send.
#[tauri::command]
pub fn set_unsaved(state: tauri::State<'_, ShellState>, unsaved: bool) {
    state.note_unsaved(unsaved);
}

/// S10: the shell invokes this once no module reports busy after the user
/// confirmed `menu:quit` — never before, so a meeting's end-of-meeting rollup,
/// transcript flush and folder sync have run.
#[tauri::command]
pub fn quit_app(app: AppHandle) {
    crate::index::stop(&app);
    app.exit(0);
}

// ---- The in-app update (MEE-238) --------------------------------------------

/// What `check_update` returns when the gateway has a newer build.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct UpdateInfo {
    pub version: String,
    pub notes: Option<String>,
}

/// Progress of the download, emitted to main as `update:progress`.
#[derive(Debug, Clone, Serialize)]
struct UpdateProgress {
    downloaded: u64,
    total: Option<u64>,
}
const UPDATE_PROGRESS_EVENT: &str = "update:progress";
/// Emit at most every this many bytes — a chunk is ~16 kB and the tarball
/// tens of MB; the line beside the button does not need 3000 renders.
const PROGRESS_STEP: u64 = 256 * 1024;

/// Why `apply_update` refused or failed. The webview switches on the exact
/// strings `From<ApplyError> for String` produces (src/shell/update/useUpdateCore.ts):
/// `busy` re-disables the button, `not_writable` says to move Arvid to
/// Applications, anything else is "Update failed" plus a diagnostic.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApplyError {
    /// A module reports busy — at either checkpoint of `apply_flow`.
    Busy,
    /// The bundle sits where the process cannot replace it: a mounted DMG, a
    /// Gatekeeper-translocated download, another user's Applications folder.
    NotWritable,
    Other(String),
}

impl From<ApplyError> for String {
    fn from(e: ApplyError) -> String {
        match e {
            ApplyError::Busy => "busy".into(),
            ApplyError::NotWritable => "not_writable".into(),
            ApplyError::Other(s) => s,
        }
    }
}

/// The gateway route the plugin asks, built from the same base URL the shell
/// uses for everything else. The `{{…}}` templates are the plugin's: it
/// substitutes `target`, `arch` and `current_version` itself (they sit in the
/// query, which `Url` leaves unencoded — the plugin handles both forms).
pub fn update_endpoint(base_url: &str) -> String {
    format!(
        "{}/gw/app/update?target={{{{target}}}}&arch={{{{arch}}}}&current_version={{{{current_version}}}}",
        base_url.trim_end_matches('/')
    )
}

/// Where an update check goes: the gateway (a base URL is set), the build's own
/// static feed (no base URL, the config lists endpoints), or nowhere.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Feed {
    Gateway,
    Static,
    Off,
}

pub(crate) fn feed_for(base_url: &str, config_endpoints: usize) -> Feed {
    if !base_url.trim().is_empty() {
        Feed::Gateway
    } else if config_endpoints > 0 {
        Feed::Static
    } else {
        Feed::Off
    }
}

/// How many endpoints an updater plugin config value lists. A missing value or
/// a wrong shape counts as none, which makes the feed Off.
fn endpoint_count(updater: Option<&serde_json::Value>) -> usize {
    updater
        .and_then(|u| u.get("endpoints"))
        .and_then(|e| e.as_array())
        .map_or(0, |a| a.len())
}

/// How many endpoints `plugins.updater.endpoints` lists in this build's config.
fn config_endpoints(app: &AppHandle) -> usize {
    endpoint_count(app.config().plugins.0.get("updater"))
}

/// One configured updater: the gateway endpoint from `base_url` with the
/// customer token as a bearer, or the build's own static feed with no header.
/// Every failure is a string for the webview to log — never a panic.
fn updater(app: &AppHandle, base_url: &str, token: &str) -> Result<tauri_plugin_updater::Updater, String> {
    match feed_for(base_url, config_endpoints(app)) {
        Feed::Off => Err("no update feed in this build".into()),
        Feed::Static => app.updater_builder().build().map_err(|e| e.to_string()),
        Feed::Gateway => {
            let url = Url::parse(&update_endpoint(base_url)).map_err(|e| e.to_string())?;
            app.updater_builder()
                .endpoints(vec![url])
                .map_err(|e| e.to_string())?
                .header("Authorization", format!("Bearer {token}"))
                .map_err(|e| e.to_string())?
                .build()
                .map_err(|e| e.to_string())
        }
    }
}

/// Ask the gateway whether a newer build exists. `Ok(None)` is "no update";
/// `Err` is anything else — an http:// gateway in a release build, a 401, a
/// malformed manifest — and the webview reports it as a diagnostic, never as UI.
#[tauri::command]
pub async fn check_update(app: AppHandle, base_url: String, token: String) -> Result<Option<UpdateInfo>, String> {
    let update = updater(&app, &base_url, &token)?.check().await.map_err(|e| e.to_string())?;
    Ok(update.map(|u| UpdateInfo { version: u.version, notes: u.body }))
}

/// The apply flow with its I/O injected, so the two busy checkpoints can be
/// driven without a network: the registry is read BEFORE the download and
/// AGAIN after it — a capture can start while the bytes stream, and a refusal
/// at the second point drops them on the floor. `apply_update` is this with
/// the plugin plugged in; nothing else calls it.
pub(crate) async fn apply_flow<Busy, Dl, DlFut, Inst>(busy: Busy, download: Dl, install: Inst) -> Result<(), ApplyError>
where
    Busy: Fn() -> bool,
    Dl: FnOnce() -> DlFut,
    DlFut: Future<Output = Result<Vec<u8>, ApplyError>>,
    Inst: FnOnce(Vec<u8>) -> Result<(), ApplyError>,
{
    if busy() {
        return Err(ApplyError::Busy);
    }
    let bytes = download().await?;
    if busy() {
        return Err(ApplyError::Busy);
    }
    install(bytes)
}

/// The headers `Update` will send on the download, without the gateway's
/// bearer. The customer token is the GATEWAY's credential; the download URL
/// the gateway hands back is presigned, i.e. the bucket's own credential, and
/// S3 refuses a request that carries both (400) — and the token has no
/// business reaching the bucket at all.
fn strip_gateway_credential(headers: &mut tauri::http::HeaderMap) {
    headers.remove(tauri::http::header::AUTHORIZATION);
}

/// The plugin's install error, sorted into what the user can act on. The
/// macOS installer renames the running bundle aside: off a read-only DMG that
/// is EROFS, off another volume EXDEV, and in a folder the user does not own
/// EACCES — the plugin tries an admin prompt for that last one first, and this
/// is what it says when that is refused too.
fn map_install_error(e: tauri_plugin_updater::Error) -> ApplyError {
    match e {
        tauri_plugin_updater::Error::Io(io)
            if matches!(
                io.kind(),
                ErrorKind::ReadOnlyFilesystem | ErrorKind::PermissionDenied | ErrorKind::CrossesDevices
            ) =>
        {
            ApplyError::NotWritable
        }
        other => ApplyError::Other(other.to_string()),
    }
}

/// Download, verify (the plugin checks the minisign signature against the
/// pubkey in tauri.conf.json), install, restart. Refused with `busy` while any
/// module reports busy — checked before the download and again after it. On
/// success this never returns: `restart` exits the process.
/// On Windows the plugin's `install` writes the setup exe to a temp file,
/// launches it passively with `/UPDATE` (and `/R`, so the installer relaunches
/// Arvid) and calls `std::process::exit(0)` itself — `restart` below is the
/// macOS path. The busy gate runs before either.
#[tauri::command]
pub async fn apply_update(
    app: AppHandle,
    state: tauri::State<'_, ShellState>,
    base_url: String,
    token: String,
) -> Result<(), String> {
    // A dev binary's "bundle" is target/debug/ — the plugin would delete it
    // and put an .app's contents in its place. The button is unreachable in
    // dev unless the gateway announces a newer version; refuse regardless.
    if cfg!(debug_assertions) {
        return Err("dev build".into());
    }
    let mut update = updater(&app, &base_url, &token)?
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "no update".to_string())?;
    // The plugin copies the builder's headers onto the update and sends them
    // on the download as well — which goes to the bucket, not the gateway.
    strip_gateway_credential(&mut update.headers);

    // The line that shows progress lives in main's webview; bring it back if
    // a live close hid it, so nothing here ever runs in an invisible window.
    let h = app.clone();
    let _ = app.run_on_main_thread(move || panel::show_main(&h));

    let progress_app = app.clone();
    let update = &update;
    let download = || async move {
        let mut downloaded: u64 = 0;
        let mut last_emitted: u64 = 0;
        let emit = |downloaded: u64, total: Option<u64>| {
            let _ = progress_app.emit_to(panel::MAIN_LABEL, UPDATE_PROGRESS_EVENT, UpdateProgress { downloaded, total });
        };
        update
            .download(
                |chunk, total| {
                    downloaded += chunk as u64;
                    if downloaded - last_emitted >= PROGRESS_STEP {
                        last_emitted = downloaded;
                        emit(downloaded, total);
                    }
                },
                || {},
            )
            .await
            .map(|bytes| {
                emit(bytes.len() as u64, Some(bytes.len() as u64));
                bytes
            })
            .map_err(|e| ApplyError::Other(e.to_string()))
    };
    let install = |bytes: Vec<u8>| crate::index::during_install(&app, || update.install(bytes).map_err(map_install_error));

    apply_flow(|| state.any_busy(), download, install).await.map_err(String::from)?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use tauri::async_runtime::block_on;

    #[test]
    fn the_feed_table() {
        assert_eq!(feed_for("https://gw.example.com", 0), Feed::Gateway);
        assert_eq!(feed_for("https://gw.example.com", 1), Feed::Gateway);
        assert_eq!(feed_for("", 1), Feed::Static);
        assert_eq!(feed_for("  ", 1), Feed::Static);
        assert_eq!(feed_for("", 0), Feed::Off);
    }

    #[test]
    fn endpoint_count_reads_the_updater_config() {
        let overlay = serde_json::json!({"endpoints": ["https://feed.example.com/acme/latest.json"], "pubkey": "k"});
        assert_eq!(endpoint_count(Some(&overlay)), 1);
        assert_eq!(endpoint_count(Some(&serde_json::json!({"endpoints": []}))), 0);
        assert_eq!(endpoint_count(Some(&serde_json::json!({"endpoints": "x"}))), 0);
        assert_eq!(endpoint_count(Some(&serde_json::json!({}))), 0);
        assert_eq!(endpoint_count(None), 0);
    }

    /// A registry that answers `before` at the first read and `after` at the
    /// second — the capture that starts while the bytes stream.
    fn registry(before: bool, after: bool) -> impl Fn() -> bool {
        let reads = Cell::new(0u32);
        move || {
            let n = reads.get();
            reads.set(n + 1);
            if n == 0 { before } else { after }
        }
    }

    /// Drive the flow with a recording download and install.
    fn run(before: bool, after: bool) -> (Result<(), ApplyError>, bool, Option<Vec<u8>>) {
        let downloaded = Cell::new(false);
        let installed: Cell<Option<Vec<u8>>> = Cell::new(None);
        let result = block_on(apply_flow(
            registry(before, after),
            || {
                downloaded.set(true);
                std::future::ready(Ok(vec![1, 2, 3]))
            },
            |bytes| {
                installed.set(Some(bytes));
                Ok(())
            },
        ));
        (result, downloaded.get(), installed.into_inner())
    }

    #[test]
    fn idle_before_and_after_downloads_and_installs_the_bytes() {
        assert_eq!(run(false, false), (Ok(()), true, Some(vec![1, 2, 3])));
    }

    #[test]
    fn busy_before_refuses_without_downloading() {
        assert_eq!(run(true, false), (Err(ApplyError::Busy), false, None));
    }

    #[test]
    fn busy_after_the_download_refuses_and_drops_the_bytes() {
        assert_eq!(run(false, true), (Err(ApplyError::Busy), true, None));
    }

    #[test]
    fn busy_throughout_refuses_without_downloading() {
        assert_eq!(run(true, true), (Err(ApplyError::Busy), false, None));
    }

    #[test]
    fn a_failed_download_is_its_error_and_nothing_is_installed() {
        let installed = Cell::new(false);
        let result = block_on(apply_flow(
            registry(false, false),
            || std::future::ready(Err(ApplyError::Other("boom".into()))),
            |_| {
                installed.set(true);
                Ok(())
            },
        ));
        assert_eq!(result, Err(ApplyError::Other("boom".into())));
        assert!(!installed.get());
    }

    // The strings the webview switches on (src/shell/update/useUpdateCore.ts).
    #[test]
    fn apply_errors_serialise_to_the_strings_the_webview_matches() {
        assert_eq!(String::from(ApplyError::Busy), "busy");
        assert_eq!(String::from(ApplyError::NotWritable), "not_writable");
        assert_eq!(String::from(ApplyError::Other("x".into())), "x");
    }

    #[test]
    fn install_errors_from_a_place_the_bundle_cannot_be_replaced_are_not_writable() {
        for kind in [ErrorKind::ReadOnlyFilesystem, ErrorKind::PermissionDenied, ErrorKind::CrossesDevices] {
            let e = tauri_plugin_updater::Error::Io(std::io::Error::new(kind, "rename"));
            assert_eq!(map_install_error(e), ApplyError::NotWritable, "{kind:?}");
        }
        let e = tauri_plugin_updater::Error::Io(std::io::Error::new(ErrorKind::UnexpectedEof, "short archive"));
        assert_eq!(map_install_error(e), ApplyError::Other("short archive".into()));
        assert_eq!(
            map_install_error(tauri_plugin_updater::Error::ReleaseNotFound),
            ApplyError::Other("Could not fetch a valid release JSON from the remote".into())
        );
    }

    // The helper only: `Update` cannot be built outside the plugin (private
    // fields), so the call in `apply_update` is covered by reading, not here.
    #[test]
    fn the_download_headers_lose_the_bearer_and_keep_the_rest() {
        use tauri::http::{header, HeaderMap, HeaderValue};
        let mut headers = HeaderMap::new();
        headers.insert(header::AUTHORIZATION, HeaderValue::from_static("Bearer arvid_ck_x"));
        headers.insert(header::ACCEPT, HeaderValue::from_static("application/octet-stream"));
        strip_gateway_credential(&mut headers);
        assert!(headers.get(header::AUTHORIZATION).is_none());
        assert_eq!(headers.get(header::ACCEPT).unwrap(), "application/octet-stream");
    }

    #[test]
    fn the_endpoint_is_the_gateway_route_with_the_plugin_templates_intact() {
        let want = "https://gw.example/gw/app/update?target={{target}}&arch={{arch}}&current_version={{current_version}}";
        assert_eq!(update_endpoint("https://gw.example"), want);
        assert_eq!(update_endpoint("https://gw.example/"), want);
        // `Url` must keep the templates for the plugin to substitute.
        assert_eq!(Url::parse(want).unwrap().as_str(), want);
    }
}
