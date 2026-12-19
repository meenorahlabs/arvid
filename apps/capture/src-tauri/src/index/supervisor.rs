//! The supervisor of the `arvid-index` helper: one process, started asking it nothing, its stdout read on a thread of
//! its own and its stderr drained, requests answered by `id`, and a helper that ends on its own started again at
//! most three times in a minute. The stops and the switch are in `stop.rs`. While the switch is off nothing is
//! started and every request answers `off`. Every wait measures with the injected `Clock`. Log lines start `index: `
//! and carry event words, counts, milliseconds and codes only.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde_json::{json, Value};

use super::child::{Child, Clock, Spawner};
use super::fresh::Why;
use super::reader;
use super::team_root::{LeaveOut, TeamRoot};
use super::types::{
    IndexError, Launch, Log, OnNotice, SupState, GONE_WAIT, INTERNAL, MAX_ANSWER_LINE, MAX_REQUEST_BYTES, OFF, POLL,
    REQUEST_TOO_LARGE, RESTARTING, RESTART_DELAYS, RESTART_LIMIT, RESTART_WINDOW, TIMEOUT, UNAVAILABLE,
};

pub(super) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// `None` while the request waits, `Some` once it was answered.
type Slot = Option<Result<Value, IndexError>>;

pub(super) struct Inner {
    pub state: SupState,
    generation: u64,
    next_id: u64,
    restarts: Vec<Duration>,
    pending: HashMap<u64, Slot>,
    /// Scans and rebuilds in flight (a fresh scan from the moment it is marked): one at a time.
    pub(super) scans_waiting: usize,
    /// One remembered ask, made when the waiting scan or rebuild is gone.
    pub(super) follow_up: Option<Why>,
    /// The meeting the running file was last written for in this run.
    pub(super) running_last: Option<String>,
    /// The last look at a running meeting's notes file: the meeting and the file's size and time, none when absent.
    pub(super) notes_look: Option<(String, Option<(u64, std::time::SystemTime)>)>,
    /// The team folder the running helper was started with.
    pub(super) team_now: Option<PathBuf>,
}

impl Inner {
    pub(super) fn answer_all(&mut self, err: IndexError) {
        for slot in self.pending.values_mut().filter(|s| s.is_none()) {
            *slot = Some(Err(err.clone()));
        }
    }
}

pub(crate) struct Supervisor {
    launch: Launch,
    spawner: Arc<dyn Spawner>,
    pub(super) clock: Arc<dyn Clock>,
    log: Log,
    on_notice: OnNotice,
    pub(super) inner: Mutex<Inner>,
    /// Held for the whole of one switch change (save, switch, view), so two changes run one after the other.
    pub(super) switching: Mutex<()>,
    /// Held for the whole of one call that writes or removes the running meeting's file, so two calls run one after the
    /// other. Always taken before `inner`, never while `inner` is held. Its value is true once the exit has removed
    /// the file, and then no call writes it again.
    pub(super) running_file: Mutex<bool>,
    pub(super) stdin: Mutex<Option<Box<dyn std::io::Write + Send>>>,
    pub(super) child: Mutex<Option<Box<dyn Child>>>,
    pub(super) team_root: Mutex<Option<TeamRoot>>,
    pub(super) leave_out: Mutex<Option<LeaveOut>>,
}

impl Supervisor {
    pub(crate) fn new(launch: Launch, spawner: Arc<dyn Spawner>, clock: Arc<dyn Clock>, log: Log, on_notice: OnNotice) -> Arc<Supervisor> {
        let inner = Inner { state: SupState::NotStarted, generation: 0, next_id: 1, restarts: Vec::new(), pending: HashMap::new(), scans_waiting: 0, follow_up: None, running_last: None, notes_look: None, team_now: None };
        Arc::new(Supervisor {
            launch,
            spawner,
            clock,
            log,
            on_notice,
            inner: Mutex::new(inner),
            switching: Mutex::new(()),
            running_file: Mutex::new(false),
            stdin: Mutex::new(None),
            child: Mutex::new(None),
            team_root: Mutex::new(None),
            leave_out: Mutex::new(None),
        })
    }

    pub(crate) fn state(&self) -> SupState {
        lock(&self.inner).state
    }

    pub(crate) fn mark_unavailable(&self) {
        lock(&self.inner).state = SupState::Unavailable;
    }

    pub(crate) fn index_folder(&self) -> PathBuf {
        self.launch.index.parent().map(Path::to_path_buf).unwrap_or_default()
    }

    /// The folder holding one folder per meeting.
    pub(super) fn events_folder(&self) -> &Path {
        &self.launch.events
    }

    /// The helper program and the index file this supervisor launches with.
    pub(crate) fn launch_files(&self) -> (PathBuf, PathBuf) {
        (self.launch.program.clone(), self.launch.index.clone())
    }

    pub(super) fn say(&self, event: &str) {
        (self.log)(&format!("index: {event}"));
    }

