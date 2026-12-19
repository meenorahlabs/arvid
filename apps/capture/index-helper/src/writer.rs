//! The thread that owns the write connection: it runs one `scan` or `rebuild` at a time (the only code that touches
//! the events folder), sends their notices, and makes the index again when a reader met corruption. After a scan or
//! rebuild has answered it also makes the smaller copies of large pictures, giving way to the next job.

use std::io;
use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use crate::folder;
use crate::index_log::IndexLog;
use crate::log_lines::{events_line, line_for, meetings_changed};
use crate::outcomes::Change;
use crate::protocol::{ErrorCode, Job, Query};
use crate::previews;
use crate::scan::{self, ScanError, ScanObserver, ScanReport, UnreadableReason};
use crate::state::{log, reason_word, Phase, Shared};
use crate::store::{self, Recovery, Store, StoreError};

/// Sends a `progress` notice for each folder a scan or rebuild reads, as the scan reports it.
struct Notices<'a> {
    shared: &'a Shared,
    sent: bool,
    kept: Option<&'a IndexLog>,
}

impl ScanObserver for Notices<'_> {
    fn outcome_changed(&mut self, change: &Change) {
        if let (Some(l), Some((kind, data))) = (self.kept, line_for(change)) {
            l.write(kind, data);
        }
    }

    fn progress(&mut self, done: usize, total: usize) {
        self.sent = true;
        self.shared.lock().progress = Some((done, total));
        self.shared.notice("progress", json!({ "done": done, "total": total }));
    }
}

