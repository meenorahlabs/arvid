//! What the sign-in IS (`Status`) and what main is shown (`LoginView`, flat
//! camelCase like `CalendarView`), and the one emit that carries it. The view
//! carries a name and an email, never a token or a secret; the setup it shows is the destination and nothing else.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use super::platform;
use super::setup::SetupJson;
use super::{LoginInner, LoginState, STATUS_EVENT};
use crate::calendar::lock;
use crate::direct_mode;
use super::setup::Pin;
use crate::panel;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum Status {
    /// No OAuth client in this build, or not macOS.
    #[default]
    Unavailable,
    SignedOut,
    /// The launch-time keychain read is in flight (the calendar reuses Connecting for this; login names it).
    Loading,
    SigningIn,
    SignedIn { name: String, email: String },
    /// The refresh token is dead (invalid_grant, a rejected client): the item is deleted, the reason is shown.
    NeedsSignIn { email: String, reason: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginView {
    pub supported: bool,
    pub configured: bool,
    pub status: &'static str,
    pub name: Option<String>,
    pub email: Option<String>,
    pub reason: Option<String>,
    pub last_error: Option<String>,
    /// Direct mode (the open build): the setup files choose the provider.
    pub direct: bool,
    /// `"google"` or `"microsoft"` once there is a setup to sign in with.
    pub provider: Option<&'static str>,
    /// What the setup files say; `null` in server mode, which has no files.
    pub setup: Option<SetupJson>,
    /// Server mode only: the Google domain the build's sign-in choice names (`ai.json`'s `signIn.domain`, baked in or per
    /// install). The signed-out row shows it as "Google (domain)". Absent otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sign_in_domain: Option<String>,
}

/// The chosen Google domain, when the setup is a Google one.
fn chosen_domain(i: &LoginInner) -> Option<String> {
    match &i.setup.as_ref()?.pin {
        Pin::GoogleDomain(d) => Some(d.clone()),
        _ => None,
    }
}

pub(crate) fn view_of(i: &LoginInner, supported: bool, direct: bool) -> LoginView {
    let (status, name, email, reason) = match &i.status {
        Status::Unavailable => ("unavailable", None, None, None),
        Status::SignedOut => ("signedOut", None, None, None),
        Status::Loading => ("loading", None, None, None),
        Status::SigningIn => ("signingIn", None, None, None),
        Status::SignedIn { name, email } => ("signedIn", Some(name.clone()), Some(email.clone()), None),
        Status::NeedsSignIn { email, reason } => ("needsSignIn", None, Some(email.clone()), Some(reason.clone())),
    };
    LoginView {
        supported,
        configured: i.setup.is_some(),
        status,
        name,
        email,
        reason,
        last_error: i.last_error.clone(),
        direct,
        provider: i.provider().map(|p| p.id()),
        setup: direct.then(|| i.setup_view.json()),
        sign_in_domain: if direct { None } else { chosen_domain(i) },
    }
}

/// Every status change goes to main — the Settings row reads it.
pub(crate) fn emit_status(app: &AppHandle) {
    let state = app.state::<LoginState>();
    let view = view_of(&lock(&state.inner), platform::here(), direct_mode::on());
    let _ = app.emit_to(panel::MAIN_LABEL, STATUS_EVENT, view);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::login::setup::{test_setup, Destination, LoginProvider, Pin, SetupView};

    #[test]
    fn the_view_is_flat_camel_case_and_never_carries_a_token() {
        let mut setup = test_setup();
        setup.client.client_secret = Some("CS-secret".into());
        let i = LoginInner {
            setup: Some(setup),
            status: Status::SignedIn { name: "Kari".into(), email: "kari@example.com".into() },
            id_token: Some(("ID-secret".into(), 10)),
            last_error: Some("keychain: locked".into()),
            ..LoginInner::default()
        };
        let json = serde_json::to_value(view_of(&i, true, false)).unwrap();
        assert_eq!(json["supported"], true);
        assert_eq!(json["configured"], true);
        assert_eq!(json["status"], "signedIn");
        assert_eq!(json["name"], "Kari");
        assert_eq!(json["email"], "kari@example.com");
        assert_eq!(json["reason"], serde_json::Value::Null);
        assert_eq!(json["lastError"], "keychain: locked");
        assert_eq!((json["direct"].as_bool(), json["provider"].as_str(), json["setup"].is_null()), (Some(false), Some("google"), true), "server mode has no setup files");
        let text = json.to_string();
        assert!(!text.contains("ID-secret") && !text.contains("CS-secret") && !text.contains("id_token"), "{text}");
        let i = LoginInner { status: Status::NeedsSignIn { email: "me@x".into(), reason: "invalid_grant: x".into() }, ..LoginInner::default() };
        let json = serde_json::to_value(view_of(&i, false, false)).unwrap();
        assert_eq!((json["supported"].as_bool(), json["configured"].as_bool(), json["status"].as_str()), (Some(false), Some(false), Some("needsSignIn")));
        assert_eq!((json["email"].as_str(), json["reason"].as_str(), json["name"].as_str()), (Some("me@x"), Some("invalid_grant: x"), None));
        assert!(json["provider"].is_null(), "no setup, no provider");
        for (s, want) in [(Status::Unavailable, "unavailable"), (Status::SignedOut, "signedOut"), (Status::Loading, "loading"), (Status::SigningIn, "signingIn")] {
            assert_eq!(view_of(&LoginInner { status: s, ..LoginInner::default() }, true, false).status, want);
        }
    }

    #[test]
    fn the_server_view_names_the_google_domain_only() {
        let with = |pin: Pin, provider: LoginProvider| {
            let mut setup = test_setup();
            setup.provider = provider;
            setup.pin = pin;
            LoginInner { setup: Some(setup), ..LoginInner::default() }
        };
        let json = |i: &LoginInner, direct| serde_json::to_value(view_of(i, true, direct)).unwrap();
        let chosen = json(&with(Pin::GoogleDomain("acme.example".into()), LoginProvider::Google), false);
        assert_eq!(chosen["signInDomain"], "acme.example");
        let ms = json(&with(Pin::MicrosoftTenant("11111111-2222-3333-4444-555555555555".into()), LoginProvider::Microsoft), false);
        assert!(ms.get("signInDomain").is_none() && ms["provider"] == "microsoft");
        let direct = json(&with(Pin::GoogleDomain("acme.example".into()), LoginProvider::Google), true);
        assert!(direct.get("signInDomain").is_none(), "Direct mode has its setup destination instead");
    }

    #[test]
    fn the_direct_view_carries_the_setup_state_and_the_destination_only() {
        let dest = Destination { vendor: "azure", host: Some("acme-ai.services.ai.azure.com".into()), region: Some("swedencentral".into()), project: None, provider: "microsoft", domain: Some("acme.com".into()), tenant_id: Some("11111111-2222-3333-4444-555555555555".into()), storage: None };
        let mut setup = test_setup();
        setup.provider = LoginProvider::Microsoft;
        setup.pin = Pin::MicrosoftTenant("11111111-2222-3333-4444-555555555555".into());
        setup.client.client_secret = Some("CS-secret".into());
        let i = LoginInner { setup: Some(setup), setup_view: SetupView::Ready(dest), status: Status::SignedOut, id_token: Some(("ID-secret".into(), 10)), ..LoginInner::default() };
        let json = serde_json::to_value(view_of(&i, true, true)).unwrap();
        assert_eq!((json["direct"].as_bool(), json["provider"].as_str(), json["configured"].as_bool()), (Some(true), Some("microsoft"), Some(true)));
        assert_eq!(json["setup"]["state"], "ready");
        assert_eq!(json["setup"]["reason"], serde_json::Value::Null);
        assert_eq!(json["setup"]["destination"]["tenantId"], "11111111-2222-3333-4444-555555555555");
        assert_eq!(json["setup"]["destination"]["host"], "acme-ai.services.ai.azure.com");
        let text = json.to_string();
        assert!(!text.contains("ID-secret") && !text.contains("CS-secret") && !text.contains("clientId") && !text.contains("client_id") && !text.contains("refresh"), "{text}");
        let i = LoginInner { setup_view: SetupView::Invalid("ai.json: no sign-in domain. Import the setup files from your IT person again".into()), ..LoginInner::default() };
        let json = serde_json::to_value(view_of(&i, true, true)).unwrap();
        assert_eq!((json["setup"]["state"].as_str(), json["setup"]["reason"].as_str(), json["setup"]["destination"].is_null(), json["provider"].is_null(), json["configured"].as_bool()), (Some("invalid"), Some("ai.json: no sign-in domain. Import the setup files from your IT person again"), true, true, Some(false)));
        let json = serde_json::to_value(view_of(&LoginInner::default(), true, true)).unwrap();
        assert_eq!((json["setup"]["state"].as_str(), json["direct"].as_bool()), (Some("none"), Some(true)));
    }
}
