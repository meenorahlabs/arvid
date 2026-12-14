//! The webview's AI commands. The ones that start a job ask `direct_mode::on()` first: in the full build
//! `ai_status_get` answers "Direct mode is off" and the others refuse, and none of them reads `ai.json`. Errors go
//! back as the plain sentence in `AiError::message`, except the live start, which answers its own plain line by kind
//! (`live_start_message`) and writes the full message to stderr; no command logs a token, a transcript or a description.
//!
//! The live transcriber is three commands and an event: `ai_live_start({ legs: [{ leg, lang }] })` opens the sides,
//! `ai_live_audio` is called once per 100 ms parcel with the 3200 bytes as the raw body and the side in the `leg`
//! header (`invoke("ai_live_audio", bytes, { headers: { leg: "you" } })`), and `ai_live_stop` flushes and closes. What
//! the transcriber says arrives as the `ai:live` event, to the main window only (`live.rs`).

use std::sync::Arc;

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Listener, Manager};

use super::config::ConfigError;
use super::google::ReqwestTransport;
use super::live_socket::TungsteniteDial;
use super::live::{self, Active, AppEmit, Control, Leg, StartRequest};
use super::provider::{self, AppTokens, Vendor};
use super::{AiError, AiState, DescribeRequest, Description, SummaryRequest};
use crate::calendar::lock;
use crate::direct_mode;
use crate::login::{AccessDenied, LoginState, Status};

pub(crate) const DIRECT_OFF: &str = "Direct mode is off";
pub(crate) const SIGN_IN_REASON: &str = "Sign in in Settings to use AI";
pub(crate) const LIVE_START_BUSY: &str = "Google could not take the meeting right now. Try Start again.";
pub(crate) const LIVE_START_SETUP: &str = "Your company's Google setup does not let Arvid use AI. Ask your IT contact.";
pub(crate) const LIVE_START_AZURE_BUSY: &str = "Azure could not take the meeting right now. Try Start again.";
pub(crate) const LIVE_START_AZURE_SETUP: &str = "Your company's Azure setup does not let Arvid use AI. Ask your IT contact.";

/// `ready`: Direct mode is on, the person is signed in and the setup files are read and usable, or the setup is an
/// Arvid account (`account`: no sign-in is needed). Otherwise `reason` says what is missing.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AiStatus {
    pub ready: bool,
    pub reason: Option<String>,
    /// `true` only for an Arvid account setup: the meeting runs on the account's server (`arvid_account_get`).
    pub account: bool,
    /// Our codes for the languages the person's own cloud takes; `null` for an account and while nothing is ready.
    pub languages: Option<Vec<&'static str>>,
}

/// The pure half of `ai_status_get`. `load` is `ai.json`; it runs only when Direct mode is on and the status is
/// signed in, or `Unavailable` (an Arvid account has no sign-in, so its row is always `Unavailable`; the same status
/// is also a Google or Azure setup with a missing or wrong `oauth-clients.json`, which stays "Sign in in Settings").
/// The full build never reads the file.
pub(crate) fn status_of(direct: bool, login: &Status, load: impl FnOnce() -> Result<Vendor, ConfigError>) -> AiStatus {
    let not_ready = |why: String| AiStatus { ready: false, reason: Some(why), account: false, languages: None };
    if !direct {
        return not_ready(DIRECT_OFF.into());
    }
    match login {
        Status::SignedIn { .. } => {}
        // Its own small `match`, never the signed-in one below: only an account is ready here.
        Status::Unavailable => {
            return match load() {
                Ok(Vendor::Arvid(_)) => AiStatus { ready: true, reason: None, account: true, languages: None },
                Ok(Vendor::Google(_)) | Ok(Vendor::Azure(_)) | Err(_) => not_ready(SIGN_IN_REASON.into()),
            };
        }
        _ => return not_ready(SIGN_IN_REASON.into()),
    }
    match load() {
        Ok(Vendor::Google(_)) => AiStatus { ready: true, reason: None, account: false, languages: Some(super::google::live_languages()) },
        Ok(Vendor::Azure(c)) if c.voice_live_url.is_some() => {
            AiStatus { ready: true, reason: None, account: false, languages: Some(super::azure::live_languages()) }
        }
        // An account setup is never signed in; a signed-in row beside it is a leftover.
        Ok(Vendor::Arvid(_)) => not_ready("ai.json: an Arvid account has no sign-in. Import the setup file again".into()),
        // The chat deployment is not needed to start: without it the live text works, the summary and photo descriptions fail.
        Ok(Vendor::Azure(_)) => not_ready(ConfigError::Invalid(super::azure::NO_VOICE_ENDPOINT.into()).reason()),
        Err(e) => not_ready(e.reason()),
    }
}

