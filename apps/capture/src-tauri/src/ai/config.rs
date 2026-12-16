//! `ai.json`, the per-install file that names the vendor and its project: `<app-data>/ai.json` (`ai.dev.json` in a
//! dev build), the same pattern as `oauth-clients.json`. For Google:
//! `{ "vendor": "google", "google": { "project": "<id>", "location": "eu" } }`.
//! Only `eu` is accepted. The project in the file is the one that pays: it goes into the request URL.
//!
//! For Azure: `{ "vendor": "azure", "azure": { "endpoint": "https://<name>.services.ai.azure.com", "region":
//! "swedencentral", "scope": "https://cognitiveservices.azure.com/.default", "deployments": { "chat": "<name>" },
//! "voiceLive": { "endpoint": "wss://<name>.services.ai.azure.com/voice-live/realtime", "phraseList": [..] } } }`.
//! The endpoint is where the bearer token goes, so it is checked, not trusted.
//!
//! For an Arvid account: `{ "vendor": "arvid", "arvid": { "server": "https://<host>" } }` and nothing else. The imported
//! file also holds `arvid.key`; the import keeps it in the Keychain and writes this file without it (`import_key` is the
//! one reader of the key, and the loader never holds it). An account has no `signIn` and no `meetingStorage`.
//! The other shape names the account's website and no key: `{ "vendor": "arvid", "arvid": { "site": "https://<host>",
//! "server": "https://<host>" } }`; the key then comes by Connect. A dev build also takes `http://localhost:<port>` for
//! either address.
//!
//! Either of the other two files may carry `"signIn": { "provider": "google" | "microsoft", "domain": "<domain>" }`. Without it the
//! provider is the vendor's. A missing Google domain is parsed as `None`; the sign-in setup refuses it in Direct
//! mode (no built-in domain). Azure pins, each for the bearer token's sake: the endpoint host, Voice Live on the same
//! host, the one scope, and the region. Microsoft needs no domain: its tenant (from `oauth-clients.json`) is the pin.

use std::path::PathBuf;

use serde_json::Value;

use super::arvid;
use super::azure;
use super::google;
use super::provider::Vendor;
use super::storage_config::{self, MeetingStorage};
use crate::identity;
use crate::login::setup::LoginProvider;

#[cfg(not(debug_assertions))]
pub(crate) const FILE: &str = "ai.json";
#[cfg(debug_assertions)]
pub(crate) const FILE: &str = "ai.dev.json";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ConfigError {
    /// No file, or no project in it.
    Missing,
    /// The file is there and wrong; the text says how, without echoing its content.
    Invalid(String),
}

impl ConfigError {
    /// What `ai_status_get` shows.
    pub(crate) fn reason(&self) -> String {
        match self {
            ConfigError::Missing => "Add the Google Cloud project (ai.json)".into(),
            ConfigError::Invalid(why) => format!("ai.json: {why}. Fix it, then restart Arvid"),
        }
    }
}

/// How the person signs in, as the file says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SignInChoice {
    pub provider: LoginProvider,
    /// The allowed Workspace domain (Google). Microsoft has none: its pin is the tenant.
    pub domain: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AiFile {
    pub vendor: Vendor,
    /// `None` only for an Arvid account, which has no sign-in.
    pub sign_in: Option<SignInChoice>,
    /// Where finished meetings are copied, if `ai.json` names a container.
    pub meeting_storage: Option<MeetingStorage>,
}

fn invalid<T>(why: &str) -> Result<T, ConfigError> {
    Err(ConfigError::Invalid(why.into()))
}

/// A project id is lowercase letters, digits and hyphens (a domain-scoped one adds dots and a colon). It goes into a
/// URL path, so anything else is refused rather than escaped.
fn project_ok(p: &str) -> bool {
    p.len() <= 100 && p.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '.' | ':'))
}

