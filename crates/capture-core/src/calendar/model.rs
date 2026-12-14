//! The event model: what any provider produces, and the list of providers.

use serde::{Deserialize, Serialize};

/// The calendars Arvid can read. The lowercase id is the one string that
/// crosses every boundary — the keychain account, the `oauth-clients.json`
/// key, `CalendarView`, `meeting.json` and the brain — so serde and `id()`
/// are pinned equal by a test. A new provider is one variant here; the app's
/// `calendar/provider.rs` and `client_config.rs` then fail to compile until
/// their `match` arms exist, which is the whole checklist.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Google,
}

impl Provider {
    pub const ALL: &'static [Provider] = &[Provider::Google];

    pub const fn id(self) -> &'static str {
        match self {
            Provider::Google => "google",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Response { Accepted, Declined, Tentative, NeedsAction }

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attendee {
    pub email: String,
    pub name: Option<String>,
    pub is_self: bool,
    pub optional: bool,
    pub response: Response,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConferenceKind { Meet, Zoom, Teams, Webex, Other }

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Conference {
    pub kind: ConferenceKind,
    pub url: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EventKind { Default, OutOfOffice, FocusTime, WorkingLocation, Other }

/// One event, as any provider reports it. `start`/`end` are unix seconds (UTC);
/// nothing in the UI shows them, so no zone is carried.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEvent {
    pub provider: Provider,
    pub id: String,
    pub title: String,
    pub start: i64,
    pub end: i64,
    pub all_day: bool,
    pub cancelled: bool,
    pub transparent: bool,
    pub kind: EventKind,
    pub attendees: Vec<Attendee>,
    pub conference: Option<Conference>,
    pub organizer: Option<String>,
    pub link: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar::fixtures::*;

    #[test]
    fn providers_serialise_as_their_lowercase_id_and_all_lists_every_variant() {
        assert_eq!(serde_json::to_string(&Provider::Google).unwrap(), r#""google""#);
        assert_eq!(serde_json::from_str::<Provider>(r#""google""#).unwrap(), Provider::Google);
        assert_eq!(Provider::Google.id(), "google");
        for p in Provider::ALL {
            assert_eq!(serde_json::to_string(p).unwrap(), format!("\"{}\"", p.id()), "id() and serde agree — the keychain account and the JSON key are the same string");
        }
        assert!(serde_json::from_str::<Provider>(r#""outlook""#).is_err(), "an unknown id is refused, not mapped");
    }

    #[test]
    fn events_serialise_camel_case() {
        let e = CalendarEvent { attendees: vec![], ..event("a", T0) };
        let json = serde_json::to_string(&e).unwrap();
        assert!(json.contains(r#""provider":"google""#) && json.contains(r#""allDay":false"#) && json.contains(r#""kind":"default""#) && json.contains(r#""conference":{"kind":"meet""#), "{json}");
        let back: CalendarEvent = serde_json::from_str(&json).unwrap();
        assert_eq!(back, e);
    }
}
