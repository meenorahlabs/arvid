//! The team link is the team file in link form, for any kind of storage: `<scheme>://connect-team?vendor=<kind>&` and
//! then that kind's parts by name. The kinds and their parts are the one table below, and this file names a kind or a
//! part nowhere else. It reads a link into the team file's text and holds no state, opens nothing and logs nothing.
//!
//! A link is untrusted input. The outer rule knows no kind: the length, the scheme and host, parts that are exactly one
//! `name=value` made only of `SAFE` characters, and the kind first. Nothing is percent-decoded. The kind's row then
//! rules the rest: its parts and no others, each once, each value only the part's own characters and no longer than
//! its longest. Every refusal is one fixed sentence that never holds the link.

use super::file::{self, TeamFile};

/// A part of a kind's link: its name, every character its value may hold, and its longest value.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Part {
    pub name: &'static str,
    pub chars: &'static str,
    pub longest: usize,
}

/// A kind of storage: its word and its parts in the order a link prints them. Every part is required.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Kind {
    pub vendor: &'static str,
    pub parts: &'static [Part],
}

/// The only characters any name or value of any link may hold. A row narrows it, never widens it.
pub(crate) const SAFE: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._";

const LOWER: &str = "abcdefghijklmnopqrstuvwxyz";
const LOWER_DIGITS: &str = "abcdefghijklmnopqrstuvwxyz0123456789";
const LOWER_DIGITS_DASH: &str = "abcdefghijklmnopqrstuvwxyz0123456789-";
const ID_CHARS: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-";

/// The one table of kinds.
pub(crate) const KINDS: &[Kind] = &[Kind {
    vendor: "azure",
    parts: &[
        Part { name: "account", chars: LOWER_DIGITS, longest: 24 },
        Part { name: "container", chars: LOWER_DIGITS_DASH, longest: 63 },
        Part { name: "tenantId", chars: ID_CHARS, longest: 36 },
        Part { name: "clientId", chars: ID_CHARS, longest: 36 },
        Part { name: "newMeetings", chars: LOWER, longest: 7 },
    ],
}];

pub(crate) const HOST: &str = "connect-team";

/// Every refusal but the next two.
pub(crate) const REFUSED: &str = "This link cannot connect team storage. Ask your IT person for the link again.";
/// A well-formed link whose kind is not in the table. The kind's word is never shown.
pub(crate) const UNKNOWN_KIND: &str = "This version of Arvid cannot use this kind of storage yet.";
pub(crate) const ALREADY: &str = "You are already connected to this team storage.";

/// The kind's longest link with this scheme, worked out from its row.
pub(crate) fn cap(kind: &Kind, scheme: &str) -> usize {
    let head = scheme.len() + "://".len() + HOST.len() + "?vendor=".len() + kind.vendor.len();
    head + kind.parts.iter().map(|p| "&".len() + p.name.len() + "=".len() + p.longest).sum::<usize>()
}

/// The largest `cap` over the kinds and schemes given. Checked first, before anything is split.
pub(crate) fn outer_cap(kinds: &[Kind], schemes: &[&str]) -> usize {
    kinds.iter().flat_map(|k| schemes.iter().map(move |s| cap(k, s))).max().unwrap_or(0)
}

/// Whether a link is at this scheme's team-link address: within the cap and starting `<scheme>://connect-team?`. It
/// does not read the parts, so a damaged link at the address passes and `file_text` says why it cannot be used.
pub(crate) fn addressed(link: &str, scheme: &str) -> bool {
    link.len() <= outer_cap(KINDS, &[scheme])
        && link.strip_prefix(scheme).and_then(|r| r.strip_prefix("://")).and_then(|r| r.strip_prefix(HOST)).is_some_and(|r| r.starts_with('?'))
}

fn safe(word: &str) -> bool {
    !word.is_empty() && word.chars().all(|c| SAFE.contains(c))
}

