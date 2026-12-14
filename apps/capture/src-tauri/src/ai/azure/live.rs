//! Azure's live transcriber: opening a Voice Live session and Start.
//!
//! - Connect (`open_session`): `wss://<name>.services.ai.azure.com/voice-live/realtime?api-version=…&model=…`, a bearer
//!   token that is always a forced refresh (an Entra token lives 60 to 90 minutes and a session 55, so a cached one
//!   could die inside the next session), then `session.update`, then up to `SETUP_TIMEOUT` for `session.updated`. An
//!   `error` before it is a refusal with Azure's `error.code` only; a `session.updated` that does not say turn
//!   detection is off and the transcription model is ours is a refusal too (`live_wire::setup_reply`), because
//!   otherwise the session model would answer every turn. A refusal of the upgrade is classified like the chat call:
//!   401 gets one forced refresh and one retry, 403 names the host and leaves the sign-in alone, 404 and 429 have
//!   their own sentences, anything else is the status and `error.code`.
//! - The sign-in is not an Azure matter: a token that is not there (`NotSignedIn`, `NeedsSignIn`) comes back as it
//!   is, so the owner waits for the sign-in; only "could not be reached" gets Azure's words.
//! - Start (`start`) refuses a file with no voice endpoint before any token, then is the shared `live::start`: it
//!   forces one refresh, opens every side at once and fails as a whole if any side does.
//! - The rules are the relay's flush (350 ms of quiet or 10 s of speech, then `commit`), a rotation at 55 minutes
//!   (the session cap is 60) and, because with turn detection off Azure keeps quiet audio until the next commit, a
//!   `clear` after 10 s of quiet with no speech. Azure answers only after a pause, so the watchdog counts its 30 s
//!   from the first speech after the last message (`Rules::watchdog_from_onset`), not from the message.
//!
//! Nothing here logs a token or a word of the transcript.

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use tokio::time::timeout;

use super::live_wire::{audio_frame, clear_frame, commit_frame, parse, session_update, setup_reply, Setup};
use super::rest::{classify, Failure};
use super::{Config, Error, API_VERSION, GAVE_UP_REASON, LOST_REASON, NO_VOICE_ENDPOINT, SESSION_MODEL};
use crate::ai::config::ConfigError;
use crate::ai::live::{self, Emit, LegRequest, LiveHandle, LiveTokens, LiveVendor, ServerMsg, Tracer};
use crate::ai::live_machine::{Ms, Rules};
use crate::ai::live_socket::{Dial, DialError, Inbound, Opened, WsSink, WsStream};
use crate::ai::AiError;
use crate::login::{AccessDenied, Issued};

/// A session is replaced at 55 minutes; Azure ends one at 60.
const MAX_STREAM_AGE: Ms = 55 * 60 * 1000;
/// Quiet after which the audio Azure holds is thrown away.
const IDLE_DISCARD: Ms = 10_000;
/// How long the dial, and then the setup frame's send, may each take.
pub(super) const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a new session may take to answer `session.updated`.
pub(super) const SETUP_TIMEOUT: Duration = Duration::from_secs(10);

impl LiveVendor for Config {
    fn open<D: Dial, K: LiveTokens>(&self, dial: &D, tokens: &K, lang: &str) -> impl Future<Output = Result<Opened<D>, AiError>> + Send {
        open_session(dial, tokens, self, lang)
    }

    fn audio_frame(&self, pcm: &[i16]) -> String {
        audio_frame(pcm)
    }

    fn flush_frame(&self) -> String {
        commit_frame()
    }

    fn discard_frame(&self) -> Option<String> {
        Some(clear_frame())
    }

    fn parse(&self, raw: &str) -> ServerMsg {
        parse(raw)
    }

    fn rules(&self) -> Rules {
        Rules { max_stream_age: MAX_STREAM_AGE, idle_discard: Some(IDLE_DISCARD), watchdog_from_onset: true }
    }

    fn lost_reason(&self) -> &'static str {
        LOST_REASON
    }

    fn gave_up_reason(&self) -> &'static str {
        GAVE_UP_REASON
    }
}

/// The socket's address, or why the file cannot open one.
fn url(cfg: &Config) -> Result<String, AiError> {
    let base = cfg.voice_live_url.as_deref().ok_or_else(|| AiError::Config(ConfigError::Invalid(NO_VOICE_ENDPOINT.into())))?;
    Ok(format!("{base}?api-version={API_VERSION}&model={SESSION_MODEL}"))
}

