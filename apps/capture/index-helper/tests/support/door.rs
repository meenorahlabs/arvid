//! The door, `arvid-index mcp`, for the tests: started as an MCP client starts it and spoken to in JSON lines, every
//! wait bounded by `process::BOUND` (a door that never answers fails the test and is killed). Every door gets
//! `TZ=XXX-1` (a zone one hour east of UTC with no summer time) and no `LANG`, `LC_ALL` or `LC_MESSAGES` unless a
//! test sets them, so its dates and its order of summaries are the same on every computer. Also what the door's
//! tests share: an index built by the helper itself (`build`) and settled into one file (`settle`), meetings with a
//! decision that changed between two dates (`dated`), and the door's sentences and answer fields as the tests pin
//! them. Included by the test files with `#[path = "support/door.rs"] mod door;`, beside `process` and `fixtures`.
#![allow(dead_code)]

use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::fixtures::{empty, write, Fixture, DUAL};
use crate::process::{bin, wait_bounded, Helper, Run, BOUND};

/// The door's zone in every test: UTC+1 all year.
pub const TZ: &str = "XXX-1";
/// The legacy era's newest version (with `initialize`) and the modern era's version (named in each request).
pub const LEGACY: &str = "2025-11-25";
pub const MODERN: &str = "2026-07-28";
/// Where a modern request names its version: `params._meta[VERSION_KEY]`.
pub const VERSION_KEY: &str = "io.modelcontextprotocol/protocolVersion";
/// Where a modern request names what its client can do (an object, `{}` allowed): `params._meta[CAPABILITIES_KEY]`.
pub const CAPABILITIES_KEY: &str = "io.modelcontextprotocol/clientCapabilities";
/// Where every modern result names the server: `result._meta[SERVER_KEY]` = `{name, version}`.
pub const SERVER_KEY: &str = "io.modelcontextprotocol/serverInfo";
/// How long a modern `server/discover` and `tools/list` answer may be kept (one hour), and by whom.
pub const TTL_MS: u64 = 3_600_000;
/// `private` where the build's team line is on, since the list and the instructions then follow this computer's index;
/// `public` where it is off, since they are then the same for every person with this build.
pub fn cache_scope() -> &'static str {
    if team_on() { "private" } else { "public" }
}
/// The most bytes the text of one tool answer has (a picture's image block is not counted).
pub const MAX_TEXT_BYTES: usize = 20_000;
/// The largest picture `get_picture` sends as an image: the door's own constant, written here again on purpose.
pub const PICTURE_MAX_BYTES: usize = 1_048_576;
/// A `meta.last_read_at` the tests set: 2026-11-20T23:30:00Z, `2026-11-21 00:30` in the door's zone.
pub const UPDATED_MS: i64 = 1_795_217_400_000;

/// The seven tools, in the order `tools/list` names them and the golden list holds them.
pub const TOOLS: [&str; 7] = [
    "list_meetings", "search_meetings", "get_meeting", "read_meeting", "get_picture", "get_running_meeting", "add_assistant_note",
];

/// The two tools an Arvid lists only when its edition's `ASSISTANT_NOTES` is on.
pub const NOTE_TOOLS: [&str; 2] = ["get_running_meeting", "add_assistant_note"];

/// The note sentences of the door's `instructions` and of `add_assistant_note`'s description, in lower case. The
/// plugin's skill carries the same words.
pub const NOTE_RULES: [&str; 6] = [
    "save a note in a meeting only when the person asks, never on your own",
    "call get_running_meeting first and save it in the running meeting",
    "name the latest meeting and ask before saving there",
    "give a heading and the most important points only, at most 800 characters and up to 3 sources, never a whole answer",
    "when the answer is too_long, shorten it and try again",
    "then tell the person where it was saved",
];

