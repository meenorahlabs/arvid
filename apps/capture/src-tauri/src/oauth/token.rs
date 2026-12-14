//! The provider's particulars and the token endpoint: the config value, the
//! auth URL, the token-response classification, the two token calls and the
//! bearer GET. Nothing here knows what a calendar is.

use tauri_plugin_http::reqwest;

const HTTP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

/// A provider's OAuth particulars. Data, not code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProviderConfig {
    pub auth_endpoint: &'static str,
    pub token_endpoint: &'static str,
    /// Data only: nothing calls a revoke endpoint today. A Google revoke is project-wide (it would invalidate every
    /// grant under the project, the calendar's and the login's alike), so neither feature revokes; kept for a
    /// provider whose revoke is per grant.
    pub revoke_endpoint: Option<&'static str>,
    pub scope: &'static str,
    /// Extra query pairs on the auth URL — a provider that issues a refresh
    /// token only on request needs `access_type=offline` and `prompt=consent`;
    /// one that issues it for the `offline_access` scope needs none.
    pub extra_auth_params: &'static [(&'static str, &'static str)],
    /// Whether the token endpoint wants `client_secret`. The client loader
    /// refuses a client without one when this is true.
    pub client_secret_required: bool,
}

/// A provider's OAuth particulars built at runtime (Microsoft's endpoints name the tenant, which is known only
/// after the person says who they are). The owned twin of `ProviderConfig`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoginConfig {
    pub auth_endpoint: String,
    pub token_endpoint: String,
    pub scope: String,
    pub extra_auth_params: Vec<(String, String)>,
    /// The `scope` a refresh must send (Entra wants the resource named on every refresh); `None` sends none.
    pub refresh_scope: Option<String>,
}

/// What the three token calls read of a provider, whether its values are static or built at runtime.
pub trait Endpoints {
    fn auth_endpoint(&self) -> &str;
    fn token_endpoint(&self) -> &str;
    fn scope(&self) -> &str;
    fn extra_auth_params(&self) -> Vec<(&str, &str)>;
    /// The `scope` pair a refresh form carries, if the provider wants one (Google does not).
    fn refresh_scope(&self) -> Option<&str> {
        None
    }
}

impl Endpoints for ProviderConfig {
    fn auth_endpoint(&self) -> &str {
        self.auth_endpoint
    }
    fn token_endpoint(&self) -> &str {
        self.token_endpoint
    }
    fn scope(&self) -> &str {
        self.scope
    }
    fn extra_auth_params(&self) -> Vec<(&str, &str)> {
        self.extra_auth_params.to_vec()
    }
}

impl Endpoints for LoginConfig {
    fn auth_endpoint(&self) -> &str {
        &self.auth_endpoint
    }
    fn token_endpoint(&self) -> &str {
        &self.token_endpoint
    }
    fn scope(&self) -> &str {
        &self.scope
    }
    fn extra_auth_params(&self) -> Vec<(&str, &str)> {
        self.extra_auth_params.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect()
    }
    fn refresh_scope(&self) -> Option<&str> {
        self.refresh_scope.as_deref()
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct OAuthClient {
    pub client_id: String,
    pub client_secret: Option<String>,
}

/// What a `{:?}` shows of a secret: that there is one, never its value.
fn redacted(v: &Option<String>) -> Option<&'static str> {
    v.as_ref().map(|_| "<redacted>")
}

impl std::fmt::Debug for OAuthClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OAuthClient").field("client_id", &self.client_id).field("client_secret", &redacted(&self.client_secret)).finish()
    }
}

pub fn auth_url(cfg: &impl Endpoints, client_id: &str, redirect_uri: &str, challenge: &str, state: &str) -> String {
    let mut u = tauri::Url::parse(cfg.auth_endpoint()).expect("a well-formed endpoint");
    {
        let mut q = u.query_pairs_mut();
        q.append_pair("client_id", client_id)
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("response_type", "code")
            .append_pair("scope", cfg.scope())
            .append_pair("code_challenge", challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("state", state);
        for (k, v) in cfg.extra_auth_params() {
            q.append_pair(k, v);
        }
    }
    u.to_string()
}

#[derive(Clone, PartialEq, Eq)]
pub struct Tokens {
    pub access_token: String,
    pub expires_in: i64,
    pub refresh_token: Option<String>,
    /// Present when `openid` was granted: on the code exchange, and on a refresh (Google returns a new one then). The login reads it; the calendar never sees one.
    pub id_token: Option<String>,
}

impl std::fmt::Debug for Tokens {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Tokens")
            .field("access_token", &"<redacted>")
            .field("expires_in", &self.expires_in)
            .field("refresh_token", &redacted(&self.refresh_token))
            .field("id_token", &redacted(&self.id_token))
            .finish()
    }
}

