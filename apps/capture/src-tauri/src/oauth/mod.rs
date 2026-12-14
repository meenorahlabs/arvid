//! The installed-app OAuth 2.0 flow, written once for every provider (the calendar's, and the sign-in's)
//! (MEE-275): the system browser, a loopback redirect to `http://127.0.0.1:<port>`
//! and PKCE S256 (RFC 8252). A provider is a `ProviderConfig` VALUE — its
//! endpoints, scope, the extra query pairs its auth URL wants, and whether its
//! token endpoint takes a client secret (a desktop client of one provider does,
//! a public client of another does not) — so a provider's file holds one
//! `const` and a second provider holds another. Everything that can be pure is
//! pure and tested where it lives (`pkce.rs`, `token.rs`, `id_token.rs`): PKCE, the auth URL, the token-response parse, the ID-token claims; the
//! two token calls and the bearer GET are thin wrappers over
//! `tauri_plugin_http::reqwest`. `loopback.rs` is the listener and the grammar
//! of what the browser brings. Nothing here knows what a calendar is.

#![cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports))]

pub mod loopback;
mod id_token;
mod pkce;
mod token;

pub use id_token::{claims_of, IdClaims};
pub use pkce::{challenge_for, fill_random, verifier_from};
pub use token::{
    auth_url, exchange_code, get_json, http_client, refresh, refresh_for_scope, AuthError, FetchError,
    LoginConfig, OAuthClient, ProviderConfig, Tokens,
};
