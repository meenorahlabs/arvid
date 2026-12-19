//! Disconnect: the take backs that wait are asked about first, then the team item, the team file and the state file go,
//! in that order, under the one secrets gate. A failed removal of the item leaves the files, so the person can try again.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::AppHandle;

use crate::calendar::lock;

use super::file::{FILE, STATE_FILE};
use super::sign_in::TeamStore;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Step {
    Ask(u32),
    Go,
}

/// Ask when take backs still wait, unless the person said to go on anyway.
pub(crate) fn step(waiting: u32, anyway: bool) -> Step {
    if waiting > 0 && !anyway { Step::Ask(waiting) } else { Step::Go }
}

/// Tries to finish the take backs that wait and answers how many still wait.
pub(crate) async fn finish_take_backs(app: &AppHandle) -> u32 {
    crate::meeting_storage::sharing::finish_waiting_take_backs(app).await
}

fn missing_is_fine(r: std::io::Result<()>) -> Result<(), String> {
    match r {
        Err(e) if e.kind() != ErrorKind::NotFound => Err("Team storage could not be disconnected".into()),
        _ => Ok(()),
    }
}

/// Holds the pass lock, after telling a running fetch to stop.
pub(crate) async fn hold_passes(app: &AppHandle) -> crate::team_area::run::Held<'_> {
    crate::team_area::run::hold(app).await
}

/// Where the team area is, when the folder can be had.
pub(crate) fn area_of(app: &AppHandle) -> Option<PathBuf> {
    crate::team_area::app_io::area_dir(app)
}

/// The team item, then the team area, then the team file, then the state file; a failure stops there and answers it.
pub(crate) fn remove_all(gate: &Mutex<()>, store: &impl TeamStore, dir: &Path, area: Option<&Path>) -> Result<(), String> {
    let _held = lock(gate);
    store.delete().map_err(|_| "Team storage could not be disconnected".to_string())?;
    if let Some(a) = area {
        crate::team_area::run::remove_at(a, "disconnect")?;
    }
    missing_is_fine(std::fs::remove_file(dir.join(FILE)))?;
    missing_is_fine(std::fs::remove_file(dir.join(STATE_FILE)))
}
