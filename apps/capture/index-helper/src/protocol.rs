//! The helper's door: JSON-RPC 2.0 lines on stdin and stdout. One thread reads and routes the lines, one thread owns
//! the write connection and runs `scan` and `rebuild` (the only code that touches the events folder), one thread
//! answers every other method from its own read connection, so a query is answered while a scan runs. The end of
//! stdin ends the program at once, whatever is running.

use std::collections::VecDeque;
use std::io::{self, BufRead};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;
use std::thread;

use rusqlite::Connection;
use serde_json::{json, Value};

use crate::args::Args;
use crate::index_log::IndexLog;
use crate::list::{self, ListQuery, ParamError, ReadError};
use crate::search::{self, SearchQuery};
use crate::state::{log, opened_word, Phase, Shared};
use crate::store::{self, Opened, Reader, Recovery};
use crate::writer;

/// A request line's bytes without its `\n`.
pub const MAX_REQUEST_BYTES: usize = 65_536;
/// An answer line's bytes; `read_lines` gets this minus 64 KiB as its budget, so the envelope always fits.
pub const MAX_ANSWER_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorCode {
    ParseError,
    InvalidRequest,
    UnknownMethod,
    InvalidParams,
    Internal,
    RequestTooLarge,
    EventsUnreadable,
    NotFound,
    Busy,
    Unavailable,
    /// Answered by Arvid's own supervisor while it restarts the helper; the helper never sends it.
    Restarting,
    /// Reserved: nothing sends it, since `read_lines` reads the index only.
    NotScanned,
}

impl ErrorCode {
    pub const ALL: [ErrorCode; 12] = [
        ErrorCode::ParseError,
        ErrorCode::InvalidRequest,
        ErrorCode::UnknownMethod,
        ErrorCode::InvalidParams,
        ErrorCode::Internal,
        ErrorCode::RequestTooLarge,
        ErrorCode::EventsUnreadable,
        ErrorCode::NotFound,
        ErrorCode::Busy,
        ErrorCode::Unavailable,
        ErrorCode::Restarting,
        ErrorCode::NotScanned,
    ];

    pub fn code(self) -> i64 {
        match self {
            ErrorCode::ParseError => -32700,
            ErrorCode::InvalidRequest => -32600,
            ErrorCode::UnknownMethod => -32601,
            ErrorCode::InvalidParams => -32602,
            ErrorCode::Internal => -32603,
            ErrorCode::RequestTooLarge => -32001,
            ErrorCode::EventsUnreadable => -32002,
            ErrorCode::NotFound => -32003,
            ErrorCode::Busy => -32004,
            ErrorCode::Unavailable => -32005,
            ErrorCode::Restarting => -32006,
            ErrorCode::NotScanned => -32007,
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            ErrorCode::ParseError => "parse_error",
            ErrorCode::InvalidRequest => "invalid_request",
            ErrorCode::UnknownMethod => "unknown_method",
            ErrorCode::InvalidParams => "invalid_params",
            ErrorCode::Internal => "internal",
            ErrorCode::RequestTooLarge => "request_too_large",
            ErrorCode::EventsUnreadable => "events_unreadable",
            ErrorCode::NotFound => "not_found",
            ErrorCode::Busy => "busy",
            ErrorCode::Unavailable => "unavailable",
            ErrorCode::Restarting => "restarting",
            ErrorCode::NotScanned => "not_scanned",
        }
    }
}

pub(crate) enum Line {
    Text(Vec<u8>),
    TooLong,
    Eof,
}

/// The next line without its `\n` (and a `\r` before it). A line over the cap is read to its end and thrown away
/// without being kept.
pub(crate) fn read_line(r: &mut impl BufRead) -> io::Result<Line> {
    let (mut buf, mut long, mut any) = (Vec::new(), false, false);
    let finish = |mut buf: Vec<u8>, long: bool| {
        if buf.last() == Some(&b'\r') {
            buf.pop();
        }
        if long || buf.len() > MAX_REQUEST_BYTES {
            Line::TooLong
        } else {
            Line::Text(buf)
        }
    };
    loop {
        let chunk = r.fill_buf()?;
        if chunk.is_empty() {
            return Ok(if any { finish(buf, long) } else { Line::Eof });
        }
        any = true;
        let end = chunk.iter().position(|b| *b == b'\n');
        let take = end.unwrap_or(chunk.len());
        if !long {
            buf.extend_from_slice(&chunk[..take]);
            if buf.len() > MAX_REQUEST_BYTES + 1 {
                (long, buf) = (true, Vec::new());
            }
        }
        r.consume(take + usize::from(end.is_some()));
        if end.is_some() {
            return Ok(finish(buf, long));
        }
    }
}