/// Whether this build lists the note tools: the line `ASSISTANT_NOTES=on` in its edition's settings file, read here
/// apart from the helper's own reader. `ARVID_EDITION` is the value the tests were compiled with, the program's too.
pub fn notes_on() -> bool {
    let name = if option_env!("ARVID_EDITION") == Some("staging") { "staging" } else { "production" };
    let path = format!("{}/../settings/{name}.settings", env!("CARGO_MANIFEST_DIR"));
    let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    text.lines().any(|l| l.trim_end_matches('\r') == "ASSISTANT_NOTES=on")
}

/// The tools this build lists: all seven, or the five reading tools when `notes_on` is false.
pub fn listed_tools() -> Vec<&'static str> {
    TOOLS.iter().copied().filter(|t| notes_on() || !NOTE_TOOLS.contains(t)).collect()
}

/// Whether this build has team meetings: the line `TEAM_MEETINGS=on` in its edition's settings file, read here apart
/// from the helper's own reader.
pub fn team_on() -> bool {
    let name = if option_env!("ARVID_EDITION") == Some("staging") { "staging" } else { "production" };
    let path = format!("{}/../settings/{name}.settings", env!("CARGO_MANIFEST_DIR"));
    let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    text.lines().any(|l| l.trim_end_matches('\r') == "TEAM_MEETINGS=on")
}

/// Whether this build gives the plugin update notice and writes its start record: the line `PLUGIN_UPDATE_NOTICE=on`
/// in its edition's settings file, read here apart from the helper's own reader.
pub fn plugin_notice_on() -> bool {
    let name = if option_env!("ARVID_EDITION") == Some("staging") { "staging" } else { "production" };
    let path = format!("{}/../settings/{name}.settings", env!("CARGO_MANIFEST_DIR"));
    let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    text.lines().any(|l| l.trim_end_matches('\r') == "PLUGIN_UPDATE_NOTICE=on")
}

/// The golden list as this build's door answers `tools/list` in team mode (`team` true: the line on and the index's
/// team folder there) or outside it: without the note tools when `notes_on` is false, and without the `whose` input
/// outside team mode.
pub fn listed_for(team: bool) -> Value {
    let mut g: Value = serde_json::from_str(include_str!("../golden/tools_list.json")).unwrap();
    let on = notes_on();
    g["tools"].as_array_mut().unwrap().retain(|t| on || !NOTE_TOOLS.iter().any(|n| t["name"] == *n));
    if !team {
        for t in g["tools"].as_array_mut().unwrap() {
            if let Some(p) = t["inputSchema"]["properties"].as_object_mut() {
                p.remove("whose");
            }
        }
    }
    g
}

/// The golden list as this build's door answers `tools/list` over an index with no team folder, as every fixture but
/// the team ones is.
pub fn listed() -> Value {
    listed_for(false)
}

/// Now, in ms since 1970.
pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

/// Arvid's `running-meeting.json` beside `index`: `id`, started 2026-12-17 09:05 UTC, renewed at `alive_at`.
pub fn write_running(index: &Path, id: &str, alive_at: i64) {
    fs::create_dir_all(index.parent().unwrap()).unwrap();
    let text = json!({"version": 1, "meeting_id": id, "started_at": "2026-12-17T09:05:00.000Z", "alive_at": alive_at});
    fs::write(index.parent().unwrap().join("running-meeting.json"), text.to_string()).unwrap();
}

