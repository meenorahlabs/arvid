//! The one door from the rest of Arvid into the team part: who may call a team command, what the connection is now,
//! its Storage token, whether a refusal is recorded, and the report of a storage answer. Code outside `team/` names
//! nothing else of the team folder.

use tauri::{AppHandle, Manager};

use crate::calendar::now_unix;
use crate::direct_mode;
use crate::login::access::{Issued, StorageDenied};
use crate::login::Status;

use super::file::TeamFile;
use super::refusal::{after, Answer, Case, Record};
use super::status::{self, State};
use super::{record, switch, token};

/// Who may call a team command at all, asked before anything is read: server mode is off, and only the main window
/// reaches the team part (Arvid's commands are open to every window).
pub(crate) fn allowed(direct: bool, label: &str) -> Result<(), &'static str> {
    if !direct {
        return Err("off");
    }
    if label != crate::panel::MAIN_LABEL {
        return Err("wrong_window");
    }
    Ok(())
}

/// Where the team's meetings go and who the team sign-in is: the storage account and container from the team file; the
/// name and email from the team sign-in, only while it is signed in.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Here {
    pub account: String,
    pub container: String,
    pub name: Option<String>,
    pub email: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Conn {
    Off,
    NotConnected,
    Connected(Here),
    Lost(Here),
}

/// The connection as the Settings part shows it: the same state, worked out from `view_for`, so the two never disagree.
pub(crate) fn conn_of(direct: bool, on: bool, file: Option<Result<TeamFile, String>>, rec: &Record, sign_in: &Status) -> Conn {
    let state = status::view_for(direct, on, file.clone(), rec, sign_in, None).state;
    let here = || match &file {
        Some(Ok(f)) => {
            let (name, email) = match sign_in {
                Status::SignedIn { name, email } => (Some(name.clone()), Some(email.clone())),
                _ => (None, None),
            };
            Some(Here { account: f.account.clone(), container: f.container.clone(), name, email })
        }
        _ => None,
    };
    match state {
        State::Off => Conn::Off,
        State::NotConnected => Conn::NotConnected,
        State::Connected => here().map_or(Conn::NotConnected, Conn::Connected),
        State::Lost => here().map_or(Conn::NotConnected, Conn::Lost),
    }
}

/// The connection now. Reads nothing in server mode or with team meetings off.
pub(crate) fn now(app: &AppHandle) -> Conn {
    let p = status::parts(app);
    conn_of(p.direct, p.on, p.file, &p.rec, &p.sign_in)
}

/// The team's Storage token; an answer that says "sign in again" has already ended the team sign-in.
pub(crate) async fn token(app: &AppHandle, force: bool) -> Result<Issued, StorageDenied> {
    token::storage_token(app, force).await
}

/// Whether a refusal is recorded, so the next pass starts with a fresh token.
pub(crate) fn refused_before(app: &AppHandle) -> bool {
    if !direct_mode::on() || !switch::on(app) {
        return false;
    }
    match app.path().app_data_dir() {
        Ok(dir) => record::load(&dir).case.is_some(),
        Err(_) => false,
    }
}

/// Whether the state file says access has ended. False in server mode or with team meetings off, before the file is
/// read.
pub(crate) fn ended(app: &AppHandle) -> bool {
    if !direct_mode::on() || !switch::on(app) {
        return false;
    }
    match app.path().app_data_dir() {
        Ok(dir) => record::load(&dir).case == Some(Case::AccessEnded),
        Err(_) => false,
    }
}

/// What the storage answered: updates the state file and, when it changed, tells the window.
pub(crate) fn report(app: &AppHandle, answer: Answer) {
    if !direct_mode::on() {
        return;
    }
    let Ok(dir) = app.path().app_data_dir() else { return };
    let now_ms = now_unix().saturating_mul(1000);
    if record::update(&dir, |r| *r = after(r.clone(), answer, now_ms)) {
        status::announce(app);
    }
}
