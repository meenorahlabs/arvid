//! The three things the index supervisor needs from outside: a child process, the way one is started, and a clock.
//! They are traits so the supervisor's rules (restarts, stops, waits) run in tests over fake processes and a fake
//! clock; `process.rs` holds the real spawner and `SystemClock` is the real clock.

use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::Path;
use std::time::{Duration, Instant};

/// A running helper: its three pipes (each taken once) and its life.
pub(crate) trait Child: Send {
    fn take_stdin(&mut self) -> Option<Box<dyn Write + Send>>;
    fn take_stdout(&mut self) -> Option<Box<dyn Read + Send>>;
    fn take_stderr(&mut self) -> Option<Box<dyn Read + Send>>;
    /// `Some(code)` once the process is gone (-1 when a signal ended it), `None` while it runs.
    fn try_wait(&mut self) -> std::io::Result<Option<i32>>;
    fn kill(&mut self) -> std::io::Result<()>;
}

pub(crate) trait Spawner: Send + Sync {
    fn spawn(&self, program: &Path, args: &[OsString]) -> std::io::Result<Box<dyn Child>>;
}

/// Time as the supervisor sees it: every wait measures with `now` and paces with `sleep`.
pub(crate) trait Clock: Send + Sync {
    /// Monotonic, from any start.
    fn now(&self) -> Duration;
    fn sleep(&self, d: Duration);
}

pub(crate) struct SystemClock {
    start: Instant,
}

impl SystemClock {
    pub(crate) fn new() -> SystemClock {
        SystemClock { start: Instant::now() }
    }
}

impl Clock for SystemClock {
    fn now(&self) -> Duration {
        self.start.elapsed()
    }
    fn sleep(&self, d: Duration) {
        std::thread::sleep(d);
    }
}