/// The vendor for a job, or why not. Not in Direct mode: refused before `ai.json` is read.
pub(crate) fn vendor_for(direct: bool, load: impl FnOnce() -> Result<Vendor, ConfigError>) -> Result<Vendor, AiError> {
    if !direct {
        return Err(AiError::Access(AccessDenied::DirectOff));
    }
    load().map_err(AiError::Config)
}

/// What a failed live start tells the person: one plain line by kind, an answer that trying again may cure or a company
/// setup it will not. Every other kind keeps its own words.
pub(crate) fn live_start_message(e: &AiError) -> String {
    use super::azure::Error as Az;
    match e {
        AiError::Http(..) | AiError::LiveRefused(..) | AiError::Timeout | AiError::Network => LIVE_START_BUSY.into(),
        AiError::NoVertexAccess { .. } | AiError::ModelNotServed | AiError::LiveModelNotServed => LIVE_START_SETUP.into(),
        AiError::Azure(Az::Http(..) | Az::LiveRefused(..)) => LIVE_START_AZURE_BUSY.into(),
        AiError::Azure(Az::NoAccess { .. } | Az::VoiceNotFound { .. } | Az::NotDeployed { .. }) => LIVE_START_AZURE_SETUP.into(),
        _ => e.message(),
    }
}

#[tauri::command]
pub async fn ai_status_get(app: AppHandle) -> Result<AiStatus, String> {
    let login = lock(&app.state::<LoginState>().inner).status.clone();
    let state = app.state::<AiState>();
    Ok(status_of(direct_mode::on(), &login, || state.vendor(&app)))
}

#[tauri::command]
pub async fn ai_summarize(app: AppHandle, req: SummaryRequest) -> Result<String, String> {
    let vendor = vendor_for(direct_mode::on(), || app.state::<AiState>().vendor(&app)).map_err(|e| e.message())?;
    provider::summarize(&vendor, &ReqwestTransport::new(), &AppTokens(app.clone()), &req).await.map_err(|e| e.message())
}

#[tauri::command]
pub async fn ai_describe_image(app: AppHandle, req: DescribeRequest) -> Result<Description, String> {
    let vendor = vendor_for(direct_mode::on(), || app.state::<AiState>().vendor(&app)).map_err(|e| e.message())?;
    provider::describe(&vendor, &ReqwestTransport::new(), &AppTokens(app.clone()), &req).await.map_err(|e| e.message())
}

/// The side and the samples of one `ai_live_audio` call, or why not.
pub(crate) fn live_audio_args(leg_header: Option<&str>, body: &[u8]) -> Result<(Leg, Vec<i16>), AiError> {
    let leg = leg_header.and_then(Leg::parse).ok_or_else(|| AiError::BadRequest("Live audio needs a leg header, you or them".into()))?;
    Ok((leg, live::parcel_from_bytes(body)?))
}

/// Whether a `login:status` payload says the person is signed in.
pub(crate) fn is_signed_in(payload: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(payload).ok().is_some_and(|v| v["status"] == "signedIn")
}

