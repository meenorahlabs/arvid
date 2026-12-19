//! A colleague's marker read strictly, and the record a fetched folder keeps of what it holds. Any member can write
//! any marker, so everything read here is bounded and cleaned.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::names::{want, Want};

pub(crate) const MAX_MARKER_BYTES: usize = 64 * 1024;
pub(crate) const MAX_NAME_CHARS: usize = 80;
pub(crate) const MAX_PICTURES: usize = 1_000;
/// The folder's own record on this computer; never the uploader's marker name.
pub(crate) const KEPT_FILE: &str = "team-copy.json";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Theirs {
    /// File name to md5 (base64).
    pub files: BTreeMap<String, String>,
    pub name: Option<String>,
    /// The newest `uploadedAt`, in unix seconds.
    pub at: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Kept {
    /// The listed md5 of the marker blob this record was built from.
    pub marker: String,
    /// The email segment as the storage spells it.
    pub listed_email: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// The meeting's start, in unix seconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started: Option<i64>,
    #[serde(default)]
    pub files: BTreeMap<String, String>,
    #[serde(default)]
    pub pictures: BTreeMap<String, String>,
}

pub(crate) fn read_theirs(bytes: &[u8]) -> Option<Theirs> {
    if bytes.len() > MAX_MARKER_BYTES {
        return None;
    }
    let v: Value = serde_json::from_str(std::str::from_utf8(bytes).ok()?).ok()?;
    let mut files = BTreeMap::new();
    let mut at: Option<i64> = None;
    for (name, entry) in v.as_object()?.get("files")?.as_object()? {
        let md5 = entry.as_object()?.get("md5B64")?.as_str()?;
        files.insert(name.clone(), md5.to_string());
        let t = entry["uploadedAt"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|d| d.timestamp());
        at = at.max(t);
    }
    let name = v["by"]["name"].as_str().and_then(clean_name);
    Some(Theirs { files, name, at })
}

/// Control characters and direction marks removed, trimmed, cut to `MAX_NAME_CHARS` characters.
pub(crate) fn clean_name(raw: &str) -> Option<String> {
    let kept: String = raw
        .chars()
        .filter(|c| !c.is_control() && !matches!(*c, '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'))
        .collect();
    let cut: String = kept.trim_matches(' ').chars().take(MAX_NAME_CHARS).collect();
    let cut = cut.trim_matches(' ');
    (!cut.is_empty()).then(|| cut.to_string())
}

/// The picture names the marker lists, each with an md5 of the right length: the first `MAX_PICTURES` by name.
pub(crate) fn pictures_of(theirs: &Theirs) -> BTreeMap<String, String> {
    theirs
        .files
        .iter()
        .filter(|(n, m)| want(n) == Want::PassOver && m.len() == 24)
        .take(MAX_PICTURES)
        .map(|(n, m)| (n.clone(), m.clone()))
        .collect()
}
