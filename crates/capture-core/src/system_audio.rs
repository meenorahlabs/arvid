//! Meeting SYSTEM-AUDIO only: spawn the tap-only sidecar and forward its PCM
//! (24 kHz mono i16) to the webview over a Channel, where it's mixed with the
//! webview mic. No WebSocket, no mic, no recording here — the webview owns all of
//! that (the proven broadcaster pipeline).
#[cfg(target_os = "macos")]
use crate::sidecar;
use std::sync::Mutex;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::AppHandle;
// Windows emits its status lines from system_audio_win, not here.
#[cfg(not(windows))]
use tauri::Emitter;
#[cfg(any(target_os = "macos", windows))]
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

#[derive(Default)]
pub struct SystemAudioState(pub Mutex<Option<CancellationToken>>);

impl SystemAudioState {
    /// `connect` was called and `disconnect` has not run yet, so system audio is
    /// being captured. It errs toward "recording". Meeting detection (MEE-276)
    /// reads this beside the shell's busy registry — the belt for a
    /// main-webview reload, which empties the registry mid-meeting.
    pub fn is_running(&self) -> bool {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).is_some()
    }
}

/// Tauri event carrying one sidecar stderr JSON line (`started` / `stopped` /
/// `error`) to the webview's per-session trace. The ~10 Hz `levels` heartbeat is
/// dropped here — it drives the meter, not the diagnostic trace.
pub const SYSTEM_STATUS_EVENT: &str = "meeting:system_status";

#[cfg(target_os = "macos")]
#[tauri::command]
pub fn meeting_system_connect(
    app: AppHandle,
    channel: Channel<InvokeResponseBody>,
    state: tauri::State<'_, SystemAudioState>,
) -> Result<(), String> {
    let cancel = CancellationToken::new();
    let task_cancel = cancel.clone();
    tauri::async_runtime::spawn(async move {
        // Tap-only sidecar: includeMic=false → the tap drives output (system audio).
        let options = serde_json::json!({ "includeMic": false }).to_string();
        let (pcm_tx, mut pcm_rx) = mpsc::channel::<Vec<u8>>(32);
        let status_app = app.clone();
        // Separate handle for the failure arm: `status_app` is moved into the
        // stderr closure below and is unavailable afterwards.
        let fail_app = app.clone();
        let handle = match sidecar::spawn(options, pcm_tx, None, move |line| {
            // Forward sidecar lifecycle/errors to the trace; drop the level
            // heartbeat (10 Hz) so the trace stays small and signal-dense.
            if line.contains("\"levels\"") {
                return;
            }
            let _ = status_app.emit(SYSTEM_STATUS_EVENT, line);
        }) {
            Ok(h) => h,
            Err(_) => {
                // The helper never launched, so it will never print anything.
                // Without this the trace shows a healthy start with
                // `system_audio started` simply absent — an absence nobody
                // greps for, and worse than a hang, which at least leaves a
                // gap (MEE-124). No error text: it can carry a filesystem path.
                let _ = fail_app.emit(SYSTEM_STATUS_EVENT, r#"{"event":"spawn_failed"}"#);
                return;
            }
        };
        loop {
            tokio::select! {
                _ = task_cancel.cancelled() => break,
                pcm = pcm_rx.recv() => match pcm {
                    Some(bytes) => { let _ = channel.send(InvokeResponseBody::Raw(bytes)); }
                    None => break,
                }
            }
        }
        handle.kill();
    });
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(old) = guard.take() {
        old.cancel();
    }
    *guard = Some(cancel);
    Ok(())
}

/// Windows: WASAPI loopback of the default output device (MEE-177 slice 4),
/// on its own thread in `system_audio_win`, which writes the same 24 kHz mono
/// i16 chunks the macOS sidecar does and its own status lines on the same
/// event. The forwarding and the token swap are the macOS ones, unchanged.
/// This is a sync command, i.e. the main thread: `start` only spawns.
#[cfg(windows)]
#[tauri::command]
pub fn meeting_system_connect(
    app: AppHandle,
    channel: Channel<InvokeResponseBody>,
    state: tauri::State<'_, SystemAudioState>,
) -> Result<(), String> {
    let cancel = CancellationToken::new();
    let task_cancel = cancel.clone();
    let (pcm_tx, mut pcm_rx) = mpsc::channel::<Vec<u8>>(32);
    crate::system_audio_win::start(app.clone(), cancel.clone(), pcm_tx);
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = task_cancel.cancelled() => break,
                pcm = pcm_rx.recv() => match pcm {
                    Some(bytes) => { let _ = channel.send(InvokeResponseBody::Raw(bytes)); }
                    // The capture thread ended (error, panic, or stop).
                    None => break,
                }
            }
        }
    });
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(old) = guard.take() {
        old.cancel();
    }
    *guard = Some(cancel);
    Ok(())
}

/// Other platforms: system audio is not implemented (MEE-177). Said on the
/// same status event the sidecar's stderr lines use — the webview's
/// `meeting:system_status` listener traces it verbatim — and Ok, so the
/// meeting runs mic-only. `meeting_system_disconnect` finds no token: a no-op.
#[cfg(not(any(target_os = "macos", windows)))]
#[tauri::command]
pub fn meeting_system_connect(
    app: AppHandle,
    channel: Channel<InvokeResponseBody>,
    state: tauri::State<'_, SystemAudioState>,
) -> Result<(), String> {
    // Same signature as the macOS command: the parameter NAMES are the IPC
    // keys the webview sends (`channel`), so they must not be prefixed away.
    let _ = (channel, state);
    let _ = app.emit(SYSTEM_STATUS_EVENT, r#"{"event":"error","reason":"not-implemented"}"#);
    Ok(())
}

#[tauri::command]
pub fn meeting_system_disconnect(state: tauri::State<'_, SystemAudioState>) -> Result<(), String> {
    if let Some(c) = state.0.lock().map_err(|e| e.to_string())?.take() {
        c.cancel();
    }
    Ok(())
}
