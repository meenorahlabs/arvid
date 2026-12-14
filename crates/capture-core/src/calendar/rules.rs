//! The rules that pick events: the MEE-276 skip list, the two windows, `linked`.

use super::model::{CalendarEvent, EventKind, Response};

/// The one-minute card: asked this many seconds before the start (Granola's norm).
pub const PROMPT_LEAD: i64 = 60;
/// A mic detection within this of an event's start is linked to it (Granola's rule).
pub const LINK_WINDOW: i64 = 15 * 60;

pub fn declined_by_me(e: &CalendarEvent) -> bool {
    e.attendees.iter().any(|a| a.is_self && a.response == Response::Declined)
}

/// The MEE-276 skip list, inverted.
pub fn is_meeting(e: &CalendarEvent) -> bool {
    !e.cancelled
        && !e.all_day
        && !e.transparent
        && e.kind == EventKind::Default
        && !declined_by_me(e)
        && (!e.attendees.is_empty() || e.conference.is_some())
}

pub fn is_running(e: &CalendarEvent, now: i64) -> bool {
    e.start <= now && now < e.end
}

pub fn about_to_start(e: &CalendarEvent, now: i64) -> bool {
    e.start - PROMPT_LEAD <= now && now < e.start
}

/// 0: running and started within the window; 1: not running (about to start, or
/// just over); 2: running but started more than the window ago.
fn rank(e: &CalendarEvent, now: i64) -> u8 {
    match (is_running(e, now), now - e.start <= LINK_WINDOW) {
        (true, true) => 0,
        (false, _) => 1,
        (true, false) => 2,
    }
}