/// The parts of a link after its address, as (name, value) in print order, when the outer rule holds.
fn outer<'a>(kinds: &[Kind], link: &'a str, schemes: &[&str]) -> Option<Vec<(&'a str, &'a str)>> {
    if link.len() > outer_cap(kinds, schemes) {
        return None;
    }
    let rest = schemes.iter().find_map(|s| {
        link.strip_prefix(s)?.strip_prefix("://")?.strip_prefix(HOST)?.strip_prefix('?')
    })?;
    let mut parts: Vec<(&str, &str)> = Vec::new();
    for part in rest.split('&') {
        let (name, value) = part.split_once('=')?;
        if !safe(name) || !safe(value) || parts.iter().any(|(n, _)| *n == name) {
            return None;
        }
        parts.push((name, value));
    }
    match parts.first() {
        Some((name, value)) if *name == "vendor" && value.chars().all(|c| c.is_ascii_lowercase()) => Some(parts),
        _ => None,
    }
}

/// A link read into the team file's text. It does not ask `file::parse`.
pub(crate) fn read(kinds: &[Kind], link: &str, schemes: &[&str]) -> Result<String, &'static str> {
    let parts = outer(kinds, link, schemes).ok_or(REFUSED)?;
    let kind = kinds.iter().find(|k| k.vendor == parts[0].1).ok_or(UNKNOWN_KIND)?;
    let later = &parts[1..];
    if later.len() != kind.parts.len() {
        return Err(REFUSED);
    }
    let mut team = serde_json::Map::new();
    team.insert("vendor".into(), kind.vendor.into());
    for part in kind.parts {
        let (_, value) = later.iter().find(|(n, _)| *n == part.name).ok_or(REFUSED)?;
        if value.len() > part.longest || !value.chars().all(|c| part.chars.contains(c)) {
            return Err(REFUSED);
        }
        team.insert(part.name.into(), (*value).into());
    }
    Ok(serde_json::json!({ "team": team }).to_string())
}

/// A link read into the team file's text, which the team file's own rules then accept.
pub(crate) fn file_text(link: &str, schemes: &[&str]) -> Result<String, &'static str> {
    let text = read(KINDS, link, schemes)?;
    file::parse(&text).map_err(|_| REFUSED)?;
    Ok(text)
}

/// A link for the kind's values given by part name: the kind's parts in print order. `None` for a kind not in `kinds`,
/// a part without a value, a name the row does not have, or a value the part does not allow.
pub(crate) fn build(kinds: &[Kind], scheme: &str, vendor: &str, values: &[(&str, String)]) -> Option<String> {
    let kind = kinds.iter().find(|k| k.vendor == vendor)?;
    if values.len() != kind.parts.len() {
        return None;
    }
    let mut link = format!("{scheme}://{HOST}?vendor={vendor}");
    for part in kind.parts {
        let (_, value) = values.iter().find(|(n, _)| *n == part.name)?;
        if value.is_empty() || value.len() > part.longest || !value.chars().all(|c| part.chars.contains(c)) {
            return None;
        }
        link.push_str(&format!("&{}={value}", part.name));
    }
    Some(link)
}

/// The link for a saved team file with this scheme.
pub(crate) fn link_of(file: &TeamFile, scheme: &str) -> Option<String> {
    let (vendor, values) = file::values(file);
    build(KINDS, scheme, vendor, &values)
}

/// The import refused a link. When the refusal is the sign-in standing in the way and the link names the storage
/// already connected, the person is told so; every other case is the refusal unchanged.
pub(crate) fn refusal(why: String, link: &str, schemes: &[&str], connected: Option<&TeamFile>) -> String {
    let same = file_text(link, schemes).ok().and_then(|text| file::parse(&text).ok());
    match (why == file::DISCONNECT_FIRST, same, connected) {
        (true, Some(named), Some(have)) if named == *have => ALREADY.to_string(),
        _ => why,
    }
}
