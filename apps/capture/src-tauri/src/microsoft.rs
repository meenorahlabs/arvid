//! Microsoft Entra as the sign-in provider (Direct mode, Azure AI). What is Entra's and only Entra's lives here:
//! the config value (endpoints name the tenant, so it is built at runtime), the pin (the `tid` claim must be the
//! tenant), and what the words of a refused refresh mean. Entra's app is a PUBLIC client: PKCE and no secret. The
//! scope names one resource, Azure AI (`cognitiveservices`), plus the OIDC scopes that the id_token answers; Entra
//! wants the same scope string again on every refresh, and answers every refresh with a NEW refresh token.
//! Everything here is pure; the flow is `oauth/`'s and the keychain is `login/`'s.

use crate::login::access::RELOGIN_REASON;
use crate::oauth::{IdClaims, LoginConfig};

const LOGIN_HOST: &str = "https://login.microsoftonline.com";
/// The OIDC scopes plus the one resource. Only one resource may be named per request (two would fail with
/// AADSTS28000), so there is no Graph scope.
const SCOPE: &str = "openid profile email offline_access https://cognitiveservices.azure.com/.default";
/// The refusals that mean "the company's rules end this session: sign in again" (the words `invalid_grant`,
/// `interaction_required` and the like are classified by `oauth/token.rs`; these are Entra's codes inside them).
const RELOGIN_CODES: [&str; 7] = ["AADSTS50173", "AADSTS70043", "AADSTS70044", "AADSTS50076", "AADSTS50078", "AADSTS50079", "AADSTS53003"];
const WRONG_DIRECTORY: &str = "Use your work account from the directory in your setup files";

/// A directory id is a GUID. It goes into the endpoints' paths, so anything else (`common`, a domain, a path) is
/// refused, not escaped.
pub(crate) fn tenant_ok(s: &str) -> bool {
    s.len() == 36 && s.char_indices().all(|(i, c)| if matches!(i, 8 | 13 | 18 | 23) { c == '-' } else { c.is_ascii_hexdigit() })
}

/// The sign-in's config for one directory: public client (no secret), the account picker, and the scope again on
/// every refresh. `Err` for a tenant that is not a GUID.
pub(crate) fn sign_in_config(tenant: &str) -> Result<LoginConfig, String> {
    if !tenant_ok(tenant) {
        return Err("the directory id is not a GUID".into());
    }
    Ok(LoginConfig {
        auth_endpoint: format!("{LOGIN_HOST}/{tenant}/oauth2/v2.0/authorize"),
        token_endpoint: format!("{LOGIN_HOST}/{tenant}/oauth2/v2.0/token"),
        scope: SCOPE.into(),
        extra_auth_params: vec![("prompt".into(), "select_account".into())],
        refresh_scope: Some(SCOPE.into()),
    })
}

/// The account a sign-in may keep: (name, email), or why not. The pin is the tenant (`tid`), not an address domain.
/// The email is the `email` claim, else the sign-in name; the name is the `name` claim, else the address.
pub(crate) fn accept_claims(c: &IdClaims, tenant: &str) -> Result<(String, String), String> {
    if !c.tid.as_deref().is_some_and(|t| t.eq_ignore_ascii_case(tenant)) {
        return Err(WRONG_DIRECTORY.into());
    }
    let email = c
        .email
        .clone()
        .filter(|e| !e.trim().is_empty())
        .or_else(|| c.preferred_username.clone().filter(|e| !e.trim().is_empty()))
        .ok_or_else(|| "the ID token carries no email".to_string())?;
    let name = c.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| email.clone());
    Ok((name, email))
}

/// Why a refused refresh ended the session. The company's rules (the codes above) give the one relogin reason;
/// anything else gives `invalid_grant: ` and the description's first sentence. Entra's trace, correlation and
/// timestamp lines never get through.
pub(crate) fn dead_reason(description: &str) -> String {
    if RELOGIN_CODES.iter().any(|code| has_code(description, code)) {
        return RELOGIN_REASON.to_string();
    }
    let sentence = first_sentence(description);
    if sentence.is_empty() {
        "invalid_grant".into()
    } else {
        format!("invalid_grant: {sentence}")
    }
}

