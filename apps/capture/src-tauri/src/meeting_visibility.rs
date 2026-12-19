//! Who sees a finished meeting, on disk: the choice (`team` or `private`) is written into meeting.json with the
//! rename's one-at-a-time write (`meeting_name.rs`), whole or not at all. The same value writes nothing. The window's
//! word is checked first, and Team only while team meetings are connected. Nothing is logged.

use std::fs;
use std::path::Path;

use crate::meeting_name::{main_window_only, read_details, write_over, Refused, Steps, ONE_AT_A_TIME};
use crate::meeting_visibility_edit::{with_visibility, Visibility};

const TEMP: &str = "meeting.json.tmp";

pub(crate) fn set_visibility(events: &Path, id: &str, v: Visibility) -> Result<(), Refused> {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let (folder, path, old, perms) = read_details(events, id)?;
    let new = with_visibility(&old, v)?;
    if new == old {
        return Ok(());
    }
    // A read-only file could not be renamed over on Windows, and its copy could not be removed again.
    if perms.readonly() {
        return Err(Refused::Failed);
    }
    let temp = folder.join(TEMP);
    let steps = Steps { after_temp: &|| {}, rename: &|from, to| fs::rename(from, to) };
    let done = write_over(&temp, &path, &old, &new, &perms, &steps);
    if done.is_err() {
        let _ = fs::remove_file(&temp);
    }
    done
}

pub(crate) fn visibility_for(label: &str, events: &Path, id: &str, word: &str, team_ok: bool) -> Result<(), Refused> {
    main_window_only(label)?;
    let v = Visibility::from_word(word).ok_or(Refused::BadVisibility)?;
    if v == Visibility::Team && !team_ok {
        return Err(Refused::NoTeam);
    }
    set_visibility(events, id, v)
}
