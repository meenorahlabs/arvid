//! The meeting page's line about who sees a meeting, and the one action beside it. Pure: the team connection, the
//! meeting's own choice and what the local marker says in, a word for the line and a word for the action out.

use serde::Serialize;

use super::plan::{self, Sent};
use crate::team::connection::{Conn, Here};

/// What a meeting's `meeting.json` says about who sees it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Vis {
    Team,
    Private,
    Unknown,
}

impl Vis {
    /// `team` is Team; `private`, or a whole object with no top-level `visibility` (an older meeting), is Private;
    /// anything else, a damaged file included, is Unknown.
    pub(crate) fn of(meeting_json: &str) -> Vis {
        if plan::shared_with_team(meeting_json) {
            Vis::Team
        } else if plan::kept_private(meeting_json) {
            Vis::Private
        } else if serde_json::from_str::<serde_json::Value>(meeting_json).ok().and_then(|v| v.as_object().map(|o| !o.contains_key("visibility"))) == Some(true) {
            Vis::Private
        } else {
            Vis::Unknown
        }
    }
}

/// What the rule reads of one meeting.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Facts {
    pub vis: Vis,
    /// Where the local marker says the meeting went.
    pub sent: Sent,
    /// The marker blob is up as the files list is now.
    pub complete: bool,
    /// The sweep will take this folder.
    pub swept: bool,
    /// The meeting's folder name and the sign-in's email pass the name rule.
    pub name_ok: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct PageLine {
    pub line: Option<&'static str>,
    pub action: Option<&'static str>,
}

const NONE: PageLine = PageLine { line: None, action: None };

fn say(line: &'static str, action: Option<&'static str>) -> PageLine {
    PageLine { line: Some(line), action }
}

/// Where the meeting went, against where the team's storage is.
enum Where {
    Nowhere,
    Here,
    Elsewhere,
}

fn where_of(sent: &Sent, here: &Here) -> Where {
    match sent {
        Sent::Nothing => Where::Nowhere,
        Sent::To(p) if p.account == here.account && p.container == here.container => Where::Here,
        _ => Where::Elsewhere,
    }
}

pub(crate) fn meeting_line(conn: &Conn, f: &Facts) -> PageLine {
    let (here, lost) = match conn {
        Conn::Connected(h) => (h, false),
        Conn::Lost(h) => (h, true),
        Conn::Off | Conn::NotConnected => return NONE,
    };
    let place = where_of(&f.sent, here);
    match (f.vis, lost) {
        (Vis::Unknown, _) => NONE,
        (Vis::Team, _) => {
            if matches!(place, Where::Elsewhere) {
                return if lost { NONE } else { say("elsewhere", None) };
            }
            if !lost && !f.name_ok {
                return say("cannotShare", Some("makePrivate"));
            }
            if matches!(place, Where::Here) && f.complete {
                return say("shared", Some("makePrivate"));
            }
            match (f.swept, lost) {
                (true, _) => say("notYet", Some("makePrivate")),
                (false, false) => say("private", Some("share")),
                (false, true) => say("private", None),
            }
        }
        (Vis::Private, true) => match place {
            Where::Here => say("waiting", None),
            _ => NONE,
        },
        (Vis::Private, false) => match place {
            Where::Here => say("waiting", None),
            Where::Elsewhere => say("elsewhere", None),
            Where::Nowhere if f.name_ok => say("private", Some("share")),
            Where::Nowhere => say("cannotShare", None),
        },
    }
}
