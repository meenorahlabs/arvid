//! Windows "them" leg (MEE-177 slice 4): WASAPI loopback of the default render
//! endpoint on one OS thread, converted to the same 24 kHz mono i16 PCM the
//! macOS sidecar writes, and pushed into the channel `meeting_system_connect`
//! forwards to the webview. Not a sidecar, no mic, no recording.
//!
//! Every lifecycle step goes out on `meeting:system_status`, which the webview
//! writes verbatim into the session trace — that trace is the only way to see
//! what happened on a Windows box, so errors carry the stage they failed at.
//!
//! No keep-alive render stream in v1: loopback delivers no packets while
//! nothing plays, and the worklet already plays silence on underrun. If a box
//! shows otherwise, a silent render stream on the same endpoint is the
//! documented fallback.

use crate::system_audio::SYSTEM_STATUS_EVENT;
use crate::system_pcm::{self, LinearResampler, Stats, LOOPBACK_SCALE, TARGET_RATE};
use std::collections::VecDeque;
use std::panic::AssertUnwindSafe;
use std::sync::{Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc::{self, error::TrySendError};
use tokio_util::sync::CancellationToken;
use wasapi::{
    deinitialize, initialize_mta, AudioCaptureClient, AudioClient, Device, DeviceEnumerator,
    Direction, SampleType, StreamMode, WaveFormat,
};

/// The previous capture thread. A new one joins it (bounded) before opening
/// the endpoint, so the old loopback client is released first and
/// connect → disconnect → connect works in one process.
static PREVIOUS: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);

const POLL: Duration = Duration::from_millis(10);
/// How long a new thread waits for the previous one to exit. Measured by the
/// clock, not by counting POLLs: Windows' sleep granularity is ~15.6 ms.
const JOIN_WAIT: Duration = Duration::from_millis(500);
const STATS_EVERY: Duration = Duration::from_secs(5);
const DEVICE_CHECK_EVERY: Duration = Duration::from_secs(2);
/// After a read error (typically AUDCLNT_E_DEVICE_INVALIDATED on unplug) give
/// Windows a moment to settle the new default before re-opening.
const SETTLE_AFTER_READ_ERROR: Duration = Duration::from_millis(500);
/// A re-open that errors again within this window did not help — a dead
/// endpoint would otherwise loop error + started every 500 ms. A later error
/// is a new event (loopback delivers no packets while nothing plays, so
/// "since the last packet" cannot be the measure) and gets its own re-open.
const REOPEN_MIN_GAP: Duration = Duration::from_secs(10);
/// 100 ms shared-mode buffer, in 100 ns units; we poll every 10 ms.
const BUFFER_HNS: i64 = 100 * 10_000;

/// Spawn the capture thread and return at once — this runs inside a sync
/// Tauri command, i.e. on the main thread, so no device work happens here.
/// Dropping `pcm_tx` (thread exit, or a panic unwinding it) ends the stream.
pub(crate) fn start(app: AppHandle, cancel: CancellationToken, pcm_tx: mpsc::Sender<Vec<u8>>) {
    let mut previous = PREVIOUS.lock().unwrap_or_else(PoisonError::into_inner);
    let old = previous.take();
    let thread_app = app.clone();
    let spawned = std::thread::Builder::new().name("system-audio-win".into()).spawn(move || {
        if let Some(old) = old {
            wait_for(old);
        }
        let outcome = std::panic::catch_unwind(AssertUnwindSafe(|| run(&thread_app, &cancel, pcm_tx)));
        if outcome.is_err() {
            // wasapi has unwrap()s in paths we do not use, and a COM call may
            // still panic — a panic must end in a trace line, not a silently
            // dead leg.
            emit(&thread_app, serde_json::json!({ "event": "error", "reason": "panic" }));
        }
    });
    match spawned {
        Ok(handle) => *previous = Some(handle),
        Err(e) => emit(&app, error_json("thread", &e.to_string())),
    }
}

