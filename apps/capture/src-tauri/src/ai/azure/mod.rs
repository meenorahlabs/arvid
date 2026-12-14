//! Azure AI as a vendor. `rest.rs` is the chat call behind summaries and photo descriptions: the request, the answer
//! and the error classes. `live.rs` and `live_wire.rs` are the live transcriber over Voice Live. The endpoint in
//! `ai.json` is the host the bearer token goes to, so `config.rs` accepts only `https://<name>.services.ai.azure.com`.

pub(crate) mod live;
mod live_wire;
pub(crate) mod rest;

pub(crate) use live::start as start_live;
pub(crate) use live_wire::languages as live_languages;
pub(crate) use rest::{generate, image_body, screenshot_body, text_body};

/// The one scope an Azure access token is asked for.
pub(crate) const SCOPE: &str = "https://cognitiveservices.azure.com/.default";
/// Where the Azure AI resource lives; the same rule as Terraform's validation and Google's eu-only rule.
pub(crate) const REGION: &str = "swedencentral";
/// The suffix every endpoint host ends with.
pub(crate) const HOST_SUFFIX: &str = ".services.ai.azure.com";
/// The path of the live socket on the same host.
pub(crate) const VOICE_LIVE_PATH: &str = "/voice-live/realtime";
/// The path of the chat call on the same host.
pub(crate) const CHAT_PATH: &str = "/openai/v1/chat/completions";
/// The Voice Live API version, and the session model the socket is opened with (it only carries the transcription;
/// nothing is ever asked of it).
pub(crate) const API_VERSION: &str = "2026-04-10";
pub(crate) const SESSION_MODEL: &str = "gpt-5.6-terra";
/// The model that transcribes each committed segment.
pub(crate) const TRANSCRIBE_MODEL: &str = "mai-transcribe-2";
/// What the person reads when a side is down for a reason that is not the sign-in.
pub(crate) const LOST_REASON: &str = "Lost the connection to Azure. Trying again";
pub(crate) const GAVE_UP_REASON: &str = "Could not reconnect to Azure. Stop and start the meeting again";
/// The sentence for a file that names no voice endpoint; the same words `status_of` gives, which the webview maps.
pub(crate) const NO_VOICE_ENDPOINT: &str = "no Azure voice endpoint (voiceLive.endpoint)";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Config {
    /// `<name>.services.ai.azure.com`, no scheme and no path.
    pub host: String,
    pub region: String,
    pub chat_deployment: Option<String>,
    pub voice_live_url: Option<String>,
    pub phrase_list: Vec<String>,
}

impl Config {
    /// The chat deployment a summary or a description goes to, or why there is none.
    pub(crate) fn chat_model(&self) -> Result<&str, Error> {
        self.chat_deployment.as_deref().ok_or(Error::NoChatModel)
    }
}

/// Why an Azure job failed. Every message is Azure's own wording; none carries a token or a piece of the transcript.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Error {
    /// `ai.json` names no chat deployment: nothing is asked, no token either.
    NoChatModel,
    /// The Microsoft sign-in could not be reached for a token.
    Offline,
    /// A 403: the person may not use the resource.
    NoAccess { host: String },
    /// A 404: the deployment is not on the resource.
    NotDeployed { deployment: String },
    /// A 401 that a forced refresh did not cure.
    Unauthorized,
    /// The content filter or a refusal; the word says which.
    Blocked(String),
    Empty,
    BadAnswer,
    /// Any other status, with Azure's `error.code` if it sent one.
    Http(u16, String),
    Timeout,
    Network,
    /// A 404 on the live socket: the voice service is not at that host.
    VoiceNotFound { host: String },
    /// A 429 on the live socket: too many new sessions in a minute.
    TooManySessions,
    /// The live session was refused at setup; Azure's `error.code` word, or `session` when it did not set up as asked.
    LiveRefused(String),
}