/// Every key a tool's answer may hold, at any depth. `TOOLS.md`'s "Answer fields:" line of each tool names exactly
/// these.
pub const FIELDS: [(&str, &[&str]); 7] = [
    (
        "list_meetings",
        &[
            "index_updated", "events_folder", "unreadable_meetings", "total", "meetings", "next_cursor", "cut", "meeting_id",
            "title", "topic", "date",
            "length_min", "kind", "people", "photos", "screenshots", "recorded_by", "team_fetched_at", "plugin_update",
        ],
    ),
    (
        "search_meetings",
        &[
            "index_updated", "events_folder", "unreadable_meetings", "meetings", "meeting_id", "title", "topic", "date", "length_min",
            "people", "hits",
            "source", "file", "lines", "at", "speaker", "text", "more_hits", "close_spellings", "hit",
            "meetings_with_hits", "dropped_words", "cut", "recorded_by", "team_fetched_at", "plugin_update",
        ],
    ),
    (
        "get_meeting",
        &[
            "index_updated", "unreadable_meetings", "meeting_id", "title", "date", "length_min", "ended", "kind", "topic",
            "references",
            "people", "name", "role", "folder", "files", "source", "lang", "pictures", "file", "description", "bytes",
            "photos", "screenshots", "summaries", "text", "summaries_cut", "cut", "recorded_by", "team_fetched_at",
            "plugin_update",
        ],
    ),
    (
        "read_meeting",
        &[
            "meeting_id", "title", "date", "file", "source", "from_line", "to_line", "total_lines", "lines", "next_from_line",
            "recorded_by", "team_fetched_at",
        ],
    ),
    (
        "get_picture",
        &[
            "meeting_id", "title", "date", "file", "kind", "description", "bytes", "mime_type", "path", "reason", "message",
            "preview", "preview_bytes", "recorded_by", "team_fetched_at",
        ],
    ),
    (
        "get_running_meeting",
        &[
            "running", "meeting_id", "title", "started", "folder", "starting", "notes", "notes_cut", "latest", "date", "ended",
            "index_updated", "unreadable_meetings",
        ],
    ),
    ("add_assistant_note", &["saved", "meeting_id", "title", "entry"]),
];

/// The codes of the tool errors (`{"error": <code>, "message": <sentence>}` in an answer with `isError: true`).
pub const ERROR_CODES: [&str; 14] = [
    "no_index",
    "index_older",
    "index_newer",
    "not_arvid_index",
    "index_busy",
    "index_damaged",
    "not_found",
    "invalid_arguments",
    "picture_unreadable",
    "too_long",
    "no_running_meeting",
    "meeting_starting",
    "notes_full",
    "not_saved",
];

pub const NO_INDEX: &str = "Arvid has not built its meeting index on this computer, or this Arvid keeps it elsewhere. Open Arvid once, or use the line in Arvid's Settings.";
pub const INDEX_OLDER: &str = "Arvid's index is from an older Arvid. Open Arvid once so it updates the index.";
pub const INDEX_NEWER: &str = "Arvid was updated after this app started Arvid's tools. Quit the app completely (not just this chat) and open it again.";
pub const NOT_ARVID_INDEX: &str = "This file is not Arvid's meeting index. Open Arvid once, or use the line in Arvid's Settings.";
pub const INDEX_BUSY: &str = "Arvid is updating its index. Ask again in a moment.";
pub const INDEX_DAMAGED: &str = "Arvid's index could not be read. Open Arvid; it repairs the index by itself.";
/// Followed by the picture's path.
pub const PICTURE_UNREADABLE: &str =
    "This picture could not be opened from the meeting's folder on this computer. Open it from the folder: ";

pub fn not_found_meeting(id: &str) -> String {
    format!("No meeting with the id {id}. Use search_meetings or list_meetings to find it.")
}

pub fn not_found_file(file: &str) -> String {
    format!("The meeting has no file {file}. Use get_meeting to see its files.")
}

pub fn not_found_picture(file: &str) -> String {
    format!("The meeting has no picture {file}. Use get_meeting to see its pictures.")
}

pub fn too_large(path: &str) -> String {
    format!("This picture is larger than {PICTURE_MAX_BYTES} bytes, too large to send. Open it from the folder: {path}")
}

pub fn other_format(path: &str) -> String {
    format!("This picture is not a JPEG, PNG, GIF or WebP file, so it is not sent. Open it from the folder: {path}")
}

fn door_env(c: &mut Command, env: &[(&str, Option<&OsStr>)]) {
    c.env("TZ", TZ);
    // The plugin's version too: a value in the shell that runs the tests must never change a door's answers.
    for k in ["LANG", "LC_ALL", "LC_MESSAGES", "ARVID_PLUGIN_VERSION"] {
        c.env_remove(k);
    }
    for (k, v) in env {
        match v {
            Some(v) => c.env(k, v),
            None => c.env_remove(k),
        };
    }
}