/// The first sentence of an Entra description, without its Trace ID, Correlation ID and Timestamp text.
pub(crate) fn first_sentence(description: &str) -> &str {
    let line = description.split(['\r', '\n']).next().unwrap_or("");
    let line = line.split(" Trace ID:").next().unwrap_or("");
    line.split(". ").next().unwrap_or("").trim().trim_end_matches('.')
}

/// `code` in `text`, and not the front of a longer code (AADSTS500761 is not AADSTS50076).
fn has_code(text: &str, code: &str) -> bool {
    text.match_indices(code).any(|(i, _)| !text[i + code.len()..].starts_with(|c: char| c.is_ascii_digit()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::oauth::auth_url;

    /// Made-up directory id.
    const TENANT: &str = "11111111-2222-3333-4444-555555555555";
    const OTHER: &str = "99999999-8888-7777-6666-555555555555";

    fn claims(tid: Option<&str>, email: Option<&str>, upn: Option<&str>, name: Option<&str>) -> IdClaims {
        IdClaims {
            sub: "s".into(), iss: format!("{LOGIN_HOST}/{TENANT}/v2.0"), aud: "cid".into(), exp: 1, email: email.map(String::from), email_verified: false, hd: None,
            name: name.map(String::from), tid: tid.map(String::from), oid: Some("o-1".into()), preferred_username: upn.map(String::from),
        }
    }

    #[test]
    fn tenant_ok_accepts_a_guid_and_nothing_that_could_leave_the_path() {
        assert!(tenant_ok(TENANT));
        assert!(tenant_ok("ABCDEF01-2222-3333-4444-555555555555"), "hex in either case");
        for bad in ["", "common", "organizations", "acme.com", "../x", "11111111-2222-3333-4444-55555555555", "11111111-2222-3333-4444-5555555555555", "11111111222233334444555555555555",
            "11111111-2222-3333-4444-55555555555g", "11111111-2222-3333-4444-555555555555/", " 11111111-2222-3333-4444-555555555555", "11111111-2222-3333-4444-555555555555?x=1"] {
            assert!(!tenant_ok(bad), "{bad:?}");
        }
    }

    #[test]
    fn a_non_guid_tenant_gets_no_config() {
        assert!(sign_in_config("common").is_err());
        assert!(sign_in_config("../evil").is_err());
        assert!(sign_in_config("").is_err());
    }

    #[test]
    fn the_config_names_the_tenant_the_scope_and_the_picker() {
        let c = sign_in_config(TENANT).unwrap();
        assert_eq!(c.auth_endpoint, format!("https://login.microsoftonline.com/{TENANT}/oauth2/v2.0/authorize"));
        assert_eq!(c.token_endpoint, format!("https://login.microsoftonline.com/{TENANT}/oauth2/v2.0/token"));
        assert_eq!(c.scope, "openid profile email offline_access https://cognitiveservices.azure.com/.default");
        assert!(c.scope.contains(crate::ai::azure::SCOPE), "the one resource ai.json must name");
        assert_eq!(c.refresh_scope.as_deref(), Some(c.scope.as_str()), "Entra wants the same scope on every refresh");
        assert_eq!(c.extra_auth_params, vec![("prompt".to_string(), "select_account".to_string())]);
    }

    #[test]
    fn the_auth_url_pairs_table() {
        let cfg = sign_in_config(TENANT).unwrap();
        let u = tauri::Url::parse(&auth_url(&cfg, "66666666-7777-8888-9999-000000000000", "http://127.0.0.1:4321", "chal", "st")).unwrap();
        assert_eq!(u.origin().unicode_serialization(), "https://login.microsoftonline.com");
        assert_eq!(u.path(), format!("/{TENANT}/oauth2/v2.0/authorize"));
        let q: std::collections::HashMap<_, _> = u.query_pairs().into_owned().collect();
        for (k, v) in [
            ("client_id", "66666666-7777-8888-9999-000000000000"), ("redirect_uri", "http://127.0.0.1:4321"), ("response_type", "code"), ("scope", cfg.scope.as_str()),
            ("code_challenge", "chal"), ("code_challenge_method", "S256"), ("state", "st"), ("prompt", "select_account"),
        ] {
            assert_eq!(q.get(k).map(String::as_str), Some(v), "{k}");
        }
        for k in ["client_secret", "access_type", "hd", "refresh_scope"] {
            assert!(!q.contains_key(k), "{k} is not Entra's, and no secret rides a URL");
        }
    }

    #[test]
    fn accept_claims_table() {
        let ok = |name: &str, email: &str| Ok((name.to_string(), email.to_string()));
        assert_eq!(accept_claims(&claims(Some(TENANT), Some("kari@acme.com"), Some("kari.upn@acme.com"), Some("Kari Nordmann")), TENANT), ok("Kari Nordmann", "kari@acme.com"), "email wins over the sign-in name");
        assert_eq!(accept_claims(&claims(Some(TENANT), None, Some("kari@acme.com"), Some("Kari Nordmann")), TENANT), ok("Kari Nordmann", "kari@acme.com"), "no email: the sign-in name");
        assert_eq!(accept_claims(&claims(Some(TENANT), Some("kari@acme.com"), None, None), TENANT), ok("kari@acme.com", "kari@acme.com"), "no name: the address stands in");
        assert_eq!(accept_claims(&claims(Some(TENANT), Some("kari@acme.com"), None, Some("  ")), TENANT), ok("kari@acme.com", "kari@acme.com"), "a blank name is no name");
        assert_eq!(accept_claims(&claims(Some(&TENANT.to_uppercase()), Some("k@acme.com"), None, Some("K")), TENANT), ok("K", "k@acme.com"), "a GUID's case is not an identity");
        assert_eq!(accept_claims(&claims(Some(OTHER), Some("k@other.com"), None, Some("K")), TENANT), Err(WRONG_DIRECTORY.into()), "another directory");
        assert_eq!(accept_claims(&claims(None, Some("k@acme.com"), None, Some("K")), TENANT), Err(WRONG_DIRECTORY.into()), "no tid: not Entra's token");
        assert_eq!(accept_claims(&claims(Some(TENANT), None, None, Some("K")), TENANT), Err("the ID token carries no email".into()));
    }

    /// Entra's descriptions: the code and a sentence, then Trace ID, Correlation ID and Timestamp on their own lines.
    fn entra(code_and_text: &str) -> String {
        format!("{code_and_text} Trace ID: 0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0\r\nCorrelation ID: aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\r\nTimestamp: 2026-10-23 08:00:00Z")
    }

    #[test]
    fn dead_reason_table() {
        for d in [
            "AADSTS50173: The provided grant has expired due to it being revoked, a fresh auth (e.g., interactive login) is required.",
            "AADSTS70043: The refresh token has expired or is invalid due to sign-in frequency checks by conditional access.",
            "AADSTS70044: The session has expired or is invalid due to sign-in frequency checks by conditional access.",
            "AADSTS50076: Due to a configuration change made by your administrator, or because you moved to a new location, you must use multi-factor authentication.",
            "AADSTS50078: Presented multi-factor authentication has expired.",
            "AADSTS50079: Due to a configuration change made by your administrator, you must enroll in multi-factor authentication.",
            "AADSTS53003: Access has been blocked by Conditional Access policies.",
        ] {
            assert_eq!(dead_reason(&entra(d)), RELOGIN_REASON, "{d}");
        }
        let expired = dead_reason(&entra("AADSTS700082: The refresh token has expired due to inactivity. The token was issued on 2026-07-01T10:00:00.0000000Z and was inactive for 90.00:00:00."));
        assert_eq!(expired, "invalid_grant: AADSTS700082: The refresh token has expired due to inactivity");
        assert_eq!(dead_reason("AADSTS500761: not one of ours."), "invalid_grant: AADSTS500761: not one of ours", "a longer code is another code");
        assert_eq!(dead_reason("Something odd.\nTrace ID: t\nCorrelation ID: c"), "invalid_grant: Something odd");
        assert_eq!(dead_reason(""), "invalid_grant");
        for d in [entra("AADSTS700082: Gone."), entra("AADSTS9: x. More text.")] {
            let r = dead_reason(&d);
            assert!(!r.contains("Trace") && !r.contains("Correlation") && !r.contains("Timestamp") && !r.contains('\n') && !r.contains("0f1e2d3c"), "{r}");
        }
    }

    // ---- the live test: real Entra, real Voice Live. Needs a person at the browser, so it is `#[ignore]`d.

    use crate::ai::config;
    use crate::ai::provider::Vendor;
    use crate::oauth::{self, loopback::{Loopback, Pages}, AuthError, OAuthClient};
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine;
    use futures_util::StreamExt;
    use std::sync::atomic::AtomicBool;
    use std::time::{Duration, Instant};
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, http::HeaderValue, protocol::Message, Error as WsError};
    use tokio_tungstenite::{connect_async_tls_with_config, Connector};

    const TEST_PAGES: Pages = Pages {
        done: "<!doctype html><meta charset=utf-8><title>Arvid test</title><body>Signed in. You can close this tab.</body>",
        denied: "<!doctype html><meta charset=utf-8><title>Arvid test</title><body>Not signed in. You can close this tab.</body>",
    };

    struct Setup {
        tenant: String,
        client_id: String,
        voice_live_url: String,
    }

    fn first_line(s: &str) -> String {
        s.lines().next().unwrap_or("").chars().take(200).collect()
    }

    fn check(ok: bool, what: &str) -> Result<(), String> {
        if ok {
            println!("PASS {what}");
            Ok(())
        } else {
            println!("FAIL {what}");
            Err(format!("FAIL {what}"))
        }
    }

    /// The two real files in `ARVID_TEST_SETUP_DIR`. The Azure host and the Voice Live URL come from `ai.json`
    /// through the production parser; the tenant and client ids are read here (the production reader is the
    /// login's).
    fn read_setup() -> Result<Setup, String> {
        let dir = std::env::var_os("ARVID_TEST_SETUP_DIR").ok_or("ARVID_TEST_SETUP_DIR is not set (the folder with the real ai.json and oauth-clients.json)")?;
        let dir = std::path::PathBuf::from(dir);
        let read = |name: &str| std::fs::read_to_string(dir.join(name)).map_err(|e| format!("cannot read {name} in ARVID_TEST_SETUP_DIR: {}", e.kind()));
        let ai = config::parse(&read("ai.json")?).map_err(|e| e.reason())?;
        let Vendor::Azure(azure) = ai.vendor else { return Err("ai.json: the vendor is not azure".into()) };
        let voice_live_url = azure.voice_live_url.ok_or("ai.json: no voiceLive.endpoint")?;
        let clients: serde_json::Value = serde_json::from_str(&read("oauth-clients.json")?).map_err(|_| "oauth-clients.json: not valid JSON".to_string())?;
        let ms = &clients["microsoft"];
        let tenant = ms["tenantId"].as_str().ok_or("oauth-clients.json: no microsoft.tenantId")?.to_string();
        let client_id = ms["clientId"].as_str().ok_or("oauth-clients.json: no microsoft.clientId")?.to_string();
        if !tenant_ok(&tenant) {
            return Err("oauth-clients.json: microsoft.tenantId is not a GUID".into());
        }
        println!("PASS setup files read (azure host {}, voice live url present)", azure.host);
        Ok(Setup { tenant, client_id, voice_live_url })
    }

    /// An access token's payload, for the checks only. No signature check; never printed.
    fn payload_of(jwt: &str) -> Result<serde_json::Value, String> {
        let segment = jwt.split('.').nth(1).ok_or("the access token is not a JWT")?;
        let bytes = URL_SAFE_NO_PAD.decode(segment).map_err(|_| "the access token payload is not base64url".to_string())?;
        serde_json::from_slice(&bytes).map_err(|_| "the access token payload is not JSON".to_string())
    }

    fn auth_failure(what: &str, e: AuthError) -> String {
        match e {
            AuthError::InvalidGrant(d) => format!("{what}: refused (invalid_grant): {}", first_line(&d)),
            AuthError::ClientRejected(m) | AuthError::Other(m) => format!("{what}: {}", first_line(&m)),
        }
    }

    /// One Voice Live socket: the upgrade must answer 101 and the first frame must be `session.created`. No audio is sent.
    async fn voice_live(url: &str, token: &str) -> Result<(), String> {
        let mut request = url.into_client_request().map_err(|_| "the voice live url is not a valid request".to_string())?;
        let mut bearer = HeaderValue::from_str(&format!("Bearer {token}")).map_err(|_| "the token is not a valid header".to_string())?;
        bearer.set_sensitive(true);
        request.headers_mut().insert("Authorization", bearer);
        let (mut ws, response) = match connect_async_tls_with_config(request, None, true, Some(Connector::Rustls(crate::ai::live_socket::tls_config()))).await {
            Ok(ok) => ok,
            Err(WsError::Http(r)) => {
                let body = r.body().as_deref().map(|b| String::from_utf8_lossy(b).chars().take(160).collect::<String>()).unwrap_or_default();
                return Err(format!("voice live: HTTP {} instead of 101: {}", r.status().as_u16(), first_line(&body)));
            }
            Err(e) => return Err(format!("voice live: {}", first_line(&e.to_string()))),
        };
        check(response.status().as_u16() == 101, "voice live upgrade answered 101")?;
        let first = loop {
            match tokio::time::timeout(Duration::from_secs(15), ws.next()).await {
                Err(_) => return Err("voice live: no first frame in 15 s".into()),
                Ok(None) => return Err("voice live: the socket closed before a first frame".into()),
                Ok(Some(Err(e))) => return Err(format!("voice live: {}", first_line(&e.to_string()))),
                Ok(Some(Ok(Message::Text(t)))) => break t.as_str().to_owned(),
                Ok(Some(Ok(Message::Binary(b)))) => break String::from_utf8_lossy(&b).into_owned(),
                Ok(Some(Ok(Message::Close(_)))) => return Err("voice live: closed before a first frame".into()),
                Ok(Some(Ok(_))) => continue,
            }
        };
        let kind = serde_json::from_str::<serde_json::Value>(&first).ok().and_then(|v| v["type"].as_str().map(String::from));
        let _ = ws.close(None).await;
        check(kind.as_deref() == Some("session.created"), "voice live first frame is session.created")
    }

    /// macOS: `open`. Windows: `explorer`, whose exit status is not a success signal, so only a failure to run it counts.
    fn open_browser(url: &str) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        {
            let opened = std::process::Command::new("/usr/bin/open").arg(url).status().map_err(|e| format!("cannot run /usr/bin/open: {}", e.kind()))?;
            check(opened.success(), "the browser was opened")
        }
        #[cfg(windows)]
        {
            std::process::Command::new("explorer").arg(url).status().map_err(|e| format!("cannot run explorer: {}", e.kind()))?;
            check(true, "the browser was opened")
        }
        #[cfg(not(any(target_os = "macos", windows)))]
        {
            let _ = url;
            Err("no browser opener on this platform".into())
        }
    }

    fn live() -> Result<(), String> {
        let setup = read_setup()?;
        let cfg = sign_in_config(&setup.tenant)?;
        let client = OAuthClient { client_id: setup.client_id.clone(), client_secret: None };
        let http = oauth::http_client();

        // 1. The browser.
        let lb = Loopback::bind(TEST_PAGES)?;
        let redirect_uri = lb.redirect_uri();
        let mut random = [0u8; 64];
        oauth::fill_random(&mut random)?;
        let verifier = oauth::verifier_from(random[..32].try_into().expect("32 bytes"));
        let state = oauth::verifier_from(random[32..].try_into().expect("32 bytes"));
        let url = oauth::auth_url(&cfg, &client.client_id, &redirect_uri, &oauth::challenge_for(&verifier), &state);
        println!("OPEN redirect {redirect_uri}: sign in as the test user in the browser (5 minutes; if the browser shows AADSTS50011, press Ctrl-C: that is the redirect finding)");
        open_browser(&url)?;

        // 2. The code, then the token call (no secret).
        let cancel = AtomicBool::new(false);
        let code = lb.wait_for_code(&state, &cancel, Instant::now() + Duration::from_secs(300))?;
        check(true, "the redirect to 127.0.0.1 came back with a code (the registration matches)")?;
        let first = tauri::async_runtime::block_on(oauth::exchange_code(&http, &cfg, &client, &code, &verifier, &redirect_uri)).map_err(|e| auth_failure("code exchange", e))?;
        check(true, "the code exchange worked with no client secret")?;
        let id_token = first.id_token.clone().ok_or("FAIL no id_token in the code exchange")?;
        let refresh_1 = first.refresh_token.clone().ok_or("FAIL no refresh_token in the code exchange")?;

        // 3. Who signed in.
        let claims = oauth::claims_of(&id_token)?;
        check(accept_claims(&claims, &setup.tenant).is_ok(), "accept_claims takes the id_token (right directory, an email, a name)")?;
        check(claims.oid.is_some(), "the id_token carries an oid")?;

        // 4. The access token's claims (decoded here only).
        let access = payload_of(&first.access_token)?;
        check(access["aud"].as_str() == Some("https://cognitiveservices.azure.com"), "access token aud is https://cognitiveservices.azure.com")?;
        check(access["tid"].as_str().is_some_and(|t| t.eq_ignore_ascii_case(&setup.tenant)), "access token tid is the tenant")?;
        check(access["scp"].as_str().is_some_and(|s| s.split(' ').any(|p| p == "user_impersonation")), "access token scp has user_impersonation")?;

        // 5. One refresh: a new access token, a new refresh token, the same person.
        let second = tauri::async_runtime::block_on(oauth::refresh(&http, &cfg, &client, &refresh_1)).map_err(|e| auth_failure("refresh", e))?;
        check(!second.access_token.is_empty() && second.access_token != first.access_token, "the refresh gave a new access token")?;
        let refresh_2 = second.refresh_token.clone().unwrap_or_default();
        check(!refresh_2.is_empty() && refresh_2 != refresh_1, "the refresh gave a NEW refresh token (rotation)")?;
        if let Some(id) = &second.id_token {
            let again = oauth::claims_of(id)?;
            check(again.oid == claims.oid && again.tid == claims.tid, "the refreshed id_token is the same person and directory")?;
        } else {
            println!("NOTE the refresh carried no id_token");
        }

        // 6. Voice Live, with the refreshed token.
        let socket_url = format!("{}?api-version=2026-04-10&model=gpt-5.6-terra", setup.voice_live_url);
        tauri::async_runtime::block_on(voice_live(&socket_url, &second.access_token))?;

        // 7. Optional: the company ends the session; the refresh must say so in the words dead_reason knows.
        if std::env::var("ARVID_TEST_REVOKE").as_deref() == Ok("1") {
            println!("REVOKE now revoke the test user's sign-in sessions in Entra, then press Enter here");
            let mut line = String::new();
            std::io::stdin().read_line(&mut line).map_err(|e| format!("stdin: {}", e.kind()))?;
            match tauri::async_runtime::block_on(oauth::refresh(&http, &cfg, &client, &refresh_2)) {
                Err(AuthError::InvalidGrant(d)) => {
                    let reason = dead_reason(&d);
                    println!("dead_reason gave: {reason}");
                    check(reason == RELOGIN_REASON, "the revoked refresh gives the relogin reason")?;
                }
                Err(other) => return Err(auth_failure("FAIL the revoked refresh was not invalid_grant", other)),
                Ok(_) => return Err("FAIL the refresh still works after the revoke".into()),
            }
        }
        println!("ALL PASS");
        Ok(())
    }

    /// Real Entra with a person at the browser. Run it by hand:
    /// `CARGO_TARGET_DIR=target/open ARVID_TEST_SETUP_DIR=<dir> cargo test -p arvid-capture --no-default-features microsoft::tests::live_sign_in_against_entra -- --ignored --nocapture`
    /// (`ARVID_TEST_REVOKE=1` adds the revoked-session step). It prints only PASS/FAIL lines, never a token.
    #[test]
    #[cfg(any(target_os = "macos", windows))]
    #[ignore = "needs a person to sign in at the browser; see the doc comment"]
    fn live_sign_in_against_entra() -> Result<(), String> {
        live()
    }
}