impl Error {
    pub(crate) fn message(&self) -> String {
        match self {
            Error::NoChatModel => "No chat model in the setup files".into(),
            Error::Offline => "Microsoft sign-in could not be reached".into(),
            Error::NoAccess { host } => format!("No Azure AI access at {host}"),
            Error::NotDeployed { deployment } => format!("The chat model {deployment} is not deployed on Azure"),
            Error::Unauthorized => "Azure did not accept the sign-in. Sign in again in Settings".into(),
            Error::Blocked(why) => format!("Azure blocked the answer ({why})"),
            Error::Empty => "Azure returned no text".into(),
            Error::BadAnswer => "Azure's answer could not be read".into(),
            Error::Http(s, code) if code.is_empty() => format!("Azure answered {s}"),
            Error::Http(s, code) => format!("Azure answered {s} ({code})"),
            Error::Timeout => "Azure did not answer in time".into(),
            Error::Network => "Azure could not be reached".into(),
            Error::VoiceNotFound { host } => format!("No Azure voice service at {host}"),
            Error::TooManySessions => "Azure has too many new live sessions just now. Try again in a minute".into(),
            Error::LiveRefused(code) if code.is_empty() => "Azure refused the live connection".into(),
            Error::LiveRefused(code) => format!("Azure refused the live connection ({code})"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::commands;
    use crate::ai::AiError;
    use crate::login::AccessDenied;

    /// A number for every kind of error, by a `match` with no catch-all: a new kind does not compile until it has one
    /// here, and `KINDS` and `samples` must then cover it.
    fn slot(e: &Error) -> usize {
        match e {
            Error::NoChatModel => 0,
            Error::Offline => 1,
            Error::NoAccess { .. } => 2,
            Error::NotDeployed { .. } => 3,
            Error::Unauthorized => 4,
            Error::Blocked(_) => 5,
            Error::Empty => 6,
            Error::BadAnswer => 7,
            Error::Http(..) => 8,
            Error::Timeout => 9,
            Error::Network => 10,
            Error::VoiceNotFound { .. } => 11,
            Error::TooManySessions => 12,
            Error::LiveRefused(_) => 13,
        }
    }
    const KINDS: usize = 14;

    fn samples() -> Vec<Error> {
        vec![
            Error::NoChatModel,
            Error::Offline,
            Error::NoAccess { host: "acme-ai.services.ai.azure.com".into() },
            Error::NotDeployed { deployment: "gpt-acme".into() },
            Error::Unauthorized,
            Error::Blocked("content_filter".into()),
            Error::Empty,
            Error::BadAnswer,
            Error::Http(400, String::new()),
            Error::Http(400, "invalid_request".into()),
            Error::Timeout,
            Error::Network,
            Error::VoiceNotFound { host: "acme-ai.services.ai.azure.com".into() },
            Error::TooManySessions,
            Error::LiveRefused(String::new()),
            Error::LiveRefused("session".into()),
        ]
    }

    #[test]
    fn every_kind_of_azure_error_has_a_sample() {
        let mut seen: Vec<usize> = samples().iter().map(slot).collect();
        seen.sort_unstable();
        seen.dedup();
        assert_eq!(seen, (0..KINDS).collect::<Vec<_>>());
    }

    /// The two vendors' sentences stay apart: nothing an Azure job can say names Google.
    #[test]
    fn no_azure_message_names_google_or_vertex() {
        let mut said: Vec<String> = samples().iter().map(|e| AiError::Azure(e.clone()).message()).collect();
        for d in [AccessDenied::DirectOff, AccessDenied::NotSignedIn, AccessDenied::NeedsSignIn] {
            said.push(AiError::Access(d).message());
        }
        said.push(AiError::Config(crate::ai::config::ConfigError::Invalid(NO_VOICE_ENDPOINT.into())).message());
        for refusal in ["There is no image to describe", "The photo is too large", "That kind of file cannot be described"] {
            said.push(AiError::BadRequest(refusal.into()).message());
        }
        said.push(commands::DIRECT_OFF.into());
        said.push(commands::SIGN_IN_REASON.into());
        said.push(LOST_REASON.into());
        said.push(GAVE_UP_REASON.into());
        for m in said {
            let m = m.to_lowercase();
            assert!(!m.contains("google") && !m.contains("vertex"), "{m}");
        }
    }

    #[test]
    fn no_chat_deployment_is_a_plain_sentence() {
        let mut c = Config { host: "acme-ai.services.ai.azure.com".into(), region: REGION.into(), chat_deployment: None, voice_live_url: None, phrase_list: vec![] };
        assert_eq!(c.chat_model(), Err(Error::NoChatModel));
        assert_eq!(Error::NoChatModel.message(), "No chat model in the setup files");
        c.chat_deployment = Some("gpt-acme".into());
        assert_eq!(c.chat_model(), Ok("gpt-acme"));
    }
}