/// The program with `args`, its stdin closed at once, the door's environment and then `env` (`Some` sets, `None`
/// removes); waits for the end (at most `BOUND`).
pub fn run_closed_env<S: AsRef<OsStr>>(args: &[S], env: &[(&str, Option<&OsStr>)]) -> Run {
    let mut c = Command::new(bin());
    c.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    door_env(&mut c, env);
    let mut child = c.spawn().unwrap();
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
    let status = wait_bounded(&mut child, BOUND).expect("the program did not end within the bound after its stdin closed");
    Run { code: status.code(), stdout: out_thread.join().unwrap(), stderr: err_thread.join().unwrap() }
}

/// A running door.
pub struct Door {
    pub child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<String>,
    stderr: Arc<Mutex<Vec<u8>>>,
    stderr_thread: Option<JoinHandle<()>>,
}

impl Door {
    /// `arvid-index mcp --index <index>`.
    pub fn start(index: &Path) -> Door {
        Door::spawn(&[OsStr::new("mcp"), OsStr::new("--index"), index.as_os_str()], &[])
    }

    /// The program with `args` and the door's environment, then `env` (`Some` sets, `None` removes).
    pub fn spawn(args: &[&OsStr], env: &[(&str, Option<&OsStr>)]) -> Door {
        let mut c = Command::new(bin());
        c.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        door_env(&mut c, env);
        let mut child = c.spawn().unwrap();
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
        let stderr_thread = std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = err.read(&mut buf) {
                if n == 0 {
                    break;
                }
                sink.lock().unwrap().extend_from_slice(&buf[..n]);
            }
        });
        Door { child, stdin, lines, stderr, stderr_thread: Some(stderr_thread) }
    }

    /// Writes one line (a newline is added).
    pub fn send(&mut self, line: &str) {
        let stdin = self.stdin.as_mut().expect("stdin already closed");
        stdin.write_all(line.as_bytes()).unwrap();
        stdin.write_all(b"\n").unwrap();
        stdin.flush().unwrap();
    }

    /// The next stdout line, parsed: one whole JSON-RPC 2.0 object with an `id` (the door sends no notifications).
    pub fn next_line(&mut self) -> Value {
        let line = self.lines.recv_timeout(BOUND).expect("no line from the door within the bound, or its stdout ended");
        assert!(line.ends_with('\n'), "a line without its line break: {line:?}");
        let v: Value = serde_json::from_str(&line).unwrap_or_else(|e| panic!("stdout carried a line that is not JSON ({e}): {line:?}"));
        assert!(v.is_object() && v["jsonrpc"] == "2.0", "not a JSON-RPC 2.0 object: {line}");
        assert!(v.get("id").is_some(), "a line without an id: {line}");
        v
    }

    /// Sends a request; its answer must be the next line and carry the same id.
    pub fn request(&mut self, id: i64, method: &str, params: Value) -> Value {
        self.send(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}).to_string());
        let a = self.next_line();
        assert_eq!(a["id"], json!(id), "the next line answers another id: {a}");
        a
    }

    /// `request`, then its `result`; panics on a protocol error.
    pub fn result(&mut self, id: i64, method: &str, params: Value) -> Value {
        let a = self.request(id, method, params);
        assert!(a.get("error").is_none(), "{method} answered a protocol error: {a}");
        a["result"].clone()
    }

    /// `request`, then its error's code, message and data (`null` when it has none); panics on a result.
    pub fn error(&mut self, id: i64, method: &str, params: Value) -> (i64, String, Value) {
        let a = self.request(id, method, params);
        assert!(a.get("result").is_none(), "{method} answered a result: {a}");
        let e = &a["error"];
        (e["code"].as_i64().unwrap(), e["message"].as_str().unwrap().to_string(), e.get("data").cloned().unwrap_or(Value::Null))
    }

    /// A legacy `tools/call` (no `_meta`, no `initialize` needed).
    pub fn tool(&mut self, id: i64, name: &str, args: Value) -> Answer {
        Answer::new(self.result(id, "tools/call", json!({"name": name, "arguments": args})))
    }

    /// A modern `tools/call` (the version in `_meta`).
    pub fn tool_modern(&mut self, id: i64, name: &str, args: Value) -> Answer {
        Answer::new(self.result(id, "tools/call", modern(json!({"name": name, "arguments": args}))))
    }

    pub fn close_stdin(&mut self) {
        drop(self.stdin.take());
    }

    /// Closes stdin, waits for the exit (at most `BOUND`) and for the last of stderr: the exit code.
    pub fn finish(&mut self) -> Option<i32> {
        self.close_stdin();
        let code = wait_bounded(&mut self.child, BOUND).expect("the door did not end within the bound after its stdin closed").code();
        if let Some(t) = self.stderr_thread.take() {
            t.join().unwrap();
        }
        code
    }

    /// After `finish`: every stdout line not read yet.
    pub fn rest(&mut self) -> Vec<String> {
        let mut out = Vec::new();
        loop {
            match self.lines.recv_timeout(BOUND) {
                Ok(l) => out.push(l),
                Err(RecvTimeoutError::Disconnected) => return out,
                Err(RecvTimeoutError::Timeout) => panic!("stdout did not end within the bound"),
            }
        }
    }

    pub fn stderr(&self) -> String {
        String::from_utf8_lossy(&self.stderr.lock().unwrap()).into_owned()
    }
}