/// Starts the live transcriber: every side open and answering, or an error and nothing running. Forces one token
/// refresh first, so a sign-in that died since the last check is found here, before any audio is recorded. Start and
/// stop go one at a time (`LiveSlot`): a second Start stops the first, a Stop during a Start waits and stops it.
#[tauri::command]
pub async fn ai_live_start(app: AppHandle, req: StartRequest) -> Result<(), String> {
    let vendor = vendor_for(direct_mode::on(), || app.state::<AiState>().vendor(&app)).map_err(|e| e.message())?;
    let open = async {
        let handle = provider::open_live(&vendor, Arc::new(TungsteniteDial), Arc::new(AppTokens(app.clone())), &req.legs, Arc::new(AppEmit(app.clone())), live::stderr_tracer()).await?;
        // The sign-in coming back wakes a side that waits for it. Every status change passes here; the task ignores the
        // rest. `listen_any`, not `listen`: `listen` is `EventTarget::App`, which the login's
        // `emit_to("main", "login:status")` never reaches. Only an `Any` listener does.
        let control = handle.control();
        let listener = app.listen_any(crate::login::STATUS_EVENT, move |event| {
            if is_signed_in(event.payload()) {
                let _ = control.send(Control::SignedIn);
            }
        });
        let unlisten = app.clone();
        Ok(Active::new(handle, move || unlisten.unlisten(listener)))
    };
    app.state::<AiState>().live.start(open).await.map_err(|e| {
        eprintln!("live text: start failed: {}", e.message());
        live_start_message(&e)
    })
}

/// One 100 ms parcel of 16 kHz 16-bit sound, as the raw body, and the side in the `leg` header. Await each call before
/// making the next: calls run on the async runtime and two in flight can overtake each other.
#[tauri::command]
pub async fn ai_live_audio(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(AiError::BadRequest("Live audio goes as raw bytes".into()).message());
    };
    let header = request.headers().get("leg").and_then(|v| v.to_str().ok());
    let (leg, parcel) = live_audio_args(header, bytes).map_err(|e| e.message())?;
    app.state::<AiState>().live.push(leg, parcel).map_err(|e| e.message())
}