pub(crate) enum Parsed {
    Ignore,
    Bad(Value, ErrorCode),
    Call(Value, String, Value),
}

pub(crate) fn parse(bytes: &[u8]) -> Parsed {
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Parsed::Ignore;
    }
    let Some(Ok(v)) = std::str::from_utf8(bytes).ok().map(serde_json::from_str::<Value>) else {
        return Parsed::Bad(Value::Null, ErrorCode::ParseError);
    };
    let Some(o) = v.as_object() else { return Parsed::Bad(Value::Null, ErrorCode::InvalidRequest) };
    let id = match o.get("id") {
        None => return Parsed::Ignore,
        Some(id) if id.is_number() || id.is_string() || id.is_null() => id.clone(),
        Some(_) => return Parsed::Bad(Value::Null, ErrorCode::InvalidRequest),
    };
    let Some(method) = o.get("method").and_then(Value::as_str).filter(|_| o.get("jsonrpc") == Some(&json!("2.0"))) else {
        return Parsed::Bad(id, ErrorCode::InvalidRequest);
    };
    match o.get("params") {
        None | Some(Value::Null) => Parsed::Call(id, method.to_string(), json!({})),
        Some(p) if p.is_object() => Parsed::Call(id, method.to_string(), p.clone()),
        Some(_) => Parsed::Bad(id, ErrorCode::InvalidParams),
    }
}

/// What the writer thread is asked to do.
pub(crate) enum Job {
    Scan(Value),
    Rebuild(Value),
    /// The query thread met corruption and has let go of its reader.
    Remake,
}

/// What the query thread is told.
pub(crate) enum Query {
    Request(Value, String, Value),
    /// Let go of the reader now, and say so.
    Release(Sender<()>),
    /// The reader to use from now on; `None` when the index is unavailable.
    Reader(Option<Reader>),
}

pub fn run(args: Args) -> i32 {
    let opened = crate::team_root::open_index(&args.index, args.team.as_deref());
    let shared = Arc::new(Shared::new(&args.index, opened.as_ref().ok().map(|(_, o)| *o)));
    let (jobs, jobs_rx) = channel::<Job>();
    let (queries, queries_rx) = channel::<Query>();
    let kept = args.log.as_ref().map(|l| Arc::new(IndexLog::new(l.folder.clone(), l.version.clone())));
    let mut reader = None;
    match opened {
        Ok((store, o)) => {
            log(&format!("start opened={}", opened_word(o)));
            reader = store.reader().ok();
            if reader.is_none() {
                shared.unavailable();
            }
            if let Some(l) = &kept {
                let count = |table: &str| store.conn().query_row(&format!("SELECT count(*) FROM {table}"), [], |row| row.get::<_, i64>(0)).unwrap_or(0);
                l.write("index_start", json!({ "meetings": count("meetings"), "unreadable_meetings": count("unreadable") }));
                if let Opened::Rebuilt(_) = o {
                    l.write("index_remade", json!({ "reason": opened_word(o) }));
                }
            }
            let (s, q, events, team, k) = (shared.clone(), queries.clone(), args.events.clone(), args.team.clone(), kept.clone());
            thread::spawn(move || writer::run(store, events, team, &s, jobs_rx, &q, k.as_deref()));
        }
        Err(_) => log("index unavailable"),
    }
    let (s, j) = (shared.clone(), jobs.clone());
    thread::spawn(move || query_thread(reader, &s, queries_rx, &j));

    let stdin = io::stdin();
    let mut input = stdin.lock();
    loop {
        match read_line(&mut input) {
            Ok(Line::Text(bytes)) => match parse(&bytes) {
                Parsed::Ignore => {}
                Parsed::Bad(id, code) => shared.fail(&id, code, None),
                Parsed::Call(id, method, params) => route(&shared, &jobs, &queries, id, method, params),
            },
            Ok(Line::TooLong) => shared.fail(&Value::Null, ErrorCode::RequestTooLarge, None),
            Ok(Line::Eof) | Err(_) => return 0,
        }
    }
}

