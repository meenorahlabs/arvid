//! The sign-in setup: which identity provider the person signs in with, against which client, with which endpoints,
//! and which account the sign-in may keep (the pin). In server mode (the full build) it is whatever `ai.json`'s
//! `signIn` block names (baked into the build as `ARVID_SETUP_AI_JSON`, or a per-install file that names a provider;
//! only that block is read, never the AI vendor); with no choice there is no sign-in. In Direct mode (the open build) `ai.json` chooses the provider and
//! `oauth-clients.json` brings the client, so the one app can sign in to Google or to Microsoft. `setup_from` is pure:
//! the files are read by its caller and handed in.

use serde::Serialize;

use super::access::RELOGIN_REASON;
use crate::ai::config::{AiFile, ConfigError, SignInChoice};
use crate::ai::provider::Vendor;
use crate::calendar::client_config::client_from;
use crate::google;
use crate::microsoft;
use crate::oauth::{IdClaims, LoginConfig, OAuthClient};
use capture_core::calendar::Provider;

/// Which identity provider the person signs in with. `ai.json` chooses it (`signIn.provider`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LoginProvider {
    Google,
    Microsoft,
}

impl LoginProvider {
    /// The id the webview sees.
    pub(crate) fn id(self) -> &'static str {
        match self {
            LoginProvider::Google => "google",
            LoginProvider::Microsoft => "microsoft",
        }
    }

    /// Whether the design-spec ID-token path (`refresh::ensure_id_token`) serves this provider: Google sends no rotated
    /// refresh token; Entra does, and that path cannot keep it.
    pub(crate) fn serves_id_token(self) -> bool {
        matches!(self, LoginProvider::Google)
    }

    /// The name in the row's words ("Google refused the code").
    pub(crate) fn name(self) -> &'static str {
        match self {
            LoginProvider::Google => "Google",
            LoginProvider::Microsoft => "Microsoft",
        }
    }

    /// A provider's refusal text as one row line: Entra's runs on into trace lines, so only its first sentence is kept;
    /// Google's stays whole.
    pub(crate) fn one_line(self, description: String) -> String {
        match self {
            LoginProvider::Google => description,
            LoginProvider::Microsoft => microsoft::first_sentence(&description).to_string(),
        }
    }

    /// Why a refused refresh (`invalid_grant` and its kin) ended the session, in the provider's own words: Google's
    /// re-login rule (`invalid_rapt`) and Entra's company-rule codes both give the one plain reason.
    pub(crate) fn dead_reason(self, description: &str) -> String {
        match self {
            LoginProvider::Google if description.contains("invalid_rapt") => RELOGIN_REASON.to_string(),
            LoginProvider::Google => format!("invalid_grant: {description}"),
            LoginProvider::Microsoft => microsoft::dead_reason(description),
        }
    }
}

/// What the sign-in is pinned to: the account must belong to this Workspace domain (Google's `hd` claim) or to this
/// directory (Entra's `tid` claim).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Pin {
    GoogleDomain(String),
    MicrosoftTenant(String),
}

/// Everything a sign-in and a refresh need. The client's secret (Google's) lives here and never in a view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LoginSetup {
    pub provider: LoginProvider,
    pub client: OAuthClient,
    pub config: LoginConfig,
    pub pin: Pin,
}

impl LoginSetup {
    /// The account a sign-in may keep — (name, email) — or why not.
    pub(crate) fn accept(&self, c: &IdClaims) -> Result<(String, String), String> {
        match &self.pin {
            Pin::GoogleDomain(domain) => accept_google(c, domain),
            Pin::MicrosoftTenant(tenant) => microsoft::accept_claims(c, tenant),
        }
    }
}

/// Google's pin: a verified address under the domain (the `hd` claim, compared exactly: our side is always lowercase); the name
/// claim, or the address when Google sent no name. The failure text for a personal Gmail or another Workspace is
/// the one the row shows.
pub(crate) fn accept_google(c: &IdClaims, domain: &str) -> Result<(String, String), String> {
    if !c.email_verified || c.hd.as_deref() != Some(domain) {
        return Err(format!("Use your {domain} account"));
    }
    let email = c.email.clone().ok_or_else(|| "the ID token carries no email".to_string())?;
    let name = c.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| email.clone());
    Ok((name, email))
}

/// What the row tells the person before they sign in: where their meetings will be processed and which directory
/// they sign in through. Nothing here is a token or a secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Destination {
    pub vendor: &'static str,
    pub host: Option<String>,
    pub region: Option<String>,
    pub project: Option<String>,
    pub provider: &'static str,
    pub domain: Option<String>,
    pub tenant_id: Option<String>,
    /// Where meetings are stored (Direct mode, when `ai.json` has a `meetingStorage` block); never in server mode.
    pub storage: Option<StorageDestination>,
}

/// The account and container, as `ai.json` names them: what the person is shown, no URL and no token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageDestination {
    pub account: String,
    pub container: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SetupOutcome {
    Ready(LoginSetup, Destination),
    /// No setup files (Direct mode), or no client (server mode): nothing to sign in with.
    None,
    /// The files are there and wrong; the text says how, without echoing their content.
    Invalid(String),
    /// An Arvid account (Direct mode): no sign-in setup, the meeting runs on the account's server.
    Account(Destination),
}