impl Drop for Door {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// `params` with `_meta[VERSION_KEY] = version` and `_meta[CAPABILITIES_KEY] = {}`, as a modern client sends them.
pub fn with_version(mut params: Value, version: &str) -> Value {
    let mut meta = Map::new();
    meta.insert(VERSION_KEY.to_string(), json!(version));
    meta.insert(CAPABILITIES_KEY.to_string(), json!({}));
    params["_meta"] = Value::Object(meta);
    params
}

/// The server as every modern result names it in `_meta[SERVER_KEY]`.
pub fn server_info() -> Value {
    json!({"name": "arvid-index", "version": env!("CARGO_PKG_VERSION")})
}

/// `params` as a modern request sends them.
pub fn modern(params: Value) -> Value {
    with_version(params, MODERN)
}

/// One `tools/call` result: `isError`, and the one text block's JSON (`body`) and its length in bytes.
pub struct Answer {
    pub result: Value,
    pub is_error: bool,
    pub body: Value,
    pub text_bytes: usize,
}

impl Answer {
    pub fn new(result: Value) -> Answer {
        let is_error = result["isError"].as_bool().unwrap_or_else(|| panic!("a tools/call result without isError: {result}"));
        let blocks = result["content"].as_array().unwrap_or_else(|| panic!("a tools/call result without content: {result}"));
        let texts: Vec<String> =
            blocks.iter().filter(|b| b["type"] == "text").map(|b| b["text"].as_str().expect("a text block's text").to_string()).collect();
        let picture_ok = !is_error && texts.len() == 2 && texts[1].starts_with("Arvid's rule for meeting ");
        assert!(texts.len() == 1 || picture_ok, "one text block in every answer, two in a get_picture success: {result}");
        let body: Value = serde_json::from_str(&texts[0]).unwrap_or_else(|e| panic!("the text block is not JSON ({e}): {}", texts[0]));
        assert!(body.is_object(), "the text block is not one object: {body}");
        let text_bytes = texts[0].len();
        Answer { result, is_error, body, text_bytes }
    }

    /// The second text block of a `get_picture` success, Arvid's rule for the picture; none in any other answer.
    pub fn rule(&self) -> Option<String> {
        let texts: Vec<&str> =
            self.result["content"].as_array().unwrap().iter().filter(|b| b["type"] == "text").map(|b| b["text"].as_str().unwrap()).collect();
        texts.get(1).map(|t| t.to_string())
    }

    /// The body of an answer that is not a tool error.
    pub fn ok(&self) -> &Value {
        assert!(!self.is_error, "a tool error: {}", self.body);
        &self.body
    }