/// Flushes both sides, waits for the last finals and closes. Nothing running is nothing to do.
#[tauri::command]
pub async fn ai_live_stop(app: AppHandle) -> Result<(), String> {
    app.state::<AiState>().live.stop().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;
    use crate::ai::google;

    fn project() -> Result<Vendor, ConfigError> {
        Ok(Vendor::Google(google::Config { project: "acme-ai-1".into() }))
    }

    fn signed_in() -> Status {
        Status::SignedIn { name: "Ann".into(), email: "ann@example.test".into() }
    }

    fn not_ready(reason: &str) -> AiStatus {
        AiStatus { ready: false, reason: Some(reason.into()), account: false, languages: None }
    }

    /// The person's own cloud, ready, with the languages its service takes.
    fn own_cloud(languages: Vec<&'static str>) -> AiStatus {
        AiStatus { ready: true, reason: None, account: false, languages: Some(languages) }
    }

    /// Runs `status_of` and says whether `ai.json` was read.
    fn status(direct: bool, login: Status, config: Result<Vendor, ConfigError>) -> (AiStatus, bool) {
        let read = Cell::new(false);
        let s = status_of(direct, &login, || {
            read.set(true);
            config
        });
        (s, read.get())
    }

    #[test]
    fn the_status_table() {
        let missing = || Err(ConfigError::Missing);
        // The full build: nothing else matters, and the file is not read.
        for login in [signed_in(), Status::SignedOut] {
            assert_eq!(status(false, login, project()), (not_ready("Direct mode is off"), false));
        }
        // Not signed in: the file is not read yet. (`Unavailable` is its own row below.)
        for login in [Status::SignedOut, Status::Loading, Status::SigningIn, Status::NeedsSignIn { email: "ann@example.test".into(), reason: "x".into() }] {
            assert_eq!(status(true, login.clone(), project()), (not_ready("Sign in in Settings to use AI"), false), "{login:?}");
        }
        // `Unavailable` reads the file, and only an Arvid account is ready there. Every other result is today's answer.
        let arvid = || Ok(Vendor::Arvid(crate::ai::arvid::Config { server: "https://gw.example.test".into(), site: None }));
        assert_eq!(status(true, Status::Unavailable, arvid()), (AiStatus { ready: true, reason: None, account: true, languages: None }, true));
        let azure_any = || Ok(Vendor::Azure(crate::ai::azure::Config { host: "acme-ai.services.ai.azure.com".into(), region: "swedencentral".into(), chat_deployment: None, voice_live_url: Some("wss://acme-ai.services.ai.azure.com/voice-live/realtime".into()), phrase_list: vec![] }));
        for (config, what) in [(project(), "google"), (azure_any(), "azure"), (missing(), "missing"), (Err(ConfigError::Invalid("x".into())), "invalid")] {
            assert_eq!(status(true, Status::Unavailable, config), (not_ready("Sign in in Settings to use AI"), true), "{what}");
        }
        // Signed in with an account setup is not ready: an account is never signed in.
        assert_eq!(status(true, signed_in(), arvid()), (not_ready("ai.json: an Arvid account has no sign-in. Import the setup file again"), true));
        // The full build answers "Direct mode is off" for an account too, without reading.
        assert_eq!(status(false, Status::Unavailable, arvid()), (not_ready("Direct mode is off"), false));
        // Signed in: the project decides.
        assert_eq!(status(true, signed_in(), missing()), (not_ready("Add the Google Cloud project (ai.json)"), true));
        assert_eq!(status(true, signed_in(), Err(ConfigError::Invalid("only the eu location is supported".into()))), (not_ready("ai.json: only the eu location is supported. Fix it, then restart Arvid"), true));
        assert_eq!(status(true, signed_in(), project()), (own_cloud(google::live_languages()), true));
        // An Azure file is ready when it has a voice endpoint; the chat deployment is not needed to start.
        let azure = |voice: Option<&str>| {
            Ok(Vendor::Azure(crate::ai::azure::Config {
                host: "acme-ai.services.ai.azure.com".into(),
                region: "swedencentral".into(),
                chat_deployment: None,
                voice_live_url: voice.map(String::from),
                phrase_list: vec![],
            }))
        };
        assert_eq!(status(true, signed_in(), azure(Some("wss://acme-ai.services.ai.azure.com/voice-live/realtime"))), (own_cloud(crate::ai::azure::live_languages()), true));
        assert_eq!(
            status(true, signed_in(), azure(None)),
            (not_ready("ai.json: no Azure voice endpoint (voiceLive.endpoint). Fix it, then restart Arvid"), true)
        );
    }

    /// The answer as the window reads it: on the person's own cloud `languages` holds our codes for what the service
    /// takes, the first six always among them; for an account, and while nothing is ready, it is there and null.
    #[test]
    fn the_answer_tells_the_window_which_languages_the_service_takes() {
        use serde_json::json;
        let answer = |s: AiStatus| serde_json::to_value(s).unwrap();
        for codes in [google::live_languages(), crate::ai::azure::live_languages()] {
            assert_eq!(codes[..6], ["no", "da", "sv", "en", "de", "zh"]);
            assert_eq!(answer(own_cloud(codes.clone())), json!({"ready": true, "reason": null, "account": false, "languages": codes}));
        }
        let arvid = Ok(Vendor::Arvid(crate::ai::arvid::Config { server: "https://gw.example.test".into(), site: None }));
        assert_eq!(answer(status(true, Status::Unavailable, arvid).0), json!({"ready": true, "reason": null, "account": true, "languages": null}));
        assert_eq!(answer(status(true, Status::SignedOut, project()).0), json!({"ready": false, "reason": "Sign in in Settings to use AI", "account": false, "languages": null}));
    }

    #[test]
    fn a_job_is_refused_in_the_full_build_before_the_file_is_read() {
        let read = Cell::new(false);
        let r = vendor_for(false, || {
            read.set(true);
            project()
        });
        assert_eq!(r, Err(AiError::Access(crate::login::AccessDenied::DirectOff)));
        assert_eq!(AiError::Access(crate::login::AccessDenied::DirectOff).message(), DIRECT_OFF);
        assert!(!read.get());
        assert_eq!(vendor_for(true, project), project().map_err(AiError::Config));
        assert_eq!(vendor_for(true, || Err(ConfigError::Missing)), Err(AiError::Config(ConfigError::Missing)));
    }

    /// The table takes the mode as an argument, so a literal `true` at a call site would pass every test above and
    /// switch the gate off in the full build. The non-test source asks `direct_mode::on()` at each call.
    #[test]
    fn every_command_passes_the_mode_not_a_literal() {
        let src = include_str!("commands.rs");
        let live = &src[..src.find("#[cfg(test)]").unwrap()];
        assert_eq!(live.matches("status_of(direct_mode::on(),").count(), 1);
        assert_eq!(live.matches("vendor_for(direct_mode::on(),").count(), 3);
        assert_eq!(live.matches("status_of(").count() + live.matches("vendor_for(").count(), 4 + 2, "the two definitions and the four calls, no other");
    }

    /// Direct mode off: the live start is refused by the same gate, before it asks for anything.
    #[test]
    fn the_live_start_asks_the_mode_before_it_opens_anything() {
        let src = include_str!("commands.rs");
        let live = &src[..src.find("#[cfg(test)]").unwrap()];
        let start = &live[live.find("pub async fn ai_live_start").unwrap()..live.find("pub async fn ai_live_audio").unwrap()];
        let gate = start.find("vendor_for(direct_mode::on(),").expect("the gate");
        assert!(gate < start.find("live.start(").unwrap() && gate < start.find("open_live(").unwrap());
        assert_eq!(vendor_for(false, project), Err(AiError::Access(crate::login::AccessDenied::DirectOff)));
    }

    /// The login emits `login:status` with `emit_to("main", ..)`, which only an `Any` listener receives: `listen` is
    /// the `App` target and never fires, so a side waiting for the sign-in would never resume. No mock runtime is
    /// available, so the line is pinned by source; the task's own resume is covered by `Control::SignedIn` tests.
    #[test]
    fn the_sign_in_listener_is_listen_any_and_never_listen() {
        let src = include_str!("commands.rs");
        let live = &src[..src.find("#[cfg(test)]").unwrap()];
        assert_eq!(live.matches("listen_any(crate::login::STATUS_EVENT").count(), 1);
        assert_eq!(live.matches(".listen(").count(), 0);
        assert_eq!(live.matches("login::STATUS_EVENT").count(), 1);
        assert_eq!(crate::login::STATUS_EVENT, "login:status");
    }

    #[test]
    fn a_live_parcel_needs_a_known_side_and_exactly_3200_bytes() {
        let body = vec![0u8; 3200];
        assert_eq!(live_audio_args(Some("you"), &body).map(|(l, p)| (l, p.len())), Ok((Leg::You, 1600)));
        assert_eq!(live_audio_args(Some("them"), &body).map(|(l, _)| l), Ok(Leg::Them));
        for header in [None, Some(""), Some("You"), Some("mic")] {
            assert!(matches!(live_audio_args(header, &body), Err(AiError::BadRequest(_))), "{header:?}");
        }
        for n in [0, 3198, 3202] {
            assert!(matches!(live_audio_args(Some("you"), &vec![0; n]), Err(AiError::BadRequest(_))), "{n}");
        }
    }

    #[test]
    fn only_a_signed_in_status_wakes_the_live_transcriber() {
        assert!(is_signed_in(r#"{"supported":true,"configured":true,"status":"signedIn","name":"Ann","email":"ann@example.test"}"#));
        for p in [r#"{"status":"signedOut"}"#, r#"{"status":"needsSignIn"}"#, r#"{"status":"signingIn"}"#, r#"{"status":"loading"}"#, "{}", "not json", "", r#"{"status":5}"#] {
            assert!(!is_signed_in(p), "{p}");
        }
    }

    /// A failed live start reads one plain line by kind: an answer that trying again may cure, and a company setup it
    /// will not, for Google and for Azure. No status, code, project, host, model or region word reaches the line.
    #[test]
    fn a_failed_live_start_reads_one_plain_line_by_kind() {
        assert_eq!(LIVE_START_BUSY, "Google could not take the meeting right now. Try Start again.");
        assert_eq!(LIVE_START_SETUP, "Your company's Google setup does not let Arvid use AI. Ask your IT contact.");
        assert_eq!(LIVE_START_AZURE_BUSY, "Azure could not take the meeting right now. Try Start again.");
        assert_eq!(LIVE_START_AZURE_SETUP, "Your company's Azure setup does not let Arvid use AI. Ask your IT contact.");
        let busy = [
            AiError::Http(429, "RESOURCE_EXHAUSTED".into()),
            AiError::Http(503, String::new()),
            AiError::LiveRefused("UNAVAILABLE".into()),
            AiError::LiveRefused(String::new()),
            AiError::Timeout,
            AiError::Network,
        ];
        for e in &busy {
            assert_eq!(live_start_message(e), LIVE_START_BUSY, "{e:?}");
        }
        // Both "not served" kinds: the REST one and the live socket's one.
        let setup = [AiError::NoVertexAccess { project: "acme-ai-1".into() }, AiError::ModelNotServed, AiError::LiveModelNotServed];
        for e in &setup {
            assert_eq!(live_start_message(e), LIVE_START_SETUP, "{e:?}");
        }
        use crate::ai::azure::Error as Az;
        for e in [Az::Http(429, "TooManyRequests".into()), Az::Http(500, String::new()), Az::LiveRefused("session".into()), Az::LiveRefused(String::new())] {
            assert_eq!(live_start_message(&AiError::Azure(e.clone())), LIVE_START_AZURE_BUSY, "{e:?}");
        }
        for e in [Az::NoAccess { host: "res.example.test".into() }, Az::VoiceNotFound { host: "res.example.test".into() }, Az::NotDeployed { deployment: "chat-1".into() }] {
            assert_eq!(live_start_message(&AiError::Azure(e.clone())), LIVE_START_AZURE_SETUP, "{e:?}");
        }
    }

    /// Every other kind at the live start keeps its own plain words: the sign-in lines, the request lines, Azure's
    /// plain ones. (Google's "could not be reached" / "did not answer in time" are mapped at the start only.)
    #[test]
    fn every_other_kind_at_the_live_start_keeps_its_own_words() {
        use crate::ai::azure::Error as Az;
        let kept = [
            AiError::Unauthorized,
            AiError::ScopeRefused,
            AiError::Access(AccessDenied::NeedsSignIn),
            AiError::Access(AccessDenied::NotSignedIn),
            AiError::Access(AccessDenied::DirectOff),
            AiError::BadRequest("Live audio needs a leg header, you or them".into()),
            AiError::Azure(Az::TooManySessions),
            AiError::Azure(Az::Unauthorized),
            AiError::Azure(Az::Offline),
            AiError::Azure(Az::Timeout),
            AiError::Azure(Az::Network),
        ];
        for e in &kept {
            assert_eq!(live_start_message(e), e.message(), "{e:?}");
        }
    }

    /// `message()` is what summaries, photo descriptions, live audio pushes and Azure read: it does not move.
    #[test]
    fn message_stays_as_it_is_for_every_other_call() {
        assert_eq!(AiError::Http(429, "RESOURCE_EXHAUSTED".into()).message(), "Google answered 429 (RESOURCE_EXHAUSTED)");
        assert_eq!(AiError::LiveRefused("UNAVAILABLE".into()).message(), "Google refused the live connection (UNAVAILABLE)");
        assert_eq!(AiError::Blocked("SAFETY".into()).message(), "Google blocked the answer (SAFETY)");
        assert_eq!(AiError::Empty.message(), "Google returned no text");
        assert_eq!(AiError::BadAnswer.message(), "Google's answer could not be read");
        assert_eq!(AiError::Timeout.message(), "Google did not answer in time");
        assert_eq!(AiError::Network.message(), "Google could not be reached");
        assert_eq!(AiError::NoVertexAccess { project: "acme-ai-1".into() }.message(), "No Vertex AI access on project acme-ai-1");
        assert_eq!(AiError::ModelNotServed.message(), "Model not served in eu");
        assert_eq!(AiError::LiveModelNotServed.message(), "The live model is not served in eu");
    }

    /// Only the live start reads the start words: the summary, the description and the audio push keep `message()`.
    #[test]
    fn only_the_live_start_calls_the_start_words() {
        fn body<'a>(live: &'a str, from: &str, to: &str) -> &'a str {
            &live[live.find(from).unwrap()..live.find(to).unwrap()]
        }
        let src = include_str!("commands.rs");
        let live = &src[..src.find("#[cfg(test)]").unwrap()];
        assert_eq!(body(live, "pub async fn ai_live_start", "pub async fn ai_live_audio").matches("live_start_message(&").count(), 1);
        for (from, to) in [
            ("pub async fn ai_summarize", "pub async fn ai_describe_image"),
            ("pub async fn ai_describe_image", "/// The side and the samples"),
            ("pub async fn ai_live_audio", "pub async fn ai_live_stop"),
        ] {
            assert_eq!(body(live, from, to).matches("live_start_message(").count(), 0, "{from}");
        }
        assert_eq!(live.matches("live_start_message(&").count(), 1, "one call");
        assert_eq!(live.matches("fn live_start_message(").count(), 1, "one definition");
    }
}
