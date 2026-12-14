//! Spawns the meeting-capture sidecar via std::process (NOT tauri-plugin-shell,
//! which line-buffers stdout and would corrupt the binary PCM stream).
//!
//! - stdout: raw 24 kHz mono i16 PCM → read in fixed chunks → bounded channel.
//! - stderr: JSON status lines → parsed loosely, forwarded to `on_status`.
//! - stdin : one JSON options line written at start; kept open until kill().

use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::SyncSender;
use tokio::sync::mpsc;

/// Resolve the bundled sidecar path. In a packaged .app it sits beside the main
/// executable (Contents/MacOS/arvid-capture-helper). In dev it's the build.sh
/// output under crates/capture-core/binaries with the target-triple suffix.
pub fn sidecar_path() -> PathBuf {
    #[cfg(debug_assertions)]
    {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join("arvid-capture-helper-aarch64-apple-darwin")
    }
    #[cfg(not(debug_assertions))]
    {
        let exe = std::env::current_exe().expect("current_exe");
        exe.parent().expect("exe dir").join("arvid-capture-helper")
    }
}

pub struct SidecarHandle {
    child: Child,
    stdin: Option<ChildStdin>,
}

impl SidecarHandle {
    /// Graceful stop: close stdin so the sidecar sees EOF, exits its capture loop,
    /// and tears down its Core Audio tap + aggregate device. SIGKILL would skip
    /// that cleanup and leak a system-wide tap into coreaudiod (which, accumulated,
    /// jams all audio capture). Falls back to kill only if it doesn't exit ~1s.
    pub fn kill(mut self) {
        let pid = self.child.id() as i32;
        // Layer 3a: close stdin → EOF → sidecar destroys its tap + exits.
        drop(self.stdin.take());
        if self.wait_up_to(100) {
            return; // exited cleanly (tap destroyed)
        }
        // Layer 3b: still alive → SIGTERM (the sidecar catches it and cleans up).
        unsafe { libc::kill(pid, libc::SIGTERM) };
        if self.wait_up_to(50) {
            return;
        }
        // Layer 3c: last resort — SIGKILL (may leak a tap; should never reach here).
        let _ = self.child.kill();
        let _ = self.child.wait();
    }

    /// Poll for exit up to `ticks` × 10 ms. Returns true if the child exited.
    fn wait_up_to(&mut self, ticks: u32) -> bool {
        for _ in 0..ticks {
            match self.child.try_wait() {
                Ok(Some(_)) => return true,
                Ok(None) => std::thread::sleep(std::time::Duration::from_millis(10)),
                Err(_) => return false,
            }
        }
        false
    }
}

/// Spawn the sidecar. `options_json` is one line (no newline) written to stdin.
/// `pcm_tx` is a bounded sender; when full we drop the newest chunk (a stalled
/// socket must not balloon memory — see Risk 2). `on_status(line)` is called for
/// each stderr JSON line on a background thread.
pub fn spawn(
    options_json: String,
    pcm_tx: mpsc::Sender<Vec<u8>>,
    rec_tx: Option<SyncSender<Vec<u8>>>,
    on_status: impl Fn(String) + Send + 'static,
) -> std::io::Result<SidecarHandle> {
    let mut child = Command::new(sidecar_path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;

    // write options + newline, then KEEP stdin open (do not drop the handle):
    // dropping/closing stdin signals EOF and the sidecar stops.
    let mut stdin = child.stdin.take().expect("stdin");
    stdin.write_all(options_json.as_bytes())?;
    stdin.write_all(b"\n")?;
    stdin.flush()?;
    // Keep stdin OPEN (held in the handle) so the sidecar keeps running. kill()
    // closes it → the sidecar sees EOF and cleanly destroys its Core Audio tap.

    // stdout reader: raw chunks → WS channel + (optional) recorder channel. BOTH
    // sends are non-blocking (try_send drops if the consumer is behind), so this
    // thread — the audio path to the server — can never be stalled by recording
    // I/O or encoding. The recorder runs on its own thread (see transport.rs).
    let mut stdout = child.stdout.take().expect("stdout");
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match stdout.read(&mut buf) {
                Ok(0) => break, // EOF — sidecar exited
                Ok(n) => {
                    let chunk = &buf[..n];
                    if let Some(tx) = &rec_tx {
                        let _ = tx.try_send(chunk.to_vec()); // drop if recorder behind
                    }
                    let _ = pcm_tx.try_send(chunk.to_vec()); // drop if WS behind
                }
                Err(_) => break,
            }
        }
        // Dropping rec_tx here closes the recorder channel → its thread finalizes.
    });

    // stderr reader: JSON status lines.
    let stderr = child.stderr.take().expect("stderr");
    std::thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines().map_while(Result::ok) {
            if !line.trim().is_empty() {
                on_status(line);
            }
        }
    });

    Ok(SidecarHandle { child, stdin: Some(stdin) })
}
