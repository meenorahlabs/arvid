//! The one `match` per operation that reaches a provider's file. A second
//! provider adds a variant in capture-core and an arm in each function here;
//! the compiler lists the four sites. `label` is what the UI shows for the row
//! and the sidebar line — a product name, so it lives beside the dispatch and
//! not in i18n.

use capture_core::calendar::{CalendarEvent, Provider};
use tauri_plugin_http::reqwest;

use crate::google;
use crate::oauth::{FetchError, ProviderConfig};

pub(crate) fn label(p: Provider) -> &'static str {
    match p {
        Provider::Google => "Google Calendar",
    }
}

pub(crate) fn oauth(p: Provider) -> &'static ProviderConfig {
    match p {
        Provider::Google => &google::OAUTH,
    }
}

pub(crate) async fn account(p: Provider, c: &reqwest::Client, access: &str) -> Result<String, FetchError> {
    match p {
        Provider::Google => google::account(c, access).await,
    }
}

pub(crate) async fn fetch_events(p: Provider, c: &reqwest::Client, access: &str, now: i64) -> Result<Vec<CalendarEvent>, FetchError> {
    match p {
        Provider::Google => google::fetch_events(c, access, now).await,
    }
}
