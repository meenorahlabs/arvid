//! The next meeting with a video link, for Home: read from the cache the sync threads keep, never from the network, the
//! keychain or a file. Only what Home shows goes out: the title, the start and end, the kind of call, whether it has
//! started, and whether Arvid will ask when it starts. No attendee, no address, no link, no event id.

use capture_core::calendar::{self, CalendarEvent, ConferenceKind, LINK_WINDOW};
use serde::Serialize;

use super::{now_unix, CalendarState};

/// How far ahead Home looks: the next few hours.
pub const NEXT_HORIZON: i64 = 6 * 3600;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NextMeeting {
    pub title: String,
    /// Unix seconds.
    pub start: i64,
    pub end: i64,
    pub kind: ConferenceKind,
    pub running: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NextView {
    pub supported: bool,
    /// The one-minute card is on ("Arvid asks when it starts").
    pub asks: bool,
    pub next: Option<NextMeeting>,
}

/// The meeting Home names: a real meeting (`is_meeting`) with a video link that starts within `NEXT_HORIZON`, or that
/// is running and started no more than `LINK_WINDOW` ago (a call joined a little late is still the one in front of
/// you; one that has run long is not "next"). The earliest start wins; equal starts go by id, so the answer is stable.
pub(crate) fn next_meeting(events: &[CalendarEvent], now: i64) -> Option<NextMeeting> {
    events
        .iter()
        .filter(|e| calendar::is_meeting(e) && e.conference.is_some() && now < e.end)
        .filter(|e| if e.start <= now { now - e.start <= LINK_WINDOW } else { e.start - now <= NEXT_HORIZON })
        .min_by(|a, b| (a.start, &a.id).cmp(&(b.start, &b.id)))
        .map(|e| NextMeeting {
            title: e.title.trim().to_string(),
            start: e.start,
            end: e.end,
            kind: e.conference.as_ref().map(|c| c.kind).unwrap_or(ConferenceKind::Other),
            running: e.start <= now,
        })
}

/// Home's next meeting. Off macOS: `supported: false` and nothing else.
#[tauri::command]
pub fn calendar_next_meeting(state: tauri::State<'_, CalendarState>) -> NextView {
    if !cfg!(target_os = "macos") {
        return NextView { supported: false, asks: false, next: None };
    }
    NextView { supported: true, asks: state.prompt_enabled(), next: next_meeting(&state.events(), now_unix()) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar::fixtures::ev;
    use capture_core::calendar::Response;

    const NOW: i64 = 100_000;

    fn titled(id: &str, start: i64, title: &str) -> CalendarEvent {
        CalendarEvent { title: title.into(), ..ev(id, start) }
    }

    #[test]
    fn the_earliest_meeting_with_a_link_within_the_horizon() {
        let events = vec![titled("later", NOW + 3600, "Later"), titled("soon", NOW + 600, " Weekly sync "), titled("far", NOW + NEXT_HORIZON + 1, "Far")];
        let n = next_meeting(&events, NOW).unwrap();
        assert_eq!(n, NextMeeting { title: "Weekly sync".into(), start: NOW + 600, end: NOW + 600 + 1800, kind: ConferenceKind::Meet, running: false });
        assert_eq!(next_meeting(&[titled("edge", NOW + NEXT_HORIZON, "Edge")], NOW).map(|n| n.title), Some("Edge".into()));
        assert_eq!(next_meeting(&[titled("far", NOW + NEXT_HORIZON + 1, "Far")], NOW), None);
    }

    #[test]
    fn no_link_no_meeting_declined_or_cancelled_is_never_named() {
        let mut no_link = ev("a", NOW + 60);
        no_link.conference = None;
        let mut cancelled = ev("b", NOW + 60);
        cancelled.cancelled = true;
        let mut declined = ev("c", NOW + 60);
        declined.attendees[0].response = Response::Declined;
        let mut all_day = ev("d", NOW + 60);
        all_day.all_day = true;
        assert_eq!(next_meeting(&[no_link, cancelled, declined, all_day], NOW), None);
    }

    #[test]
    fn a_running_meeting_counts_only_just_after_its_start() {
        let just = titled("just", NOW - LINK_WINDOW, "Just");
        assert_eq!(next_meeting(&[just.clone()], NOW).map(|n| n.running), Some(true));
        let long = titled("long", NOW - LINK_WINDOW - 1, "Long");
        assert_eq!(next_meeting(&[long], NOW), None);
        let mut over = ev("over", NOW - 1800);
        over.end = NOW;
        assert_eq!(next_meeting(&[over], NOW), None, "an event that has ended is gone");
        assert_eq!(next_meeting(&[titled("soon", NOW + 60, "Soon"), just], NOW).map(|n| n.title), Some("Just".into()), "the earliest start");
    }

    #[test]
    fn what_goes_out_holds_no_attendee_address_link_or_id() {
        let e = ev("secret-id", NOW + 60);
        let json = serde_json::to_string(&NextView { supported: true, asks: true, next: next_meeting(&[e], NOW) }).unwrap();
        for leak in ["@example.com", "Ann", "https://", "secret-id", "attendees", "organizer"] {
            assert!(!json.contains(leak), "{leak} in {json}");
        }
        assert!(json.contains(r#""kind":"meet""#), "{json}");
        assert!(json.contains(r#""asks":true"#), "{json}");
    }

    #[test]
    fn equal_starts_go_by_id() {
        let events = vec![titled("b", NOW + 60, "B"), titled("a", NOW + 60, "A")];
        assert_eq!(next_meeting(&events, NOW).map(|n| n.title), Some("A".into()));
    }
}
