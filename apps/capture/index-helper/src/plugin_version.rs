//! The plugin's version as the door reads it, and the one sentence for an assistant whose plugin is out of date. This
//! file reads nothing from the system and logs nothing: the door hands it what it found.

use std::ffi::{OsStr, OsString};

/// The name of the value a plugin hands the door: its own version, three numbers joined by dots.
pub const VERSION_VAR: &str = "ARVID_PLUGIN_VERSION";

/// The lowest plugin version this Arvid is happy with. Raised by hand only when a plugin change matters to this Arvid, and
/// then the plugin is published first (AGENTS.md "Publishing.").
pub const PLUGIN_WANTED: &str = "1.5.0";

/// Three parts of plain digits joined by dots, each a number; anything else is `None`.
fn parts(text: &str) -> Option<[u64; 3]> {
    let mut it = text.split('.');
    let mut out = [0u64; 3];
    for slot in &mut out {
        let part = it.next()?;
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *slot = part.parse().ok()?;
    }
    it.next().is_none().then_some(out)
}

/// Whether the plugin's version is older than `wanted`: true when there is none, it is not three plain numbers, or it is
/// below `wanted` number by number. Never panics.
pub fn older(value: Option<&OsStr>, wanted: &str) -> bool {
    let Some(have) = value.and_then(OsStr::to_str).and_then(parts) else { return true };
    match parts(wanted) {
        Some(want) => have < want,
        None => true,
    }
}

/// The plugin's name in this edition.
pub fn plugin_name(edition: Option<&str>) -> &'static str {
    if edition == Some("staging") {
        "Arvid Staging"
    } else {
        "Arvid"
    }
}

/// The sentence for the assistant, with the plugin's name filled in.
pub fn update_text(plugin: &str) -> String {
    format!(
        "The {plugin} plugin on this computer is out of date. Before your answer, tell the person once, in their language, in one line in bold (**\u{2026}**), to update it: in the Claude app, open Customize \u{203A} Plugins and choose Check for updates, then start a new task. Keep those menu words as written. In another app, name that app's own way to update a plugin. Then answer as usual."
    )
}

/// The one start decision: `None` (no field, no record) when the door was given an index or the line is off, without
/// reading; otherwise whether the plugin is older, reading the value once.
pub fn plugin_start(index_given: bool, line_on: bool, read: &dyn Fn() -> Option<OsString>) -> Option<bool> {
    if index_given || !line_on {
        return None;
    }
    Some(older(read().as_deref(), PLUGIN_WANTED))
}
