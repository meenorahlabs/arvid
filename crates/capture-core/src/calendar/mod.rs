//! Calendar events for meeting detection v2 (MEE-275 / MEE-276 "Calendar: v2").
//! Provider- and platform-neutral, and PURE: what any calendar produces
//! (`model`), the rules that pick events (`rules`: the skip list, the windows,
//! `linked`), `CalendarPrompter` (`prompter`: the state machine for the
//! one-minute card), conference-link detection (`conference`) and RFC 3339
//! (`rfc3339`). The app's provider files (`google.rs`, later `microsoft.rs`)
//! map their JSON into `CalendarEvent`; the app's `calendar/` owns tokens,
//! polling and the cache; `detect_calendar.rs` calls the rules from the tick.
//! Nothing here does I/O; times are unix seconds.
//!
//! The rules (MEE-276 "Rule → v2", decided D2/D5):
//! - A MEETING is an event that is not cancelled, not all-day, not transparent
//!   (Free), of the default kind (not out of office / focus time / working
//!   location), not declined by the person, and has attendees or a video link.
//! - ABOUT TO START = the `PROMPT_LEAD` seconds before the start; RUNNING =
//!   `[start, end)`. The one-minute card is for a meeting with a video link;
//!   a room meeting gets no card (the mic signal would not know it either).
//! - A mic detection at `now` is LINKED to the meeting that is running, or
//!   whose start is within `LINK_WINDOW` of now — one with a conference link
//!   first, then one that started within `LINK_WINDOW` (running), then one not
//!   yet running or just over, then one that has run longer than the window
//!   (the person is probably moving on from it), then the nearest start.
//! - The prompter asks about an event ONCE, only inside its window, never
//!   while Arvid is busy or a card is up (it waits; the window is a minute).
//!   An event the person declined ("Not now") is never asked about again by
//!   either signal (the app drops the mic card); an event a mic card already
//!   named is not asked about by the calendar. Ids that leave the cache are
//!   forgotten (the fetch window moves forward, so an id cannot come back).
//!
//! One file per responsibility; a second provider adds a `Provider` variant in
//! `model.rs` and touches nothing else here.

pub mod conference;
pub mod model;
pub mod prompter;
pub mod rfc3339;
pub mod rules;

pub use conference::conference_of;
pub use model::{Attendee, CalendarEvent, Conference, ConferenceKind, EventKind, Provider, Response};
pub use prompter::CalendarPrompter;
pub use rfc3339::{fmt_rfc3339, parse_date, parse_rfc3339};
pub use rules::{about_to_start, declined_by_me, is_meeting, is_running, linked, LINK_WINDOW, PROMPT_LEAD};

#[cfg(test)]
pub(crate) mod fixtures {
    use super::*;
    pub const T0: i64 = 1_790_000_000; // an arbitrary instant; only differences matter
    pub fn attendee(email: &str, is_self: bool, response: Response) -> Attendee {
        Attendee { email: email.into(), name: None, is_self, optional: false, response }
    }
    pub fn meet() -> Option<Conference> { Some(Conference { kind: ConferenceKind::Meet, url: "https://meet.google.com/abc-defg-hij".into() }) }
    /// A plain 30-minute meeting with one other attendee, starting at `start`.
    pub fn event(id: &str, start: i64) -> CalendarEvent {
        CalendarEvent {
            provider: Provider::Google, id: id.into(), title: format!("Event {id}"),
            start, end: start + 30 * 60, all_day: false, cancelled: false, transparent: false, kind: EventKind::Default,
            attendees: vec![attendee("me@example.com", true, Response::Accepted), attendee("them@example.com", false, Response::Accepted)],
            conference: meet(), organizer: Some("them@example.com".into()), link: None,
        }
    }
}
