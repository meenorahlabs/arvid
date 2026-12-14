//! Where each provider's OAuth client comes from (D3): the per-install
//! override `<app-data>/oauth-clients.json` (`{ "<id>": { "clientId", "clientSecret" } }`)
//! wins when its entry is complete; else the pair baked at build time from
//! `ARVID_<ID>_CLIENT_ID` / `_SECRET`; else nothing (the row says "Not available
//! in this build."). `option_env!` needs literals, so `baked` is a `match` — the
//! second site a new provider touches.

use std::collections::BTreeMap;

use capture_core::calendar::Provider;
use tauri::{AppHandle, Manager};

use super::provider;
use crate::oauth::OAuthClient;

pub(crate) const OVERRIDE_FILE: &str = "oauth-clients.json";

fn baked(p: Provider) -> (Option<&'static str>, Option<&'static str>) {
    match p {
        Provider::Google => (option_env!("ARVID_GOOGLE_CLIENT_ID"), option_env!("ARVID_GOOGLE_CLIENT_SECRET")),
    }
}

fn client(id: Option<&str>, secret: Option<&str>, secret_required: bool) -> Option<OAuthClient> {
    let id = id.filter(|s| !s.is_empty())?;
    let secret = secret.filter(|s| !s.is_empty()).map(String::from);
    if secret_required && secret.is_none() {
        return None; // half a client is no client
    }
    Some(OAuthClient { client_id: id.to_string(), client_secret: secret })
}

pub(crate) fn client_from(override_json: Option<&str>, p: Provider, baked: (Option<&str>, Option<&str>), secret_required: bool) -> Option<OAuthClient> {
    let from_file = override_json
        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
        .and_then(|v| {
            let entry = &v[p.id()];
            client(entry["clientId"].as_str(), entry["clientSecret"].as_str(), secret_required)
        });
    from_file.or_else(|| client(baked.0, baked.1, secret_required))
}

/// The `oauth-clients.json` baked into this build (`ARVID_SETUP_CLIENTS_JSON` at build time), if any.
pub(crate) const BAKED_CLIENTS_JSON: Option<&str> = option_env!("ARVID_SETUP_CLIENTS_JSON");

/// The document readers see: the per-install file's text if there is one (even if broken); else the baked document if
/// it is non-empty after trim; else nothing.
pub(crate) fn override_text(file: Option<String>, baked: Option<&str>) -> Option<String> {
    file.or_else(|| baked.filter(|b| !b.trim().is_empty()).map(str::to_string))
}

/// The per-install file's text, if there is one. The setup import merges into this and never the baked document, so a
/// stale copy of the baked values never lands in the file.
pub(crate) fn read_override_file(app: &AppHandle) -> Option<String> {
    app.path().app_data_dir().ok().map(|d| d.join(OVERRIDE_FILE)).and_then(|p| std::fs::read_to_string(p).ok())
}

/// The file's text, else the baked document.
pub(crate) fn read_override(app: &AppHandle) -> Option<String> {
    override_text(read_override_file(app), BAKED_CLIENTS_JSON)
}

/// The pair baked into this build for Google (the sign-in's client in the full build).
pub(crate) fn baked_google() -> (Option<&'static str>, Option<&'static str>) {
    baked(Provider::Google)
}

pub(crate) fn load_clients(app: &AppHandle) -> BTreeMap<Provider, OAuthClient> {
    let file = read_override(app);
    Provider::ALL
        .iter()
        .filter_map(|p| client_from(file.as_deref(), *p, baked(*p), provider::oauth(*p).client_secret_required).map(|c| (*p, c)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_client_comes_from_the_override_file_then_the_build_keyed_by_provider() {
        let file = r#"{"google":{"clientId":"file-id","clientSecret":"file-secret"}}"#;
        let baked = (Some("baked-id"), Some("baked-secret"));
        assert_eq!(client_from(Some(file), Provider::Google, baked, true), Some(OAuthClient { client_id: "file-id".into(), client_secret: Some("file-secret".into()) }));
        assert_eq!(client_from(Some(r#"{"google":{}}"#), Provider::Google, baked, true), Some(OAuthClient { client_id: "baked-id".into(), client_secret: Some("baked-secret".into()) }), "a file entry without both fields is ignored");
        assert_eq!(client_from(Some(r#"{"outlook":{"clientId":"x","clientSecret":"y"}}"#), Provider::Google, baked, true).map(|c| c.client_id), Some("baked-id".into()), "another provider's entry is not Google's");
        assert_eq!(client_from(None, Provider::Google, (Some("baked-id"), None), true), None, "half a client is no client when the secret is required");
        assert_eq!(client_from(None, Provider::Google, (Some("public-id"), None), false), Some(OAuthClient { client_id: "public-id".into(), client_secret: None }), "a public client (no secret required) needs only an id");
        assert_eq!(client_from(None, Provider::Google, (None, None), true), None);
    }

    const BAKED: &str = r#"{"microsoft":{"tenantId":"11111111-2222-3333-4444-555555555555","clientId":"66666666-7777-8888-9999-000000000000"}}"#;
    const FILE: &str = r#"{"google":{"clientId":"file-id","clientSecret":"file-secret"}}"#;

    #[test]
    fn baked_only_is_used() {
        assert_eq!(override_text(None, Some(BAKED)).as_deref(), Some(BAKED));
    }

    #[test]
    fn the_file_wins_over_the_baked_document() {
        assert_eq!(override_text(Some(FILE.into()), Some(BAKED)).as_deref(), Some(FILE));
    }

    #[test]
    fn a_broken_file_wins_and_the_baked_document_is_not_used() {
        assert_eq!(override_text(Some("{".into()), Some(BAKED)).as_deref(), Some("{"));
    }

    #[test]
    fn a_broken_baked_document_is_handed_on_as_it_is() {
        assert_eq!(override_text(None, Some("{")).as_deref(), Some("{"), "the readers' own parsers judge it");
    }

    #[test]
    fn an_empty_baked_document_is_no_document() {
        for empty in ["", "  ", "\n"] {
            assert_eq!(override_text(None, Some(empty)), None, "{empty:?}");
        }
        assert_eq!(override_text(None, None), None);
    }

    fn prod_source(file: &str) -> String {
        let text = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(file)).unwrap();
        text.split("#[cfg(test)]").next().unwrap().to_string()
    }

    #[test]
    fn the_import_merges_with_the_file_only() {
        let src = prod_source("setup_import.rs");
        assert!(src.contains("read_override_file("), "the import reads the file");
        assert!(!src.contains(concat!("read_override", "(")), "the import never reads the baked document");
    }

    #[test]
    fn the_calendar_and_the_sign_in_read_the_file_or_the_baked_document() {
        assert!(prod_source("calendar/client_config.rs").contains("let file = read_override(app);"), "load_clients");
        assert!(prod_source("login/load.rs").contains("client_config::read_override(app)"), "login/load.rs");
        assert!(
            prod_source("calendar/client_config.rs").contains(concat!("override_text(read_override_file(app), ", "BAKED_CLIENTS_JSON)")),
            "read_override hands the baked document on"
        );
    }
}
