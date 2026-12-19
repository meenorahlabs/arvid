//! The sign-in: a Google account (server mode: the build's own domain, so the design-spec service knows who decides) or, in
//! Direct mode, the company's Google or Microsoft account (`setup.rs`). Shape copied from `calendar/`: a `LoginState`
//! managed by Tauri; every keychain and network call on a thread or on the
//! runtime's blocking pool, never on the main thread, never under the lock;
//! every status change emitted to main as `login:status`. The ID token and its
//! expiry live in memory only (`LoginInner::id_token`); the refresh token lives
//! in the keychain only (`secrets.rs`) and is read when a refresh is needed
//! (`refresh.rs`). The webview gets a name and an email, never a token
//! (`status.rs`). `setup.rs` is which provider the sign-in uses (the setup files choose it in Direct mode); `load.rs` is the launch-time keychain read and `sign_in.rs`
//! the sign-in thread. The spec module reaches the service through
//! `spec_fetch` (`spec_commands.rs`, `fetch.rs`). `spec_address.rs` names the one hosted spec service `spec_fetch` may reach besides loopback, loaded at launch. Nothing else in Arvid reads this state, and
//! the calendar's connection is untouched by it: neither feature revokes at
//! Google, because a Google revoke is project-wide. `gate.rs` serialises every keychain write and delete (Entra
//! rotates the refresh token on each refresh); `../microsoft.rs` is Entra's side and `../setup_import.rs` imports the
//! setup files. In Direct mode (`direct_mode.rs`) the same sign-in also asks for
//! `cloud-platform`, keeps its refresh token under its own keychain account, and `access.rs` turns that token into
//! the Vertex access tokens Rust needs; in server mode none of that runs.

#![cfg_attr(any(not(any(target_os = "macos", target_os = "windows")), not(feature = "full")), allow(dead_code, unused_imports))]

pub(crate) mod access;
pub(crate) mod browser;
mod commands;
#[cfg(feature = "full")]
mod fetch;
mod gate;
mod load;
mod platform;
mod refresh;
mod secrets;
pub(crate) mod setup;
mod sign_in;
#[cfg(feature = "full")]
mod spec_address;
#[cfg(feature = "full")]
mod spec_commands;
mod owner;
mod status;

use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

pub(crate) use owner::{owner_now, Owner};
pub(crate) use status::Status;

// A glob, not a name list: `generate_handler!` also needs each command's `__cmd__…` companion.
pub use commands::*;
pub use load::start;
pub(crate) use load::reload_under;
// What the Arvid account's import and start read and write (`secrets` is private).
pub(crate) use secrets::{delete_account, read_account, write_account, StoredAccount};
// What the team sign-in keeps in its own item.
pub(crate) use secrets::{delete_team, read_team, write_team, StoredLogin};
#[cfg(test)]
pub(crate) use secrets::{ACCOUNT, ACCOUNT_ARVID, ACCOUNT_DIRECT, ACCOUNT_MICROSOFT, ACCOUNT_SERVER_MICROSOFT, TEAM_ACCOUNT};
// What the AI seam asks of the sign-in: a Vertex token, the scope-failure mark, and the row's status.
pub(crate) use access::{access_token, mark_needs_sign_in, AccessDenied, Issued};
#[cfg(feature = "full")]
pub use spec_commands::*;

/// What a keychain call or a refresh says when no setup is in force.
pub(crate) const NO_SETUP: &str = "Import the setup files first";
pub const STATUS_EVENT: &str = "login:status";
/// Refresh the ID token when it expires within this (the last 300 s of a 3600 s token). Login's own; the calendar's lives in its `sync`.
pub const REFRESH_MARGIN: i64 = 300;

