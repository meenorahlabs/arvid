//! Runs the built `arvid-index` program for the tests, every wait bounded: a helper that never answers or never exits
//! fails the test at `BOUND` instead of hanging it, and is killed. stdout is read on its own thread into a channel,
//! stderr is drained on another, as Arvid does. Included by the test files with
//! `#[path = "support/process.rs"] mod process;`.
#![allow(dead_code)]

use std::ffi::OsStr;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

/// The longest any test waits for a line or an exit. Only a broken helper ever reaches it.
pub const BOUND: Duration = Duration::from_secs(10);

pub fn bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_arvid-index"))
}

/// Waits for `child` to end, at most `bound`; kills it and answers `None` when it does not.
pub fn wait_bounded(child: &mut Child, bound: Duration) -> Option<std::process::ExitStatus> {
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            return Some(status);
        }
        if start.elapsed() > bound {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

pub struct Run {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

/// Starts the program with `args` and its stdin closed at once, and waits for it to end (at most `BOUND`).
pub fn run_closed<S: AsRef<OsStr>>(args: &[S]) -> Run {
    let mut child = Command::new(bin())
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    drop(child.stdin.take());
    let mut out = child.stdout.take().unwrap();
    let mut err = child.stderr.take().unwrap();
    let out_thread = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = out.read_to_string(&mut s);
        s
    });
    let err_thread = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = err.read_to_string(&mut s);
        s
    });
    let status = wait_bounded(&mut child, BOUND).expect("the helper did not end within the bound after its stdin closed");
    Run { code: status.code(), stdout: out_thread.join().unwrap(), stderr: err_thread.join().unwrap() }
}

/// A running helper over `--events` and `--index`, spoken to in JSON lines.
pub struct Helper {
    pub child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<String>,
    stderr: Arc<Mutex<Vec<u8>>>,
    /// Every line read so far that is not an answer (the notices), in order.
    pub notices: Vec<Value>,
    /// Every line read so far, as text, in order.
    pub raw: Vec<String>,
}

impl Helper {
    pub fn start(events: &Path, index: &Path) -> Helper {
        Helper::start_with(&[OsStr::new("--events"), events.as_os_str(), OsStr::new("--index"), index.as_os_str()])
    }

    /// A running helper started with exactly `args`.
    pub fn start_with(args: &[&OsStr]) -> Helper {
        let mut child = Command::new(bin())
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take();
        let out = child.stdout.take().unwrap();
        let mut err = child.stderr.take().unwrap();
        let (tx, lines) = channel();
        std::thread::spawn(move || {
            let mut r = BufReader::new(out);
            loop {
                let mut line = String::new();
                match r.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if tx.send(line).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        let stderr = Arc::new(Mutex::new(Vec::new()));
        let sink = stderr.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = err.read(&mut buf) {
                if n == 0 {
                    break;
                }
                sink.lock().unwrap().extend_from_slice(&buf[..n]);
            }
        });
        Helper { child, stdin, lines, stderr, notices: Vec::new(), raw: Vec::new() }
    }

    /// Writes one line (a newline is added).
    pub fn send(&mut self, line: &str) {
        let stdin = self.stdin.as_mut().expect("stdin already closed");
        stdin.write_all(line.as_bytes()).unwrap();
        stdin.write_all(b"\n").unwrap();
        stdin.flush().unwrap();
    }

    /// The next line from stdout, parsed; panics after `BOUND` or when stdout ended. Each line must be one whole
    /// JSON object.
    pub fn next_line(&mut self) -> Value {
        let line = self.lines.recv_timeout(BOUND).expect("no line from the helper within the bound");
        assert!(line.ends_with('\n'), "a line without its line break: {line:?}");
        self.raw.push(line.clone());
        let v: Value = serde_json::from_str(&line).unwrap_or_else(|e| panic!("not one JSON object ({e}): {line:?}"));
        assert!(v.is_object(), "not an object: {line}");
        assert_eq!(v["jsonrpc"], "2.0", "{line}");
        v
    }

    /// Reads lines until the answer carrying `id`; notices on the way are kept in `notices`. An answer for another id
    /// fails the test (only one request is in flight when this is used).
    pub fn answer(&mut self, id: &Value) -> Value {
        loop {
            let v = self.next_line();
            if v.get("id").is_some() {
                if &v["id"] == id {
                    return v;
                }
                panic!("an answer for another id {} while waiting for {id}", v["id"]);
            }
            self.notices.push(v);
        }
    }

    /// Reads lines until an answer (any id), keeping notices.
    pub fn answer_any(&mut self) -> Value {
        loop {
            let v = self.next_line();
            if v.get("id").is_some() {
                return v;
            }
            self.notices.push(v);
        }
    }

    /// Sends `method` with `params` under `id` and returns the whole answer object.
    pub fn call(&mut self, id: i64, method: &str, params: Value) -> Value {
        self.send(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}).to_string());
        self.answer(&json!(id))
    }

    /// `call`, then the `result`; panics on an error answer.
    pub fn result(&mut self, id: i64, method: &str, params: Value) -> Value {
        let a = self.call(id, method, params);
        assert!(a.get("error").is_none(), "{method} answered an error: {a}");
        a["result"].clone()
    }

    /// `call`, then the error's `(code, message)`; panics on a result.
    pub fn error(&mut self, id: i64, method: &str, params: Value) -> (i64, String) {
        let a = self.call(id, method, params);
        let e = a.get("error").unwrap_or_else(|| panic!("{method} answered a result: {a}"));
        (e["code"].as_i64().unwrap(), e["message"].as_str().unwrap().to_string())
    }

    pub fn close_stdin(&mut self) {
        drop(self.stdin.take());
    }

    /// Closes stdin and waits for the exit (at most `BOUND`): the exit code.
    pub fn finish(&mut self) -> Option<i32> {
        self.close_stdin();
        wait_bounded(&mut self.child, BOUND).expect("the helper did not end within the bound after its stdin closed").code()
    }

    pub fn stderr(&self) -> String {
        String::from_utf8_lossy(&self.stderr.lock().unwrap()).into_owned()
    }

    /// Waits, at most `BOUND`, until the helper's stderr holds `n` lines `arvid-index: previews …`, and answers them.
    /// The pictures pass writes that one line when it is done, after a good scan or rebuild has answered, so a test
    /// that must not race the pass (it reads inside the meetings folder) waits for it here.
    pub fn previews_lines(&self, n: usize) -> Vec<String> {
        let start = Instant::now();
        loop {
            let log = self.stderr();
            let lines: Vec<String> = log.lines().filter(|l| l.starts_with("arvid-index: previews ")).map(str::to_string).collect();
            if lines.len() >= n {
                return lines;
            }
            assert!(start.elapsed() < BOUND, "{} previews lines within the bound, not {n}:\n{log}", lines.len());
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

impl Drop for Helper {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
