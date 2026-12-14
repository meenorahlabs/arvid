//! capture-core — shared audio-capture engine for the arvid Tauri apps.
//!
//! Owns the system-audio tap sidecar (spawn + IO) and the Tauri commands that
//! forward its PCM to the webview. Consumed by each app's `src-tauri` so both
//! the broadcaster and the meeting app run identical capture code.

// The sidecar is the Core Audio tap helper (darwin triple in `sidecar_path()`,
// `libc::kill`): macOS only. Windows uses WASAPI loopback (system_audio_win);
// elsewhere system_audio.rs reports not-implemented.
#[cfg(target_os = "macos")]
pub mod sidecar;
pub mod system_audio;
pub mod meeting_detect;
pub mod calendar;
// WASAPI loopback capture thread — Windows only (MEE-177 slice 4).
#[cfg(windows)]
pub(crate) mod system_audio_win;
// Pure PCM helpers for the Windows loopback path (downmix, resample, i16, stats).
// Platform-neutral, so their tests run on the Mac too.
#[cfg(any(windows, test))]
pub(crate) mod system_pcm;
#[cfg(feature = "link-import")]
pub mod url_fetch;
