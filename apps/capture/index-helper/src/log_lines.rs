//! The kept log's lines for what a scan finds: one for each change of a folder's outcome, one for meetings added or
//! removed, and one each when the meetings folder goes missing and comes back. A line holds folder names, codes,
//! plain sentences, counts, file names inside a folder and error kinds, never meeting text, a path or a message.
//! Arvid's own Help questions are never logged.

use serde_json::{json, Value};

use crate::outcomes::{Change, Code};

pub fn line_for(change: &Change) -> Option<(&'static str, Value)> {
    let folder = match change {
        Change::Unreadable { folder, .. } | Change::NotAMeeting { folder, .. } | Change::ReadInPart { folder, .. } | Change::Resolved { folder, .. } => folder,
    };
    if folder.contains('/') {
        return None;
    }
    match change {
        Change::Unreadable { folder, code, error_kind, os_error } => Some((
            "unreadable",
            json!({
                "folder": folder, "code": code.word(), "sentence": code.sentence(), "error_kind": error_kind,
                "os_error": os_error,
            }),
        )),
        Change::NotAMeeting { folder, code } => {
            if *code == Code::HelpQuestion {
                return None;
            }
            Some(("not_a_meeting", json!({ "folder": folder, "code": code.word(), "sentence": code.sentence() })))
        }
        Change::ReadInPart { folder, code, files } => {
            Some(("read_in_part", json!({ "folder": folder, "code": code.word(), "sentence": code.sentence(), "files": files })))
        }
        Change::Resolved { folder, was, gone } => {
            if *was == Code::HelpQuestion {
                return None;
            }
            let (how, sentence) = if *gone {
                ("gone", "This folder is no longer there.")
            } else {
                ("read", "Arvid read this folder again, and this no longer applies.")
            };
            Some(("resolved", json!({ "folder": folder, "was": was.word(), "how": how, "sentence": sentence })))
        }
    }
}

/// `None` when no meeting was added or removed; a meeting that only changed is not counted.
pub fn meetings_changed(added: usize, removed: usize, meetings: i64) -> Option<(&'static str, Value)> {
    if added + removed == 0 {
        return None;
    }
    Some(("meetings_changed", json!({ "added": added, "removed": removed, "meetings": meetings })))
}

pub fn events_line(missing: bool) -> (&'static str, Value) {
    if missing {
        ("events_missing", json!({ "sentence": "Arvid's meetings folder isn't there, so no meeting could be read." }))
    } else {
        ("events_back", json!({ "sentence": "Arvid's meetings folder is there again." }))
    }
}