/// `InvalidGrant` means "this refresh token is dead — reconnect" (revoked,
/// expired, the account changed). `ClientRejected` means the provider refused
/// the OAuth CLIENT (`invalid_client`, `unauthorized_client`, `deleted_client`:
/// deleted or disabled in the console, a wrong secret) — on a refresh that is a
/// dead connection too, never something a retry fixes. Everything else is a
/// transient and is reported as text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthError {
    InvalidGrant(String),
    ClientRejected(String),
    Other(String),
}

pub fn parse_token_response(status: u16, body: &str) -> Result<Tokens, AuthError> {
    let v: serde_json::Value = serde_json::from_str(body).map_err(|e| AuthError::Other(format!("token: {status}, not json: {e}")))?;
    if status == 200 {
        let access_token = v["access_token"].as_str().ok_or_else(|| AuthError::Other("token: 200 without access_token".into()))?.to_string();
        return Ok(Tokens {
            access_token,
            expires_in: v["expires_in"].as_i64().unwrap_or(3600),
            refresh_token: v["refresh_token"].as_str().map(String::from),
            id_token: v["id_token"].as_str().map(String::from),
        });
    }
    let error = v["error"].as_str().unwrap_or("").to_string();
    let description = v["error_description"].as_str().unwrap_or("").to_string();
    match error.as_str() {
        // Entra's "sign in again" words: the session is dead, not the network.
        "invalid_grant" | "interaction_required" | "login_required" | "consent_required" => Err(AuthError::InvalidGrant(description)),
        "invalid_client" | "unauthorized_client" | "deleted_client" => {
            Err(AuthError::ClientRejected(format!("{error} {description}").trim_end().to_string()))
        }
        _ => Err(AuthError::Other(format!("token: {status} {error} {description}").trim_end().to_string())),
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum FetchError {
    /// 401: the access token is stale — refresh once and retry; a second 401 is a reconnect.
    Unauthorized,
    Transient(String),
}

pub fn http_client() -> reqwest::Client {
    reqwest::Client::builder().timeout(HTTP_TIMEOUT).build().expect("reqwest client")
}

/// The token endpoint's form: the client's id (and its secret, when it has
/// one) plus the grant's own pairs.
fn token_form<'a>(client: &'a OAuthClient, grant: &[(&'a str, &'a str)]) -> Vec<(&'a str, &'a str)> {
    let mut form = vec![("client_id", client.client_id.as_str())];
    if let Some(s) = &client.client_secret {
        form.push(("client_secret", s.as_str()));
    }
    form.extend_from_slice(grant);
    form
}

async fn post_token(c: &reqwest::Client, cfg: &impl Endpoints, form: &[(&str, &str)]) -> Result<Tokens, AuthError> {
    let r = c.post(cfg.token_endpoint()).form(form).send().await.map_err(|e| AuthError::Other(format!("token: {e}")))?;
    let status = r.status().as_u16();
    let body = r.text().await.map_err(|e| AuthError::Other(format!("token: {e}")))?;
    parse_token_response(status, &body)
}

pub async fn exchange_code(c: &reqwest::Client, cfg: &impl Endpoints, client: &OAuthClient, code: &str, verifier: &str, redirect_uri: &str) -> Result<Tokens, AuthError> {
    let form = token_form(client, &[("code", code), ("redirect_uri", redirect_uri), ("grant_type", "authorization_code"), ("code_verifier", verifier)]);
    post_token(c, cfg, &form).await
}

/// A refresh's form: the grant's pairs, plus `scope` only when the provider asks for one.
fn refresh_form<'a>(cfg: &'a impl Endpoints, client: &'a OAuthClient, refresh_token: &'a str) -> Vec<(&'a str, &'a str)> {
    let mut grant = vec![("refresh_token", refresh_token), ("grant_type", "refresh_token")];
    if let Some(scope) = cfg.refresh_scope() {
        grant.push(("scope", scope));
    }
    token_form(client, &grant)
}

pub async fn refresh(c: &reqwest::Client, cfg: &impl Endpoints, client: &OAuthClient, refresh_token: &str) -> Result<Tokens, AuthError> {
    post_token(c, cfg, &refresh_form(cfg, client, refresh_token)).await
}

/// A refresh for one named resource: the same grant, `scope` always the one asked for.
fn refresh_form_for_scope<'a>(client: &'a OAuthClient, refresh_token: &'a str, scope: &'a str) -> Vec<(&'a str, &'a str)> {
    token_form(client, &[("refresh_token", refresh_token), ("grant_type", "refresh_token"), ("scope", scope)])
}

