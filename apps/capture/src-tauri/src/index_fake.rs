//! Test support for the meetings index supervisor (no tests of its own): a fake helper process over real pipes
//! (`std::io::pipe`), a spawner that records what it was asked to start, and a clock that moves only when someone
//! sleeps on it. The supervisor's code reads and writes these pipes exactly as it does a real child's, so only the
//! process itself is fake. Every wait a test makes on another thread is bounded by `BOUND` and ends the moment the
//! thing happens; no test waits for time to pass. Wired from `lib.rs` as `#[cfg(test)] mod index_fake;`.

use std::collections::VecDeque;
use std::ffi::OsString;
use std::io::{BufRead, BufReader, PipeReader, PipeWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::index::{Child, Clock, Launch, Spawner, Supervisor};

/// Real time a test may wait for another thread to do something.
pub(crate) const BOUND: Duration = Duration::from_secs(5);

/// Wait (real time, bounded) until `cond` holds; fail the test with `what` if it never does.
pub(crate) fn eventually(what: &str, cond: impl Fn() -> bool) {
    let start = Instant::now();
    while !cond() {
        assert!(start.elapsed() < BOUND, "never happened: {what}");
        std::thread::sleep(Duration::from_millis(1));
    }
}

/// A clock that moves only when a thread sleeps on it or a test sets it.
#[derive(Default)]
pub(crate) struct FakeClock {
    now: Mutex<Duration>,
}

impl FakeClock {
    pub(crate) fn set(&self, t: Duration) {
        *self.now.lock().unwrap() = t;
    }
    pub(crate) fn get(&self) -> Duration {
        *self.now.lock().unwrap()
    }
}

impl Clock for FakeClock {
    fn now(&self) -> Duration {
        self.get()
    }
    fn sleep(&self, d: Duration) {
        *self.now.lock().unwrap() += d;
        // Let the other threads run; the fake time has already moved.
        std::thread::sleep(Duration::from_micros(500));
    }
}

/// How one fake helper behaves.
#[derive(Clone)]
pub(crate) struct Behaviour {
    /// Lines written on stdout the moment it starts (notices).
    pub at_start: Vec<String>,
    /// Bytes written on stderr the moment it starts, before it reads any request, in lines of 64 bytes.
    pub stderr_bytes: usize,
    /// Answer each request with `{"result": {"method", "params"}}`; false: stay silent.
    pub answers: bool,
    /// Hold the answers until this many requests came, then answer them newest first.
    pub batch: usize,
    /// Answer this method with this error object instead of a result.
    pub error_for: Option<(String, Value)>,
    /// Exit when its stdin closes (a helper that behaves); false: never exits by itself.
    pub exits_on_eof: bool,
    /// After a kill, `try_wait` answers "running" this many times before "gone"; `None`: never gone.
    pub gone_after_kill: Option<usize>,
    /// The kill itself fails.
    pub kill_fails: bool,
    /// At the first request write this text with no line break, then exit (a helper dying in the middle of an answer).
    pub dies_mid_answer: Option<String>,
    /// Answer this method with this result instead of the echo of its method and params.
    pub result_for: Option<(String, Value)>,
    /// When its stdin closes, note whether this file is still there (`Proc::file_at_eof`): what the helper would see.
    pub watch: Option<PathBuf>,
}

impl Default for Behaviour {
    fn default() -> Self {
        Behaviour {
            at_start: Vec::new(),
            stderr_bytes: 0,
            answers: true,
            batch: 1,
            error_for: None,
            exits_on_eof: true,
            gone_after_kill: Some(0),
            kill_fails: false,
            dies_mid_answer: None,
            result_for: None,
            watch: None,
        }
    }
}

/// What one fake process shares with the test.
#[derive(Default)]
pub(crate) struct Proc {
    pub exited: AtomicBool,
    pub killed: AtomicBool,
    pub kills: AtomicUsize,
    polls_after_kill: AtomicUsize,
    stdout: Mutex<Option<PipeWriter>>,
    pub requests: Mutex<Vec<Value>>,
    /// `Behaviour::watch`'s file at the moment stdin closed: `Some(true)` there, `Some(false)` gone, `None` not seen.
    pub file_at_eof: Mutex<Option<bool>>,
}

impl Proc {
    /// The process ends: its stdout closes and `try_wait` says gone.
    pub(crate) fn exit(&self) {
        self.stdout.lock().unwrap().take();
        self.exited.store(true, Ordering::SeqCst);
    }
    pub(crate) fn methods(&self) -> Vec<String> {
        self.requests.lock().unwrap().iter().map(|r| r["method"].as_str().unwrap_or("").to_string()).collect()
    }
    /// Writes one line on the fake's stdout as the helper would; a test answers a request the fake held with it.
    pub(crate) fn write_line(&self, line: &str) -> bool {
        match self.stdout.lock().unwrap().as_mut() {
            Some(w) => w.write_all(format!("{line}\n").as_bytes()).and_then(|_| w.flush()).is_ok(),
            None => false,
        }
    }
}

struct FakeChild {
    b: Behaviour,
    proc: Arc<Proc>,
    stdin: Option<PipeWriter>,
    stdout: Option<PipeReader>,
    stderr: Option<PipeReader>,
}

impl Child for FakeChild {
    fn take_stdin(&mut self) -> Option<Box<dyn Write + Send>> {
        self.stdin.take().map(|w| Box::new(w) as Box<dyn Write + Send>)
    }
    fn take_stdout(&mut self) -> Option<Box<dyn std::io::Read + Send>> {
        self.stdout.take().map(|r| Box::new(r) as Box<dyn std::io::Read + Send>)
    }
    fn take_stderr(&mut self) -> Option<Box<dyn std::io::Read + Send>> {
        self.stderr.take().map(|r| Box::new(r) as Box<dyn std::io::Read + Send>)
    }
    fn try_wait(&mut self) -> std::io::Result<Option<i32>> {
        if self.proc.exited.load(Ordering::SeqCst) {
            return Ok(Some(0));
        }
        if self.proc.killed.load(Ordering::SeqCst) {
            if let Some(n) = self.b.gone_after_kill {
                if self.proc.polls_after_kill.fetch_add(1, Ordering::SeqCst) >= n {
                    self.proc.exit();
                    return Ok(Some(-1));
                }
            }
        }
        Ok(None)
    }
    fn kill(&mut self) -> std::io::Result<()> {
        self.proc.kills.fetch_add(1, Ordering::SeqCst);
        if self.b.kill_fails {
            return Err(std::io::Error::other("kill refused"));
        }
        self.proc.killed.store(true, Ordering::SeqCst);
        Ok(())
    }
}

fn run_fake(b: Behaviour, proc: Arc<Proc>, stdin: PipeReader, mut stderr: PipeWriter) {
    for line in &b.at_start {
        proc.write_line(line);
    }
    let mut left = b.stderr_bytes;
    while left > 0 {
        let n = left.min(64);
        let line = format!("arvid-index: noise {}\n", "x".repeat(n.saturating_sub(20).max(1)));
        if stderr.write_all(line.as_bytes()).is_err() {
            break;
        }
        left -= n;
    }
    let mut held: Vec<Value> = Vec::new();
    for line in BufReader::new(stdin).lines() {
        let Ok(line) = line else { break };
        let Ok(req) = serde_json::from_str::<Value>(&line) else { continue };
        proc.requests.lock().unwrap().push(req.clone());
        if let Some(text) = &b.dies_mid_answer {
            if let Some(w) = proc.stdout.lock().unwrap().as_mut() {
                let _ = w.write_all(text.as_bytes());
                let _ = w.flush();
            }
            proc.exit();
            return;
        }
        if !b.answers {
            continue;
        }
        held.push(req);
        if held.len() < b.batch {
            continue;
        }
        for req in held.drain(..).rev() {
            let method = req["method"].as_str().unwrap_or("").to_string();
            let answer = match (&b.error_for, &b.result_for) {
                (Some((m, err)), _) if *m == method => json!({"jsonrpc": "2.0", "id": req["id"], "error": err}),
                (_, Some((m, res))) if *m == method => json!({"jsonrpc": "2.0", "id": req["id"], "result": res}),
                _ => json!({"jsonrpc": "2.0", "id": req["id"], "result": {"method": method, "params": req.get("params")}}),
            };
            proc.write_line(&answer.to_string());
        }
    }
    if let Some(file) = &b.watch {
        *proc.file_at_eof.lock().unwrap() = Some(file.exists());
    }
    if b.exits_on_eof {
        proc.exit();
    }
}

/// Starts fake helpers: the next planned behaviour, else the default, else (no default) a spawn error.
pub(crate) struct FakeSpawner {
    pub default: Option<Behaviour>,
    pub plan: Mutex<VecDeque<Option<Behaviour>>>,
    pub spawns: Mutex<Vec<(PathBuf, Vec<OsString>)>>,
    pub procs: Mutex<Vec<Arc<Proc>>>,
}

impl FakeSpawner {
    pub(crate) fn new(default: Option<Behaviour>) -> FakeSpawner {
        FakeSpawner { default, plan: Mutex::new(VecDeque::new()), spawns: Mutex::new(Vec::new()), procs: Mutex::new(Vec::new()) }
    }
    pub(crate) fn spawn_count(&self) -> usize {
        self.spawns.lock().unwrap().len()
    }
    /// The process started by the `n`th successful spawn (from 0).
    pub(crate) fn proc(&self, n: usize) -> Arc<Proc> {
        self.procs.lock().unwrap()[n].clone()
    }
    pub(crate) fn last(&self) -> Arc<Proc> {
        self.procs.lock().unwrap().last().expect("nothing was started").clone()
    }
}

impl Spawner for FakeSpawner {
    fn spawn(&self, program: &Path, args: &[OsString]) -> std::io::Result<Box<dyn Child>> {
        self.spawns.lock().unwrap().push((program.to_path_buf(), args.to_vec()));
        let planned = self.plan.lock().unwrap().pop_front();
        let b = match planned {
            Some(Some(b)) => b,
            Some(None) => return Err(std::io::Error::new(std::io::ErrorKind::NotFound, "no such program")),
            None => match &self.default {
                Some(b) => b.clone(),
                None => return Err(std::io::Error::new(std::io::ErrorKind::NotFound, "no such program")),
            },
        };
        let (in_r, in_w) = std::io::pipe()?;
        let (out_r, out_w) = std::io::pipe()?;
        let (err_r, err_w) = std::io::pipe()?;
        let proc = Arc::new(Proc { stdout: Mutex::new(Some(out_w)), ..Proc::default() });
        self.procs.lock().unwrap().push(proc.clone());
        let (b2, p2) = (b.clone(), proc.clone());
        std::thread::spawn(move || run_fake(b2, p2, in_r, err_w));
        Ok(Box::new(FakeChild { b, proc, stdin: Some(in_w), stdout: Some(out_r), stderr: Some(err_r) }))
    }
}

/// A supervisor over fakes, with what it logged and the notices it passed on.
pub(crate) struct Rig {
    pub sup: Arc<Supervisor>,
    pub clock: Arc<FakeClock>,
    pub spawner: Arc<FakeSpawner>,
    pub logs: Arc<Mutex<Vec<String>>>,
    pub notices: Arc<Mutex<Vec<(String, Value)>>>,
}

/// Made-up paths of the shape Arvid passes; the tests check that none of them reaches a log line.
pub(crate) const EVENTS: &str = "/home/kari/Documents/Arvid/events";
pub(crate) const INDEX: &str = "/home/kari/app-data/com.example.arvid/index/meetings.sqlite";
pub(crate) const PROGRAM: &str = "/home/kari/Arvid.app/Contents/MacOS/arvid-index";
pub(crate) const LOGS: &str = "/home/kari/Documents/Arvid/logs";
/// A made-up version of the shape a bundle has.
pub(crate) const VERSION: &str = "0.1.9";

pub(crate) fn rig(default: Option<Behaviour>) -> Rig {
    rig_at(default, PathBuf::from(INDEX))
}

/// The same over an index path of the test's own (in a temp folder), for the tests that look at the index's files.
pub(crate) fn rig_at(default: Option<Behaviour>, index: PathBuf) -> Rig {
    rig_with(default, index, PathBuf::from(EVENTS))
}

/// The same over a meetings folder of the test's own too, for the tests that look at a meeting folder's files.
pub(crate) fn rig_with(default: Option<Behaviour>, index: PathBuf, events: PathBuf) -> Rig {
    let clock = Arc::new(FakeClock::default());
    let spawner = Arc::new(FakeSpawner::new(default));
    let logs = Arc::new(Mutex::new(Vec::new()));
    let notices = Arc::new(Mutex::new(Vec::new()));
    let (l2, n2) = (logs.clone(), notices.clone());
    let launch = Launch {
        program: PathBuf::from(PROGRAM),
        events,
        index,
        logs: PathBuf::from(LOGS),
        version: VERSION.to_string(),
    };
    let sup = Supervisor::new(
        launch,
        spawner.clone(),
        clock.clone(),
        Box::new(move |line: &str| l2.lock().unwrap().push(line.to_string())),
        Box::new(move |method: &str, params: &Value| n2.lock().unwrap().push((method.to_string(), params.clone()))),
    );
    Rig { sup, clock, spawner, logs, notices }
}

impl Rig {
    pub(crate) fn logs(&self) -> Vec<String> {
        self.logs.lock().unwrap().clone()
    }
    pub(crate) fn notice_count(&self) -> usize {
        self.notices.lock().unwrap().len()
    }
}