/// A resource name, the part before `.services.ai.azure.com`: lowercase letters, digits and hyphens.
fn azure_name_ok(n: &str) -> bool {
    !n.is_empty() && n.len() <= 64 && n.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// A deployment name goes into a URL path: letters, digits, dots, underscores and hyphens only.
fn deployment_ok(d: &str) -> bool {
    !d.is_empty() && d.len() <= 64 && d.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn parse_google(v: &Value) -> Result<Vendor, ConfigError> {
    let g = &v["google"];
    let project = g["project"].as_str().map(str::trim).filter(|p| !p.is_empty()).ok_or(ConfigError::Missing)?;
    if !project_ok(project) {
        return invalid("the project id has characters a project id cannot have");
    }
    match g["location"].as_str() {
        None | Some("eu") => {}
        Some(_) => return invalid("only the eu location is supported"),
    }
    Ok(Vendor::Google(google::Config { project: project.to_string() }))
}

fn parse_azure(v: &Value) -> Result<Vendor, ConfigError> {
    let a = &v["azure"];
    if !a.is_object() {
        return invalid("no azure block");
    }
    // The bearer token goes to this host: exactly https://<name>.services.ai.azure.com, no path, port or userinfo.
    let name = a["endpoint"]
        .as_str()
        .and_then(|e| e.strip_prefix("https://"))
        .and_then(|e| e.strip_suffix(azure::HOST_SUFFIX))
        .filter(|n| azure_name_ok(n))
        .ok_or_else(|| ConfigError::Invalid("the Azure endpoint must be https://<name>.services.ai.azure.com".into()))?;
    let host = format!("{name}{}", azure::HOST_SUFFIX);
    if a["scope"].as_str() != Some(azure::SCOPE) {
        return invalid("the Azure scope must be https://cognitiveservices.azure.com/.default");
    }
    if a["region"].as_str() != Some(azure::REGION) {
        return invalid("only the swedencentral region is supported");
    }
    let chat_deployment = match &a["deployments"]["chat"] {
        Value::Null => None,
        Value::String(d) if deployment_ok(d) => Some(d.clone()),
        _ => return invalid("the chat deployment name has characters a deployment name cannot have"),
    };
    let live = &a["voiceLive"];
    let voice_live_url = match live["endpoint"].as_str() {
        None => None,
        Some(u) if u == format!("wss://{host}{}", azure::VOICE_LIVE_PATH) => Some(u.to_string()),
        Some(_) => return invalid("the Azure voice endpoint must be wss://<same name>.services.ai.azure.com/voice-live/realtime"),
    };
    let phrase_list = match &live["phraseList"] {
        Value::Null => Vec::new(),
        Value::Array(items) => items.iter().map(|i| i.as_str().map(str::to_string)).collect::<Option<Vec<_>>>().ok_or_else(|| ConfigError::Invalid("the phrase list must be strings".into()))?,
        _ => return invalid("the phrase list must be strings"),
    };
    Ok(Vendor::Azure(azure::Config { host, region: azure::REGION.into(), chat_deployment, voice_live_url, phrase_list }))
}

/// The account file: only `vendor` and `arvid` at the top level, `arvid.server` an address the one address check
/// accepts, and `arvid.site` (optional) the same. The check gets the build's dev-ness, never the file's.
/// `arvid.key` is not read here. No refusal echoes a value from the file.
fn parse_arvid(v: &Value) -> Result<Vendor, ConfigError> {
    let Some(top) = v.as_object() else { return invalid("not valid JSON") };
    if top.contains_key("signIn") {
        return invalid("an Arvid account has no sign-in");
    }
    if top.contains_key("meetingStorage") {
        return invalid("an Arvid account has no meeting storage");
    }
    if top.keys().any(|k| k != "vendor" && k != "arvid" && k != "keepSound") {
        return invalid("an Arvid account setup holds only a vendor, an arvid block and the optional keepSound");
    }
    let Some(block) = v["arvid"].as_object() else { return invalid("no arvid block") };
    let Some(server) = block.get("server").and_then(Value::as_str) else { return invalid("the Arvid account needs a server address") };
    if arvid::address_ok(server, identity::DEBUG).is_none() {
        return invalid("the Arvid account server must be https://<host> with no path");
    }
    let site = match block.get("site") {
        None => None,
        Some(Value::String(site)) if arvid::address_ok(site, identity::DEBUG).is_some() => Some(site.clone()),
        Some(_) => return invalid("the Arvid account website must be https://<host> with no path"),
    };
    Ok(Vendor::Arvid(arvid::Config { server: server.to_string(), site }))
}

/// The key of an account file, for the import only: required, and an account key. It is never part of `AiFile`.
pub(crate) fn import_key(json: &str) -> Result<String, ConfigError> {
    let v: Value = serde_json::from_str(json).map_err(|_| ConfigError::Invalid("not valid JSON".into()))?;
    let Some(key) = v["arvid"]["key"].as_str() else { return invalid("the Arvid account needs a key") };
    if !arvid::key_ok(key) {
        return invalid("the Arvid account key is not an account key");
    }
    Ok(key.to_string())
}

/// `signIn`: absent gives the vendor's provider. A provider other than the vendor's is refused for now.
fn parse_sign_in(v: &Value, vendor: &Vendor) -> Result<SignInChoice, ConfigError> {
    let (own, own_name) = match vendor {
        Vendor::Google(_) => (LoginProvider::Google, "Google"),
        Vendor::Azure(_) => (LoginProvider::Microsoft, "Azure"),
        Vendor::Arvid(_) => return invalid("an Arvid account has no sign-in"),
    };
    let si = &v["signIn"];
    let provider = match &si["provider"] {
        Value::Null => own,
        Value::String(p) if p == "google" => LoginProvider::Google,
        Value::String(p) if p == "microsoft" => LoginProvider::Microsoft,
        _ => return invalid("unknown sign-in provider"),
    };
    if provider != own {
        let named = if provider == LoginProvider::Google { "google" } else { "microsoft" };
        return Err(ConfigError::Invalid(format!("signing in with {named} for {own_name} AI is not supported yet")));
    }
    let domain = si["domain"].as_str().map(str::trim).filter(|d| !d.is_empty()).map(str::to_string);
    Ok(SignInChoice { provider, domain })
}

pub(crate) fn parse(json: &str) -> Result<AiFile, ConfigError> {
    let v: Value = serde_json::from_str(json).map_err(|_| ConfigError::Invalid("not valid JSON".into()))?;
    let vendor = match v["vendor"].as_str() {
        Some("google") => parse_google(&v)?,
        Some("azure") => parse_azure(&v)?,
        Some("arvid") => parse_arvid(&v)?,
        Some(_) => return invalid("unknown vendor"),
        None => return invalid("no vendor"),
    };
    if matches!(vendor, Vendor::Arvid(_)) {
        return Ok(AiFile { vendor, sign_in: None, meeting_storage: None });
    }
    let sign_in = Some(parse_sign_in(&v, &vendor)?);
    let meeting_storage = storage_config::parse_value(&v)?;
    Ok(AiFile { vendor, sign_in, meeting_storage })
}

/// Only the `signIn` block, for the full build (server mode): which provider the person signs in with, if the file
/// names one. An absent block, or an absent or null `provider`, is `None`. `vendor` and `meetingStorage` are never read.
pub(crate) fn parse_sign_in_choice(json: &str) -> Result<Option<SignInChoice>, ConfigError> {
    let v: Value = serde_json::from_str(json).map_err(|_| ConfigError::Invalid("not valid JSON".into()))?;
    let si = &v["signIn"];
    let provider = match &si["provider"] {
        Value::Null => return Ok(None),
        Value::String(p) if p == "google" => LoginProvider::Google,
        Value::String(p) if p == "microsoft" => LoginProvider::Microsoft,
        _ => return invalid("unknown sign-in provider"),
    };
    let domain = si["domain"].as_str().map(str::trim).filter(|d| !d.is_empty()).map(str::to_string);
    if provider == LoginProvider::Google && domain.is_none() {
        return invalid("no sign-in domain");
    }
    Ok(Some(SignInChoice { provider, domain }))
}

/// The one value server mode and Direct mode both read from the setup document: whether the voice files stay. Only an
/// explicit `true` keeps them; `false` and any other value mean they go. `None` when the document does not say (no key,
/// or not JSON), so the next document is asked, and when none does they go.
pub(crate) fn parse_keep_sound(json: &str) -> Option<bool> {
    let v: Value = serde_json::from_str(json).ok()?;
    match v.get("keepSound")? {
        Value::Bool(b) => Some(*b),
        _ => Some(false),
    }
}

/// `keepSound` from the per-install file, else from the baked document; false when neither says. Nothing else of the
/// document is read, so server mode may call it.
pub(crate) fn read_keep_sound(dir: Option<PathBuf>, baked: Option<&str>) -> bool {
    let from_file = dir.and_then(|d| std::fs::read_to_string(d.join(FILE)).ok()).and_then(|t| parse_keep_sound(&t));
    from_file.or_else(|| baked.and_then(parse_keep_sound)).unwrap_or(false)
}

/// The `ai.json` baked into this build (`ARVID_SETUP_AI_JSON` at build time), if any.
pub(crate) const BAKED_AI_JSON: Option<&str> = option_env!("ARVID_SETUP_AI_JSON");

/// The text of `ai.json`: the per-install file if it exists (even if broken, with no fallback to the baked one here; see
/// `read_sign_in_choice` for the one reader that does fall back); else
/// the baked document if it is non-empty after trim; else `Missing`. A file that cannot be read is `Invalid`.
pub(crate) fn read_text(dir: Option<PathBuf>, baked: Option<&str>) -> Result<String, ConfigError> {
    if let Some(dir) = dir {
        match std::fs::read_to_string(dir.join(FILE)) {
            Ok(text) => return Ok(text),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(ConfigError::Invalid("the file cannot be read".into())),
        }
    }
    baked.filter(|b| !b.trim().is_empty()).map(str::to_string).ok_or(ConfigError::Missing)
}

/// What server mode reads of `ai.json`: only the `signIn` block. The per-install file counts only when it names a
/// provider, or when its block is broken (that error stands, so the row names the problem). A file that is missing,
/// cannot be read, or names no provider (a leftover vendor-only file) gives way to the baked document, which is where
/// the full build's sign-in domain comes from. `None` is no choice at all (no usable document); the whole file is
/// never parsed.
pub(crate) fn read_sign_in_choice(dir: Option<PathBuf>, baked: Option<&str>) -> Option<Result<Option<SignInChoice>, ConfigError>> {
    let from_file = dir.and_then(|d| read_text(Some(d), None).ok()).map(|t| parse_sign_in_choice(&t));
    if !matches!(from_file, None | Some(Ok(None))) {
        return from_file;
    }
    let from_baked = baked.filter(|b| !b.trim().is_empty()).map(parse_sign_in_choice);
    from_baked.or(from_file)
}

pub(crate) fn load_with(dir: Option<PathBuf>, baked: Option<&str>) -> Result<AiFile, ConfigError> {
    read_text(dir, baked).and_then(|text| parse(&text))
}

/// Reads the file, else the document baked into this build.
pub(crate) fn load(dir: Option<PathBuf>) -> Result<AiFile, ConfigError> {
    load_with(dir, BAKED_AI_JSON)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::login::setup::LoginProvider;

    fn project_of(json: &str) -> Result<String, ConfigError> {
        parse(json).map(|f| match f.vendor {
            Vendor::Google(c) => c.project,
            Vendor::Azure(_) | Vendor::Arvid(_) => panic!("not a google file"),
        })
    }

    fn invalid(why: &str) -> ConfigError {
        ConfigError::Invalid(why.into())
    }

    #[test]
    fn the_file_table() {
        let ok = r#"{"vendor":"google","google":{"project":"acme-ai-1","location":"eu"}}"#;
        assert_eq!(project_of(ok), Ok("acme-ai-1".into()));
        assert_eq!(project_of(r#"{"vendor":"google","google":{"project":" acme-ai-1 "}}"#), Ok("acme-ai-1".into()), "the location defaults to eu; spaces are trimmed");
        assert_eq!(project_of(r#"{"vendor":"google","google":{"project":"example.com:acme"}}"#), Ok("example.com:acme".into()), "a domain-scoped project id");
        let rows: [(&str, ConfigError); 9] = [
            (r#"{"vendor":"google","google":{}}"#, ConfigError::Missing),
            (r#"{"vendor":"google","google":{"project":""}}"#, ConfigError::Missing),
            (r#"{"vendor":"google"}"#, ConfigError::Missing),
            (r#"{"vendor":"google","google":{"project":"p","location":"us"}}"#, invalid("only the eu location is supported")),
            (r#"{"vendor":"google","google":{"project":"p","location":"europe-west3"}}"#, invalid("only the eu location is supported")),
            (r#"{"vendor":"aws","google":{"project":"p"}}"#, invalid("unknown vendor")),
            (r#"{"google":{"project":"p"}}"#, invalid("no vendor")),
            ("not json", invalid("not valid JSON")),
            (r#"{"vendor":"google","google":{"project":"a/b?x=1"}}"#, invalid("the project id has characters a project id cannot have")),
        ];
        for (json, want) in rows {
            assert_eq!(project_of(json), Err(want), "{json}");
        }
    }

    #[test]
    fn the_sign_in_choice_reads_only_the_sign_in_block() {
        let g = |domain: &str| Ok(Some(SignInChoice { provider: LoginProvider::Google, domain: Some(domain.into()) }));
        let ms = |domain: Option<&str>| Ok(Some(SignInChoice { provider: LoginProvider::Microsoft, domain: domain.map(Into::into) }));
        let rows: [(&str, Result<Option<SignInChoice>, ConfigError>); 13] = [
            ("{}", Ok(None)),
            (r#"{"signIn":{}}"#, Ok(None)),
            (r#"{"signIn":{"provider":null}}"#, Ok(None)),
            (r#"{"signIn":{"domain":"acme.example"}}"#, Ok(None)),
            (r#"{"signIn":{"provider":"microsoft"}}"#, ms(None)),
            (r#"{"signIn":{"provider":"microsoft","domain":" acme.example "}}"#, ms(Some("acme.example"))),
            (r#"{"signIn":{"provider":"google","domain":"acme.example"}}"#, g("acme.example")),
            (r#"{"signIn":{"provider":"google"}}"#, Err(invalid("no sign-in domain"))),
            (r#"{"signIn":{"provider":"google","domain":"  "}}"#, Err(invalid("no sign-in domain"))),
            (r#"{"signIn":{"provider":"okta"}}"#, Err(invalid("unknown sign-in provider"))),
            (r#"{"signIn":{"provider":7}}"#, Err(invalid("unknown sign-in provider"))),
            ("not json", Err(invalid("not valid JSON"))),
            // Nothing outside `signIn` is read: a broken vendor or storage block does not matter here.
            (r#"{"vendor":"aws","google":7,"meetingStorage":"x","signIn":{"provider":"microsoft"}}"#, ms(None)),
        ];
        for (json, want) in rows {
            assert_eq!(parse_sign_in_choice(json), want, "{json}");
        }
    }

    const AZURE: &str = r#"{"vendor":"azure","azure":{"endpoint":"https://acme-ai.services.ai.azure.com","region":"swedencentral","scope":"https://cognitiveservices.azure.com/.default","deployments":{"chat":"gpt-acme"},"voiceLive":{"endpoint":"wss://acme-ai.services.ai.azure.com/voice-live/realtime","phraseList":["Acme","Arvid"]}},"signIn":{"provider":"microsoft","domain":"acme.com"}}"#;

    /// The AZURE file with one piece of the text swapped.
    fn azure_with(from: &str, to: &str) -> String {
        assert!(AZURE.contains(from), "{from}");
        AZURE.replacen(from, to, 1)
    }

    #[test]
    fn the_azure_example_parses() {
        let f = parse(AZURE).unwrap();
        assert_eq!(
            f.vendor,
            Vendor::Azure(azure::Config {
                host: "acme-ai.services.ai.azure.com".into(),
                region: "swedencentral".into(),
                chat_deployment: Some("gpt-acme".into()),
                voice_live_url: Some("wss://acme-ai.services.ai.azure.com/voice-live/realtime".into()),
                phrase_list: vec!["Acme".into(), "Arvid".into()],
            })
        );
        assert_eq!(f.sign_in, Some(SignInChoice { provider: LoginProvider::Microsoft, domain: Some("acme.com".into()) }));
    }

    /// What Terraform wrote before signIn: no signIn, no chat deployment.
    #[test]
    fn the_terraform_output_of_today_parses() {
        let json = r#"{"vendor":"azure","azure":{"endpoint":"https://acme-ai.services.ai.azure.com","region":"swedencentral","scope":"https://cognitiveservices.azure.com/.default","deployments":{},"voiceLive":{"endpoint":"wss://acme-ai.services.ai.azure.com/voice-live/realtime","phraseList":["Acme","Arvid"]}}}"#;
        let f = parse(json).unwrap();
        assert_eq!(f.sign_in, Some(SignInChoice { provider: LoginProvider::Microsoft, domain: None }));
        let Vendor::Azure(c) = f.vendor else { panic!("azure") };
        assert_eq!(c.chat_deployment, None);
        assert_eq!(c.phrase_list, vec!["Acme".to_string(), "Arvid".to_string()]);
        // The optional pieces may all be absent.
        let bare = r#"{"vendor":"azure","azure":{"endpoint":"https://a.services.ai.azure.com","region":"swedencentral","scope":"https://cognitiveservices.azure.com/.default"}}"#;
        let Vendor::Azure(c) = parse(bare).unwrap().vendor else { panic!("azure") };
        assert_eq!((c.chat_deployment, c.voice_live_url, c.phrase_list.len()), (None, None, 0));
    }

    /// What the two Terraform templates write (outputs.tf), with made-up names.
    #[test]
    fn the_terraform_outputs_with_sign_in_parse() {
        let azure = r#"{"azure":{"deployments":{},"endpoint":"https://acme-arvid-ai.services.ai.azure.com","region":"swedencentral","scope":"https://cognitiveservices.azure.com/.default","voiceLive":{"endpoint":"wss://acme-arvid-ai.services.ai.azure.com/voice-live/realtime","phraseList":["Acme","Arvid"]}},"signIn":{"domain":"acme.onmicrosoft.com","provider":"microsoft"},"vendor":"azure"}"#;
        let f = parse(azure).unwrap();
        assert_eq!(f.sign_in, Some(SignInChoice { provider: LoginProvider::Microsoft, domain: Some("acme.onmicrosoft.com".into()) }));
        let google = r#"{"google":{"location":"eu","project":"acme-arvid"},"signIn":{"domain":"example.com","provider":"google"},"vendor":"google"}"#;
        let f = parse(google).unwrap();
        assert_eq!(f.sign_in, Some(SignInChoice { provider: LoginProvider::Google, domain: Some("example.com".into()) }));
    }

    #[test]
    fn the_azure_checks_table() {
        let rows: Vec<(String, ConfigError)> = vec![
            // The bearer token goes to this host: only a name under services.ai.azure.com.
            (azure_with("https://acme-ai.services.ai.azure.com", "https://evil.example"), invalid("the Azure endpoint must be https://<name>.services.ai.azure.com")),
            (azure_with("https://acme-ai.services.ai.azure.com", "http://acme-ai.services.ai.azure.com"), invalid("the Azure endpoint must be https://<name>.services.ai.azure.com")),
            (azure_with("https://acme-ai.services.ai.azure.com\"", "https://acme-ai.services.ai.azure.com/openai\""), invalid("the Azure endpoint must be https://<name>.services.ai.azure.com")),
            (azure_with("https://acme-ai.services.ai.azure.com\"", "https://acme-ai.services.ai.azure.com/\""), invalid("the Azure endpoint must be https://<name>.services.ai.azure.com")),
            (azure_with("https://acme-ai.services.ai.azure.com\"", "https://evil.example@acme-ai.services.ai.azure.com\""), invalid("the Azure endpoint must be https://<name>.services.ai.azure.com")),
            (azure_with("https://acme-ai.services.ai.azure.com\"", "https://acme-ai.services.ai.azure.com:8443\""), invalid("the Azure endpoint must be https://<name>.services.ai.azure.com")),
            (azure_with("https://acme-ai.services.ai.azure.com\"", "https://evil.example/.services.ai.azure.com\""), invalid("the Azure endpoint must be https://<name>.services.ai.azure.com")),
            (azure_with("https://acme-ai.services.ai.azure.com\"", "https://.services.ai.azure.com\""), invalid("the Azure endpoint must be https://<name>.services.ai.azure.com")),
            (azure_with("\"endpoint\":\"https://acme-ai.services.ai.azure.com\",", ""), invalid("the Azure endpoint must be https://<name>.services.ai.azure.com")),
            (azure_with("https://cognitiveservices.azure.com/.default", "https://evil.example/.default"), invalid("the Azure scope must be https://cognitiveservices.azure.com/.default")),
            (azure_with("\"scope\":\"https://cognitiveservices.azure.com/.default\",", ""), invalid("the Azure scope must be https://cognitiveservices.azure.com/.default")),
            (azure_with("swedencentral", "westeurope"), invalid("only the swedencentral region is supported")),
            (azure_with("\"region\":\"swedencentral\",", ""), invalid("only the swedencentral region is supported")),
            (azure_with("wss://acme-ai.services", "wss://other-ai.services"), invalid("the Azure voice endpoint must be wss://<same name>.services.ai.azure.com/voice-live/realtime")),
            (azure_with("wss://acme-ai.services.ai.azure.com/voice-live/realtime", "wss://evil.example/voice-live/realtime"), invalid("the Azure voice endpoint must be wss://<same name>.services.ai.azure.com/voice-live/realtime")),
            (azure_with("/voice-live/realtime", "/other"), invalid("the Azure voice endpoint must be wss://<same name>.services.ai.azure.com/voice-live/realtime")),
            (azure_with("\"Acme\"", "5"), invalid("the phrase list must be strings")),
            (azure_with("\"phraseList\":[\"Acme\",\"Arvid\"]", "\"phraseList\":\"Acme\""), invalid("the phrase list must be strings")),
            (azure_with("gpt-acme", "a/b"), invalid("the chat deployment name has characters a deployment name cannot have")),
            (r#"{"vendor":"azure"}"#.into(), invalid("no azure block")),
            (r#"{"vendor":"azure","google":{"project":"p"}}"#.into(), invalid("no azure block")),
        ];
        for (json, want) in rows {
            assert_eq!(parse(&json).err(), Some(want), "{json}");
        }
    }

    #[test]
    fn the_sign_in_block_table() {
        let google = |si: &str| format!(r#"{{"vendor":"google","google":{{"project":"acme-ai-1"}}{si}}}"#);
        let choice = |json: &str| parse(json).map(|f| f.sign_in.expect("a cloud vendor has a sign-in"));
        let g = |domain: Option<&str>| SignInChoice { provider: LoginProvider::Google, domain: domain.map(Into::into) };
        let m = |domain: Option<&str>| SignInChoice { provider: LoginProvider::Microsoft, domain: domain.map(Into::into) };

        // Today's Google file: no signIn gives Google with no domain (the sign-in setup refuses that later).
        assert_eq!(choice(&google("")), Ok(g(None)));
        assert_eq!(choice(&google(r#","signIn":{"provider":"google","domain":"acme.com"}"#)), Ok(g(Some("acme.com"))));
        assert_eq!(choice(&google(r#","signIn":{"domain":" acme.com "}"#)), Ok(g(Some("acme.com"))), "no provider: the vendor's; spaces trimmed");
        assert_eq!(choice(&google(r#","signIn":{"provider":"google","domain":""}"#)), Ok(g(None)));
        assert_eq!(choice(&azure_with(r#","signIn":{"provider":"microsoft","domain":"acme.com"}"#, "")), Ok(m(None)), "absent signIn gives the vendor's provider");
        assert_eq!(choice(&azure_with(r#","domain":"acme.com""#, "")), Ok(m(None)));
        assert_eq!(
            choice(&google(r#","signIn":{"provider":"microsoft"}"#)),
            Err(invalid("signing in with microsoft for Google AI is not supported yet"))
        );
        assert_eq!(
            choice(&azure_with(r#""provider":"microsoft""#, r#""provider":"google""#)),
            Err(invalid("signing in with google for Azure AI is not supported yet"))
        );
        for bad in [r#""provider":"okta""#, r#""provider":5"#, r#""provider":"""#] {
            assert_eq!(choice(&google(&format!(r#","signIn":{{{bad}}}"#))), Err(invalid("unknown sign-in provider")), "{bad}");
        }
    }

    #[test]
    fn the_reasons_the_status_shows() {
        assert_eq!(ConfigError::Missing.reason(), "Add the Google Cloud project (ai.json)");
        assert_eq!(ConfigError::Invalid("only the eu location is supported".into()).reason(), "ai.json: only the eu location is supported. Fix it, then restart Arvid");
    }

    #[test]
    fn loading_reads_the_one_file_in_the_app_data_folder() {
        let dir = std::env::temp_dir().join(format!("arvid-ai-config-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(load(Some(dir.clone())).err(), Some(ConfigError::Missing), "no file");
        assert_eq!(load(None).err(), Some(ConfigError::Missing), "no app-data folder");
        std::fs::write(dir.join(FILE), r#"{"vendor":"google","google":{"project":"acme-ai-1"}}"#).unwrap();
        assert!(load(Some(dir.clone())).is_ok());
        std::fs::write(dir.join(FILE), "{").unwrap();
        assert_eq!(load(Some(dir.clone())).err(), Some(ConfigError::Invalid("not valid JSON".into())));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A dev build reads its own file, so it stays off the installed app's project.
    #[test]
    fn a_dev_build_reads_its_own_file() {
        assert_eq!(FILE, if cfg!(debug_assertions) { "ai.dev.json" } else { "ai.json" });
    }

    const BAKED: &str = r#"{"vendor":"azure","azure":{"endpoint":"https://acme-ai.services.ai.azure.com","region":"swedencentral","scope":"https://cognitiveservices.azure.com/.default"}}"#;
    const FILE_GOOGLE: &str = r#"{"vendor":"google","google":{"project":"acme-ai-1"}}"#;

    /// A fresh folder, with `ai.json` in it when `file` is given.
    fn folder(name: &str, file: Option<&str>) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("arvid-ai-baked-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        if let Some(text) = file {
            std::fs::write(dir.join(FILE), text).unwrap();
        }
        dir
    }

    #[test]
    fn baked_only_is_used() {
        let dir = folder("baked-only", None);
        let f = load_with(Some(dir.clone()), Some(BAKED)).unwrap();
        assert!(matches!(f.vendor, Vendor::Azure(_)));
        assert!(load_with(None, Some(BAKED)).is_ok(), "no app-data folder: the baked document still serves");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_file_wins_over_the_baked_document() {
        let dir = folder("file-wins", Some(FILE_GOOGLE));
        let f = load_with(Some(dir.clone()), Some(BAKED)).unwrap();
        assert!(matches!(f.vendor, Vendor::Google(_)));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_broken_file_wins_and_says_invalid() {
        let dir = folder("broken-file", Some("{"));
        assert_eq!(load_with(Some(dir.clone()), Some(BAKED)).err(), Some(ConfigError::Invalid("not valid JSON".into())), "no fallback to the baked document");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_broken_baked_document_says_invalid() {
        let dir = folder("broken-baked", None);
        assert_eq!(load_with(Some(dir.clone()), Some("{")).err(), Some(ConfigError::Invalid("not valid JSON".into())));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// An unset GitHub variable expands to "", so `option_env!` sees `Some("")`.
    #[test]
    fn an_empty_baked_document_is_no_document() {
        let dir = folder("empty-baked", None);
        for empty in ["", "  ", "\n"] {
            assert_eq!(load_with(Some(dir.clone()), Some(empty)).err(), Some(ConfigError::Missing), "{empty:?}");
        }
        assert_eq!(load_with(Some(dir.clone()), None).err(), Some(ConfigError::Missing));
        let _ = std::fs::remove_dir_all(dir);
    }

    const MS_BAKED: &str = r#"{"signIn":{"provider":"microsoft"}}"#;
    fn ms_choice() -> Option<Result<Option<SignInChoice>, ConfigError>> {
        Some(Ok(Some(SignInChoice { provider: LoginProvider::Microsoft, domain: None })))
    }

    #[test]
    fn server_mode_reads_only_the_sign_in_block() {
        let none = folder("choice-none", None);
        assert_eq!(read_sign_in_choice(Some(none.clone()), None), None);
        assert_eq!(read_sign_in_choice(Some(none.clone()), Some("  ")), None, "an empty baked document is no document");
        assert_eq!(read_sign_in_choice(None, None), None);
        assert_eq!(read_sign_in_choice(Some(none.clone()), Some(MS_BAKED)), ms_choice(), "the baked document alone serves");
        let _ = std::fs::remove_dir_all(none);
        let file = folder("choice-file", Some(r#"{"signIn":{"provider":"google","domain":"acme.example"}}"#));
        let want = Some(Ok(Some(SignInChoice { provider: LoginProvider::Google, domain: Some("acme.example".into()) })));
        assert_eq!(read_sign_in_choice(Some(file.clone()), Some(MS_BAKED)), want, "the file wins over the baked document");
        let _ = std::fs::remove_dir_all(file);
        let broken = folder("choice-broken", Some(r#"{"vendor":"aws","meetingStorage":7}"#));
        assert_eq!(read_sign_in_choice(Some(broken.clone()), None), Some(Ok(None)), "a broken vendor or storage block is not read");
        let _ = std::fs::remove_dir_all(broken);
        // A leftover file that names no provider does not hide the baked document: the full build's domain lives there.
        const GOOGLE_BAKED: &str = r#"{"signIn":{"provider":"google","domain":"acme.example"}}"#;
        let google = Some(Ok(Some(SignInChoice { provider: LoginProvider::Google, domain: Some("acme.example".into()) })));
        let vendor_only = folder("choice-vendor-only", Some(r#"{"vendor":"azure"}"#));
        assert_eq!(read_sign_in_choice(Some(vendor_only.clone()), Some(GOOGLE_BAKED)), google, "a file that names no provider falls back to the baked document");
        assert_eq!(read_sign_in_choice(Some(vendor_only.clone()), Some(" ")), Some(Ok(None)), "no baked document: the file's answer stands");
        let _ = std::fs::remove_dir_all(vendor_only);
        let text = folder("choice-text", Some("not json"));
        assert_eq!(read_sign_in_choice(Some(text.clone()), Some(MS_BAKED)), Some(Err(ConfigError::Invalid("not valid JSON".into()))));
        let _ = std::fs::remove_dir_all(text);
    }

    #[test]
    fn the_server_mode_setup_reads_through_read_sign_in_choice() {
        let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/login/load.rs");
        let text = std::fs::read_to_string(src).unwrap();
        let prod = text.split("#[cfg(test)]").next().unwrap();
        assert!(prod.contains("ai_config::read_sign_in_choice(dir.clone(), ai_config::BAKED_AI_JSON)"), "build_setup reads the sign-in choice through read_sign_in_choice with the install folder and the baked document");
        assert!(!prod.contains("parse_sign_in_choice(") && !prod.contains("ai_config::parse("), "server mode never parses the whole file");
    }

    #[test]
    fn both_readers_of_ai_json_go_through_load() {
        let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for (file, call) in [("ai/mod.rs", "config::load("), ("login/load.rs", "ai_config::load(")] {
            let text = std::fs::read_to_string(src.join(file)).unwrap();
            let prod = text.split("#[cfg(test)]").next().unwrap();
            assert!(prod.contains(call), "{file} reads ai.json through {call}");
            assert!(!prod.contains("std::fs"), "{file} reads no file itself");
            assert!(!prod.contains("config::FILE"), "{file} does not name the file");
        }
        let own = std::fs::read_to_string(src.join("ai/config.rs")).unwrap();
        let own_prod = own.split("#[cfg(test)]").next().unwrap();
        assert!(own_prod.contains(concat!("load_with(dir, ", "BAKED_AI_JSON)")), "load hands the baked document to load_with");
    }

    const ACCOUNT_SAVED: &str = r#"{"vendor":"arvid","arvid":{"server":"https://gw.example.test"}}"#;
    const ACCOUNT_IMPORT: &str = r#"{"vendor":"arvid","arvid":{"server":"https://gw.example.test","key":"arvid_ck_test"}}"#;
    const ACCOUNT_SITE: &str = r#"{"vendor":"arvid","arvid":{"site":"https://account.example.test","server":"https://gw.example.test"}}"#;

    #[test]
    fn the_arvid_file_table() {
        for json in [ACCOUNT_SAVED, ACCOUNT_IMPORT] {
            let f = parse(json).unwrap();
            assert_eq!(f.vendor, Vendor::Arvid(arvid::Config { server: "https://gw.example.test".into(), site: None }), "{json}");
            assert_eq!((f.sign_in, f.meeting_storage), (None, None), "an account has no sign-in and no storage");
        }
        let site = parse(ACCOUNT_SITE).unwrap();
        assert_eq!(site.vendor, Vendor::Arvid(arvid::Config { server: "https://gw.example.test".into(), site: Some("https://account.example.test".into()) }));
        assert_eq!((site.sign_in, site.meeting_storage), (None, None));
        let rows: [(&str, &str); 12] = [
            (r#"{"vendor":"arvid","arvid":{"site":5,"server":"https://gw.example.test"}}"#, "the Arvid account website must be https://<host> with no path"),
            (r#"{"vendor":"arvid","arvid":{"site":"http://account.example.test","server":"https://gw.example.test"}}"#, "the Arvid account website must be https://<host> with no path"),
            (r#"{"vendor":"arvid","arvid":{"site":"https://account.example.test/connect","server":"https://gw.example.test"}}"#, "the Arvid account website must be https://<host> with no path"),
            (r#"{"vendor":"arvid","arvid":{"site":"https://account.example.test","server":"http://gw.example.test"}}"#, "the Arvid account server must be https://<host> with no path"),
            (r#"{"vendor":"arvid","arvid":{"server":"https://gw.example.test"},"signIn":{"provider":"google"}}"#, "an Arvid account has no sign-in"),
            (r#"{"vendor":"arvid","arvid":{"server":"https://gw.example.test"},"meetingStorage":{}}"#, "an Arvid account has no meeting storage"),
            (r#"{"vendor":"arvid","arvid":{"server":"https://gw.example.test"},"extra":1}"#, "an Arvid account setup holds only a vendor, an arvid block and the optional keepSound"),
            (r#"{"vendor":"arvid"}"#, "no arvid block"),
            (r#"{"vendor":"arvid","arvid":{}}"#, "the Arvid account needs a server address"),
            (r#"{"vendor":"arvid","arvid":{"server":5}}"#, "the Arvid account needs a server address"),
            (r#"{"vendor":"arvid","arvid":{"server":"http://gw.example.test"}}"#, "the Arvid account server must be https://<host> with no path"),
            (r#"{"vendor":"arvid","arvid":{"server":"https://gw.example.test/x"}}"#, "the Arvid account server must be https://<host> with no path"),
        ];
        for (json, why) in rows {
            assert_eq!(parse(json).err(), Some(invalid(why)), "{json}");
        }
        // A key pasted into either address field is refused without being echoed.
        let leaked = parse(r#"{"vendor":"arvid","arvid":{"server":"arvid_ck_SECRETVALUE"}}"#).err().unwrap();
        assert!(!format!("{leaked:?}").contains("SECRETVALUE"));
        let leaked = parse(r#"{"vendor":"arvid","arvid":{"site":"arvid_ck_SECRETVALUE","server":"https://gw.example.test"}}"#).err().unwrap();
        assert!(!format!("{leaked:?}").contains("SECRETVALUE"));
    }

    /// The local stack: a dev build takes `http://localhost:<port>` for both addresses and a release build does not.
    /// The dev-ness comes from the build at the call, never from the file.
    #[test]
    fn the_local_stack_is_a_dev_build_only() {
        let local = r#"{"vendor":"arvid","arvid":{"site":"http://localhost:5173","server":"http://localhost:8080"}}"#;
        assert_eq!(parse(local).is_ok(), cfg!(debug_assertions));
        let prod = include_str!("config.rs").split("#[cfg(test)]\nmod tests").next().unwrap();
        assert_eq!(prod.matches("arvid::address_ok(").count(), 2, "the server and the website go through the one check");
        assert_eq!(prod.matches("identity::DEBUG)").count(), 2, "each call passes the build's dev-ness");
        assert_eq!(prod.matches("server_ok(").count(), 0, "no second, older check of the server");
    }

    #[test]
    fn import_key_reads_only_the_key() {
        assert_eq!(import_key(ACCOUNT_IMPORT), Ok("arvid_ck_test".into()));
        assert_eq!(import_key(ACCOUNT_SAVED), Err(invalid("the Arvid account needs a key")));
        assert_eq!(import_key(r#"{"vendor":"arvid","arvid":{"key":5}}"#), Err(invalid("the Arvid account needs a key")));
        for bad in ["", "arvid_ck_", "ck_test", "arvid_ck_a b"] {
            let json = serde_json::json!({"vendor":"arvid","arvid":{"server":"https://gw.example.test","key":bad}}).to_string();
            assert_eq!(import_key(&json), Err(invalid("the Arvid account key is not an account key")), "{bad:?}");
        }
        assert_eq!(import_key("not json"), Err(invalid("not valid JSON")));
        // The loader never holds it: `AiFile` has no key, and `parse` does not read `arvid.key`.
        let src = include_str!("config.rs");
        let prod = src.split("#[cfg(test)]\nmod tests").next().unwrap();
        assert_eq!(prod.matches("[\"key\"]").count(), 1, "only import_key reads the key");
        let f = parse(ACCOUNT_IMPORT).unwrap();
        assert!(!format!("{f:?}").contains("arvid_ck_"), "{f:?}");
    }

    #[test]
    fn keep_sound_is_only_an_explicit_true() {
        for (json, want) in [
            (r#"{"keepSound":true}"#, Some(true)),
            (r#"{"keepSound":false}"#, Some(false)),
            (r#"{"keepSound":"true"}"#, Some(false)),
            (r#"{"keepSound":1}"#, Some(false)),
            (r#"{"keepSound":null}"#, Some(false)),
            (r#"{"vendor":"google"}"#, None),
            ("not json", None),
            ("", None),
        ] {
            assert_eq!(parse_keep_sound(json), want, "{json}");
        }
        // The key is not a setup error in either reader: the full parse ignores it, and the sign-in read never sees it.
        assert!(parse(r#"{"vendor":"google","google":{"project":"p1"},"keepSound":true}"#).is_ok());
        assert_eq!(parse_sign_in_choice(r#"{"keepSound":true}"#), Ok(None));
    }

    #[test]
    fn keep_sound_is_read_from_the_file_then_the_baked_document() {
        let dir = tempfile::tempdir().unwrap();
        let d = || Some(dir.path().to_path_buf());
        assert!(!read_keep_sound(None, None), "no document: the voice files go");
        assert!(!read_keep_sound(d(), None), "no file: the voice files go");
        assert!(read_keep_sound(None, Some(r#"{"keepSound":true}"#)), "the baked document alone serves");
        assert!(!read_keep_sound(None, Some(r#"{"signIn":{"provider":"google","domain":"a.com"}}"#)), "a baked document without the key: they go");
        std::fs::write(dir.path().join(FILE), r#"{"keepSound":true}"#).unwrap();
        assert!(read_keep_sound(d(), None));
        std::fs::write(dir.path().join(FILE), r#"{"keepSound":false}"#).unwrap();
        assert!(!read_keep_sound(d(), Some(r#"{"keepSound":true}"#)), "the file wins");
        std::fs::write(dir.path().join(FILE), r#"{"vendor":"google"}"#).unwrap();
        assert!(read_keep_sound(d(), Some(r#"{"keepSound":true}"#)), "a file without the key gives way to the baked document");
        std::fs::write(dir.path().join(FILE), "broken").unwrap();
        assert!(!read_keep_sound(d(), None), "a broken file: they go");
    }
}