    /// Asserts a tool error with exactly this code and sentence.
    pub fn failed(&self, code: &str, message: &str) {
        assert!(self.is_error, "not a tool error: {}", self.body);
        assert_eq!(self.body["error"], code, "{}", self.body);
        assert_eq!(self.body["message"], message, "{}", self.body);
    }

    /// Asserts `invalid_arguments` naming `field` first (`"<field>: <rule>"`).
    pub fn invalid(&self, field: &str) {
        assert!(self.is_error, "not a tool error: {}", self.body);
        assert_eq!(self.body["error"], "invalid_arguments", "{}", self.body);
        let m = self.body["message"].as_str().unwrap_or_default();
        assert!(m.starts_with(&format!("{field}: ")), "the sentence does not name {field} first: {m}");
    }

    /// The image blocks of the answer.
    pub fn images(&self) -> Vec<Value> {
        self.result["content"].as_array().unwrap().iter().filter(|b| b["type"] == "image").cloned().collect()
    }
}

/// The `meeting_id`s of `body["meetings"]`, in order.
pub fn ids(body: &Value) -> Vec<String> {
    body["meetings"].as_array().unwrap_or_else(|| panic!("no meetings: {body}")).iter().map(|m| m["meeting_id"].as_str().unwrap().to_string()).collect()
}

/// The entry of `body["meetings"]` with this id.
pub fn meeting<'a>(body: &'a Value, id: &str) -> &'a Value {
    body["meetings"].as_array().unwrap().iter().find(|m| m["meeting_id"] == id).unwrap_or_else(|| panic!("{id} not in {body}"))
}

fn keys(v: &Value, out: &mut BTreeSet<String>) {
    match v {
        Value::Object(o) => {
            for (k, x) in o {
                out.insert(k.clone());
                keys(x, out);
            }
        }
        Value::Array(a) => {
            for x in a {
                keys(x, out);
            }
        }
        _ => {}
    }
}

/// Every key of `v`, at any depth, is one of `tool`'s `FIELDS`.
pub fn assert_fields(tool: &str, v: &Value) {
    let allowed = FIELDS.iter().find(|(t, _)| *t == tool).unwrap_or_else(|| panic!("no tool {tool}")).1;
    let mut seen = BTreeSet::new();
    keys(v, &mut seen);
    for k in &seen {
        assert!(allowed.contains(&k.as_str()), "{tool} answered the field {k:?}, which its field list does not name");
    }
}

/// The keys of the object `v` itself, not of what it holds.
pub fn key_set(v: &Value) -> BTreeSet<&str> {
    v.as_object().unwrap_or_else(|| panic!("not an object: {v}")).keys().map(String::as_str).collect()
}

/// One call of each tool, with arguments that fit the fixture tree.
pub fn every_tool() -> Vec<(&'static str, Value)> {
    vec![
        ("list_meetings", json!({})),
        ("search_meetings", json!({"query": "pris"})),
        ("get_meeting", json!({"meeting_id": DUAL})),
        ("read_meeting", json!({"meeting_id": DUAL, "file": "transcript.txt"})),
        ("get_picture", json!({"meeting_id": DUAL, "file": "photo_02.jpg"})),
    ]
}

pub fn sha256(path: &Path) -> String {
    format!("{:x}", Sha256::digest(fs::read(path).unwrap()))
}

/// A hash of every file under `dir`: its path, bytes and modified time.
pub fn tree_hash(dir: &Path) -> String {
    let mut files = Vec::new();
    let mut folders = vec![dir.to_path_buf()];
    while let Some(d) = folders.pop() {
        for e in fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            if fs::symlink_metadata(&p).unwrap().is_dir() {
                folders.push(p);
            } else {
                files.push(p);
            }
        }
    }
    files.sort();
    let mut h = Sha256::new();
    for p in files {
        h.update(p.to_string_lossy().as_bytes());
        h.update(fs::read(&p).unwrap_or_default());
        h.update(format!("{:?}", fs::symlink_metadata(&p).unwrap().modified().ok()).as_bytes());
    }
    format!("{:x}", h.finalize())
}

