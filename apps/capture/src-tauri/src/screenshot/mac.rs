//! The Mac screenshot: `screencapture -i` writes the picture to a temp file in Arvid's own folder. Screen Recording is
//! checked before every run (an answer from a past run is never kept), the file decides the outcome, and it is
//! deleted before `take_mac` returns, whatever the outcome. Compiled on every system so the rules run as unit tests;
//! the permission and the tool are traits.
#![allow(dead_code)] // only the Mac build calls the flow

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::aside::{aside_while, Aside};
use super::outcome::{Image, Origin, Outcome, Platform};
use super::slot::ScreenshotState;
use super::LIMIT;

pub(crate) const SCREENCAPTURE: &str = "/usr/sbin/screencapture";
/// The folder under the app-data folder that holds the tool's file while it is open.
pub(crate) const TEMP_FOLDER: &str = "screenshot-tmp";

const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
const POLL: Duration = Duration::from_millis(50);

/// The Screen Recording permission.
pub(crate) trait Permission {
    /// Whether the app may record the screen now; never asks.
    fn preflight(&self) -> bool;
    /// Asks the system (it may show its own dialog). The answer is not a grant: callers check `preflight`.
    fn request(&self) -> bool;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ToolExit {
    Ended,
    NotStarted,
}

/// Runs the screenshot tool until it ends. Dropping the future stops the tool.
pub(crate) trait ToolRunner {
    async fn run(&self, program: &str, args: &[String]) -> ToolExit;
}

/// Runs a real process with no input or output. The child is killed and reaped when the wait is dropped.
pub(crate) struct ProcessRunner;

struct KillOnDrop(Child);

impl Drop for KillOnDrop {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

impl ToolRunner for ProcessRunner {
    async fn run(&self, program: &str, args: &[String]) -> ToolExit {
        let child = Command::new(program).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
        let Ok(child) = child else { return ToolExit::NotStarted };
        let mut child = KillOnDrop(child);
        loop {
            match child.0.try_wait() {
                Ok(None) => tokio::time::sleep(POLL).await,
                _ => return ToolExit::Ended,
            }
        }
    }
}

/// A name no earlier file in the folder has.
fn fresh_file(dir: &Path) -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    dir.join(format!("shot-{}-{nanos}-{}.png", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)))
}

/// Takes a screenshot with the permission check first and the windows aside while the tool is open. A press while
/// another screenshot runs changes nothing and answers `Cancelled`.
pub(crate) async fn take_mac<P: Permission, R: ToolRunner, A: Aside>(
    state: &ScreenshotState,
    origin: Origin,
    permission: &P,
    tool: &R,
    dir: &Path,
    aside: &A,
) -> Outcome {
    let Some(_running) = state.begin() else { return Outcome::Cancelled };
    if !permission.preflight() {
        permission.request();
        return Outcome::Denied;
    }
    aside_while(Platform::Mac, origin, state, aside, run_tool(tool, dir)).await
}

async fn run_tool<R: ToolRunner>(tool: &R, dir: &Path) -> Outcome {
    if std::fs::create_dir_all(dir).is_err() {
        return Outcome::Unavailable;
    }
    let path = fresh_file(dir);
    let _ = std::fs::remove_file(&path);
    let args = ["-i".to_string(), "-t".to_string(), "png".to_string(), path.to_string_lossy().into_owned()];
    let ran = tokio::time::timeout(LIMIT, tool.run(SCREENCAPTURE, &args)).await;
    let outcome = match ran {
        Err(_) => Outcome::Timeout,
        Ok(ToolExit::NotStarted) => Outcome::Unavailable,
        Ok(ToolExit::Ended) => match std::fs::read(&path) {
            Err(_) => Outcome::Cancelled,
            Ok(data) if data.starts_with(PNG_SIGNATURE) => Outcome::Taken { image: Image::Png { data } },
            Ok(_) => Outcome::Unavailable,
        },
    };
    let _ = std::fs::remove_file(&path);
    outcome
}

/// Removes every file directly in `dir` (a crash's leftovers). A missing folder is fine; nothing else is touched.
pub(crate) fn sweep(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            let _ = std::fs::remove_file(path);
        }
    }
}
