//! Team meetings: meetings a company keeps in its own storage. Open Arvid only; nothing here runs in server mode.
//!
//! The team sign-in is its own browser sign-in into the team file's directory (`sign_in.rs`), kept in its own keychain
//! item, with its own state here: `TeamInner` holds its status, the counter that tells one sign-in from the next and the
//! cached Storage token (memory only). `token.rs` turns the saved refresh token into that Storage token through the
//! login's Storage path, and a session-ending answer ends the team sign-in and nothing else.

use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

use crate::login::access::{self, AccessToken};
use crate::login::Status;

pub(crate) mod commands;
pub(crate) mod connection;
pub(crate) mod disconnect;
pub(crate) mod file;
pub(crate) mod link;
pub(crate) mod link_open;
pub(crate) mod record;
pub(crate) mod refusal;
pub(crate) mod sign_in;
pub(crate) mod status;
pub(crate) mod switch;
pub(crate) mod token;

pub use sign_in::start;

/// The team sign-in's state. Memory only; the refresh token lives in the keychain item.
pub struct TeamState {
    pub(crate) inner: Mutex<TeamInner>,
    /// One Storage-token refresh at a time (the login's gate, over the team's own state).
    pub(crate) gate: access::Gate,
    /// A Cancel clicked while the browser is open; the sign-in thread sees it within 200 ms.
    pub(crate) cancel: AtomicBool,
    /// A team link handed over from outside Arvid that the window has not taken yet (the newest only).
    pub(crate) link: Mutex<Option<String>>,
}

impl Default for TeamState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(TeamInner::default()),
            gate: access::Gate::default(),
            cancel: AtomicBool::new(false),
            link: Mutex::new(None),
        }
    }
}

#[derive(Default)]
pub(crate) struct TeamInner {
    pub(crate) status: Status,
    /// Counts sign-ins and sign-outs: an answer that began under an earlier one changes nothing.
    pub(crate) session: u64,
    /// The cached Storage token, with the email it was issued under.
    pub(crate) access: Option<AccessToken>,
    pub(crate) last_error: Option<String>,
}

impl TeamInner {
    #[cfg(test)]
    pub(crate) fn signed_in(name: &str, email: &str, session: u64) -> Self {
        Self { status: Status::SignedIn { name: name.into(), email: email.into() }, session, ..Self::default() }
    }

    #[cfg(test)]
    pub(crate) fn signing_in(session: u64) -> Self {
        Self { status: Status::SigningIn, session, ..Self::default() }
    }

    pub(crate) fn status(&self) -> Status {
        self.status.clone()
    }

    pub(crate) fn last_error(&self) -> Option<String> {
        self.last_error.clone()
    }
}

impl std::fmt::Debug for TeamInner {
    /// The cached token never prints.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TeamInner")
            .field("status", &self.status)
            .field("session", &self.session)
            .field("access", &self.access.as_ref().map(|_| "<redacted>"))
            .field("last_error", &self.last_error)
            .finish()
    }
}