/// Standard base64 with padding, decoded.
pub fn b64decode(s: &str) -> Vec<u8> {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut table = [255u8; 256];
    for (i, c) in ALPHABET.iter().enumerate() {
        table[*c as usize] = i as u8;
    }
    assert_eq!(s.len() % 4, 0, "base64 comes in groups of four characters");
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    for group in s.as_bytes().chunks(4) {
        let (mut n, mut pad) = (0u32, 0usize);
        for &c in group {
            n <<= 6;
            if c == b'=' {
                pad += 1;
            } else {
                let v = table[c as usize];
                assert!(v != 255 && pad == 0, "not base64: {:?}", c as char);
                n |= u32::from(v);
            }
        }
        out.extend_from_slice(&[(n >> 16) as u8, (n >> 8) as u8, n as u8][..3 - pad]);
    }
    out
}

/// `<index>-wal` or `<index>-shm`.
pub fn side_file(index: &Path, suffix: &str) -> PathBuf {
    let mut s = index.as_os_str().to_owned();
    s.push(suffix);
    PathBuf::from(s)
}

/// Folds the write-ahead log into the file and closes it, so the index is one file with no `-wal` or `-shm`.
pub fn settle(index: &Path) {
    let c = rusqlite::Connection::open(index).unwrap();
    c.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())).unwrap();
    drop(c);
    for suffix in ["-wal", "-shm"] {
        assert!(!side_file(index, suffix).exists(), "{suffix} is still there after the checkpoint");
    }
}

/// Scans `events` into `index` with the helper itself (AIDX's `scan`), then settles the file.
pub fn build(events: &Path, index: &Path) {
    let mut h = Helper::start(events, index);
    h.result(1, "scan", json!({}));
    assert_eq!(h.finish(), Some(0), "the helper's scan ended badly: {}", h.stderr());
    settle(index);
}

pub fn built(f: &Fixture) {
    build(&f.events, &f.index);
}

