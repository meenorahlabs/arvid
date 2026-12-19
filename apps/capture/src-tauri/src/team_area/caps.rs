//! What the team area may hold and what one pass may read.

use std::cmp::Reverse;
use std::collections::BTreeSet;

pub(crate) const MAX_FOLDERS: usize = 5_000;
pub(crate) const MAX_AREA_BYTES: u64 = 2 * 1024 * 1024 * 1024;
pub(crate) const MAX_FOLDER_BYTES: u64 = 512 * 1024 * 1024;
pub(crate) const MAX_LIST_PAGES: usize = 200;
/// The most folders one pass reads: each read is one marker fetched, and only a read folder is pulled.
pub(crate) const MAX_READS: usize = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Limits {
    pub folders: usize,
    pub area_bytes: u64,
    pub folder_bytes: u64,
    pub pages: usize,
    pub reads: usize,
}

pub(crate) const LIMITS: Limits =
    Limits { folders: MAX_FOLDERS, area_bytes: MAX_AREA_BYTES, folder_bytes: MAX_FOLDER_BYTES, pages: MAX_LIST_PAGES, reads: MAX_READS };

/// The stamp a meeting folder's name ends with: `_YYYY-MM-DD_HHMMSS`, without the leading underscore.
fn stamp(name: &str) -> Option<&str> {
    let s = name.get(name.len().checked_sub(18)?..)?;
    let b = s.as_bytes();
    let digits = |r: std::ops::Range<usize>| b[r].iter().all(u8::is_ascii_digit);
    (b[0] == b'_' && digits(1..5) && b[5] == b'-' && digits(6..8) && b[8] == b'-' && digits(9..11) && b[11] == b'_' && digits(12..18))
        .then(|| &s[1..])
}

/// The folders a pass reads, newest stamp first (a name without a stamp after all with one, ties by key), at most
/// `limits.reads`; the rest wait for the next pass.
pub(crate) fn to_read(keys: &[(String, String)], limits: &Limits) -> Vec<(String, String)> {
    let mut v: Vec<&(String, String)> = keys.iter().collect();
    v.sort_by(|a, b| (Reverse(stamp(&a.1).is_some()), Reverse(stamp(&a.1)), a).cmp(&(Reverse(stamp(&b.1).is_some()), Reverse(stamp(&b.1)), b)));
    v.into_iter().take(limits.reads).cloned().collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Candidate {
    pub key: (String, String),
    pub start: i64,
    pub bytes: u64,
}

/// The folders that fit, newest start first; the first that does not fit ends the list. True when any was left out.
pub(crate) fn keep(cands: &[Candidate], limits: &Limits) -> (BTreeSet<(String, String)>, bool) {
    let mut sorted: Vec<&Candidate> = cands.iter().collect();
    sorted.sort_by(|a, b| (Reverse(a.start), &a.key).cmp(&(Reverse(b.start), &b.key)));
    let (mut kept, mut bytes) = (BTreeSet::new(), 0u64);
    for c in &sorted {
        if kept.len() >= limits.folders || bytes + c.bytes > limits.area_bytes {
            return (kept, true);
        }
        bytes += c.bytes;
        kept.insert(c.key.clone());
    }
    (kept, false)
}