/// What the Settings row is shown of the setup.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) enum SetupView {
    #[default]
    None,
    Invalid(String),
    Ready(Destination),
    Account(Destination),
}

/// `setup: { state, reason, destination }` in the view.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SetupJson {
    pub state: &'static str,
    pub reason: Option<String>,
    pub destination: Option<Destination>,
}

impl SetupView {
    pub(crate) fn json(&self) -> SetupJson {
        match self {
            SetupView::None => SetupJson { state: "none", reason: None, destination: None },
            SetupView::Invalid(why) => SetupJson { state: "invalid", reason: Some(why.clone()), destination: None },
            SetupView::Ready(d) => SetupJson { state: "ready", reason: None, destination: Some(d.clone()) },
            SetupView::Account(d) => SetupJson { state: "account", reason: None, destination: Some(d.clone()) },
        }
    }
}

impl SetupOutcome {
    pub(crate) fn view(&self) -> SetupView {
        match self {
            SetupOutcome::Ready(_, d) => SetupView::Ready(d.clone()),
            SetupOutcome::None => SetupView::None,
            SetupOutcome::Invalid(why) => SetupView::Invalid(why.clone()),
            SetupOutcome::Account(d) => SetupView::Account(d.clone()),
        }
    }
}

const NO_DOMAIN: &str = "ai.json: no sign-in domain. Import the setup files from your IT person again";
const BAD_DOMAIN: &str = "ai.json: the sign-in domain is not a domain name";
const NO_MICROSOFT: &str = "oauth-clients.json: no Microsoft sign-in in it";
const BAD_MICROSOFT: &str = "oauth-clients.json: the Microsoft ids are not GUIDs";
const NO_GOOGLE: &str = "oauth-clients.json: no Google sign-in in it";

