//! The local meetings index: where the `arvid-index` helper is and where its index file lives (`paths.rs`), the
//! helper process and its supervisor (`child.rs`, `process.rs`, `supervisor.rs`, `reader.rs`, `stop.rs`, `types.rs`),
//! the commands that map onto the helper's methods and `index:progress` (`commands.rs`), the two Copy lines for Claude
//! and Codex with `index_assistants_get` (`assistants.rs`) and the switch "Index my meetings" (`settings.rs`).
//! `start` makes the supervisor in `setup` and starts the helper, unless the switch is off; with the switch on the
//! launch asks it for one scan (`fresh.rs`), and so does each meeting end the main window reports, never on a timer;
//! `stop` and `during_install` end it before a quit or an update. The running meeting's file beside the index is
//! written on the main window's call (`running.rs`) and removed at launch and at exit. Nothing here touches a meeting
//! folder.

mod assistants;
mod child;
mod commands;
mod fresh;
mod paths;
mod plugin_start;
// `CREATE_NO_WINDOW` is read by the Windows spawn only and the tests pin it everywhere.
#[allow(dead_code)]
mod process;
mod live_notes;
mod reader;
mod running;
mod settings;
mod stop;
mod supervisor;
mod team_root;
// `delete_index_files` is the tests' door onto the deletion the switch runs.
#[allow(dead_code)]
mod types;

use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use tauri::{AppHandle, Manager};

use crate::identity;

// The commands come with their generated `__cmd__` macros, which `generate_handler!` reads through this path.
pub use assistants::*;
pub use commands::*;
pub use fresh::*;
pub use live_notes::*;
pub use running::*;
pub use settings::*;
// Several of these names are used by the tests only.
#[allow(unused_imports)]
pub(crate) use child::{Child, Clock, Spawner, SystemClock};
#[allow(unused_imports)]
pub(crate) use paths::{events_dir, helper_file, helper_path, index_file, logs_dir, prepare_index_dir, HELPER_NAME, TRIPLE};
#[allow(unused_imports)]
pub(crate) use plugin_start::{plugin_old, record_path, record_says_old, READ_CAP, RECORD_FILE};
#[allow(unused_imports)]
pub(crate) use process::{ProcessSpawner, CREATE_NO_WINDOW};
pub(crate) use supervisor::Supervisor;
// `leave_out`, `team_root_for` and the two types are used by the tests only.
#[allow(unused_imports)]
pub(crate) use team_root::{leave_out, team_follow, team_root_for, LeaveOut, TeamRoot};
#[allow(unused_imports)]
pub(crate) use types::{
    delete_index_files, IndexError, Launch, Log, OnNotice, SupState, DELETE_FAILED, GONE_WAIT, INDEX_FILES, INTERNAL,
    MAX_ANSWER_LINE, MAX_REQUEST_BYTES, OFF, POLL, QUERY_WAIT, REQUEST_TOO_LARGE, RESTARTING, RESTART_DELAYS, RESTART_LIMIT,
    RESTART_WINDOW, STOP_WAIT, TIMEOUT, UNAVAILABLE,
};

/// The managed handle on the supervisor; empty until `start` has run.
#[derive(Default)]
pub struct IndexState {
    sup: OnceLock<Arc<Supervisor>>,
}

impl IndexState {
    pub(crate) fn get(&self) -> Option<&Arc<Supervisor>> {
        self.sup.get()
    }
}

/// Names the helper's paths, makes the index folder and starts the helper. When the paths cannot be had, or the
/// folder cannot be made, the supervisor is marked unavailable and one line says which.
pub fn start(app: &AppHandle) {
    let Some(state) = app.try_state::<IndexState>() else { return };
    let mut failure = None;
    let launch = match (app.path().document_dir(), app.path().app_local_data_dir()) {
        (Ok(docs), Ok(local)) => {
            let index = index_file(&local, identity::DEBUG);
            if let Err(e) = prepare_index_dir(index.parent().unwrap_or(&local)) {
                failure = Some(format!("index_dir_failed kind={:?}", e.kind()));
            }
            Launch {
                program: helper_path(),
                events: events_dir(&docs, identity::BUILD),
                index,
                logs: logs_dir(&docs, identity::BUILD),
                version: app.package_info().version.to_string(),
            }
        }
        _ => {
            failure = Some("no_paths".to_string());
            Launch { program: PathBuf::new(), events: PathBuf::new(), index: PathBuf::new(), logs: PathBuf::new(), version: String::new() }
        }
    };
    let log: Log = Box::new(|line| {
        let _ = writeln!(std::io::stderr(), "{line}");
    });
    let sup = Supervisor::new(launch, Arc::new(ProcessSpawner), Arc::new(SystemClock::new()), log, commands::notice_to_main(app.clone()));
    sup.running_clear_left();
    sup.set_team_root(team_root::team_root_here(app));
    sup.set_leave_out(team_root::leave_out_here());
    match failure {
        Some(why) => {
            let _ = writeln!(std::io::stderr(), "index: {why}");
            sup.mark_unavailable();
        }
        None => {
            sup.start_with(settings::stored_enabled(app));
        }
    }
    let _ = state.sup.set(sup);
}

/// Ends the helper before the app quits; does nothing when it was never set up.
pub fn stop(app: &AppHandle) {
    if let Some(sup) = app.try_state::<IndexState>().and_then(|s| s.get().cloned()) {
        sup.stop();
    }
}

/// Removes the running meeting's file before the app quits; does nothing when it was never set up.
pub fn running_exit(app: &AppHandle) {
    if let Some(sup) = app.try_state::<IndexState>().and_then(|s| s.get().cloned()) {
        sup.running_clear_at_exit();
    }
}

/// Runs the install with the helper stopped; the helper comes back only when the install failed.
pub fn during_install<T, E>(app: &AppHandle, install: impl FnOnce() -> Result<T, E>) -> Result<T, E> {
    match app.try_state::<IndexState>().and_then(|s| s.get().cloned()) {
        Some(sup) => sup.around_install(install),
        None => install(),
    }
}
