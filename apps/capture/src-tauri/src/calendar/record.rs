//! What the Activity writes into meeting.json → the bucket → the brain (D7).
//! Attendees are present only when the switch is on, and never include the
//! person themself. Times are RFC 3339 UTC strings here (the file is read by
//! people and by the brain; unix seconds are for the rules).

use capture_core::calendar::{fmt_rfc3339, CalendarEvent, Conference, Provider, Response};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttendeeRecord {
    pub email: String,
    pub name: Option<String>,
    pub response: Response,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEventRecord {
    pub provider: Provider,
    pub id: String,
    pub title: String,
    pub start: String,
    pub end: String,
    pub conference: Option<Conference>,
    pub link: Option<String>,
    pub organizer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attendees: Option<Vec<AttendeeRecord>>,
}

pub fn record_of(e: &CalendarEvent, attach_attendees: bool) -> CalendarEventRecord {
    CalendarEventRecord {
        provider: e.provider,
        id: e.id.clone(),
        title: e.title.clone(),
        start: fmt_rfc3339(e.start),
        end: fmt_rfc3339(e.end),
        conference: e.conference.clone(),
        link: e.link.clone(),
        organizer: e.organizer.clone(),
        attendees: attach_attendees.then(|| {
            e.attendees.iter().filter(|a| !a.is_self)
                .map(|a| AttendeeRecord { email: a.email.clone(), name: a.name.clone(), response: a.response })
                .collect()
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar::fixtures::*;
    use capture_core::calendar::{ConferenceKind, Response};

    #[test]
    fn the_record_carries_attendees_only_when_switched_on_and_never_yourself() {
        let e = ev("a", 1_790_841_600);
        let off = record_of(&e, false);
        assert_eq!(off.attendees, None);
        let json = serde_json::to_value(&off).unwrap();
        assert_eq!(json.get("attendees"), None, "absent, not null");
        assert_eq!(json["provider"], "google", "the provider's id, the string the brain sees");
        assert_eq!((off.start.as_str(), off.end.as_str()), ("2026-10-01T08:00:00Z", "2026-10-01T08:30:00Z"));
        assert_eq!(off.conference.as_ref().map(|c| c.kind), Some(ConferenceKind::Meet));
        let on = record_of(&e, true);
        assert_eq!(on.attendees, Some(vec![AttendeeRecord { email: "ann@example.com".into(), name: Some("Ann".into()), response: Response::Tentative }]));
    }
}