/// A DNS name in lowercase: dot-separated labels of letters, digits and hyphens, at least one dot, no label empty or
/// starting or ending with a hyphen, a label at most 63 and the whole at most 253. The domain reaches the `hd` hint
/// and the claim pin, so anything else is refused, not escaped.
pub(crate) fn domain_ok(d: &str) -> bool {
    d.len() <= 253
        && d.contains('.')
        && d.split('.').all(|l| !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'))
}

/// A GUID: a directory id and an application id are both one (`microsoft::tenant_ok` is the rule).
fn guid_ok(s: &str) -> bool {
    microsoft::tenant_ok(s)
}

/// `microsoft.tenantId` and `clientId` from `oauth-clients.json`: both GUIDs. The tenant goes into the endpoints'
/// paths, so a non-GUID is refused here too. Microsoft's app is a public client: there is no secret to read.
fn microsoft_ids(clients_json: Option<&str>) -> Result<(String, OAuthClient), String> {
    let v: serde_json::Value = clients_json.and_then(|s| serde_json::from_str(s).ok()).unwrap_or(serde_json::Value::Null);
    let entry = &v["microsoft"];
    let (Some(tenant), Some(client_id)) = (entry["tenantId"].as_str(), entry["clientId"].as_str()) else { return Err(NO_MICROSOFT.into()) };
    if !guid_ok(tenant) || !guid_ok(client_id) {
        return Err(BAD_MICROSOFT.into());
    }
    Ok((tenant.to_string(), OAuthClient { client_id: client_id.to_string(), client_secret: None }))
}

/// The sign-in setup for the mode. Server mode: what `read_choice` (only the `signIn` block, never the AI vendor) names,
/// and no setup without a Google domain or a Microsoft choice; `read_ai` is never called. Direct mode: the provider and the Google domain from `ai.json`, the client from `oauth-clients.json`.
pub(crate) fn setup_from(
    direct: bool,
    read_ai: impl FnOnce() -> Option<Result<AiFile, ConfigError>>,
    read_choice: impl FnOnce() -> Option<Result<Option<SignInChoice>, ConfigError>>,
    clients_json: Option<&str>,
    baked_google: (Option<&str>, Option<&str>),
) -> SetupOutcome {
    let google_client = || client_from(clients_json, Provider::Google, baked_google, true);
    if !direct {
        let choice = match read_choice() {
            None | Some(Ok(None)) | Some(Err(ConfigError::Missing)) => None,
            Some(Ok(Some(c))) => Some(c),
            Some(Err(ConfigError::Invalid(why))) => return SetupOutcome::Invalid(format!("ai.json: {why}")),
        };
        if let Some(SignInChoice { provider: LoginProvider::Microsoft, .. }) = choice {
            let (tenant, client) = match microsoft_ids(clients_json) {
                Ok(ids) => ids,
                Err(why) => return SetupOutcome::Invalid(why),
            };
            let config = match microsoft::sign_in_config(&tenant) {
                Ok(c) => c,
                Err(why) => return SetupOutcome::Invalid(format!("oauth-clients.json: {why}")),
            };
            let setup = LoginSetup { provider: LoginProvider::Microsoft, client, config, pin: Pin::MicrosoftTenant(tenant.clone()) };
            let destination = Destination { vendor: "google", host: None, region: None, project: None, provider: "microsoft", domain: None, tenant_id: Some(tenant), storage: None };
            return SetupOutcome::Ready(setup, destination);
        }
        let domain = match choice.and_then(|c| c.domain) {
            Some(d) if !domain_ok(&d) => return SetupOutcome::Invalid(BAD_DOMAIN.into()),
            Some(d) => d,
            None => return SetupOutcome::None,
        };
        let Some(client) = google_client() else { return SetupOutcome::None };
        let config = google::sign_in_server(&domain);
        let setup = LoginSetup { provider: LoginProvider::Google, client, config, pin: Pin::GoogleDomain(domain.clone()) };
        let destination = Destination { vendor: "google", host: None, region: None, project: None, provider: "google", domain: Some(domain), tenant_id: None, storage: None };
        return SetupOutcome::Ready(setup, destination);
    }
    let ai = match read_ai() {
        None | Some(Err(ConfigError::Missing)) => return SetupOutcome::None,
        Some(Err(ConfigError::Invalid(why))) => return SetupOutcome::Invalid(format!("ai.json: {why}")),
        Some(Ok(ai)) => ai,
    };
    // An Arvid account has no sign-in: it is settled here, before any sign-in field or clients file is read.
    if let Vendor::Arvid(c) = &ai.vendor {
        return SetupOutcome::Account(Destination { vendor: "arvid", host: Some(c.host().to_string()), region: None, project: None, provider: "none", domain: None, tenant_id: None, storage: None });
    }
    let Some(sign_in) = ai.sign_in.clone() else { return SetupOutcome::Invalid("ai.json: no sign-in".into()) };
    let domain = sign_in.domain.clone();
    if domain.as_deref().is_some_and(|d| !domain_ok(d)) {
        return SetupOutcome::Invalid(BAD_DOMAIN.into());
    }
    let storage = ai.meeting_storage.as_ref().map(|m| StorageDestination { account: m.account.clone(), container: m.container.clone() });
    let (vendor, host, region, project) = match &ai.vendor {
        Vendor::Google(c) => ("google", None, Some("eu".to_string()), Some(c.project.clone())),
        Vendor::Azure(c) => ("azure", Some(c.host.clone()), Some(c.region.clone()), None),
        Vendor::Arvid(c) => ("arvid", Some(c.host().to_string()), None, None),
    };
    match sign_in.provider {
        LoginProvider::Google => {
            let Some(domain) = domain else { return SetupOutcome::Invalid(NO_DOMAIN.into()) };
            let Some(client) = google_client() else { return SetupOutcome::Invalid(NO_GOOGLE.into()) };
            let setup = LoginSetup { provider: LoginProvider::Google, client, config: google::sign_in_direct(&domain), pin: Pin::GoogleDomain(domain.clone()) };
            let destination = Destination { vendor, host, region, project, provider: "google", domain: Some(domain), tenant_id: None, storage: None };
            SetupOutcome::Ready(setup, destination)
        }
        LoginProvider::Microsoft => {
            let (tenant, client) = match microsoft_ids(clients_json) {
                Ok(ids) => ids,
                Err(why) => return SetupOutcome::Invalid(why),
            };
            let config = match microsoft::sign_in_config(&tenant) {
                Ok(c) => c,
                Err(why) => return SetupOutcome::Invalid(format!("oauth-clients.json: {why}")),
            };
            let setup = LoginSetup { provider: LoginProvider::Microsoft, client, config, pin: Pin::MicrosoftTenant(tenant.clone()) };
            let destination = Destination { vendor, host, region, project, provider: "microsoft", domain, tenant_id: Some(tenant), storage };
            SetupOutcome::Ready(setup, destination)
        }
    }
}

/// A made-up setup for the tests of the files around.
#[cfg(test)]
pub(crate) fn test_setup() -> LoginSetup {
    LoginSetup {
        provider: LoginProvider::Google,
        client: OAuthClient { client_id: "id".into(), client_secret: Some("s".into()) },
        config: google::sign_in_server("example.com"),
        pin: Pin::GoogleDomain("example.com".into()),
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;
    use crate::ai::config::parse;

    /// Made-up ids.
    const TENANT: &str = "11111111-2222-3333-4444-555555555555";
    const APP: &str = "66666666-7777-8888-9999-000000000000";
    const GOOGLE_FILE: &str = r#"{"google":{"clientId":"gid","clientSecret":"GSECRET"}}"#;

    fn ms_clients() -> String {
        format!(r#"{{"microsoft":{{"tenantId":"{TENANT}","clientId":"{APP}"}}}}"#)
    }

    fn google_ai(domain: Option<&str>) -> String {
        let si = domain.map(|d| format!(r#","signIn":{{"provider":"google","domain":"{d}"}}"#)).unwrap_or_default();
        format!(r#"{{"vendor":"google","google":{{"project":"acme-ai-1","location":"eu"}}{si}}}"#)
    }

    const AZURE_AI: &str = r#"{"vendor":"azure","azure":{"endpoint":"https://acme-ai.services.ai.azure.com","region":"swedencentral","scope":"https://cognitiveservices.azure.com/.default"},"signIn":{"provider":"microsoft","domain":"acme.com"}}"#;

    fn run(direct: bool, ai: Option<&str>, clients: Option<&str>) -> SetupOutcome {
        setup_from(direct, || ai.map(|j| parse(j)), || None, clients, (None, None))
    }

    fn ready(o: SetupOutcome) -> (LoginSetup, Destination) {
        match o {
            SetupOutcome::Ready(s, d) => (s, d),
            other => panic!("not ready: {other:?}"),
        }
    }

    fn params(c: &LoginConfig) -> std::collections::HashMap<String, String> {
        let u = tauri::Url::parse(&crate::oauth::auth_url(c, "cid", "http://127.0.0.1:4321", "chal", "st")).unwrap();
        u.query_pairs().into_owned().collect()
    }

    /// The release job's build-time check (run with `--ignored`, with the two variables the build bakes): the baked
    /// documents must parse and give what the build is for, by `baked_check`'s rules. A typo fails the build, not the
    /// first launch.
    #[test]
    #[ignore]
    fn baked_setup_parses() {
        use crate::ai::config::BAKED_AI_JSON;
        use crate::calendar::client_config::BAKED_CLIENTS_JSON;
        if let Err(why) = baked_check(BAKED_AI_JSON, BAKED_CLIENTS_JSON) {
            panic!("{why}");
        }
        assert!(crate::ai::config::load(None).is_ok(), "the real load path serves the baked ai.json");
    }

    /// What the build's two baked documents give: `Ok("account")` for a built-in Arvid account (it needs its website
    /// address and no clients document), `Ok("ready")` for a sign-in setup that is ready, else the reason. `None`,
    /// empty and whitespace-only all mean "not set".
    fn baked_check(ai: Option<&str>, clients: Option<&str>) -> Result<&'static str, String> {
        let ai = ai.filter(|b| !b.trim().is_empty()).ok_or("ARVID_SETUP_AI_JSON is not set")?;
        let clients = clients.filter(|b| !b.trim().is_empty());
        // `parse` covers the `meetingStorage` block too: a bad account or container name fails the build here.
        let file = parse(ai).map_err(|why| format!("the baked ai.json does not parse: {why:?}"))?;
        if let Vendor::Arvid(c) = &file.vendor {
            if c.site.is_none() {
                return Err("the baked Arvid account has no site address".into());
            }
            let outcome = setup_from(true, || Some(parse(ai)), || panic!("direct mode never reads the sign-in choice"), None, (None, None));
            return match outcome {
                SetupOutcome::Account(_) => Ok("account"),
                other => Err(format!("the baked setup is not an account: {other:?}")),
            };
        }
        let clients = clients.ok_or("ARVID_SETUP_CLIENTS_JSON is not set")?;
        let outcome = setup_from(true, || Some(parse(ai)), || panic!("direct mode never reads the sign-in choice"), Some(clients), (None, None));
        match outcome {
            SetupOutcome::Ready(..) => Ok("ready"),
            other => Err(format!("the baked setup is not ready: {other:?}")),
        }
    }

    /// A made-up built-in account: the two addresses and nothing else.
    const BAKED_ACCOUNT: &str = r#"{"vendor":"arvid","arvid":{"site":"https://account.example.test","server":"https://live.example.test"}}"#;

    #[test]
    fn the_baked_check_takes_an_account_without_a_clients_document() {
        for clients in [None, Some(""), Some("  ")] {
            assert_eq!(baked_check(Some(BAKED_ACCOUNT), clients), Ok("account"), "clients {clients:?}");
        }
    }

    #[test]
    fn the_baked_check_wants_a_site_on_an_account() {
        let no_site = r#"{"vendor":"arvid","arvid":{"server":"https://live.example.test"}}"#;
        let why = baked_check(Some(no_site), None).expect_err("an account without a site has no Connect row");
        assert!(why.contains("site"), "the reason names the site: {why}");
        assert!(!why.contains("example.test"), "the reason holds no value from the document: {why}");
    }

    #[test]
    fn the_baked_check_keeps_the_rules_for_every_other_document() {
        let google = google_ai(Some("acme.com"));
        assert_eq!(baked_check(Some(&google), Some(GOOGLE_FILE)), Ok("ready"));
        assert_eq!(baked_check(Some(AZURE_AI), Some(&ms_clients())), Ok("ready"));
        for clients in [None, Some(""), Some("  ")] {
            let why = baked_check(Some(&google), clients).expect_err("a sign-in document needs its clients document");
            assert!(why.contains("ARVID_SETUP_CLIENTS_JSON is not set"), "{why}");
        }
        let why = baked_check(Some(&google_ai(None)), Some(GOOGLE_FILE)).expect_err("no sign-in block is not ready");
        assert!(why.contains("not ready"), "{why}");
        for ai in [None, Some(""), Some("  ")] {
            let why = baked_check(ai, Some(GOOGLE_FILE)).expect_err("no document");
            assert!(why.contains("ARVID_SETUP_AI_JSON is not set"), "{why}");
        }
        let why = baked_check(Some("{ not json"), Some(GOOGLE_FILE)).expect_err("a typo");
        assert!(why.contains("does not parse"), "{why}");
    }

    #[test]
    fn an_arvid_file_is_an_account_setup() {
        let ai = r#"{"vendor":"arvid","arvid":{"server":"https://gw.example.test"}}"#;
        // No clients file is needed or read: `None` and a file that would be refused both give the account.
        for clients in [None, Some("{ not json")] {
            let o = run(true, Some(ai), clients);
            let SetupOutcome::Account(d) = &o else { panic!("not an account: {o:?}") };
            assert_eq!((d.vendor, d.host.as_deref(), d.provider, d.domain.as_deref(), d.tenant_id.as_deref(), d.project.as_deref()), ("arvid", Some("gw.example.test"), "none", None, None, None));
            assert_eq!(o.view(), SetupView::Account(d.clone()));
        }
        let json = SetupView::Account(Destination { vendor: "arvid", host: Some("gw.example.test".into()), region: None, project: None, provider: "none", domain: None, tenant_id: None, storage: None }).json();
        assert_eq!((json.state, json.reason.as_deref()), ("account", None));
        assert!(!serde_json::to_string(&json).unwrap().contains("arvid_ck_"));
        // The import shape holds a key; neither the outcome nor its view JSON may carry it.
        let with_key = r#"{"vendor":"arvid","arvid":{"server":"https://gw.example.test","key":"arvid_ck_test"}}"#;
        let o = run(true, Some(with_key), None);
        assert!(matches!(o, SetupOutcome::Account(_)));
        assert!(!format!("{o:?}").contains("arvid_ck_") && !serde_json::to_string(&o.view().json()).unwrap().contains("arvid_ck_"));
        // The full build never reads ai.json, so an account file is nothing there.
        assert!(!matches!(run(false, Some(ai), None), SetupOutcome::Account(_)));
    }

    #[test]
    fn the_destination_names_the_storage_when_configured() {
        let with = AZURE_AI.replacen(r#""signIn""#, r#""meetingStorage":{"vendor":"azure","account":"acmearvidmeetings","container":"meetings","audio":false},"signIn""#, 1);
        let (_, d) = ready(run(true, Some(&with), Some(&ms_clients())));
        assert_eq!(d.storage, Some(StorageDestination { account: "acmearvidmeetings".into(), container: "meetings".into() }));
        let json = serde_json::to_value(&d).unwrap();
        assert_eq!((json["storage"]["account"].as_str(), json["storage"]["container"].as_str()), (Some("acmearvidmeetings"), Some("meetings")));
        let (_, d) = ready(run(true, Some(AZURE_AI), Some(&ms_clients())));
        assert_eq!(d.storage, None, "no block, no storage line");
    }

    #[test]
    fn a_google_sign_in_names_no_storage_even_with_a_block() {
        let with = google_ai(Some("acme.com")).replacen(r#""signIn""#, r#""meetingStorage":{"vendor":"azure","account":"acmearvidmeetings","container":"meetings","audio":false},"signIn""#, 1);
        let (_, d) = ready(run(true, Some(&with), Some(GOOGLE_FILE)));
        assert_eq!((d.provider, d.storage), ("google", None), "the uploader never runs for a Google sign-in");
    }

    #[test]
    fn server_mode_destination_has_no_storage() {
        let (_, d) = ready(setup_from(false, || panic!("never"), ms_choice, Some(&ms_clients()), (None, None)));
        assert_eq!(d.storage, None);
        let (_, d) = ready(setup_from(false, || panic!("never"), example_choice, Some(GOOGLE_FILE), (None, None)));
        assert_eq!(d.storage, None);
    }

    #[test]
    fn server_mode_never_reads_ai_json() {
        let read = Cell::new(false);
        let o = setup_from(false, || { read.set(true); None }, example_choice, Some(GOOGLE_FILE), (None, None));
        assert!(!read.get(), "the full build never reads ai.json");
        assert!(matches!(o, SetupOutcome::Ready(..)));
        // Even with an Azure file and a Microsoft client sitting there, the full build is Google with its chosen domain.
        let (s, _) = ready(setup_from(false, || panic!("never"), example_choice, Some(&format!(r#"{{"google":{{"clientId":"gid","clientSecret":"s"}},"microsoft":{{"tenantId":"{TENANT}","clientId":"{APP}"}}}}"#)), (None, None)));
        assert_eq!((s.provider, s.pin), (LoginProvider::Google, Pin::GoogleDomain("example.com".into())));
    }

    fn ms_choice() -> Option<Result<Option<SignInChoice>, ConfigError>> {
        Some(Ok(Some(SignInChoice { provider: LoginProvider::Microsoft, domain: None })))
    }

    /// What a build's baked `signIn` block gives in server mode, with a made-up domain.
    fn example_choice() -> Option<Result<Option<SignInChoice>, ConfigError>> {
        Some(Ok(Some(SignInChoice { provider: LoginProvider::Google, domain: Some("example.com".into()) })))
    }

    #[test]
    fn server_mode_with_no_choice_has_no_setup_even_with_a_google_client_baked() {
        // No block, no document, or a file that names no provider (the reader falls back to the baked document before
        // this point): the build names no domain, and there is no built-in one, so there is nothing to sign in with.
        let baked = (Some("bid"), Some("bsecret"));
        for choice in [None, Some(Ok(None)), Some(Err(ConfigError::Missing))] {
            assert_eq!(setup_from(false, || panic!("never"), || choice, Some(GOOGLE_FILE), baked), SetupOutcome::None);
        }
    }

    #[test]
    fn server_mode_microsoft_is_the_direct_mode_entra_setup() {
        let direct = ready(run(true, Some(AZURE_AI), Some(&ms_clients()))).0;
        let (s, d) = ready(setup_from(false, || panic!("never"), ms_choice, Some(&ms_clients()), (None, None)));
        assert_eq!(s, direct);
        assert_eq!((s.provider, s.pin.clone()), (LoginProvider::Microsoft, Pin::MicrosoftTenant(TENANT.into())));
        assert_eq!(s.config, microsoft::sign_in_config(TENANT).unwrap());
        assert_eq!((d.vendor, d.provider, d.domain, d.tenant_id.as_deref()), ("google", "microsoft", None, Some(TENANT)));
    }

    #[test]
    fn server_mode_microsoft_without_good_ids_is_invalid() {
        let no = SetupOutcome::Invalid(NO_MICROSOFT.into());
        assert_eq!(setup_from(false, || panic!("never"), ms_choice, Some(GOOGLE_FILE), (None, None)), no);
        assert_eq!(setup_from(false, || panic!("never"), ms_choice, None, (None, None)), no);
        let bad = format!(r#"{{"microsoft":{{"tenantId":"acme","clientId":"{APP}"}}}}"#);
        assert_eq!(setup_from(false, || panic!("never"), ms_choice, Some(&bad), (None, None)), SetupOutcome::Invalid(BAD_MICROSOFT.into()));
    }

    #[test]
    fn server_mode_google_choice_pins_the_chosen_domain_with_the_server_scopes() {
        let choice = || Some(Ok(Some(SignInChoice { provider: LoginProvider::Google, domain: Some("acme.example".into()) })));
        let (s, d) = ready(setup_from(false, || panic!("never"), choice, Some(GOOGLE_FILE), (None, None)));
        assert_eq!((s.provider, s.pin.clone()), (LoginProvider::Google, Pin::GoogleDomain("acme.example".into())));
        let url = crate::oauth::auth_url(&s.config, "gid", "http://127.0.0.1:4321", "chal", "st");
        assert!(url.contains("hd=acme.example"), "{url}");
        assert!(url.contains("scope=openid+email+profile"), "{url}");
        assert_eq!(url.matches("hd=").count(), 1, "exactly one domain hint: {url}");
        assert_eq!(d.domain.as_deref(), Some("acme.example"));
        let bad = || Some(Ok(Some(SignInChoice { provider: LoginProvider::Google, domain: Some("acme".into()) })));
        assert_eq!(setup_from(false, || panic!("never"), bad, Some(GOOGLE_FILE), (None, None)), SetupOutcome::Invalid(BAD_DOMAIN.into()));
        assert_eq!(setup_from(false, || panic!("never"), choice, None, (None, None)), SetupOutcome::None, "no Google client: nothing to sign in with");
    }

    #[test]
    fn server_mode_with_a_broken_sign_in_block_is_invalid() {
        let broken = || Some(Err(ConfigError::Invalid("unknown sign-in provider".into())));
        assert_eq!(setup_from(false, || panic!("never"), broken, Some(GOOGLE_FILE), (None, None)), SetupOutcome::Invalid("ai.json: unknown sign-in provider".into()));
    }

    #[test]
    fn server_mode_never_reads_the_ai_vendor() {
        // Only the sign-in choice may be asked for; the vendor reader panics, and direct mode never asks for the choice.
        let asked = Cell::new(0);
        let _ = setup_from(false, || panic!("the vendor is never read in server mode"), || { asked.set(asked.get() + 1); None }, Some(GOOGLE_FILE), (None, None));
        assert_eq!(asked.get(), 1);
        let _ = setup_from(true, || None, || panic!("direct mode reads ai.json whole, never the choice alone"), Some(GOOGLE_FILE), (None, None));
    }

    #[test]
    fn server_mode_is_todays_url_byte_for_byte() {
        let (s, d) = ready(setup_from(false, || panic!("never"), example_choice, Some(GOOGLE_FILE), (None, None)));
        let with_hd = crate::oauth::ProviderConfig { extra_auth_params: &[("access_type", "offline"), ("prompt", "consent"), ("hd", "example.com")], ..google::SIGN_IN };
        let was = crate::oauth::auth_url(&with_hd, "gid", "http://127.0.0.1:4321", "chal", "st");
        assert_eq!(crate::oauth::auth_url(&s.config, "gid", "http://127.0.0.1:4321", "chal", "st"), was);
        assert_eq!(s.client, OAuthClient { client_id: "gid".into(), client_secret: Some("GSECRET".into()) });
        assert_eq!((d.provider, d.domain.as_deref()), ("google", Some("example.com")));
        assert_eq!(setup_from(false, || panic!("never"), example_choice, None, (None, None)), SetupOutcome::None, "no client: nothing to sign in with");
        let baked = setup_from(false, || panic!("never"), example_choice, None, (Some("bid"), Some("bsecret")));
        assert_eq!(ready(baked).0.client.client_id, "bid", "the build's own client");
    }

    #[test]
    fn google_direct_files_with_a_domain_give_google_cloud_hint_and_pin() {
        let (s, d) = ready(run(true, Some(&google_ai(Some("acme.com"))), Some(GOOGLE_FILE)));
        assert_eq!((s.provider, s.pin.clone()), (LoginProvider::Google, Pin::GoogleDomain("acme.com".into())));
        let p = params(&s.config);
        assert_eq!(p["hd"], "acme.com");
        assert!(p["scope"].contains("cloud-platform") && p["scope"].starts_with("openid email profile"));
        assert_eq!((p["access_type"].as_str(), p["prompt"].as_str()), ("offline", "consent"));
        assert_eq!(s.config.refresh_scope, None, "Google wants no scope on a refresh");
        assert_eq!((d.vendor, d.provider, d.domain.as_deref(), d.project.as_deref(), d.region.as_deref(), d.tenant_id.clone(), d.host.clone()), ("google", "google", Some("acme.com"), Some("acme-ai-1"), Some("eu"), None, None));
        let other = ready(run(true, Some(&google_ai(Some("other.org"))), Some(GOOGLE_FILE))).0;
        assert_eq!(params(&other.config)["hd"], "other.org");
    }

    #[test]
    fn todays_google_direct_files_without_a_domain_are_refused_with_the_reason() {
        let no_domain = "ai.json: no sign-in domain. Import the setup files from your IT person again";
        assert_eq!(run(true, Some(&google_ai(None)), Some(GOOGLE_FILE)), SetupOutcome::Invalid(no_domain.into()));
        let blank = r#"{"vendor":"google","google":{"project":"p"},"signIn":{"provider":"google","domain":"  "}}"#;
        assert_eq!(run(true, Some(blank), Some(GOOGLE_FILE)), SetupOutcome::Invalid(no_domain.into()), "a blank domain is no domain");
    }

    #[test]
    fn the_domain_reaches_the_hint_and_the_pin_only_as_a_domain_name() {
        for bad in ["acme", "Acme.com", "acme.com.", ".acme.com", "-acme.com", "acme-.com", "acme..com", "acme.com&hd=evil.com", "acme.com/x", "acme com", "ac me.com", "acme.com\n", "äcme.com", &format!("{}.com", "a".repeat(250))] {
            let ai = format!(r#"{{"vendor":"google","google":{{"project":"p"}},"signIn":{{"provider":"google","domain":{}}}}}"#, serde_json::to_string(bad).unwrap());
            // `parse` trims, so a trailing newline is already gone there; the rest reach the check.
            let want = SetupOutcome::Invalid("ai.json: the sign-in domain is not a domain name".into());
            let got = run(true, Some(&ai), Some(GOOGLE_FILE));
            if bad == "acme.com\n" {
                assert!(matches!(got, SetupOutcome::Ready(..)), "trimmed by the parser");
            } else {
                assert_eq!(got, want, "{bad:?}");
            }
        }
        for good in ["acme.com", "a.b.acme-1.co.uk", "acme.onmicrosoft.com", "xn--acme-9ua.no"] {
            assert!(domain_ok(good), "{good}");
        }
        // A Microsoft file's domain is display only, but it is still a domain name.
        let ai = AZURE_AI.replace("acme.com", "acme.com&x=1");
        assert_eq!(run(true, Some(&ai), Some(&ms_clients())), SetupOutcome::Invalid("ai.json: the sign-in domain is not a domain name".into()));
    }

    #[test]
    fn google_pin_compares_the_hd_claim_exactly() {
        let c = |hd: Option<&str>, verified: bool| IdClaims { sub: "1".into(), iss: "i".into(), aud: "a".into(), exp: 1, email: Some("k@acme.com".into()), email_verified: verified, hd: hd.map(String::from), name: Some("K".into()), tid: None, oid: None, preferred_username: None };
        let (s, _) = ready(run(true, Some(&google_ai(Some("acme.com"))), Some(GOOGLE_FILE)));
        assert_eq!(s.accept(&c(Some("acme.com"), true)), Ok(("K".into(), "k@acme.com".into())));
        assert_eq!(s.accept(&c(Some("example.com"), true)), Err("Use your acme.com account".into()), "another domain is not the file's");
        assert_eq!(s.accept(&c(None, true)), Err("Use your acme.com account".into()));
        assert_eq!(s.accept(&c(Some("acme.com"), false)), Err("Use your acme.com account".into()));
    }

    #[test]
    fn azure_files_give_the_microsoft_config_and_pin_the_tenant() {
        let (s, d) = ready(run(true, Some(AZURE_AI), Some(&ms_clients())));
        assert_eq!((s.provider, s.pin.clone()), (LoginProvider::Microsoft, Pin::MicrosoftTenant(TENANT.into())));
        assert_eq!(s.client, OAuthClient { client_id: APP.into(), client_secret: None });
        assert_eq!(s.config, microsoft::sign_in_config(TENANT).unwrap());
        assert_eq!((d.vendor, d.provider, d.host.as_deref(), d.region.as_deref(), d.project, d.domain.as_deref(), d.tenant_id.as_deref()), ("azure", "microsoft", Some("acme-ai.services.ai.azure.com"), Some("swedencentral"), None, Some("acme.com"), Some(TENANT)));
        // The pin is the tenant: the file's domain does not matter to it.
        let c = |tid: &str, email: &str| IdClaims { sub: "1".into(), iss: "i".into(), aud: "a".into(), exp: 1, email: Some(email.into()), email_verified: false, hd: Some("acme.com".into()), name: Some("K".into()), tid: Some(tid.into()), oid: None, preferred_username: None };
        assert_eq!(s.accept(&c(TENANT, "k@elsewhere.org")), Ok(("K".into(), "k@elsewhere.org".into())), "the tenant, not the address domain");
        assert!(s.accept(&c("99999999-8888-7777-6666-555555555555", "k@acme.com")).is_err(), "another directory");
        // No domain in the file: the tenant stands alone.
        let bare = AZURE_AI.replace(r#","signIn":{"provider":"microsoft","domain":"acme.com"}"#, "");
        let (_, d) = ready(run(true, Some(&bare), Some(&ms_clients())));
        assert_eq!((d.domain, d.tenant_id.as_deref()), (None, Some(TENANT)));
    }

    #[test]
    fn microsoft_client_problems_are_refused_with_the_file_named() {
        assert_eq!(run(true, Some(AZURE_AI), Some(GOOGLE_FILE)), SetupOutcome::Invalid("oauth-clients.json: no Microsoft sign-in in it".into()), "only a Google client");
        assert_eq!(run(true, Some(AZURE_AI), None), SetupOutcome::Invalid("oauth-clients.json: no Microsoft sign-in in it".into()));
        assert_eq!(run(true, Some(AZURE_AI), Some("not json")), SetupOutcome::Invalid("oauth-clients.json: no Microsoft sign-in in it".into()));
        assert_eq!(run(true, Some(AZURE_AI), Some(&format!(r#"{{"microsoft":{{"tenantId":"{TENANT}"}}}}"#))), SetupOutcome::Invalid("oauth-clients.json: no Microsoft sign-in in it".into()), "no client id");
        let bad = "oauth-clients.json: the Microsoft ids are not GUIDs";
        assert_eq!(run(true, Some(AZURE_AI), Some(&format!(r#"{{"microsoft":{{"tenantId":"common","clientId":"{APP}"}}}}"#))), SetupOutcome::Invalid(bad.into()));
        assert_eq!(run(true, Some(AZURE_AI), Some(&format!(r#"{{"microsoft":{{"tenantId":"{TENANT}","clientId":"app"}}}}"#))), SetupOutcome::Invalid(bad.into()));
        assert_eq!(run(true, Some(AZURE_AI), Some(&format!(r#"{{"microsoft":{{"tenantId":"../x","clientId":"{APP}"}}}}"#))), SetupOutcome::Invalid(bad.into()), "the tenant goes into a path");
    }

    #[test]
    fn google_with_no_client_in_the_files_is_refused() {
        assert_eq!(run(true, Some(&google_ai(Some("acme.com"))), None), SetupOutcome::Invalid("oauth-clients.json: no Google sign-in in it".into()));
        assert_eq!(run(true, Some(&google_ai(Some("acme.com"))), Some(&ms_clients())), SetupOutcome::Invalid("oauth-clients.json: no Google sign-in in it".into()));
    }

    #[test]
    fn no_ai_json_gives_none_and_a_broken_one_gives_its_reason() {
        assert_eq!(run(true, None, Some(GOOGLE_FILE)), SetupOutcome::None);
        assert_eq!(setup_from(true, || Some(Err(ConfigError::Missing)), || panic!("never"), Some(GOOGLE_FILE), (None, None)), SetupOutcome::None, "no project in it counts as no file");
        assert_eq!(run(true, Some("not json"), Some(GOOGLE_FILE)), SetupOutcome::Invalid("ai.json: not valid JSON".into()));
        assert_eq!(run(true, Some(r#"{"vendor":"aws"}"#), None), SetupOutcome::Invalid("ai.json: unknown vendor".into()));
    }

    #[test]
    fn the_view_carries_the_destination_and_never_a_secret() {
        let (_, d) = ready(run(true, Some(AZURE_AI), Some(&ms_clients())));
        let json = serde_json::to_value(SetupView::Ready(d).json()).unwrap();
        assert_eq!(json["state"], "ready");
        assert_eq!(json["reason"], serde_json::Value::Null);
        assert_eq!(json["destination"]["vendor"], "azure");
        assert_eq!(json["destination"]["host"], "acme-ai.services.ai.azure.com");
        assert_eq!(json["destination"]["tenantId"], TENANT);
        assert_eq!(json["destination"]["provider"], "microsoft");
        let mut keys: Vec<_> = json["destination"].as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["domain", "host", "project", "provider", "region", "storage", "tenantId", "vendor"]);
        let (_, d) = ready(run(true, Some(&google_ai(Some("acme.com"))), Some(GOOGLE_FILE)));
        assert!(!serde_json::to_string(&SetupView::Ready(d).json()).unwrap().contains("GSECRET"));
        let none = serde_json::to_value(SetupView::None.json()).unwrap();
        assert_eq!((none["state"].as_str(), none["destination"].is_null()), (Some("none"), true));
        let bad = serde_json::to_value(SetupView::Invalid("why".into()).json()).unwrap();
        assert_eq!((bad["state"].as_str(), bad["reason"].as_str(), bad["destination"].is_null()), (Some("invalid"), Some("why"), true));
    }

    #[test]
    fn the_provider_words_come_from_the_provider() {
        assert_eq!((LoginProvider::Google.id(), LoginProvider::Google.name()), ("google", "Google"));
        assert_eq!((LoginProvider::Microsoft.id(), LoginProvider::Microsoft.name()), ("microsoft", "Microsoft"));
    }

    /// The provider reaches the keychain only through the setup: no file under `login/` but `setup.rs` (the one that
    /// builds it) and `secrets.rs` (the one that maps it to an account) names a `LoginProvider` variant outside its tests.
    #[test]
    fn no_login_file_but_the_setup_names_a_provider_in_production_code() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/login");
        let mut checked = 0;
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().to_string();
            if !name.ends_with(".rs") || name == "setup.rs" || name == "secrets.rs" {
                continue;
            }
            let src = std::fs::read_to_string(&path).unwrap();
            let prod = src.split("#[cfg(test)]\nmod tests").next().unwrap();
            assert_eq!(prod.matches(concat!("LoginProvider", "::")).count(), 0, "{name} names a provider: take it from the setup");
            checked += 1;
        }
        assert!(checked >= 8, "the scan found the login files");
    }
}
