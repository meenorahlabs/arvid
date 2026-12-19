//! The team's Storage token: the team item's refresh token turned into a one-hour token for the team's storage, through
//! the login's Storage path (`access::storage_with`) and the team's own state and gate. A session-ending answer ends the
//! team sign-in here (`settle`), so the part says "Sign in again" instead of staying connected; the AI sign-in is never
//! touched.

use std::sync::Mutex;

use tauri::{AppHandle, Manager};

use crate::calendar::{lock, now_unix};
use crate::direct_mode;
use crate::login::access::{self, AccessSource, AccessToken, Issued, Resource, StorageDenied, STORAGE_SCOPE};
use crate::login::{LoginState, Status, StoredLogin};
use crate::oauth::{self, AuthError, IdClaims, Tokens};

use super::file::TeamFile;
use super::sign_in::{accept_team, config, end_session, save_rotated, Keychain, TeamStore, ENDED_REASON};
use super::{TeamInner, TeamState};

/// What a refused token means for the team part.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Outcome {
    /// The session is over: the person signs in again.
    SignInAgain,
    /// The provider said no to this request: the part says it cannot reach the storage.
    CannotReach,
    /// A transient failure.
    Blip,
    /// There is no team sign-in to ask with.
    NotSignedIn,
}

/// One meaning per answer. Nothing here looks at a provider's code number.
pub(crate) fn outcome(d: &StorageDenied) -> Outcome {
    match d {
        StorageDenied::Ended(_) => Outcome::SignInAgain,
        StorageDenied::Refused(_) => Outcome::CannotReach,
        StorageDenied::Offline(_) => Outcome::Blip,
        StorageDenied::NotSignedIn | StorageDenied::NotMicrosoft | StorageDenied::DirectOff => Outcome::NotSignedIn,
    }
}

/// An answer that says "sign in again" ends the team sign-in that asked (`session`); every answer is passed on as it came.
pub(crate) fn settle(got: Result<Issued, StorageDenied>, session: u64, gate: &Mutex<()>, inner: &Mutex<TeamInner>, store: &impl TeamStore) -> Result<Issued, StorageDenied> {
    if let Err(d) = &got {
        if outcome(d) == Outcome::SignInAgain {
            end_session(gate, inner, store, session);
        }
    }
    got
}

/// The login's Storage path, over the team's state and its own item.
struct TeamSource<'a, S: TeamStore> {
    app: &'a AppHandle,
    store: S,
    file: TeamFile,
}

impl<S: TeamStore> TeamSource<'_, S> {
    fn state(&self) -> &TeamState {
        self.app.state::<TeamState>().inner()
    }
}

impl<S: TeamStore> AccessSource for TeamSource<'_, S> {
    fn now(&self) -> i64 {
        now_unix()
    }
    fn current(&self, _r: Resource) -> (Status, Option<AccessToken>, u64) {
        let i = lock(&self.state().inner);
        (i.status.clone(), i.access.clone(), i.session)
    }
    fn drop_cache(&self, _r: Resource) {
        lock(&self.state().inner).access = None;
    }
    fn is_microsoft(&self) -> bool {
        true
    }
    async fn stored(&self) -> Result<Option<StoredLogin>, String> {
        self.store.read()
    }
    async fn refresh(&self, refresh_token: &str, _r: Resource) -> Result<Tokens, AuthError> {
        let (client, cfg) = config(&self.file).map_err(AuthError::ClientRejected)?;
        oauth::refresh_for_scope(&oauth::http_client(), &cfg, &client, refresh_token, STORAGE_SCOPE).await
    }
    fn accept(&self, claims: &IdClaims) -> Result<(String, String), String> {
        accept_team(claims, &self.file.tenant_id)
    }
    fn store(&self, email: &str, session: u64, _r: Resource, token: AccessToken) -> bool {
        let mut i = lock(&self.state().inner);
        match &i.status {
            Status::SignedIn { email: e, .. } if e == email && i.session == session => {
                i.access = Some(token);
                true
            }
            _ => false,
        }
    }
    async fn needs_sign_in(&self, _email: &str, session: u64, _reason: String) {
        let login = self.app.state::<LoginState>();
        end_session(&login.secrets_gate, &self.state().inner, &self.store, session);
    }
    fn set_last_error(&self, _email: &str, _msg: String) {}
    fn dead_reason(&self, _description: &str) -> String {
        ENDED_REASON.into()
    }
    async fn keep_refresh_token(&self, email: &str, session: u64, refresh_token: String) -> Result<(), String> {
        let login = self.app.state::<LoginState>();
        save_rotated(&login.secrets_gate, &self.state().inner, &self.store, session, email, &refresh_token).map(|_| ())
    }
}

/// A Storage token for the team's storage, or why not. Reads the team sign-in's `session` first, asks the Storage path,
/// then settles the answer with that session. On the blocking pool: the secrets gate is a std lock and the keychain may
/// wait on a prompt.
pub(crate) async fn storage_token(app: &AppHandle, force: bool) -> Result<Issued, StorageDenied> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(Ok(file)) = super::file::read(app.path().app_data_dir().ok()) else {
            return Err(StorageDenied::NotSignedIn);
        };
        let team = app.state::<TeamState>();
        let login = app.state::<LoginState>();
        let (session, before) = {
            let i = lock(&team.inner);
            (i.session, i.status())
        };
        let source = TeamSource { app: &app, store: Keychain, file };
        let got = tauri::async_runtime::block_on(access::storage_with(&source, &team.gate, direct_mode::on(), force));
        let got = settle(got, session, &login.secrets_gate, &team.inner, &Keychain);
        if lock(&team.inner).status() != before {
            super::status::announce(&app);
        }
        got
    })
    .await
    .unwrap_or(Err(StorageDenied::Offline("interrupted".into())))
}
