//! What the supervisor reads from the helper: lines of bounded size from stdout and stderr, and the meaning of an
//! answer line.

use std::io::{BufRead, BufReader, Read};

use serde_json::Value;

use super::types::{IndexError, Log, INTERNAL};

/// One line, at most `keep` bytes of it held.
pub(super) struct Line {
    pub bytes: Vec<u8>,
    /// The line was longer than `keep`; the rest was read and dropped without being kept.
    pub truncated: bool,
    /// The line ended with a line break (a last piece at the end of the stream does not).
    pub complete: bool,
}

/// The next line, or `None` at the end of the stream with nothing read.
pub(super) fn read_line(r: &mut impl BufRead, keep: usize) -> std::io::Result<Option<Line>> {
    let mut line = Line { bytes: Vec::new(), truncated: false, complete: false };
    let mut seen = false;
    loop {
        let buf = r.fill_buf()?;
        if buf.is_empty() {
            return Ok(if seen { Some(line) } else { None });
        }
        seen = true;
        let end = buf.iter().position(|b| *b == b'\n');
        let take = end.unwrap_or(buf.len());
        let room = keep.saturating_sub(line.bytes.len());
        line.bytes.extend_from_slice(&buf[..take.min(room)]);
        line.truncated |= take > room;
        r.consume(take + usize::from(end.is_some()));
        if end.is_some() {
            line.complete = true;
            return Ok(Some(line));
        }
    }
}

/// Passes the helper's stderr on to the log, one line at a time, each cut at 1000 bytes. Ends with the stream.
pub(super) fn forward_stderr(stderr: Box<dyn Read + Send>, log: &Log) {
    let mut r = BufReader::new(stderr);
    while let Ok(Some(line)) = read_line(&mut r, 1000) {
        log(String::from_utf8_lossy(&line.bytes).trim_end_matches('\r'));
    }
}

/// An answer line's outcome: its `result`, or its `error` as it came.
pub(super) fn answer_of(v: &Value) -> Result<Value, IndexError> {
    if let Some(result) = v.get("result") {
        return Ok(result.clone());
    }
    let error = v.get("error").and_then(|e| {
        Some(IndexError {
            code: e.get("code")?.as_i64()?,
            message: e.get("message")?.as_str()?.to_string(),
            data: e.get("data").cloned(),
        })
    });
    Err(error.unwrap_or_else(|| IndexError::new(INTERNAL, "internal")))
}
