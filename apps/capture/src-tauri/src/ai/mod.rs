//! The AI seam (Direct mode): Arvid asks a vendor for its AI jobs itself instead of going through the hosted
//! server. Rust only: the webview calls the commands in `commands.rs` and never sees a token or a vendor.
//!
//! The jobs are the summary of a finished meeting, the description of a photo, the live transcriber (`live.rs` and
//! the vendor's own task) and, later, the file transcriber. `provider.rs` holds one `match` per job over the `Vendor` enum; `google/` is the
//! first vendor. A second vendor is a `Vendor` variant, a folder beside `google/` with its own request and
//! error rules, one arm per job in `provider.rs`, its own block in `ai.json` (`config.rs`) and its token source.
//! Nothing in JS changes.
//!
//! An Arvid account (`arvid.rs`) is the exception: its meeting runs on the account's own server, so it is a
//! `Vendor` variant whose three jobs answer a refusal without a call, and the webview asks `arvid_account_get` for
//! the server and key at each Start.
//!
//! Everything here is gated by `direct_mode::on()`: in the full build `ai_status_get` says "Direct mode is off",
//! the other commands refuse, and `ai.json` is never read. It is read lazily, by the first command that needs
//! it, and a changed file needs a restart (a file that is missing is looked for again).

pub(crate) mod commands;
pub(crate) mod arvid;
pub(crate) mod azure;
pub(crate) mod config;
pub(crate) mod google;
pub(crate) mod live;
mod live_io;
mod live_machine;
mod live_owner;
pub(crate) mod live_socket;
mod photo_up;
mod prompts;
pub(crate) mod provider;
mod rms;
pub(crate) mod storage_config;

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

pub use commands::*;
use config::{AiFile, ConfigError};
use provider::Vendor;

use crate::login::AccessDenied;

/// The managed state: `ai.json`, read on first use. A parsed file is kept, and so is a bad one (a changed file needs
/// a restart); a missing file is not, so adding it takes effect on the next ask.
#[derive(Default)]
pub struct AiState {
    file: Mutex<Option<Result<AiFile, ConfigError>>>,
    /// The running live transcriber, if any: one at a time, started and stopped one at a time.
    live: live::LiveSlot,
}

impl AiState {
    pub(crate) fn file(&self, app: &AppHandle) -> Result<AiFile, ConfigError> {
        self.file_with(|| config::load(app.path().app_data_dir().ok()))
    }

    pub(crate) fn vendor(&self, app: &AppHandle) -> Result<Vendor, ConfigError> {
        self.file(app).map(|f| f.vendor)
    }

    fn file_with(&self, load: impl FnOnce() -> Result<AiFile, ConfigError>) -> Result<AiFile, ConfigError> {
        let mut kept = crate::calendar::lock(&self.file);
        if let Some(r) = kept.as_ref() {
            return r.clone();
        }
        let r = load();
        if r != Err(ConfigError::Missing) {
            *kept = Some(r.clone());
        }
        r
    }

    /// Drops what was read, so the next ask reads `ai.json` again (after an import replaced it).
    pub(crate) fn forget(&self) {
        *crate::calendar::lock(&self.file) = None;
    }
}

/// One line of the transcript. `speaker` is "you" or "them" in a two-party meeting.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryLine {
    pub ts: String,
    pub text: String,
    #[serde(default)]
    pub speaker: Option<String>,
}

/// What the summary is written from. The meeting is two-party when any line is "them": the lines are then labelled
/// and the model is told so.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryRequest {
    pub lines: Vec<SummaryLine>,
    pub lang_name: String,
    #[serde(default)]
    pub topic: Option<String>,
}

/// What the picture is: a photo is described, a screenshot is read. Absent in the request means a photo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DescribeKind {
    #[default]
    Photo,
    Screenshot,
}

/// A photo or a screenshot (`kind`) and what may help to read it. There is deliberately no field for people: the description never names them.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DescribeRequest {
    pub image_base64: String,
    pub mime: String,
    pub lang_name: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub topic: Option<String>,
    #[serde(default)]
    pub transcript_tail: Vec<String>,
    #[serde(default)]
    pub kind: DescribeKind,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Description {
    pub text: String,
    /// For a JPEG photo on own-cloud Google: the words the looks said about which edge is up, joined with commas.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub up: Option<String>,
    /// For the same photo: which look the text is from, 1 to 3.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub look: Option<u8>,
}

/// Why a job failed. `message` is what the person reads; it never carries a token or a piece of the transcript.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum AiError {
    /// No token: Direct mode off, signed out, or the sign-in needs doing again.
    Access(AccessDenied),
    Config(ConfigError),
    /// The input was refused before any call.
    BadRequest(String),
    /// A 403 for permission: the person or the project may not use Vertex AI.
    NoVertexAccess { project: String },
    /// A 403 for scope: the sign-in went to "needs signing in again".
    ScopeRefused,
    ModelNotServed,
    /// An Azure job failed; the message is Azure's own wording.
    Azure(azure::Error),
    /// The live socket was closed at setup for a model it does not serve.
    LiveModelNotServed,
    /// The live socket was closed at setup for a reason that is none of the above; Google's status word, if it gave one.
    LiveRefused(String),
    /// A 401 that a forced refresh did not cure.
    Unauthorized,
    Blocked(String),
    Empty,
    BadAnswer,
    /// Any other status, with Google's own status word if it sent one.
    Http(u16, String),
    Timeout,
    Network,
}

