//! The index helper's kept log: one JSON line per event, `{"t", "type", "data"}`, added to
//! `<logs>/index_<YYYY-MM>.jsonl` (the UTC month). A file is opened for each line and closed again, so Arvid, a copy
//! or a backup can read or move it at any time. A line that cannot be written is dropped; the first failure of a run
//! leaves one line on stderr with the error kind and no path.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use crate::state::log;

/// Year, month and day of the UTC date `days` after 1970-01-01.
fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(month <= 2), month, day)
}

/// `index_YYYY-MM.jsonl` for the UTC month of `ms` (milliseconds since 1970).
pub fn file_name(ms: i64) -> String {
    let (y, m, _) = civil(ms.div_euclid(86_400_000));
    format!("index_{y:04}-{m:02}.jsonl")
}

/// `YYYY-MM-DDTHH:MM:SS.mmmZ` (UTC) for `ms` milliseconds since 1970.
pub fn iso(ms: i64) -> String {
    let (y, m, d) = civil(ms.div_euclid(86_400_000));
    let in_day = ms.rem_euclid(86_400_000);
    let (h, mi, s, milli) = (in_day / 3_600_000, in_day / 60_000 % 60, in_day / 1000 % 60, in_day % 1000);
    format!("{y:04}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{milli:03}Z")
}

fn system_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

pub struct IndexLog {
    folder: PathBuf,
    version: String,
    clock: Box<dyn Fn() -> i64 + Send + Sync>,
    warned: AtomicBool,
}

impl IndexLog {
    pub fn new(folder: PathBuf, version: String) -> IndexLog {
        IndexLog::with_clock(folder, version, Box::new(system_ms))
    }

    pub fn with_clock(folder: PathBuf, version: String, clock: Box<dyn Fn() -> i64 + Send + Sync>) -> IndexLog {
        IndexLog { folder, version, clock, warned: AtomicBool::new(false) }
    }

    /// Adds one line of `kind` with `data` (an object, which gets the Arvid version). `true` when the whole line was
    /// written; otherwise the line is dropped.
    pub fn write(&self, kind: &str, mut data: Value) -> bool {
        let now = (self.clock)();
        if let Some(o) = data.as_object_mut() {
            o.insert("version".to_string(), Value::String(self.version.clone()));
        }
        let mut line = json!({ "t": iso(now), "type": kind, "data": data }).to_string();
        line.push('\n');
        match self.append(&file_name(now), line.as_bytes()) {
            Ok(()) => true,
            Err(e) => {
                if !self.warned.swap(true, Ordering::Relaxed) {
                    log(&format!("log unwritable kind={:?}", e.kind()));
                }
                false
            }
        }
    }

    fn append(&self, name: &str, line: &[u8]) -> io::Result<()> {
        let path = self.folder.join(name);
        let open = || OpenOptions::new().append(true).create(true).open(&path);
        let mut file = match open() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                // One level only: a missing parent is never made.
                fs::create_dir(&self.folder)?;
                open()?
            }
            other => other?,
        };
        file.write_all(line)
    }
}
