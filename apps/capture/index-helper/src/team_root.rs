//! The team area as the index reads it: `<team>/<email>/<folder>/`, two levels of names that pass the segment rule
//! (Arvid's own, kept equal by a table in the tests), never a hidden entry, a link or a third level. A team meeting's
//! id is `<email>/<folder>`, so it never meets one of the person's own. Reading only: nothing here writes.

use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::store::{Opened, RebuildReason, Store, StoreError};

/// Arvid's record of a fetched meeting, inside its folder.
pub const KEPT_FILE: &str = "team-copy.json";
pub const MAX_SEGMENT_BYTES: usize = 120;
pub const MAX_KEPT_BYTES: u64 = 65_536;
pub const MAX_NAME_CHARS: usize = 80;

fn reserved(stem: &str) -> bool {
    if ["CON", "PRN", "AUX", "NUL"].iter().any(|r| stem.eq_ignore_ascii_case(r)) {
        return true;
    }
    let b = stem.as_bytes();
    b.len() == 4
        && (b[..3].eq_ignore_ascii_case(b"COM") || b[..3].eq_ignore_ascii_case(b"LPT"))
        && (b'1'..=b'9').contains(&b[3])
}

/// Whether one name may be a team folder's email or meeting folder.
pub fn segment_ok(s: &str) -> bool {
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

pub fn team_id(email: &str, folder: &str) -> String {
    format!("{email}/{folder}")
}

fn real_dir(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_dir())
}

/// The names of the real folders under `dir` that pass the segment rule, sorted.
fn plain_children(dir: &Path) -> io::Result<Vec<String>> {
    let mut names = Vec::new();
    for entry in fs::read_dir(dir)? {
        let Ok(entry) = entry else { continue };
        let Some(name) = entry.file_name().to_str().map(str::to_string) else { continue };
        if segment_ok(&name) && real_dir(&entry.path()) {
            names.push(name);
        }
    }
    Ok(names)
}

/// The ids of the team folders, sorted by bytes. A missing team folder, or one that is a link, holds none.
pub fn list_team(team: &Path) -> io::Result<Vec<String>> {
    if !real_dir(team) {
        return Ok(Vec::new());
    }
    let mut ids = Vec::new();
    for email in plain_children(team)? {
        let Ok(folders) = plain_children(&team.join(&email)) else { continue };
        ids.extend(folders.iter().map(|f| team_id(&email, f)));
    }
    ids.sort();
    Ok(ids)
}

/// The canonical folder of a team id, exactly `<team>/<email>/<folder>`, or `None`.
pub fn resolve_team(team: &Path, id: &str) -> Option<PathBuf> {
    let (email, folder) = id.split_once('/')?;
    if folder.contains('/') || !segment_ok(email) || !segment_ok(folder) {
        return None;
    }
    let root = team.canonicalize().ok()?;
    let dir = team.join(email).join(folder).canonicalize().ok()?;
    (dir == root.join(email).join(folder) && dir.is_dir()).then_some(dir)
}

fn unmarked(c: char) -> bool {
    !c.is_control() && !matches!(c, '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '<' | '>')
}

/// The colleague's name from the copy's record: cleaned, trimmed and cut to `MAX_NAME_CHARS`; `None` when there is
/// none. A record that is a link, is over `MAX_KEPT_BYTES` or is not a JSON object with a text `name` has none.
pub fn recorded_by_name(dir: &Path) -> Option<String> {
    let path = dir.join(KEPT_FILE);
    if !fs::symlink_metadata(&path).ok()?.file_type().is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(&path).ok()?.take(MAX_KEPT_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_KEPT_BYTES {
        return None;
    }
    let v: Value = serde_json::from_slice(&bytes).ok()?;
    let cleaned: String = v.get("name")?.as_str()?.chars().filter(|c| unmarked(*c)).collect();
    let name: String = cleaned.trim().chars().take(MAX_NAME_CHARS).collect();
    let name = name.trim().to_string();
    (!name.is_empty()).then_some(name)
}

/// Opens the index; a helper started without a team folder over an index that names one makes the file again, so no
/// colleague's text stays in it.
pub fn open_index(index: &Path, team: Option<&Path>) -> Result<(Store, Opened), StoreError> {
    let (mut store, opened) = Store::open(index)?;
    if team.is_none() && opened == Opened::Kept {
        let named = store.conn().query_row("SELECT value FROM meta WHERE key = 'team'", [], |r| r.get::<_, String>(0)).is_ok();
        if named {
            store.remake()?;
            return Ok((store, Opened::Rebuilt(RebuildReason::TeamLeft)));
        }
    }
    Ok((store, opened))
}