    pub(super) fn since(&self, t0: Duration) -> Duration {
        self.clock.now().saturating_sub(t0)
    }

    /// `try_wait` every `POLL` until the process is gone (its code) or `limit` has passed on the clock.
    pub(super) fn wait_gone(&self, child: &mut dyn Child, limit: Duration) -> Option<i32> {
        let t0 = self.clock.now();
        loop {
            if let Ok(Some(code)) = child.try_wait() {
                return Some(code);
            }
            if self.since(t0) >= limit {
                return None;
            }
            self.clock.sleep(POLL);
        }
    }

    // ---- starting ------------------------------------------------------------------------------------------------

    /// Only from `NotStarted`. Writes nothing to the helper.
    pub(crate) fn start(self: &Arc<Self>) {
        let mut inner = lock(&self.inner);
        if inner.state == SupState::NotStarted {
            self.launch(&mut inner);
        }
    }

    pub(crate) fn start_with(self: &Arc<Self>, enabled: bool) {
        if enabled {
            self.start();
            self.fresh_scan(Why::Launch);
            return;
        }
        let found_off = {
            let mut inner = lock(&self.inner);
            let first = inner.state == SupState::NotStarted;
            if first {
                inner.state = SupState::Off;
                self.say("off");
            }
            first
        };
        if found_off {
            let _ = self.delete_files();
        }
    }

    /// Spawns the helper; a failure goes through the restart rule on a thread, so the caller never waits on a back-off.
    pub(super) fn launch(self: &Arc<Self>, inner: &mut Inner) {
        if let Err(e) = self.spawn_locked(inner) {
            self.say(&format!("spawn_failed kind={:?}", e.kind()));
            inner.state = SupState::Restarting;
            let me = self.clone();
            let _ = std::thread::Builder::new().name("arvid-index-restart".into()).spawn(move || me.restart_rule());
        }
    }

    fn spawn_locked(self: &Arc<Self>, inner: &mut Inner) -> std::io::Result<()> {
        let team = self.team_answer();
        let mut args: Vec<OsString> = vec![
            "--events".into(),
            self.launch.events.clone().into_os_string(),
            "--index".into(),
            self.launch.index.clone().into_os_string(),
            "--logs".into(),
            self.launch.logs.clone().into_os_string(),
            "--arvid-version".into(),
            self.launch.version.clone().into(),
        ];
        if let Some(folder) = &team {
            args.extend(["--team".into(), folder.clone().into_os_string()]);
        }
        let mut child = self.spawner.spawn(&self.launch.program, &args)?;
        inner.team_now = team.clone();
        inner.generation += 1;
        let generation = inner.generation;
        *lock(&self.stdin) = child.take_stdin();
        let (out, err) = (child.take_stdout(), child.take_stderr());
        *lock(&self.child) = Some(child);
        inner.state = SupState::Running;
        self.say("started");
        if team.is_some() {
            self.leave_out_index();
        }
        if let Some(out) = out {
            let me = self.clone();
            let _ = std::thread::Builder::new().name("arvid-index-out".into()).spawn(move || me.read_stdout(generation, out));
        }
        if let Some(err) = err {
            let me = self.clone();
            let _ = std::thread::Builder::new().name("arvid-index-err".into()).spawn(move || reader::forward_stderr(err, &me.log));
        }
        Ok(())
    }

    // ---- reading -------------------------------------------------------------------------------------------------

    fn read_stdout(self: &Arc<Self>, generation: u64, out: Box<dyn Read + Send>) {
        let mut r = BufReader::new(out);
        while let Ok(Some(line)) = reader::read_line(&mut r, MAX_ANSWER_LINE) {
            if !line.complete {
                break;
            }
            if line.truncated {
                self.say("answer_too_large");
            } else {
                self.handle_line(generation, &line.bytes);
            }
        }
        self.gone(generation);
    }

    fn handle_line(&self, generation: u64, bytes: &[u8]) {
        let v: Value = match serde_json::from_slice::<Value>(bytes) {
            Ok(v) if v.is_object() => v,
            _ => return self.say("bad_line"),
        };
        match (v.get("id").filter(|i| !i.is_null()), v.get("method").and_then(Value::as_str)) {
            (Some(id), _) => {
                let mut inner = lock(&self.inner);
                let current = inner.generation == generation;
                match id.as_u64().and_then(|id| inner.pending.get_mut(&id)) {
                    Some(slot) if slot.is_none() && current => *slot = Some(reader::answer_of(&v)),
                    _ => {
                        drop(inner);
                        self.say("answer_unmatched");
                    }
                }
            }
            (None, Some(method)) => (self.on_notice)(method, v.get("params").unwrap_or(&Value::Null)),
            _ => self.say("bad_line"),
        }
    }

    // ---- the helper ended on its own -----------------------------------------------------------------------------