fn route(shared: &Shared, jobs: &Sender<Job>, queries: &Sender<Query>, id: Value, method: String, params: Value) {
    match method.as_str() {
        "scan" | "rebuild" => {
            let (phase, job) = if method == "scan" { (Phase::Scanning, Job::Scan(id.clone())) } else { (Phase::Rebuilding, Job::Rebuild(id.clone())) };
            let mut st = shared.lock();
            let refused = match st.phase {
                Phase::Unavailable => Some(ErrorCode::Unavailable),
                Phase::Scanning | Phase::Rebuilding => Some(ErrorCode::Busy),
                Phase::Idle => None,
            };
            if refused.is_none() {
                (st.phase, st.events_read, st.progress) = (phase, true, None);
            }
            drop(st);
            match refused {
                Some(code) => shared.fail(&id, code, None),
                None => {
                    let _ = jobs.send(job);
                }
            }
        }
        "status" | "list_meetings" | "search" | "get_meeting" | "read_lines" => {
            let _ = queries.send(Query::Request(id, method, params));
        }
        _ => shared.fail(&id, ErrorCode::UnknownMethod, None),
    }
}

enum Fail {
    Code(ErrorCode),
    Db(rusqlite::Error),
}

impl From<rusqlite::Error> for Fail {
    fn from(e: rusqlite::Error) -> Self {
        Fail::Db(e)
    }
}

impl From<ParamError> for Fail {
    fn from(_: ParamError) -> Self {
        Fail::Code(ErrorCode::InvalidParams)
    }
}

fn index_method(conn: &Connection, method: &str, p: &Value) -> Result<Value, Fail> {
    Ok(match method {
        "list_meetings" => list::list_meetings(conn, &ListQuery::from_params(p)?)?,
        "search" => search::search(conn, &SearchQuery::from_params(p)?)?,
        "get_meeting" => {
            let id = p.get("id").and_then(Value::as_str).ok_or(Fail::Code(ErrorCode::InvalidParams))?;
            list::get_meeting(conn, id)?.ok_or(Fail::Code(ErrorCode::NotFound))?
        }
        _ => list::read_lines(conn, p, MAX_ANSWER_BYTES - 65_536).map_err(|e| match e {
            ReadError::NotFound => Fail::Code(ErrorCode::NotFound),
            ReadError::InvalidParams(_) => Fail::Code(ErrorCode::InvalidParams),
        })?,
    })
}

/// Answers every method but `scan` and `rebuild`, in order. After corruption the reader is let go and requests wait
/// for the writer thread to hand over a new one.
fn query_thread(mut reader: Option<Reader>, shared: &Shared, rx: Receiver<Query>, jobs: &Sender<Job>) {
    let mut queue: VecDeque<(Value, String, Value)> = VecDeque::new();
    for msg in rx {
        match msg {
            Query::Request(id, method, params) => queue.push_back((id, method, params)),
            Query::Release(ack) => {
                reader = None;
                let _ = ack.send(());
            }
            Query::Reader(r) => reader = r,
        }
        while !queue.is_empty() && (reader.is_some() || shared.lock().phase == Phase::Unavailable) {
            let Some((id, method, params)) = queue.pop_front() else { break };
            if method == "status" {
                shared.answer(&id, shared.status(reader.as_deref()));
                continue;
            }
            let result = match reader.as_deref() {
                Some(conn) if shared.lock().phase != Phase::Unavailable => index_method(conn, &method, &params),
                _ => Err(Fail::Code(ErrorCode::Unavailable)),
            };
            match result {
                Ok(v) => shared.answer(&id, v),
                Err(Fail::Db(e)) if store::is_corruption(&e) => {
                    if shared.corruption() == Recovery::Rebuild {
                        reader = None;
                        let _ = jobs.send(Job::Remake);
                    }
                    shared.fail(&id, ErrorCode::Unavailable, None);
                }
                Err(Fail::Db(_)) => shared.fail(&id, ErrorCode::Internal, None),
                Err(Fail::Code(code)) => shared.fail(&id, code, None),
            }
        }
    }
}