/// The meeting a mic detection at `now` belongs to, if any. Order: an event with
/// a conference link first; then one that is running and started within
/// `LINK_WINDOW`; then one not running (about to start, or just over); then one
/// that has run longer than the window (you are probably moving on from it);
/// then the nearest start (before or after now). The mic going live means a
/// call, so a running all-afternoon block with attendees but no link must not
/// name the card when the person joins a Meet a few minutes early, and a long
/// meeting still running must not beat the one the person is moving into.
pub fn linked(events: &[CalendarEvent], now: i64) -> Option<&CalendarEvent> {
    events
        .iter()
        .filter(|e| is_meeting(e) && (is_running(e, now) || (now - e.start).abs() <= LINK_WINDOW))
        .min_by_key(|e| (e.conference.is_none(), rank(e, now), (now - e.start).abs()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar::fixtures::*;

    // ---- the skip list (MEE-276 "Calendar: v2") ------------------------------
    #[test]
    fn skip_rules_table() {
        let plain = event("a", T0);
        assert!(is_meeting(&plain));
        let link_only = CalendarEvent { attendees: vec![], ..event("b", T0) };
        assert!(is_meeting(&link_only), "a link without attendees is a meeting (a 1:1 with an external link)");
        let people_only = CalendarEvent { conference: None, ..event("c", T0) };
        assert!(is_meeting(&people_only), "attendees without a link is a meeting (a room)");
        let cases: Vec<(&str, CalendarEvent)> = vec![
            ("all-day", CalendarEvent { all_day: true, ..event("d", T0) }),
            ("declined by me", CalendarEvent { attendees: vec![attendee("me@example.com", true, Response::Declined), attendee("x@y.z", false, Response::Accepted)], ..event("e", T0) }),
            ("transparent (Free)", CalendarEvent { transparent: true, ..event("f", T0) }),
            ("out of office", CalendarEvent { kind: EventKind::OutOfOffice, ..event("g", T0) }),
            ("focus time", CalendarEvent { kind: EventKind::FocusTime, ..event("h", T0) }),
            ("working location", CalendarEvent { kind: EventKind::WorkingLocation, ..event("i", T0) }),
            ("cancelled", CalendarEvent { cancelled: true, ..event("j", T0) }),
            ("no attendees and no link", CalendarEvent { attendees: vec![], conference: None, ..event("k", T0) }),
        ];
        for (why, e) in cases {
            assert!(!is_meeting(&e), "{why}");
        }
        // Someone ELSE declining does not skip it.
        let other_declined = CalendarEvent { attendees: vec![attendee("me@example.com", true, Response::NeedsAction), attendee("x@y.z", false, Response::Declined)], ..event("l", T0) };
        assert!(is_meeting(&other_declined));
    }

    // ---- the windows ----------------------------------------------------------
    #[test]
    fn about_to_start_is_the_sixty_seconds_before_the_start() {
        let e = event("a", T0);
        assert!(!about_to_start(&e, T0 - PROMPT_LEAD - 1));
        assert!(about_to_start(&e, T0 - PROMPT_LEAD));
        assert!(about_to_start(&e, T0 - 1));
        assert!(!about_to_start(&e, T0), "at the start it is running, not about to start");
        assert!(is_running(&e, T0));
        assert!(is_running(&e, T0 + 29 * 60));
        assert!(!is_running(&e, T0 + 30 * 60));
    }

    #[test]
    fn linked_is_within_fifteen_minutes_of_the_start_or_running() {
        let e = vec![event("a", T0)];
        assert_eq!(linked(&e, T0 - LINK_WINDOW - 1), None);
        assert_eq!(linked(&e, T0 - LINK_WINDOW).map(|x| x.id.as_str()), Some("a"));
        assert_eq!(linked(&e, T0 + LINK_WINDOW).map(|x| x.id.as_str()), Some("a"));
        assert_eq!(linked(&e, T0 + 25 * 60).map(|x| x.id.as_str()), Some("a"), "still running");
        assert_eq!(linked(&e, T0 + 31 * 60), None, "over, and more than 15 min after the start");
        // The skip list applies to linking too.
        let skipped = vec![CalendarEvent { transparent: true, ..event("b", T0) }];
        assert_eq!(linked(&skipped, T0), None);
    }

    fn id_of(events: &[CalendarEvent], now: i64) -> Option<&str> {
        linked(events, now).map(|e| e.id.as_str())
    }

    #[test]
    fn a_linked_event_beats_a_running_block_without_a_link() {
        // Running 13:00-17:00 block with attendees and no link; a Meet starting in 5 min.
        let block = CalendarEvent { end: T0 + 4 * 3600, conference: None, ..event("block", T0 - 3600) };
        let meet_soon = event("meet", T0 + 5 * 60);
        assert_eq!(id_of(&[block.clone(), meet_soon.clone()], T0), Some("meet"));
        assert_eq!(id_of(&[meet_soon, block], T0), Some("meet"), "input order does not matter");
    }

    #[test]
    fn a_running_long_block_does_not_beat_a_meet_starting_now() {
        // Review Focus 3: the all-afternoon block (running 2 h) vs a Meet that started 1 min ago.
        let block = CalendarEvent { end: T0 + 4 * 3600, conference: None, ..event("block", T0 - 2 * 3600) };
        let now_meet = event("now", T0 - 60);
        let later = event("later", T0 + 10 * 60);
        assert_eq!(id_of(&[later, block, now_meet], T0), Some("now"));
    }

    #[test]
    fn without_any_link_a_running_event_still_beats_an_upcoming_one() {
        let running = CalendarEvent { conference: None, ..event("running", T0 - 5 * 60) };
        let upcoming = CalendarEvent { conference: None, ..event("upcoming", T0 + 2 * 60) };
        assert_eq!(id_of(&[upcoming, running], T0), Some("running"));
    }

    #[test]
    fn among_linked_events_a_running_one_wins() {
        // Running since 8 min ago (|d| = 8) vs one with a link starting in 3 min (|d| = 3): running wins over nearer.
        let running = event("running", T0 - 8 * 60);
        let soon = event("soon", T0 + 3 * 60);
        assert_eq!(id_of(&[soon, running], T0), Some("running"));
    }

    #[test]
    fn a_meeting_about_to_start_beats_one_that_has_run_for_a_while() {
        // The hand test: A 12:32-13:32 (running 31 min), B 13:04-14:04, now 13:03:11. You are moving into B.
        let a = CalendarEvent { end: T0 + 3600, ..event("a", T0 - 31 * 60) };
        let b = CalendarEvent { end: T0 + 3600 + 31 * 60, ..event("b", T0 + 49) };
        let now = T0 + 11; // 38 s before B starts
        assert_eq!(id_of(&[a.clone(), b.clone()], now), Some("b"));
        assert_eq!(id_of(&[b, a], now), Some("b"), "input order does not matter");
    }

    #[test]
    fn a_meeting_that_just_started_still_beats_the_next_one() {
        let a = event("a", T0 - 2 * 60);
        let b = event("b", T0 + 10 * 60);
        assert_eq!(id_of(&[b, a], T0), Some("a"));
    }

    #[test]
    fn then_the_nearest_start_wins_before_or_after_now() {
        // Two upcoming linked events: the nearer one.
        let events = vec![event("in-9", T0 + 9 * 60), event("in-4", T0 + 4 * 60)];
        assert_eq!(id_of(&events, T0), Some("in-4"));
        // A past start competes: both running and linked, started 20 and 2 minutes ago (30-minute events).
        let events = vec![event("ago-20", T0 - 20 * 60), event("ago-2", T0 - 2 * 60)];
        assert_eq!(id_of(&events, T0), Some("ago-2"));
        let events = vec![event("ago-2", T0 - 2 * 60), event("ago-20", T0 - 20 * 60)];
        assert_eq!(id_of(&events, T0), Some("ago-2"));
        // Not running (ended a minute ago) but its start is inside the window and nearer than the future one.
        let ended = CalendarEvent { end: T0 - 60, ..event("ended", T0 - 5 * 60) };
        assert_eq!(id_of(&[event("in-9", T0 + 9 * 60), ended], T0), Some("ended"), "a past start competes on distance");
    }
}