    fn gone(self: &Arc<Self>, generation: u64) {
        let child = {
            let mut inner = lock(&self.inner);
            if inner.generation != generation || inner.state != SupState::Running {
                return;
            }
            inner.state = SupState::Restarting;
            inner.answer_all(IndexError::new(RESTARTING, "restarting"));
            lock(&self.child).take()
        };
        if let Some(mut child) = child {
            match self.wait_gone(&mut *child, GONE_WAIT) {
                Some(code) => self.say(&format!("exited code={code}")),
                None => self.say("not_gone"),
            }
        }
        self.restart_rule();
    }

    /// Runs while the state is `Restarting`: waits the back-off, starts again; a fourth start inside the window
    /// ends in `Unavailable`.
    fn restart_rule(self: &Arc<Self>) {
        loop {
            let (delay, n) = {
                let mut inner = lock(&self.inner);
                if inner.state != SupState::Restarting {
                    return;
                }
                let now = self.clock.now();
                inner.restarts.retain(|t| now.saturating_sub(*t) < RESTART_WINDOW);
                let n = inner.restarts.len();
                if n >= RESTART_LIMIT {
                    inner.state = SupState::Unavailable;
                    self.say(&format!("unavailable restarts={RESTART_LIMIT}"));
                    return;
                }
                inner.restarts.push(now);
                (RESTART_DELAYS[n], n)
            };
            self.clock.sleep(delay);
            let mut inner = lock(&self.inner);
            if inner.state != SupState::Restarting {
                return;
            }
            self.say(&format!("restart n={}", n + 1));
            let before = inner.team_now.clone();
            match self.spawn_locked(&mut inner) {
                Ok(()) => {
                    let changed = inner.team_now != before;
                    drop(inner);
                    if changed {
                        self.fresh_scan(Why::Team);
                    }
                    return;
                }
                Err(e) => self.say(&format!("spawn_failed kind={:?}", e.kind())),
            }
        }
    }

    // ---- requests ------------------------------------------------------------------------------------------------

    /// A `scan` or `rebuild` is counted while it waits; when it leaves, the one remembered fresh scan is made.
    pub(crate) fn request(self: &Arc<Self>, method: &str, params: Option<Value>, wait: Duration) -> Result<Value, IndexError> {
        if !matches!(method, "scan" | "rebuild") {
            return self.request_raw(method, params, wait);
        }
        lock(&self.inner).scans_waiting += 1;
        let answer = self.request_raw(method, params, wait);
        if let Some(why) = self.scan_left() {
            self.fresh_scan(why);
        }
        answer
    }

    /// Lowers the count of scans in flight; the remembered ask comes out only once none is left.
    pub(super) fn scan_left(&self) -> Option<Why> {
        let mut inner = lock(&self.inner);
        inner.scans_waiting = inner.scans_waiting.saturating_sub(1);
        if inner.scans_waiting == 0 {
            inner.follow_up.take()
        } else {
            None
        }
    }

    pub(super) fn request_raw(&self, method: &str, params: Option<Value>, wait: Duration) -> Result<Value, IndexError> {
        let (id, line) = {
            let mut inner = lock(&self.inner);
            match inner.state {
                SupState::NotStarted | SupState::Restarting => return Err(IndexError::new(RESTARTING, "restarting")),
                SupState::Unavailable | SupState::Stopping => return Err(IndexError::new(UNAVAILABLE, "unavailable")),
                SupState::Off => return Err(IndexError::new(OFF, "off")),
                SupState::Running => {}
            }
            let id = inner.next_id;
            let mut req = json!({"jsonrpc": "2.0", "id": id, "method": method});
            if let Some(p) = params {
                req["params"] = p;
            }
            let line = format!("{req}\n");
            if line.len() > MAX_REQUEST_BYTES {
                return Err(IndexError::new(REQUEST_TOO_LARGE, "request_too_large"));
            }
            inner.next_id += 1;
            inner.pending.insert(id, None);
            (id, line)
        };
        let written = match lock(&self.stdin).as_mut() {
            Some(w) => w.write_all(line.as_bytes()).and_then(|_| w.flush()).is_ok(),
            None => false,
        };
        if !written {
            lock(&self.inner).pending.remove(&id);
            return Err(IndexError::new(RESTARTING, "restarting"));
        }
        let t0 = self.clock.now();
        loop {
            {
                let mut inner = lock(&self.inner);
                match inner.pending.get(&id) {
                    Some(Some(_)) => return inner.pending.remove(&id).flatten().unwrap_or_else(|| Err(IndexError::new(INTERNAL, "internal"))),
                    Some(None) if self.since(t0) >= wait => {
                        inner.pending.remove(&id);
                        drop(inner);
                        self.say(&format!("timeout method={method}"));
                        return Err(IndexError::new(TIMEOUT, "timeout"));
                    }
                    Some(None) => {}
                    None => return Err(IndexError::new(RESTARTING, "restarting")),
                }
            }
            self.clock.sleep(POLL);
        }
    }
}