fn reason_of(e: &io::Error) -> UnreadableReason {
    match e.kind() {
        io::ErrorKind::NotFound => UnreadableReason::Missing,
        io::ErrorKind::PermissionDenied => UnreadableReason::Denied,
        _ => UnreadableReason::Other,
    }
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

fn record(r: &ScanReport, at: i64, error: Option<&str>, reason: Option<&str>) -> Value {
    json!({
        "at": at, "ok": error.is_none(), "error": error, "reason": reason, "seen": r.seen, "added": r.added,
        "changed": r.changed, "removed": r.removed, "failed": r.failed, "ms": r.ms,
    })
}

/// Runs the jobs in order until the program ends.
pub fn run(mut store: Store, events: PathBuf, team: Option<PathBuf>, shared: &Shared, jobs: Receiver<Job>, to_query: &Sender<Query>, kept: Option<&IndexLog>) {
    let mut events_missing = false;
    for job in jobs {
        let mut notices = Notices { shared, sent: false, kept };
        let (what, id, result) = match job {
            Job::Scan(id) => ("scan", Some(id), scan::scan_with(&mut store, &events, team.as_deref(), scan::MAX_TEXT_BYTES, &mut notices)),
            Job::Rebuild(id) => {
                if let Err(e) = folder::list_folders(&events) {
                    finish(&mut store, shared, to_query, kept, &mut events_missing, Some(&id), "rebuild", Err(ScanError::EventsUnreadable(reason_of(&e))));
                    continue;
                }
                if let Some(l) = kept {
                    l.write("index_remade", json!({ "reason": "asked" }));
                }
                shared.answer(&id, json!({ "started": true }));
                let r = scan::rebuild_with(&mut store, &events, team.as_deref(), scan::MAX_TEXT_BYTES, &mut notices);
                if r.is_ok() && !notices.sent {
                    notices.progress(0, 0);
                }
                ("rebuild", None, r)
            }
            Job::Remake => {
                if shared.lock().phase != Phase::Unavailable {
                    remake(&mut store, shared, to_query, kept);
                }
                continue;
            }
        };
        let ok = result.is_ok();
        finish(&mut store, shared, to_query, kept, &mut events_missing, id.as_ref(), what, result);
        if ok {
            previews::after_job(&events, shared);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn finish(store: &mut Store, shared: &Shared, to_query: &Sender<Query>, kept: Option<&IndexLog>, events_missing: &mut bool, id: Option<&Value>, what: &str, result: Result<ScanReport, ScanError>) {
    match result {
        Ok(r) => {
            // Lines are written before the job's idle state, `changed` notice and answer.
            if let Some(l) = kept {
                if std::mem::take(events_missing) {
                    let (kind, data) = events_line(false);
                    l.write(kind, data);
                }
                let n = store.conn().query_row("SELECT count(*) FROM meetings", [], |row| row.get::<_, i64>(0)).unwrap_or(0);
                if let Some((kind, data)) = meetings_changed(r.added, r.removed, n) {
                    l.write(kind, data);
                }
            }
            // The scan wrote its own end time into the index; `status` reports the same moment twice.
            let at = store
                .conn()
                .query_row("SELECT value FROM meta WHERE key = 'last_read_at'", [], |row| row.get::<_, String>(0))
                .ok()
                .and_then(|s| s.parse().ok());
            shared.lock().last_scan = record(&r, at.unwrap_or_else(now_ms), None, None);
            log(&format!("{what} ok seen={} added={} changed={} removed={} failed={} ms={}", r.seen, r.added, r.changed, r.removed, r.failed, r.ms));
            shared.idle();
            if what == "rebuild" || r.added + r.changed + r.removed > 0 {
                let n = store.conn().query_row("SELECT count(*) FROM meetings", [], |row| row.get::<_, i64>(0)).unwrap_or(0);
                shared.notice("changed", json!({ "meetings": n }));
            }
            if let Some(id) = id {
                let answer = json!({
                    "seen": r.seen, "added": r.added, "changed": r.changed, "removed": r.removed, "unchanged": r.unchanged,
                    "failed": r.failed, "changed_during_read": r.changed_during_read, "ms": r.ms,
                });
                shared.answer(id, answer);
            }
        }
        Err(ScanError::EventsUnreadable(reason)) => {
            let word = reason_word(reason);
            if let (Some(l), UnreadableReason::Missing) = (kept, reason) {
                if !*events_missing {
                    *events_missing = true;
                    let (kind, data) = events_line(true);
                    l.write(kind, data);
                }
            }
            shared.lock().last_scan = record(&ScanReport::default(), now_ms(), Some("events_unreadable"), Some(word));
            log(&format!("{what} error events_unreadable reason={word}"));
            shared.idle();
            if let Some(id) = id {
                shared.fail(id, ErrorCode::EventsUnreadable, Some(json!({ "reason": word })));
            }
        }
        Err(ScanError::Store(StoreError::Sqlite(e))) if store::is_corruption(&e) => {
            if shared.corruption() == Recovery::Rebuild {
                let (ack, acked) = channel();
                if to_query.send(Query::Release(ack)).is_ok() {
                    let _ = acked.recv();
                }
                remake(store, shared, to_query, kept);
            }
            shared.idle();
            match id {
                Some(id) => shared.fail(id, ErrorCode::Unavailable, None),
                None => log(&format!("{what} error unavailable")),
            }
        }
        Err(_) => {
            shared.idle();
            match id {
                Some(id) => shared.fail(id, ErrorCode::Internal, None),
                None => log(&format!("{what} error internal")),
            }
        }
    }
}

/// Makes the index again (the query thread holds no reader by now) and hands it a new one; a failure of either
/// makes the index unavailable for the rest of the run.
fn remake(store: &mut Store, shared: &Shared, to_query: &Sender<Query>, kept: Option<&IndexLog>) {
    let reader = store.remake().and_then(|()| store.reader()).ok();
    match reader {
        Some(_) => {
            shared.lock().opened = Some("damaged");
            if let Some(l) = kept {
                l.write("index_remade", json!({ "reason": "damaged" }));
            }
        }
        None => shared.unavailable(),
    }
    let _ = to_query.send(Query::Reader(reader));
}