/// A token for a connect. Only "could not be reached" has Azure's words; a missing sign-in stays what it is, so the
/// owner waits for it.
async fn token<K: LiveTokens>(tokens: &K, force: bool) -> Result<Issued, AiError> {
    tokens.token(force).await.map_err(offline_for_azure)
}

fn offline_for_azure(d: AccessDenied) -> AiError {
    match d {
        AccessDenied::Offline(_) => AiError::Azure(Error::Offline),
        d => AiError::Access(d),
    }
}

/// The error for an upgrade that was refused.
fn refusal(status: u16, body: &str, cfg: &Config) -> AiError {
    AiError::Azure(match classify(status, body) {
        Failure::Unauthorized => Error::Unauthorized,
        Failure::Permission => Error::NoAccess { host: cfg.host.clone() },
        Failure::NotFound => Error::VoiceNotFound { host: cfg.host.clone() },
        Failure::Retryable if status == 429 => Error::TooManySessions,
        Failure::Retryable => Error::Http(status, String::new()),
        Failure::ContentFilter => Error::Http(status, "content_filter".into()),
        Failure::Other(s, code) => Error::Http(s, code),
    })
}

/// What ended the wait for `session.updated`.
enum SetupEnd {
    Refused(String),
    /// A policy close, with no word to show.
    Policy,
    Dead,
}

/// One connect: a forced token, the upgrade (with the 401 rule), the setup, and the wait for `session.updated`.
pub(super) async fn open_session<D: Dial, K: LiveTokens>(dial: &D, tokens: &K, cfg: &Config, lang: &str) -> Result<Opened<D>, AiError> {
    let url = url(cfg)?;
    let mut issued = token(tokens, true).await?;
    let mut refreshed = false;
    let (mut sink, mut stream) = loop {
        // The dial has no limit of its own (TCP, TLS and the upgrade), so a middlebox that never answers would hold a
        // Start for ever and leave a reconnect "connecting" with no backoff.
        match timeout(CONNECT_TIMEOUT, dial.dial(&url, &issued.token)).await.map_err(|_| AiError::Azure(Error::Timeout))? {
            Ok(pair) => break pair,
            Err(DialError::Failed) => return Err(AiError::Azure(Error::Network)),
            Err(DialError::Refused { status, body }) => match classify(status, &body) {
                Failure::Unauthorized if !refreshed => {
                    refreshed = true;
                    issued = token(tokens, true).await?;
                }
                _ => return Err(refusal(status, &body, cfg)),
            },
        }
    };
    match timeout(CONNECT_TIMEOUT, sink.send(session_update(lang, &cfg.phrase_list))).await {
        Ok(Ok(())) => {}
        Ok(Err(_)) => return Err(AiError::Azure(Error::Network)),
        Err(_) => return Err(AiError::Azure(Error::Timeout)),
    }
    let waited = timeout(SETUP_TIMEOUT, async {
        loop {
            match stream.next().await {
                Some(Ok(Inbound::Text(raw))) => match setup_reply(&raw) {
                    Setup::Ready => return Ok(()),
                    Setup::Refused(code) => return Err(SetupEnd::Refused(code)),
                    Setup::Waiting => {}
                },
                Some(Ok(Inbound::Close { code: Some(1008), .. })) => return Err(SetupEnd::Policy),
                Some(Ok(Inbound::Close { .. })) | Some(Err(_)) | None => return Err(SetupEnd::Dead),
            }
        }
    })
    .await;
    match waited {
        Ok(Ok(())) => Ok(Opened { sink, stream }),
        Ok(Err(SetupEnd::Refused(code))) => Err(AiError::Azure(Error::LiveRefused(code))),
        Ok(Err(SetupEnd::Policy)) => Err(AiError::Azure(Error::LiveRefused(String::new()))),
        Ok(Err(SetupEnd::Dead)) => Err(AiError::Azure(Error::Network)),
        Err(_) => Err(AiError::Azure(Error::Timeout)),
    }
}

/// Opens every side, forcing one token refresh first. Fails as a whole if any side fails. A file with no voice
/// endpoint is refused before any token is asked for.
pub(crate) async fn start<D: Dial, K: LiveTokens>(
    dial: Arc<D>,
    tokens: Arc<K>,
    cfg: Config,
    legs: &[LegRequest],
    emit: Arc<dyn Emit>,
    trace: Tracer,
) -> Result<LiveHandle, AiError> {
    url(&cfg)?;
    live::start(cfg, dial, tokens, legs, emit, trace).await.map_err(|e| match e {
        AiError::Access(d @ AccessDenied::Offline(_)) => offline_for_azure(d),
        e => e,
    })
}

#[cfg(test)]
mod tests;
