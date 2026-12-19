//! What the Settings part shows: one `TeamView`, worked out from the team file, the team sign-in and the connection's
//! state file. `view_for` is pure; `parts` reads the three once, and only when team meetings are on. The window only
//! draws what this says. The view goes to the main window as the event `EVENT` whenever the sign-in, the state file or
//! the team file changes; only code under `team/` sends it.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::calendar::lock;
use crate::direct_mode;
use crate::login::Status;

use super::file::{self, TeamFile};
use super::refusal::{Case, Record};
use super::{record, switch, TeamState};

pub(crate) const EVENT: &str = "team:status";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum State {
    Off,
    NotConnected,
    Connected,
    Lost,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    Connect,
    SignIn,
    SigningIn,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Line {
    SignInAgain,
    NotLetIn,
    CannotReach,
    AccessEnded,
}

impl From<Case> for Line {
    fn from(c: Case) -> Line {
        match c {
            Case::NotLetIn => Line::NotLetIn,
            Case::CannotReach => Line::CannotReach,
            Case::AccessEnded => Line::AccessEnded,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TeamView {
    pub state: State,
    pub action: Option<Action>,
    pub account: Option<String>,
    pub storage: Option<String>,
    pub line: Option<Line>,
    pub problem: Option<String>,
    pub new_meetings: Option<file::NewMeetings>,
    pub can_disconnect: bool,
}

impl TeamView {
    /// Shows nothing about teams anywhere.
    pub(crate) fn off() -> TeamView {
        TeamView { state: State::Off, action: None, account: None, storage: None, line: None, problem: None, new_meetings: None, can_disconnect: false }
    }
}

pub(crate) fn view_for(direct: bool, on: bool, file: Option<Result<TeamFile, String>>, rec: &Record, sign_in: &Status, last_error: Option<&str>) -> TeamView {
    if !direct || !on {
        return TeamView::off();
    }
    let settled = !matches!(sign_in, Status::SigningIn | Status::Loading);
    let mut view = TeamView::off();
    match file {
        None => {
            view.state = State::NotConnected;
            view.action = Some(Action::Connect);
            view.can_disconnect = matches!(sign_in, Status::SignedIn { .. });
        }
        Some(Err(problem)) => {
            view.state = State::NotConnected;
            view.action = Some(Action::Connect);
            view.problem = Some(problem);
            view.can_disconnect = settled;
        }
        Some(Ok(f)) => {
            view.storage = Some(f.account.clone());
            view.can_disconnect = settled;
            let signed_out = |view: &mut TeamView| {
                if rec.signed_in {
                    view.state = State::Lost;
                    view.line = Some(Line::SignInAgain);
                } else {
                    view.state = State::NotConnected;
                }
                view.action = match sign_in {
                    Status::SigningIn => Some(Action::SigningIn),
                    Status::Loading => None,
                    _ => Some(Action::SignIn),
                };
            };
            match sign_in {
                Status::SignedIn { email, .. } => {
                    view.account = Some(email.clone());
                    match rec.case {
                        Some(case) => {
                            view.state = State::Lost;
                            view.line = Some(case.into());
                        }
                        None => {
                            view.state = State::Connected;
                            view.new_meetings = Some(f.new_meetings);
                        }
                    }
                }
                Status::NeedsSignIn { .. } => {
                    view.state = State::Lost;
                    view.action = Some(Action::SignIn);
                    view.line = Some(Line::SignInAgain);
                }
                _ => signed_out(&mut view),
            }
            if view.action == Some(Action::SignIn) {
                view.problem = last_error.map(String::from);
            }
        }
    }
    view
}

/// Everything the part and the connection read, read once.
pub(crate) struct Parts {
    pub direct: bool,
    pub on: bool,
    pub file: Option<Result<TeamFile, String>>,
    pub rec: Record,
    pub sign_in: Status,
    pub last_error: Option<String>,
}

/// Reads nothing in server mode or with team meetings off.
pub(super) fn parts(app: &AppHandle) -> Parts {
    let direct = direct_mode::on();
    let on = direct && switch::on(app);
    let dir = app.path().app_data_dir().ok();
    let (file, rec) = match (&dir, on) {
        (Some(d), true) => (file::read(Some(d.clone())), record::load(d)),
        _ => (None, Record::default()),
    };
    let (sign_in, last_error) = {
        let team = app.state::<TeamState>();
        let i = lock(&team.inner);
        (i.status(), i.last_error())
    };
    Parts { direct, on, file, rec, sign_in, last_error }
}

pub(crate) fn current(app: &AppHandle) -> TeamView {
    let p = parts(app);
    view_for(p.direct, p.on, p.file, &p.rec, &p.sign_in, p.last_error.as_deref())
}

/// Sends the part's current view to the main window.
pub(crate) fn announce(app: &AppHandle) {
    if direct_mode::on() {
        let _ = app.emit_to(crate::panel::MAIN_LABEL, EVENT, current(app));
    }
    crate::index::team_follow(app);
}
