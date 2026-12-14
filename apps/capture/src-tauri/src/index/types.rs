//! The shapes the supervisor speaks in: its limits, the error codes, the error a screen gets, the supervisor's states,
//! and the index's own files with their deletion.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};

pub(crate) const STOP_WAIT: Duration = Duration::from_secs(2);
pub(crate) const GONE_WAIT: Duration = Duration::from_secs(1);
pub(crate) const POLL: Duration = Duration::from_millis(10);
pub(crate) const QUERY_WAIT: Duration = Duration::from_secs(5);
pub(crate) const RESTART_LIMIT: usize = 3;
pub(crate) const RESTART_WINDOW: Duration = Duration::from_secs(60);
pub(crate) const RESTART_DELAYS: [Duration; 3] =
    [Duration::from_millis(500), Duration::from_secs(1), Duration::from_secs(2)];
/// A request line with its line break.
pub(crate) const MAX_REQUEST_BYTES: usize = 65_536;
pub(crate) const MAX_ANSWER_LINE: usize = 16 * 1024 * 1024 + 64 * 1024;

pub(crate) const REQUEST_TOO_LARGE: i64 = -32001;
pub(crate) const INTERNAL: i64 = -32603;
pub(crate) const UNAVAILABLE: i64 = -32005;
pub(crate) const RESTARTING: i64 = -32006;
pub(crate) const TIMEOUT: i64 = -32008;
pub(crate) const OFF: i64 = -32010;
pub(crate) const DELETE_FAILED: i64 = -32011;

/// The index's own files: the only names the switch ever deletes.
pub(crate) const INDEX_FILES: [&str; 6] =
    ["meetings.sqlite", "meetings.sqlite-wal", "meetings.sqlite-shm", "vectors.sqlite", "vectors.sqlite-wal", "vectors.sqlite-shm"];

/// An error as the screen gets it: the helper's own `{code, message, data?}` passes through unchanged.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct IndexError {
    pub code: i64,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

impl IndexError {
    pub(crate) fn new(code: i64, message: &str) -> IndexError {
        IndexError { code, message: message.to_string(), data: None }
    }
}

pub(crate) struct Launch {
    pub program: PathBuf,
    pub events: PathBuf,
    pub index: PathBuf,
    /// The meetings root's `logs` folder, where the helper keeps its log (`--logs`).
    pub logs: PathBuf,
    /// Arvid's own version, the bundle's (`--arvid-version`), which every log line names.
    pub version: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SupState {
    NotStarted,
    Running,
    Restarting,
    Unavailable,
    Stopping,
    Off,
}

pub(crate) type Log = Box<dyn Fn(&str) + Send + Sync>;
pub(crate) type OnNotice = Box<dyn Fn(&str, &Value) + Send + Sync>;

/// Each file of `INDEX_FILES` once in `dir`: how many went, and the first one that could not (after all were tried).
/// A file that is not there is fine.
pub(super) fn delete_named(dir: &Path) -> (usize, Option<(&'static str, std::io::ErrorKind)>) {
    let (mut gone, mut first) = (0, None);
    for name in INDEX_FILES {
        match std::fs::remove_file(dir.join(name)) {
            Ok(()) => gone += 1,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => first = first.or(Some((name, e.kind()))),
        }
    }
    (gone, first)
}

pub(super) fn delete_error(file: &str, kind: std::io::ErrorKind) -> IndexError {
    IndexError {
        code: DELETE_FAILED,
        message: "delete_failed".into(),
        data: Some(json!({"file": file, "kind": format!("{kind:?}")})),
    }
}

pub(crate) fn delete_index_files(dir: &Path) -> Result<(), IndexError> {
    match delete_named(dir).1 {
        None => Ok(()),
        Some((file, kind)) => Err(delete_error(file, kind)),
    }
}