/// Up to JOIN_WAIT for the previous thread to notice its cancelled token (it
/// checks every POLL). If it is still busy, go on without it rather than hang.
fn wait_for(old: JoinHandle<()>) {
    let deadline = Instant::now() + JOIN_WAIT;
    while Instant::now() < deadline {
        if old.is_finished() {
            let _ = old.join();
            return;
        }
        std::thread::sleep(POLL);
    }
}

fn emit(app: &AppHandle, json: serde_json::Value) {
    let _ = app.emit(SYSTEM_STATUS_EVENT, json.to_string());
}

fn error_json(stage: &str, detail: &str) -> serde_json::Value {
    serde_json::json!({ "event": "error", "reason": stage, "detail": detail })
}

/// Balances the thread's `initialize_mta`. Every COM object lives in
/// `capture()`'s frame, which has returned — releasing them all — before
/// `run`'s `_com` drops, so COM is uninitialised last.
struct ComGuard;

impl Drop for ComGuard {
    fn drop(&mut self) {
        deinitialize();
    }
}

fn run(app: &AppHandle, cancel: &CancellationToken, pcm_tx: mpsc::Sender<Vec<u8>>) {
    if let Err(e) = initialize_mta().ok() {
        emit(app, error_json("com-init", &e.to_string()));
        return;
    }
    let _com = ComGuard;
    capture(app, cancel, pcm_tx);
}

/// One open endpoint and how to read it.
struct Capture {
    enumerator: DeviceEnumerator,
    device_id: String,
    device_name: String,
    client: AudioClient,
    capture: AudioCaptureClient,
    /// Format of the bytes we read: 24 kHz stereo f32 on the autoconvert path,
    /// the native mix format on the resample path. The downmix to mono is
    /// ours on both paths.
    rate: u32,
    channels: usize,
    bits: u16,
    float: bool,
    frame_bytes: usize,
}

