//! Which listed names may become files on this computer, and how a listed name splits into email, folder and file.

use crate::meeting_storage::names::segment_ok;

/// The most bytes one fetched text file may hold.
pub(crate) const MAX_TEXT_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Want {
    /// Fetched, at most `cap` bytes.
    Take { cap: u64 },
    /// A colleague's picture: it stays in the storage by design and is never counted as skipped.
    PassOver,
    /// Sound, markers and everything not on the list.
    Skip,
}

pub(crate) fn want(file: &str) -> Want {
    if !crate::meeting_storage::plan::allowed(file) {
        Want::Skip
    } else if file.starts_with("photo_") {
        Want::PassOver
    } else {
        Want::Take { cap: MAX_TEXT_BYTES }
    }
}

/// `email/folder/file`: exactly three parts, each passing the name rule.
pub(crate) fn split(name: &str) -> Option<[&str; 3]> {
    let mut parts = name.split('/');
    let out = [parts.next()?, parts.next()?, parts.next()?];
    (parts.next().is_none() && out.iter().all(|s| segment_ok(s))).then_some(out)
}