impl AiError {
    pub(crate) fn message(&self) -> String {
        match self {
            AiError::Access(AccessDenied::DirectOff) => commands::DIRECT_OFF.into(),
            AiError::Access(AccessDenied::NotSignedIn) => commands::SIGN_IN_REASON.into(),
            AiError::Access(AccessDenied::NeedsSignIn) => "Sign in again in Settings to use AI".into(),
            AiError::Access(AccessDenied::Offline(_)) => "Google could not be reached".into(),
            AiError::Config(c) => c.reason(),
            AiError::BadRequest(m) => m.clone(),
            AiError::NoVertexAccess { project } => format!("No Vertex AI access on project {project}"),
            AiError::ScopeRefused => google::SCOPE_REASON.into(),
            AiError::ModelNotServed => "Model not served in eu".into(),
            AiError::Azure(e) => e.message(),
            AiError::LiveModelNotServed => "The live model is not served in eu".into(),
            AiError::LiveRefused(word) if word.is_empty() => "Google refused the live connection".into(),
            AiError::LiveRefused(word) => format!("Google refused the live connection ({word})"),
            AiError::Unauthorized => "Google did not accept the sign-in. Sign in again in Settings".into(),
            AiError::Blocked(why) => format!("Google blocked the answer ({why})"),
            AiError::Empty => "Google returned no text".into(),
            AiError::BadAnswer => "Google's answer could not be read".into(),
            AiError::Http(s, word) if word.is_empty() => format!("Google answered {s}"),
            AiError::Http(s, word) => format!("Google answered {s} ({word})"),
            AiError::Timeout => "Google did not answer in time".into(),
            AiError::Network => "Google could not be reached".into(),
        }
    }
}

impl From<AccessDenied> for AiError {
    fn from(d: AccessDenied) -> Self {
        AiError::Access(d)
    }
}

// A screenshot in own-cloud Arvid Open: the extract prompt copy, its digest, the kind, the cap, the budget.
#[cfg(test)]
mod screenshot_tests;

// A JPEG photo on own-cloud Google: the question after the prompt, and the "UP:" line that is read and removed.
#[cfg(test)]
mod photo_up_tests;

// The turned copy, the extra looks, their time limits and what the answer says about them.
#[cfg(test)]
mod photo_turn_tests;

// What the tests against the real services are told (the language) and what they keep (the text).
#[cfg(test)]
mod smoke;

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;
    use crate::ai::google;
    use crate::login::setup::LoginProvider;

    fn project() -> Result<AiFile, ConfigError> {
        Ok(AiFile { vendor: Vendor::Google(google::Config { project: "acme-ai-1".into() }), sign_in: Some(config::SignInChoice { provider: LoginProvider::Google, domain: None }), meeting_storage: None })
    }

    #[test]
    fn a_missing_file_is_read_again_but_a_parsed_or_a_bad_one_is_kept() {
        let calls = Cell::new(0);
        let state = AiState::default();
        let ask = |answer: Result<AiFile, ConfigError>| {
            let r = state.file_with(|| {
                calls.set(calls.get() + 1);
                answer
            });
            (r, calls.get())
        };
        assert_eq!(ask(Err(ConfigError::Missing)), (Err(ConfigError::Missing), 1));
        assert_eq!(ask(Err(ConfigError::Missing)), (Err(ConfigError::Missing), 2), "a missing file is not kept");
        assert_eq!(ask(project()), (project(), 3), "the file was added: the next ask sees it");
        assert_eq!(ask(Err(ConfigError::Missing)), (project(), 3), "a parsed file is kept");

        let (calls, bad) = (Cell::new(0), AiState::default());
        let invalid = || Err(ConfigError::Invalid("not valid JSON".into()));
        for _ in 0..2 {
            assert_eq!(bad.file_with(|| { calls.set(calls.get() + 1); invalid() }), invalid());
        }
        assert_eq!(calls.get(), 1, "a bad file is kept until restart");
    }

    /// After an import the next ask reads the new file.
    #[test]
    fn forgetting_makes_the_next_ask_read_the_file_again() {
        let state = AiState::default();
        let calls = Cell::new(0);
        let ask = || state.file_with(|| { calls.set(calls.get() + 1); project() });
        assert!(ask().is_ok() && ask().is_ok());
        assert_eq!(calls.get(), 1);
        state.forget();
        assert!(ask().is_ok());
        assert_eq!(calls.get(), 2);
        let bad = AiState::default();
        let _ = bad.file_with(|| Err(ConfigError::Invalid("x".into())));
        bad.forget();
        assert_eq!(bad.file_with(project), project(), "a bad file is forgotten too");
    }
}