type OpenError = (&'static str, String);

/// Open the default render endpoint for loopback. Emits `started` on success;
/// the caller emits the error.
fn open(app: &AppHandle) -> Result<Capture, OpenError> {
    let err = |stage: &'static str| move |e: wasapi::WasapiError| (stage, e.to_string());
    let enumerator = DeviceEnumerator::new().map_err(err("enumerator"))?;
    // A Render device initialised with Direction::Capture in shared mode is
    // what makes wasapi set AUDCLNT_STREAMFLAGS_LOOPBACK (api.rs:1112).
    let device = enumerator.get_default_device(&Direction::Render).map_err(err("default-device"))?;
    let device_name = device.get_friendlyname().unwrap_or_else(|_| "<unnamed>".into());
    let device_id = device.get_id().map_err(err("default-device"))?;
    let mut client = device.get_iaudioclient().map_err(err("client"))?;
    let mix = client.get_mixformat().map_err(err("mix-format"))?;
    let native_float = matches!(mix.get_subformat(), Ok(SampleType::Float));
    let native_int = matches!(mix.get_subformat(), Ok(SampleType::Int));
    let mix_json = serde_json::json!({
        "rate": mix.get_samplespersec(),
        "channels": mix.get_nchannels(),
        "bits": mix.get_bitspersample(),
        "float": native_float,
    });

    // Preferred: let the audio engine do the RATE conversion and hand us
    // 24 kHz f32 (AUTOCONVERTPCM | SRC_DEFAULT_QUALITY, api.rs:1125-1135).
    // Stereo with mask FL|FR, the shape wasapi's examples/loopback.rs asks
    // for: a mono request gets mask FRONT_LEFT (waveformat.rs:172-181), and
    // how the engine maps a stereo mix onto that is undefined — it may drop R.
    // The downmix to mono stays ours.
    let wanted = WaveFormat::new(32, 32, &SampleType::Float, TARGET_RATE as usize, 2, Some(0x3));
    let autoconvert = StreamMode::PollingShared { autoconvert: true, buffer_duration_hns: BUFFER_HNS };
    let (path, rate, channels, bits, float, frame_bytes) =
        match client.initialize_client(&wanted, &Direction::Capture, &autoconvert) {
            Ok(()) => ("autoconvert", TARGET_RATE, 2, 32, true, 8),
            Err(refusal) => {
                // A failed Initialize leaves the client unusable: take a fresh
                // one and capture the native mix format, converting ourselves.
                let (rate, channels, bits) =
                    (mix.get_samplespersec(), mix.get_nchannels() as usize, mix.get_bitspersample());
                let frame_bytes = mix.get_blockalign() as usize;
                let decodable = matches!((bits, native_float, native_int), (32, true, _) | (16, _, true) | (32, _, true));
                // decode_to_f32 assumes packed interleaved frames of exactly this size.
                if !decodable || channels == 0 || frame_bytes != channels * bits as usize / 8 {
                    return Err((
                        "format",
                        format!("unsupported mix format: {mix_json} (autoconvert refused: {refusal})"),
                    ));
                }
                client = device.get_iaudioclient().map_err(err("client"))?;
                let native = StreamMode::PollingShared { autoconvert: false, buffer_duration_hns: BUFFER_HNS };
                client
                    .initialize_client(&mix, &Direction::Capture, &native)
                    .map_err(|e| ("initialize", format!("{e} (autoconvert refused: {refusal})")))?;
                ("resample", rate, channels, bits, native_float, frame_bytes)
            }
        };
    let capture = client.get_audiocaptureclient().map_err(err("capture-client"))?;
    client.start_stream().map_err(err("start"))?;
    emit(
        app,
        serde_json::json!({ "event": "started", "device": device_name, "mixFormat": mix_json, "path": path }),
    );
    Ok(Capture { enumerator, device_id, device_name, client, capture, rate, channels, bits, float, frame_bytes })
}

/// Stop and release the old endpoint BEFORE opening the next one; `settle`
/// runs in between, with nothing held. A cancel during the settle ends the leg
/// as `stopped` without opening anything. None = the leg is over (its last
/// line already emitted).
fn reopen(app: &AppHandle, cancel: &CancellationToken, old: Capture, settle: Duration) -> Option<Capture> {
    let _ = old.client.stop_stream();
    drop(old);
    let deadline = Instant::now() + settle;
    while Instant::now() < deadline && !cancel.is_cancelled() {
        std::thread::sleep(POLL);
    }
    if cancel.is_cancelled() {
        emit(app, serde_json::json!({ "event": "stopped" }));
        return None;
    }
    match open(app) {
        Ok(cap) => Some(cap),
        Err((stage, detail)) => {
            emit(app, error_json(stage, &detail));
            None
        }
    }
}

/// Current default render endpoint and its id, or None if the query failed
/// (ignored for this tick). The name is read only when the id changed.
fn default_device(enumerator: &DeviceEnumerator) -> Option<(Device, String)> {
    let device = enumerator.get_default_device(&Direction::Render).ok()?;
    let id = device.get_id().ok()?;
    Some((device, id))
}

/// Drain every pending packet into `pending`, counting what arrived.
/// `read_from_device` into a slice sized from the packet, not
/// `read_from_device_to_deque`: that one unwrap()s ReleaseBuffer (api.rs:2000),
/// which would end the leg as `panic` instead of reaching the re-open path;
/// this one propagates every error (api.rs:1931-1964).
fn drain(cap: &Capture, pending: &mut VecDeque<u8>, stats: &mut Stats) -> Result<(), wasapi::WasapiError> {
    let mut packets = 0;
    loop {
        let frames = cap.capture.get_next_packet_size()?.unwrap_or(0) as usize;
        if frames == 0 {
            break;
        }
        let mut buf = vec![0u8; frames * cap.frame_bytes];
        let (read, info) = cap.capture.read_from_device(&mut buf)?;
        buf.truncate(read as usize * cap.frame_bytes);
        if info.flags.silent {
            // WASAPI: a SILENT packet's buffer contents must be treated as zeros.
            buf.fill(0);
            stats.silent_packets += 1;
        }
        if info.flags.data_discontinuity {
            stats.discontinuities += 1;
        }
        pending.extend(buf);
        packets += 1;
    }
    stats.packets += packets;
    if packets == 0 {
        stats.empty_polls += 1;
    }
    Ok(())
}

fn capture(app: &AppHandle, cancel: &CancellationToken, pcm_tx: mpsc::Sender<Vec<u8>>) {
    // Cancelled while `wait_for` waited on the previous thread: open nothing.
    if cancel.is_cancelled() {
        return emit(app, serde_json::json!({ "event": "stopped" }));
    }
    let mut cap = match open(app) {
        Ok(cap) => cap,
        Err((stage, detail)) => return emit(app, error_json(stage, &detail)),
    };
    let mut resampler = LinearResampler::new(cap.rate, TARGET_RATE);
    let mut pending: VecDeque<u8> = VecDeque::new();
    let mut stats = Stats::default();
    let mut last_stats = Instant::now();
    let mut last_device_check = Instant::now();
    let mut last_reopen: Option<Instant> = None;
    loop {
        if cancel.is_cancelled() {
            let _ = cap.client.stop_stream();
            return emit(app, serde_json::json!({ "event": "stopped" }));
        }

        if let Err(e) = drain(&cap, &mut pending, &mut stats) {
            // E.g. AUDCLNT_E_DEVICE_INVALIDATED when the endpoint is unplugged:
            // re-open on whatever is default now. If that fails, or the
            // re-opened endpoint errors again within REOPEN_MIN_GAP, end the leg.
            emit(app, error_json("read", &e.to_string()));
            if last_reopen.is_some_and(|t| t.elapsed() < REOPEN_MIN_GAP) {
                let _ = cap.client.stop_stream();
                return;
            }
            cap = match reopen(app, cancel, cap, SETTLE_AFTER_READ_ERROR) {
                Some(cap) => cap,
                None => return,
            };
            last_reopen = Some(Instant::now());
            resampler = LinearResampler::new(cap.rate, TARGET_RATE);
            pending.clear();
            continue;
        }

        let bytes = system_pcm::take_whole_frames(&mut pending, cap.frame_bytes);
        if !bytes.is_empty() {
            let interleaved = system_pcm::decode_to_f32(&bytes, cap.bits, cap.float);
            let mono = resampler.push(&system_pcm::downmix_to_mono(&interleaved, cap.channels));
            stats.observe_raw(&mono);
            let samples = system_pcm::scale_to_i16(&mono, LOOPBACK_SCALE);
            if !samples.is_empty() {
                // Never block the audio thread: a full channel drops the
                // newest chunk, exactly like the macOS stdout reader.
                match pcm_tx.try_send(system_pcm::i16_to_le_bytes(&samples)) {
                    Ok(()) => stats.observe_out(&samples),
                    Err(TrySendError::Full(_)) => stats.chunks_dropped += 1,
                    // The forwarding task is gone — only after the token was
                    // cancelled, so end the same way.
                    Err(TrySendError::Closed(_)) => {
                        let _ = cap.client.stop_stream();
                        return emit(app, serde_json::json!({ "event": "stopped" }));
                    }
                }
            }
        }

        if last_stats.elapsed() >= STATS_EVERY {
            emit(app, stats.take());
            last_stats = Instant::now();
        }

        // Loopback follows one endpoint; when the user switches output (e.g.
        // to a headset) the meeting audio moves and we must follow it.
        if last_device_check.elapsed() >= DEVICE_CHECK_EVERY {
            last_device_check = Instant::now();
            if let Some((device, id)) = default_device(&cap.enumerator) {
                if id != cap.device_id {
                    let to = device.get_friendlyname().unwrap_or_else(|_| "<unnamed>".into());
                    drop(device);
                    let from = cap.device_name.clone();
                    emit(app, serde_json::json!({ "event": "device_change", "from": from, "to": to }));
                    cap = match reopen(app, cancel, cap, Duration::ZERO) {
                        Some(cap) => cap,
                        None => return,
                    };
                    resampler = LinearResampler::new(cap.rate, TARGET_RATE);
                    pending.clear();
                    continue;
                }
            }
        }

        std::thread::sleep(POLL);
    }
}
