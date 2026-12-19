//! What a call does in each team state, and what Settings is told about the area. Both are pure.

use serde::Serialize;

use super::area::Fetched;
use crate::team::connection::Conn;

/// What to do with the area now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Step {
    /// Remove the area; the word says why.
    Remove(&'static str),
    /// Leave it as it is and ask nothing.
    Keep,
    /// Run a pass.
    Pass,
}

/// Team meetings off or not connected, or "Index my meetings" off, remove the area. A team sign-in that ended keeps it
/// until access itself has ended. Otherwise a pass runs, which removes the area first when access has ended.
pub(crate) fn step_for(conn: &Conn, index_on: bool, ended: bool) -> Step {
    match conn {
        Conn::Off => Step::Remove("off"),
        Conn::NotConnected => Step::Remove("not_connected"),
        _ if !index_on => Step::Remove("index_off"),
        Conn::Lost(h) if h.email.is_none() => {
            if ended {
                Step::Remove("access_ended")
            } else {
                Step::Keep
            }
        }
        Conn::Connected(_) | Conn::Lost(_) => Step::Pass,
    }
}

/// How long after a pass ended the Meetings screen's ask is held back.
pub(crate) const MEETINGS_AGAIN_MS: i64 = 60_000;

/// Whether the Meetings screen's ask runs a pass: no pass has ended in this run (0), or more than a minute has passed
/// since the last one ended. A clock that went back holds the ask back.
pub(crate) fn meetings_due(last_end_ms: i64, now_ms: i64) -> bool {
    last_end_ms == 0 || now_ms - last_end_ms > MEETINGS_AGAIN_MS
}

/// What Settings shows: when the last fetch finished (Unix milliseconds), whether a cap was reached, and whether
/// "Index my meetings" is off.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AreaView {
    pub fetched_at: Option<i64>,
    pub full: bool,
    pub index_off: bool,
}

/// Nothing where team meetings are off or not connected; only `index_off` with the index switch off.
pub(crate) fn view_of(fetched: Option<Fetched>, index_on: bool, conn: &Conn) -> AreaView {
    match conn {
        Conn::Off | Conn::NotConnected => AreaView::default(),
        _ if !index_on => AreaView { index_off: true, ..AreaView::default() },
        _ => AreaView { fetched_at: fetched.map(|f| f.at), full: fetched.is_some_and(|f| f.full), index_off: false },
    }
}