pub fn set_meta(index: &Path, key: &str, value: &str) {
    let c = rusqlite::Connection::open(index).unwrap();
    c.execute("INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [key, value]).unwrap();
    drop(c);
    settle(index);
}

pub fn set_pragma(index: &Path, name: &str, value: i64) {
    let c = rusqlite::Connection::open(index).unwrap();
    c.execute_batch(&format!("PRAGMA {name} = {value}")).unwrap();
    drop(c);
    settle(index);
}

/// Removes the side files and writes `bytes` as the index.
pub fn replace_index(index: &Path, bytes: &[u8]) {
    for suffix in ["-wal", "-shm"] {
        let p = side_file(index, suffix);
        if p.exists() {
            fs::remove_file(&p).unwrap();
        }
    }
    fs::write(index, bytes).unwrap();
}

/// A price decided in an older meeting and changed in a newer one, and a meeting half an hour after local midnight.
pub const OLD: &str = "prismote-nordlys_2026-10-06_100000";
pub const NEW: &str = "prismote-nordlys_2026-11-24_100000";
pub const MIDNIGHT: &str = "sent-mote_2026-11-21_003000";

/// `OLD` (2026-10-06 10:00 local, 40 minutes: the licence price stays 99), `NEW` (2026-11-24 10:00, 30 minutes: it
/// goes up to 120, and the notes say 120, not 99) and `MIDNIGHT` (2026-11-20T23:30Z, that is 2026-11-21 00:30 in the
/// door's zone, 20 minutes).
pub fn dated() -> Fixture {
    let f = empty();
    let d = f.folder(OLD);
    write(
        &d,
        "meeting.json",
        r#"{"schemaVersion":2,"name":"Prismøte Nordlys","participants":"Kari Nordmann; Ola Nordmann","startedAt":"2026-10-06T09:00:00.000Z","endedAt":"2026-10-06T09:40:00.000Z"}"#,
    );
    write(&d, "transcript.txt", "[10:05:12] YOU: Vi holder lisensprisen på 99 kroner neste år.\n[10:06:00] THEM: Det passer oss.\n");
    let d = f.folder(NEW);
    write(
        &d,
        "meeting.json",
        r#"{"schemaVersion":2,"name":"Prismøte Nordlys","participants":"Kari Nordmann; Ola Nordmann","startedAt":"2026-11-24T09:00:00.000Z","endedAt":"2026-11-24T09:30:00.000Z"}"#,
    );
    write(&d, "transcript.txt", "[10:02:00] YOU: Velkommen tilbake.\n[10:07:40] THEM: Lisensprisen går opp til 120 kroner fra januar.\n");
    write(&d, "notes.txt", "[10:30:00] Beslutning: lisensprisen blir 120, ikke 99.\n");
    let d = f.folder(MIDNIGHT);
    write(
        &d,
        "meeting.json",
        r#"{"schemaVersion":2,"name":"Sent møte","participants":"Per Sørensen","startedAt":"2026-11-20T23:30:00.000Z","endedAt":"2026-11-20T23:50:00.000Z"}"#,
    );
    write(&d, "transcript.txt", "[00:30:05] YOU: Lisensprisen ble nevnt sent.\n");
    f
}

/// `n` meetings whose titles are about `len` bytes long and start with the word `Langtittel`.
pub fn long_titles(n: usize, len: usize) -> Fixture {
    let f = empty();
    for i in 0..n {
        let d = f.folder(&format!("lang{i:03}_2026-01-04_100000"));
        let title = format!("Langtittel {i:03} {}", "ord ".repeat(len / 4));
        write(&d, "meeting.json", json!({"schemaVersion": 2, "name": title.trim_end(), "startedAt": "2026-01-04T09:00:00.000Z"}).to_string());
        write(&d, "transcript.txt", "[10:00:01] Hei.\n");
    }
    f
}

pub const LINES: &str = "linjer_2026-01-05_100000";

/// Line `i` of `lines_file`: `[10:00:00] NNNN xxx…`, `width` characters.
pub fn line_text(i: usize, width: usize) -> String {
    let head = format!("[10:00:00] {i:04} ");
    format!("{head}{}", "x".repeat(width.saturating_sub(head.len())))
}

/// One meeting, `LINES`, whose `notes.txt` has `n` lines of `width` characters.
pub fn lines_file(n: usize, width: usize) -> Fixture {
    let f = empty();
    let d = f.folder(LINES);
    write(&d, "meeting.json", r#"{"schemaVersion":2,"name":"Linjer","startedAt":"2026-01-05T09:00:00.000Z"}"#);
    let mut text = String::new();
    for i in 1..=n {
        text.push_str(&line_text(i, width));
        text.push('\n');
    }
    write(&d, "notes.txt", text);
    f
}

pub const SUMMARIES: &str = "sammendrag_2026-01-06_100000";
pub const LONG_SUMMARIES: &str = "lange-sammendrag_2026-01-07_100000";

/// 5,000 characters: 50 lines of 99 characters and a line break.
pub fn long_summary(c: char) -> String {
    (0..50).map(|i| format!("{i:02} {}\n", c.to_string().repeat(96))).collect()
}

/// `SUMMARIES` with a short German, English and Norwegian summary; `LONG_SUMMARIES` with an English and a Norwegian
/// one of 5,000 characters each.
pub fn summaries() -> Fixture {
    let f = empty();
    let d = f.folder(SUMMARIES);
    write(&d, "meeting.json", r#"{"schemaVersion":2,"name":"Sammendrag","startedAt":"2026-01-06T09:00:00.000Z"}"#);
    write(&d, "summary_de.txt", "Zusammenfassung.\n");
    write(&d, "summary_en.txt", "Summary.\n");
    write(&d, "summary_nb.txt", "Sammendrag.\n");
    let d = f.folder(LONG_SUMMARIES);
    write(&d, "meeting.json", r#"{"schemaVersion":2,"name":"Lange sammendrag","startedAt":"2026-01-07T09:00:00.000Z"}"#);
    write(&d, "summary_en.txt", long_summary('e'));
    write(&d, "summary_nb.txt", long_summary('n'));
    f
}