/// `refresh`, for the resource named by `scope` (a second Entra resource on the same sign-in). It never reads
/// `cfg.refresh_scope()`; `refresh` itself is unchanged.
pub async fn refresh_for_scope(c: &reqwest::Client, cfg: &impl Endpoints, client: &OAuthClient, refresh_token: &str, scope: &str) -> Result<Tokens, AuthError> {
    post_token(c, cfg, &refresh_form_for_scope(client, refresh_token, scope)).await
}

/// A bearer GET of a provider's API: the body on 200, `Unauthorized` on 401,
/// otherwise `Transient` with the status and the first 160 chars of the body.
pub async fn get_json(c: &reqwest::Client, url: &str, access: &str) -> Result<String, FetchError> {
    let r = c.get(url).bearer_auth(access).send().await.map_err(|e| FetchError::Transient(format!("{e}")))?;
    let status = r.status().as_u16();
    let body = r.text().await.map_err(|e| FetchError::Transient(format!("{e}")))?;
    match status {
        200 => Ok(body),
        401 => Err(FetchError::Unauthorized),
        s => Err(FetchError::Transient(format!("{s}: {}", body.chars().take(160).collect::<String>()))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A made-up provider: the generic pairs must not depend on Google's.
    const CFG: ProviderConfig = ProviderConfig {
        auth_endpoint: "https://login.example.com/authorize", token_endpoint: "https://login.example.com/token", revoke_endpoint: None,
        scope: "calendars.read offline_access", extra_auth_params: &[("tenant", "common")], client_secret_required: false,
    };

    #[test]
    fn the_auth_url_carries_the_generic_pairs_plus_the_providers_extras_and_never_a_secret() {
        let u = auth_url(&CFG, "id-1", "http://127.0.0.1:4321", "chal", "st");
        let url = tauri::Url::parse(&u).unwrap();
        assert_eq!(url.origin().unicode_serialization(), "https://login.example.com");
        assert_eq!(url.path(), "/authorize");
        let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        for (k, v) in [
            ("client_id", "id-1"), ("redirect_uri", "http://127.0.0.1:4321"), ("response_type", "code"),
            ("scope", CFG.scope), ("code_challenge", "chal"), ("code_challenge_method", "S256"), ("state", "st"), ("tenant", "common"),
        ] {
            assert_eq!(q.get(k).map(String::as_str), Some(v), "{k}");
        }
        assert!(!q.contains_key("client_secret") && !q.contains_key("access_type"), "nothing Google-specific, no secret in a URL");
    }

    #[test]
    fn token_responses_are_classified() {
        let ok = parse_token_response(200, r#"{"access_token":"at","expires_in":3599,"refresh_token":"rt","id_token":"h.p.s","scope":"x","token_type":"Bearer"}"#).unwrap();
        assert_eq!(ok, Tokens { access_token: "at".into(), expires_in: 3599, refresh_token: Some("rt".into()), id_token: Some("h.p.s".into()) });
        let refreshed = parse_token_response(200, r#"{"access_token":"at2","expires_in":3599}"#).unwrap();
        assert_eq!(refreshed.refresh_token, None, "a refresh answers without a refresh token");
        assert_eq!(refreshed.id_token, None, "a calendar refresh (no openid scope) carries no id_token");
        assert_eq!(
            parse_token_response(400, r#"{"error":"invalid_grant","error_description":"Token has been expired or revoked."}"#),
            Err(AuthError::InvalidGrant("Token has been expired or revoked.".into()))
        );
        assert!(matches!(parse_token_response(500, "oops"), Err(AuthError::Other(_))));
        assert!(matches!(parse_token_response(400, r#"{"error":"invalid_request","error_description":"x"}"#), Err(AuthError::Other(_))), "any other error is not a reconnect");
        // The client itself refused (deleted or disabled in GCP, a wrong secret): on a REFRESH this is
        // a dead connection the person must see (sync.rs maps it to NeedsReconnect), never "retry forever".
        assert_eq!(
            parse_token_response(401, r#"{"error":"deleted_client","error_description":"The OAuth client was deleted."}"#),
            Err(AuthError::ClientRejected("deleted_client The OAuth client was deleted.".into()))
        );
        assert!(matches!(parse_token_response(401, r#"{"error":"invalid_client"}"#), Err(AuthError::ClientRejected(_))));
        assert!(matches!(parse_token_response(400, r#"{"error":"unauthorized_client"}"#), Err(AuthError::ClientRejected(_))));
        // Entra says "sign in again" in three more words (a conditional-access rule, a password change, a lapsed consent): all dead sessions, never "offline".
        for word in ["interaction_required", "login_required", "consent_required"] {
            assert_eq!(
                parse_token_response(400, &format!(r#"{{"error":"{word}","error_description":"AADSTS50076: sign in again"}}"#)),
                Err(AuthError::InvalidGrant("AADSTS50076: sign in again".into())),
                "{word}"
            );
        }
    }

    fn login_cfg(refresh_scope: Option<&str>) -> LoginConfig {
        LoginConfig {
            auth_endpoint: "https://login.example.com/contoso/authorize".into(), token_endpoint: "https://login.example.com/contoso/token".into(),
            scope: "openid offline_access".into(), extra_auth_params: vec![("prompt".into(), "select_account".into())],
            refresh_scope: refresh_scope.map(String::from),
        }
    }

    #[test]
    fn the_refresh_form_has_a_scope_only_when_the_config_asks() {
        let client = OAuthClient { client_id: "id".into(), client_secret: None };
        fn keys<'a>(f: &[(&'a str, &'a str)]) -> Vec<&'a str> {
            f.iter().map(|(k, _)| *k).collect()
        }
        let google = refresh_form(&CFG, &client, "rt");
        assert_eq!(google, vec![("client_id", "id"), ("refresh_token", "rt"), ("grant_type", "refresh_token")], "Google's form is exactly today's");
        assert!(!keys(&google).contains(&"scope"));
        let with_scope = login_cfg(Some("https://cloud.example.com/.default offline_access"));
        let entra = refresh_form(&with_scope, &client, "rt");
        assert_eq!(entra.iter().find(|(k, _)| *k == "scope").map(|(_, v)| *v), Some("https://cloud.example.com/.default offline_access"));
        let without = login_cfg(None);
        assert!(!keys(&refresh_form(&without, &client, "rt")).contains(&"scope"));
    }

    #[test]
    fn a_scoped_refresh_sends_that_scope_and_nothing_else() {
        let client = OAuthClient { client_id: "id".into(), client_secret: None };
        let form = refresh_form_for_scope(&client, "rt", "offline_access https://storage.example.com/.default");
        assert_eq!(form, vec![("client_id", "id"), ("refresh_token", "rt"), ("grant_type", "refresh_token"), ("scope", "offline_access https://storage.example.com/.default")]);
        let with_secret = OAuthClient { client_id: "id".into(), client_secret: Some("s".into()) };
        assert!(refresh_form_for_scope(&with_secret, "rt", "x").contains(&("client_secret", "s")));
        // The config's own refresh scope never rides a scoped refresh, and the plain refresh form is unchanged by it.
        let cfg = login_cfg(Some("https://cloud.example.com/.default offline_access"));
        let plain = refresh_form(&cfg, &client, "rt");
        assert_eq!(plain.iter().filter(|(k, _)| *k == "scope").map(|(_, v)| *v).collect::<Vec<_>>(), ["https://cloud.example.com/.default offline_access"]);
        assert!(!form.iter().any(|(_, v)| v.contains("cloud.example.com")));
    }

    #[test]
    fn an_owned_config_builds_the_same_auth_url_as_a_static_one() {
        let u = auth_url(&login_cfg(None), "id-1", "http://127.0.0.1:4321", "chal", "st");
        let url = tauri::Url::parse(&u).unwrap();
        assert_eq!(url.path(), "/contoso/authorize");
        let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        for (k, v) in [("scope", "openid offline_access"), ("prompt", "select_account"), ("code_challenge_method", "S256"), ("client_id", "id-1")] {
            assert_eq!(q.get(k).map(String::as_str), Some(v), "{k}");
        }
        assert!(!q.contains_key("refresh_scope"), "the refresh scope never rides the auth URL");
    }

    #[test]
    fn the_token_form_sends_the_secret_only_when_the_client_has_one() {
        let with = OAuthClient { client_id: "id".into(), client_secret: Some("s".into()) };
        let without = OAuthClient { client_id: "id".into(), client_secret: None };
        assert!(token_form(&with, &[("grant_type", "refresh_token")]).iter().any(|(k, v)| *k == "client_secret" && *v == "s"));
        assert!(!token_form(&without, &[("grant_type", "refresh_token")]).iter().any(|(k, _)| *k == "client_secret"), "a public client (Microsoft) must not send one");
    }

    #[test]
    fn debug_output_never_carries_a_token_or_a_secret() {
        let t = Tokens { access_token: "AT-secret".into(), expires_in: 1, refresh_token: Some("RT-secret".into()), id_token: Some("ID-secret".into()) };
        let c = OAuthClient { client_id: "id".into(), client_secret: Some("CS-secret".into()) };
        let shown = format!("{t:?} {c:?}");
        assert!(!shown.contains("AT-secret") && !shown.contains("RT-secret") && !shown.contains("ID-secret") && !shown.contains("CS-secret"), "{shown}");
        assert!(shown.contains("<redacted>") && shown.contains("id"));
    }
}
