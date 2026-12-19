//! The team's folder for the index helper. The helper is started with `--team <folder>` only while "Index my meetings"
//! is on and the team state is Connected, or lost with the folder kept; never with team meetings off, not connected,
//! or after access ended. This file is the index's one read of the team state and of the folder's path. When the
//! answer changes, the helper is started again with the new one and asked one scan; the same answer starts nothing.
//! The index's own folder, which then holds colleagues' text, is left out of backups at every start with the team
//! folder. Log lines carry `on=<true|false>` or a failure word, never a path.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{AppHandle, Manager};

use super::fresh::{Fresh, Why};
use super::supervisor::{lock, Supervisor};
use super::{IndexError, IndexState, SupState, RESTARTING};
use crate::team::connection::Conn;

/// The team folder to pass the helper now, or none.
pub(crate) type TeamRoot = Arc<dyn Fn() -> Option<PathBuf> + Send + Sync>;

/// Leaves a folder out of backups; true when it worked or there is nothing to do here.
pub(crate) type LeaveOut = Arc<dyn Fn(&Path) -> bool + Send + Sync>;

/// The switch rule. An ended record always wins.
pub(crate) fn team_root_for(index_on: bool, conn: &Conn, access_ended: bool, area: Option<PathBuf>) -> Option<PathBuf> {
    if !index_on || access_ended {
        return None;
    }
    match conn {
        Conn::Off | Conn::NotConnected => None,
        Conn::Connected(_) | Conn::Lost(_) => area,
    }
}

fn team_root(app: &AppHandle) -> Option<PathBuf> {
    team_root_for(
        super::stored_enabled(app),
        &crate::team::connection::now(app),
        crate::team::connection::ended(app),
        crate::team_area::app_io::area_dir(app),
    )
}

/// The rule over this app's own state.
pub(super) fn team_root_here(app: &AppHandle) -> TeamRoot {
    let app = app.clone();
    Arc::new(move || team_root(&app))
}

pub(crate) fn leave_out(runner: &impl crate::team_area::backup::Runner, index_folder: &Path) -> bool {
    crate::team_area::backup::exclude(runner, index_folder)
}

pub(crate) fn leave_out_here() -> LeaveOut {
    Arc::new(|dir| leave_out(&crate::team_area::backup::System, dir))
}

/// Asks the supervisor to follow the team state, on a thread of its own; nothing before setup.
pub(crate) fn team_follow(app: &AppHandle) {
    let Some(sup) = app.try_state::<IndexState>().and_then(|s| s.get().cloned()) else { return };
    let _ = std::thread::Builder::new().name("arvid-index-team".into()).spawn(move || {
        sup.follow_team();
    });
}

impl Supervisor {
    pub(crate) fn set_team_root(&self, root: TeamRoot) {
        *lock(&self.team_root) = Some(root);
    }

    pub(crate) fn set_leave_out(&self, f: LeaveOut) {
        *lock(&self.leave_out) = Some(f);
    }

    /// The rule's answer; none without a rule.
    pub(super) fn team_answer(&self) -> Option<PathBuf> {
        let rule = lock(&self.team_root).clone();
        rule.and_then(|f| f())
    }

    /// With a slot set, asks on a thread of its own that the index's folder (never the file, which a rebuild deletes)
    /// be left out of backups. A false answer is one line and nothing more.
    pub(super) fn leave_out_index(self: &Arc<Self>) {
        let Some(f) = lock(&self.leave_out).clone() else { return };
        let me = self.clone();
        let _ = std::thread::Builder::new().name("arvid-index-backup".into()).spawn(move || {
            if !f(&me.index_folder()) {
                me.say("team_root backup_exclusion=failed");
            }
        });
    }

    /// Restarts the helper with the rule's answer and asks one scan, when it runs and the answer differs from the one it
    /// was started with. The scan's result when it restarted, none otherwise.
    fn follow(self: &Arc<Self>) -> Option<Fresh> {
        let _switch = lock(&self.switching);
        let answer = self.team_answer();
        {
            let mut inner = lock(&self.inner);
            if inner.state != SupState::Running || inner.team_now == answer {
                return None;
            }
            self.say(&format!("team_root changed on={}", answer.is_some()));
            inner.state = SupState::Restarting;
        }
        self.halt(IndexError::new(RESTARTING, "restarting"));
        {
            let mut inner = lock(&self.inner);
            if inner.state != SupState::Restarting {
                return None;
            }
            self.launch(&mut inner);
        }
        Some(self.fresh_scan(Why::Team))
    }

    /// True when the helper was started again.
    pub(crate) fn follow_team(self: &Arc<Self>) -> bool {
        self.follow().is_some()
    }

    /// A team fetch's ask: follow the rule first, then one scan unless the restart already asked it.
    pub(crate) fn team_changed(self: &Arc<Self>) -> Fresh {
        self.follow().unwrap_or_else(|| self.fresh_scan(Why::Team))
    }
}
