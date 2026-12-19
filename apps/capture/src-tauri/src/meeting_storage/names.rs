//! The rule for a name that meets the storage: a folder name or a sign-in name Arvid sends under, and a name read from
//! the storage's list. One path segment, made only of characters every disk and every address can carry, so a name
//! can neither climb out of its folder nor name a file Windows cannot hold. Pure.

/// The longest segment, in bytes.
pub(crate) const MAX_SEGMENT_BYTES: usize = 120;

/// Names Windows keeps for its devices, in any case, alone or before a first dot.
const RESERVED: [&str; 4] = ["CON", "PRN", "AUX", "NUL"];

fn reserved(stem: &str) -> bool {
    if RESERVED.iter().any(|r| stem.eq_ignore_ascii_case(r)) {
        return true;
    }
    let b = stem.as_bytes();
    b.len() == 4
        && (b[..3].eq_ignore_ascii_case(b"COM") || b[..3].eq_ignore_ascii_case(b"LPT"))
        && (b'1'..=b'9').contains(&b[3])
}

/// Whether one path segment may be sent to, or taken from, the storage.
pub(crate) fn segment_ok(s: &str) -> bool {
    if s.is_empty() || s.len() > MAX_SEGMENT_BYTES || s == "." || s == ".." {
        return false;
    }
    if s.starts_with([' ', '.']) || s.ends_with([' ', '.']) {
        return false;
    }
    if !s.chars().all(|c| c.is_alphanumeric() || " ._-@+(),'#".contains(c)) {
        return false;
    }
    !reserved(s.split('.').next().unwrap_or(s))
}
