//! What a connection IS (`Status`) and what main is shown (`CalendarView`: one
//! row per provider plus the two switches), and the one emit that carries it.

use capture_core::calendar::Provider;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use super::settings::CalendarSettings;
use super::{lock, provider, CalendarState, Inner, STATUS_EVENT};
use crate::panel;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum Status {
    /// No client for this provider in this build and no override, or not macOS.
    #[default]
    Unavailable,
    Disconnected,
    Connecting,
    Connected { account: String },
    NeedsReconnect { account: String, reason: String },
}

impl Status {
    pub fn account(&self) -> Option<&str> {
        match self {
            Status::Connected { account } | Status::NeedsReconnect { account, .. } => Some(account),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderView {
    pub provider: Provider,
    pub label: &'static str,
    pub configured: bool,
    pub status: &'static str,
    pub account: Option<String>,
    pub reason: Option<String>,
    pub last_sync_at: Option<i64>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarView {
    pub supported: bool,
    #[serde(flatten)]
    pub settings: CalendarSettings,
    pub providers: Vec<ProviderView>,
}

pub(crate) fn view_of(i: &Inner, supported: bool) -> CalendarView {
    let providers = i
        .connections
        .iter()
        .map(|(p, c)| {
            let (status, reason) = match &c.status {
                Status::Unavailable => ("unavailable", None),
                Status::Disconnected => ("disconnected", None),
                Status::Connecting => ("connecting", None),
                Status::Connected { .. } => ("connected", None),
                Status::NeedsReconnect { reason, .. } => ("needsReconnect", Some(reason.clone())),
            };
            ProviderView {
                provider: *p,
                label: provider::label(*p),
                configured: i.clients.contains_key(p),
                status,
                account: c.status.account().map(String::from),
                reason,
                last_sync_at: c.last_sync_at,
                last_error: c.last_error.clone(),
            }
        })
        .collect();
    CalendarView { supported, settings: i.settings.clone(), providers }
}

/// Every status change goes to main — the Settings rows and the sidebar lines read it.
pub(crate) fn emit_status(app: &AppHandle) {
    let state = app.state::<CalendarState>();
    let view = view_of(&lock(&state.inner), cfg!(target_os = "macos"));
    let _ = app.emit_to(panel::MAIN_LABEL, STATUS_EVENT, view);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar::settings::CalendarSettings;
    use crate::calendar::Inner;

    #[test]
    fn the_view_is_flat_camel_case_and_lists_one_row_per_provider() {
        let mut i = Inner::default();
        i.connection(Provider::Google).status = Status::NeedsReconnect { account: "me@x".into(), reason: "r".into() };
        i.settings = CalendarSettings { prompt_enabled: false, attach_attendees: true };
        let json = serde_json::to_value(view_of(&i, true)).unwrap();
        assert_eq!(json["supported"], true);
        assert_eq!(json["promptEnabled"], false);
        assert_eq!(json["attachAttendees"], true);
        let rows = json["providers"].as_array().unwrap();
        assert_eq!(rows.len(), Provider::ALL.len());
        assert_eq!(rows[0]["provider"], "google");
        assert_eq!(rows[0]["label"], "Google Calendar");
        assert_eq!(rows[0]["status"], "needsReconnect");
        assert_eq!(rows[0]["account"], "me@x");
        assert_eq!(rows[0]["reason"], "r");
        assert_eq!(rows[0]["configured"], false, "no client in a test build");
        let json = serde_json::to_value(view_of(&Inner::default(), false)).unwrap();
        assert_eq!((json["supported"].as_bool(), json["providers"][0]["status"].as_str()), (Some(false), Some("unavailable")));
    }
}