#[derive(Default)]
pub(crate) struct LoginInner {
    /// Which provider, client, endpoints and pin the sign-in uses (`setup.rs`); `None` while there is nothing to sign in with.
    pub setup: Option<setup::LoginSetup>,
    /// What the Settings row shows of the setup: nothing, why the files are refused, or where meetings will go.
    pub setup_view: setup::SetupView,
    pub status: Status,
    /// Whose meeting it is: derived from the ID token at sign-in (`owner.rs`); given only through `owner_now`.
    pub owner: Option<owner::Owner>,
    /// (ID token, expires_at unix, from the token's own `exp`). Memory only.
    pub id_token: Option<(String, i64)>,
    /// The access tokens (Direct mode, `access.rs`), one slot per resource (`access::Resource`), each with the email
    /// it was issued under. Memory only.
    pub access: [Option<access::AccessToken>; 2],
    /// Counts sign-in outcomes (`apply_sign_in` bumps it on every one): a refresh or a scope failure that began under
    /// an earlier sign-in is not allowed to touch this one, even as the same email. Memory only.
    pub session: u64,
    /// Counts the sign-ins that were SAVED, one count per provider (the keychain item is per provider): only
    /// `gate::persist_sign_in` with an `Ok` outcome moves the count of the provider it wrote, nothing else, not even a
    /// setup swap. A delete decided before a sign-in of the same provider was saved must not remove that item
    /// (`gate::delete`); another provider's sign-in does not touch it. Memory only.
    pub persisted: [u64; 2],
    /// Keychain deletes decided (a sign-out, a dead session: `doomed()` bumps it under this lock) and not yet finished
    /// (`gate::delete` lowers it, done or skipped, success or error). The import refuses while it is above zero: a
    /// launch read of the new setup must not find the item that delete is about to remove. Memory only.
    pub pending_deletes: u32,
    pub last_error: Option<String>,
    /// The hosted spec service (`spec_address.rs`), loaded at launch on every platform; `spec_fetch` checks addresses against it.
    #[cfg(feature = "full")]
    pub spec_hosts: spec_address::SpecHosts,
}

impl LoginInner {
    /// The provider of the setup in force, for the keychain account.
    pub(crate) fn provider(&self) -> Option<setup::LoginProvider> {
        self.setup.as_ref().map(|s| s.provider)
    }

    /// The count of saved sign-ins of one provider (`persisted`).
    pub(crate) fn persisted_of(&self, p: setup::LoginProvider) -> u64 {
        self.persisted[p as usize]
    }

    pub(crate) fn bump_persisted(&mut self, p: setup::LoginProvider) {
        let n = &mut self.persisted[p as usize];
        *n = n.wrapping_add(1);
    }
}

impl std::fmt::Debug for LoginInner {
    /// The live ID token and the access token never print.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut d = f.debug_struct("LoginInner");
        d.field("setup", &self.setup);
        d.field("setup_view", &self.setup_view);
        d.field("status", &self.status);
        d.field("owner", &self.owner);
        d.field("id_token", &self.id_token.as_ref().map(|(_, exp)| ("<redacted>", exp)));
        d.field("access", &self.access);
        d.field("session", &self.session);
        d.field("persisted", &self.persisted);
        d.field("pending_deletes", &self.pending_deletes);
        d.field("last_error", &self.last_error);
        #[cfg(feature = "full")]
        d.field("spec_hosts", &self.spec_hosts);
        d.finish()
    }
}

pub struct LoginState {
    pub(crate) inner: Mutex<LoginInner>,
    /// `login_cancel` (and a sign-out while signing in) sets it; the sign-in thread sees it within 200 ms.
    pub(crate) cancel: AtomicBool,
    /// One access-token refresh at a time (`access.rs`).
    pub(crate) access_gate: access::Gate,
    /// Every keychain write and delete of the login item, one at a time (`gate.rs`). Std lock: never held across an `.await`.
    pub(crate) secrets_gate: Mutex<()>,
    /// One browser sign-in at a time, across the AI sign-in and the team sign-in (`browser.rs`).
    pub(crate) browser: browser::BrowserSlot,
}

impl LoginState {
    pub fn new() -> Self {
        Self { inner: Mutex::new(LoginInner::default()), cancel: AtomicBool::new(false), access_gate: access::Gate::default(), secrets_gate: Mutex::new(()), browser: browser::BrowserSlot::default() }
    }
}

impl Default for LoginState {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_never_prints_the_id_token() {
        let i = LoginInner { id_token: Some(("s3cret-id".into(), 5)), ..LoginInner::default() };
        let shown = format!("{i:?}");
        assert!(!shown.contains("s3cret-id") && shown.contains("<redacted>"), "{shown}");
    }

    #[test]
    fn debug_never_prints_the_access_token() {
        let i = LoginInner { access: [Some(access::AccessToken { token: "s3cret-ai".into(), expires_at: 5, email: "t@x".into() }), Some(access::AccessToken { token: "s3cret-at".into(), expires_at: 5, email: "t@x".into() })], ..LoginInner::default() };
        let shown = format!("{i:?}");
        assert!(!shown.contains("s3cret-ai") && !shown.contains("s3cret-at") && shown.contains("<redacted>"), "{shown}");
    }
}
