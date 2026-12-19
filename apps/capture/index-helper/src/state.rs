//! What the protocol's threads share: the run's state, the one place that writes a line to stdout, the answer to
//! `status`, and the log on stderr (counts, times and codes only).

use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use rusqlite::Connection;
use serde_json::{json, Value};

use crate::protocol::ErrorCode;
use crate::scan::UnreadableReason;
use crate::search::{COMMON_SHARE, DEFAULT_COMMON_FLOOR, DEFAULT_NEAR_SHARE, NEAR_MAX, NEAR_MIN_PIECES};
use crate::store::{Health, Opened, RebuildReason, Recovery};
use crate::INDEX_VERSION;

/// One line on stderr.
pub fn log(line: &str) {
    eprintln!("arvid-index: {line}");
}

pub fn reason_word(r: UnreadableReason) -> &'static str {
    match r {
        UnreadableReason::Missing => "missing",
        UnreadableReason::Denied => "denied",
        UnreadableReason::Other => "other",
    }
}

pub fn opened_word(o: Opened) -> &'static str {
    match o {
        Opened::Created => "created",
        Opened::Kept => "kept",
        Opened::Rebuilt(RebuildReason::WrongApplication) => "wrong_application",
        Opened::Rebuilt(RebuildReason::WrongVersion) => "wrong_version",
        Opened::Rebuilt(RebuildReason::Damaged) => "damaged",
        Opened::Rebuilt(RebuildReason::NotADatabase) => "not_a_database",
        Opened::Rebuilt(RebuildReason::TeamLeft) => "team_left",
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Idle,
    Scanning,
    Rebuilding,
    Unavailable,
}

impl Phase {
    fn word(self) -> &'static str {
        match self {
            Phase::Idle => "idle",
            Phase::Scanning => "scanning",
            Phase::Rebuilding => "rebuilding",
            Phase::Unavailable => "unavailable",
        }
    }
}

pub struct State {
    pub phase: Phase,
    pub opened: Option<&'static str>,
    pub events_read: bool,
    pub last_scan: Value,
    pub progress: Option<(usize, usize)>,
    health: Health,
}

pub struct Shared {
    out: Mutex<io::Stdout>,
    st: Mutex<State>,
    index: PathBuf,
}

fn size(path: &Path) -> u64 {
    std::fs::metadata(path).map_or(0, |m| m.len())
}

impl Shared {
    pub fn new(index: &Path, opened: Option<Opened>) -> Shared {
        let phase = if opened.is_some() { Phase::Idle } else { Phase::Unavailable };
        let st = State {
            phase,
            opened: opened.map(opened_word),
            events_read: false,
            last_scan: Value::Null,
            progress: None,
            health: Health::new(),
        };
        Shared { out: Mutex::new(io::stdout()), st: Mutex::new(st), index: index.to_path_buf() }
    }

    pub fn lock(&self) -> MutexGuard<'_, State> {
        self.st.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Back to idle (unless the index is unavailable), with no progress.
    pub fn idle(&self) {
        let mut st = self.lock();
        st.progress = None;
        if st.phase != Phase::Unavailable {
            st.phase = Phase::Idle;
        }
    }

    pub fn unavailable(&self) {
        let mut st = self.lock();
        st.progress = None;
        st.phase = Phase::Unavailable;
    }

    /// What a request that met corruption does next: the first time the index is made again, after that it is
    /// unavailable for the rest of the run.
    pub fn corruption(&self) -> Recovery {
        let mut st = self.lock();
        let r = st.health.on_corruption();
        if r == Recovery::Unavailable {
            st.phase = Phase::Unavailable;
            st.progress = None;
        }
        r
    }

    /// One whole line, written and flushed under the lock.
    fn write(&self, v: &Value) {
        let mut line = v.to_string();
        line.push('\n');
        let mut out = self.out.lock().unwrap_or_else(|e| e.into_inner());
        let _ = out.write_all(line.as_bytes()).and_then(|()| out.flush());
    }

    pub fn answer(&self, id: &Value, result: Value) {
        self.write(&json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    }

    pub fn fail(&self, id: &Value, code: ErrorCode, data: Option<Value>) {
        let mut error = json!({ "code": code.code(), "message": code.message() });
        if let Some(d) = data {
            error["data"] = d;
        }
        log(&format!("error {}", code.message()));
        self.write(&json!({ "jsonrpc": "2.0", "id": id, "error": error }));
    }

    pub fn notice(&self, method: &str, params: Value) {
        self.write(&json!({ "jsonrpc": "2.0", "method": method, "params": params }));
    }

    /// The answer to `status`; the counts come from `conn` (zero when there is none).
    pub fn status(&self, conn: Option<&Connection>) -> Value {
        let count = |sql: &str| conn.and_then(|c| c.query_row(sql, [], |r| r.get::<_, i64>(0)).ok()).unwrap_or(0);
        let last_read_at = conn
            .and_then(|c| c.query_row("SELECT value FROM meta WHERE key = 'last_read_at'", [], |r| r.get::<_, String>(0)).ok())
            .and_then(|s| s.parse::<i64>().ok());
        let (meetings, passages) = (count("SELECT count(*) FROM meetings WHERE mine = 1"), count("SELECT count(*) FROM passages"));
        let unreadable_count = count("SELECT count(*) FROM unreadable WHERE instr(id, '/') = 0");
        let unreadable: Vec<Value> = conn
            .and_then(|c| {
                let mut stmt = c.prepare("SELECT id, code, since FROM unreadable WHERE instr(id, '/') = 0 ORDER BY id").ok()?;
                let rows = stmt
                    .query_map([], |r| {
                        Ok(json!({ "folder": r.get::<_, String>(0)?, "code": r.get::<_, String>(1)?, "since": r.get::<_, i64>(2)? }))
                    })
                    .ok()?
                    .filter_map(Result::ok)
                    .collect();
                Some(rows)
            })
            .unwrap_or_default();
        let mut wal = self.index.as_os_str().to_owned();
        wal.push("-wal");
        let bytes = size(&self.index) + size(Path::new(&wal));
        let st = self.lock();
        json!({
            "state": st.phase.word(),
            "version": env!("CARGO_PKG_VERSION"),
            "index_version": INDEX_VERSION,
            "sqlite": rusqlite::version(),
            "meetings": meetings,
            "passages": passages,
            "unreadable_meetings": unreadable_count,
            "unreadable": unreadable,
            "bytes": bytes,
            "opened": st.opened,
            "events_read": st.events_read,
            "last_scan": st.last_scan,
            "last_read_at": last_read_at,
            "progress": st.progress.map(|(done, total)| json!({ "done": done, "total": total })),
            "settings": {
                "near_share": DEFAULT_NEAR_SHARE,
                "near_min_pieces": NEAR_MIN_PIECES,
                "near_max": NEAR_MAX,
                "common_floor": DEFAULT_COMMON_FLOOR,
                "common_share": COMMON_SHARE,
            },
        })
    }
}
