//! Where the two detection signals meet (MEE-275). A mic prompt is named after
//! the calendar meeting it falls into (D1) — unless the person declined that
//! meeting on an earlier card (D5), then nothing. Between mic prompts the
//! calendar may ask one minute before a meeting with a video link; a mic prompt
//! may replace that card while it is still up (`mic_may_prompt`). detect.rs's
//! tick calls `choose` once a second, AFTER its detector guard is dropped; this
//! file holds no state of its own — the prompter is `CalendarState`'s, the
//! Detector detect.rs's — which is why it is tested with a seeded state and no
//! tick. Lock order: `prompter` is taken here; `inner` never (`events()` is an
//! `Arc` clone).

#![cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports))]

use capture_core::calendar::{self, CalendarEvent, ConferenceKind};
use capture_core::meeting_detect::{AppKind, Prompt};
use serde::Serialize;

use crate::calendar::CalendarState;
use crate::detect::CardPayload;

/// Which signal raised the card. The webview words the two differently.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CardSource {
    Mic,
    Calendar,
}

/// The slice of a calendar event the card shows (title; "Meet" when the link
/// says so). Never attendees: a floating card is not the place.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventSummary {
    pub id: String,
    pub title: String,
    pub conference: Option<ConferenceKind>,
}

impl EventSummary {
    fn of(e: &CalendarEvent) -> Self {
        Self { id: e.id.clone(), title: e.title.clone(), conference: e.conference.as_ref().map(|c| c.kind) }
    }
}

/// A mic prompt, named after the meeting it falls into, unless that meeting was
/// declined: then nothing — the Detector has already marked the session asked,
/// so it will not come back.
pub(crate) fn mic_card(p: Prompt, linked: Option<&CalendarEvent>, declined: bool) -> Option<CardPayload> {
    if linked.is_some() && declined {
        return None;
    }
    Some(CardPayload { kind: p.kind, key: p.key, name: p.name, source: CardSource::Mic, event: linked.map(EventSummary::of) })
}

/// Every one-minute card's key starts with this; no app key does (they are bundle ids).
const CALENDAR_KEY_PREFIX: &str = "calendar:";

/// The one-minute card. `key` is what `card_matches` and the stale check see:
/// not an app, so `absent_for` is None and only busy / the belt / the webview's
/// timer — or a mic card replacing it (`mic_may_prompt`) — take it down.
pub(crate) fn calendar_card(e: &CalendarEvent) -> CardPayload {
    CardPayload {
        kind: AppKind::Meeting,
        key: format!("{CALENDAR_KEY_PREFIX}{}", e.id),
        name: String::new(),
        source: CardSource::Calendar,
        event: Some(EventSummary::of(e)),
    }
}

/// "Don't ask for ‹app›" is for apps; a calendar card's key must never land in the muted list.
pub(crate) fn mutable_key(key: &str) -> bool {
    !key.starts_with(CALENDAR_KEY_PREFIX)
}

/// The tick's `can_prompt` for `Detector::observe`. v1 passed `shown.is_none()`;
/// but `observe` marks a session Suppressed when it may not prompt, so a call
/// joined while the one-minute card is up would never get its mic card (D5
/// says it must). A mic card may therefore replace the one-minute card —
/// `present` swaps the card on screen — but never another mic card.
pub(crate) fn mic_may_prompt(shown_key: Option<&str>) -> bool {
    shown_key.is_none_or(|k| k.starts_with(CALENDAR_KEY_PREFIX))
}

/// One tick's decision. A mic prompt first: link it, record that the event was
/// asked about (even when the card is then dropped — the person already said
/// Not now). Else, with no card up and the switch on, the calendar may ask.
pub(crate) fn choose(cal: &CalendarState, prompt: Option<Prompt>, card_shown: bool, busy: bool, now_unix: i64) -> Option<CardPayload> {
    let events = cal.events();
    if let Some(p) = prompt {
        let linked = calendar::linked(&events, now_unix);
        let mut pr = cal.prompter();
        let declined = linked.is_some_and(|e| pr.is_declined(&e.id));
        if let Some(e) = linked {
            pr.mark_asked(&e.id);
        }
        return mic_card(p, linked, declined);
    }
    if !card_shown && cal.prompt_enabled() {
        return cal.prompter().observe(&events, now_unix, busy, true).map(|e| calendar_card(&e));
    }
    None
}

/// "Not now" on a card that named an event: declined for both signals.
pub(crate) fn decline(cal: &CalendarState, event_id: Option<&str>) {
    if let Some(id) = event_id {
        cal.prompter().declined(id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use capture_core::calendar::{Attendee, Conference, ConferenceKind, EventKind, Provider, Response};
    use capture_core::meeting_detect::AppKind;

    fn meet_event(id: &str, start: i64) -> CalendarEvent {
        CalendarEvent {
            provider: Provider::Google, id: id.into(), title: "Design sync".into(), start, end: start + 1800,
            all_day: false, cancelled: false, transparent: false, kind: EventKind::Default,
            attendees: vec![Attendee { email: "a@b.c".into(), name: None, is_self: false, optional: false, response: Response::Accepted }],
            conference: Some(Conference { kind: ConferenceKind::Meet, url: "https://meet.google.com/x".into() }),
            organizer: None, link: None,
        }
    }
    fn chrome_prompt() -> Prompt { Prompt { kind: AppKind::Browser, key: "com.google.Chrome".into(), name: "Chrome".into() } }

    #[test]
    fn a_mic_prompt_without_an_event_is_the_v1_card() {
        let p = mic_card(chrome_prompt(), None, false).unwrap();
        assert_eq!(serde_json::to_string(&p).unwrap(), r#"{"kind":"browser","key":"com.google.Chrome","name":"Chrome","source":"mic","event":null}"#);
    }

    #[test]
    fn a_mic_prompt_linked_to_an_event_carries_its_summary() {
        let e = meet_event("e1", 0);
        let p = mic_card(chrome_prompt(), Some(&e), false).unwrap();
        assert_eq!(p.event, Some(EventSummary { id: "e1".into(), title: "Design sync".into(), conference: Some(ConferenceKind::Meet) }));
        assert_eq!(p.source, CardSource::Mic);
        assert!(serde_json::to_string(&p).unwrap().contains(r#""event":{"id":"e1","title":"Design sync","conference":"meet"}"#));
    }

    #[test]
    fn a_mic_prompt_linked_to_a_declined_event_is_dropped() {
        assert_eq!(mic_card(chrome_prompt(), Some(&meet_event("e1", 0)), true), None);
        assert!(mic_card(chrome_prompt(), None, true).is_some(), "declined applies to a LINKED event only");
    }

    #[test]
    fn a_calendar_card_is_keyed_by_the_event_and_has_no_app() {
        let p = calendar_card(&meet_event("e1", 0));
        assert_eq!((p.kind, p.key.as_str(), p.name.as_str(), p.source), (AppKind::Meeting, "calendar:e1", "", CardSource::Calendar));
        assert_eq!(p.event.as_ref().map(|e| e.title.as_str()), Some("Design sync"));
    }

    #[test]
    fn a_mute_for_a_calendar_key_is_refused() {
        assert!(!mutable_key("calendar:e1"));
        assert!(mutable_key("com.google.Chrome"));
    }

    #[test]
    fn choose_links_a_mic_prompt_marks_the_event_asked_and_drops_it_once_declined() {
        let now = 1_790_000_000;
        // Starts in 30 s: inside the link window AND inside the one-minute window.
        let cal = CalendarState::with_events(vec![meet_event("e1", now + 30)]);
        let p = choose(&cal, Some(chrome_prompt()), false, false, now).unwrap();
        assert_eq!(p.event.as_ref().map(|e| e.id.as_str()), Some("e1"));
        assert_eq!(choose(&cal, None, false, false, now), None, "a mic card named it: the calendar will not ask too");
        decline(&cal, Some("e1"));
        assert_eq!(choose(&cal, Some(chrome_prompt()), false, false, now), None, "Not now on the card that named it: no mic card for it either");
        decline(&cal, None);
    }

    #[test]
    fn choose_asks_the_calendar_only_between_mic_prompts_and_only_when_no_card_is_up() {
        let now = 1_790_000_000;
        let cal = CalendarState::with_events(vec![meet_event("e1", now + 30)]);
        assert_eq!(choose(&cal, None, true, false, now), None, "a card is up");
        let p = choose(&cal, None, false, false, now).unwrap();
        assert_eq!((p.source, p.key.as_str()), (CardSource::Calendar, "calendar:e1"));
        assert_eq!(choose(&cal, None, false, false, now + 1), None, "once");
    }

    #[test]
    fn with_the_prompt_switch_off_the_calendar_asks_nothing_but_a_mic_prompt_is_still_named() {
        let now = 1_790_000_000;
        let cal = CalendarState::with_events(vec![meet_event("e1", now + 30)]);
        crate::calendar::lock(&cal.inner).settings.prompt_enabled = false;
        assert_eq!(choose(&cal, None, false, false, now), None, "switch off: no one-minute card");
        let p = choose(&cal, Some(chrome_prompt()), false, false, now).unwrap();
        assert_eq!((p.source, p.event.as_ref().map(|e| e.id.as_str())), (CardSource::Mic, Some("e1")), "the mic card is still named after the event");
    }

    /// D5: the one-minute card is up, unanswered, and the person joins the call without
    /// touching it. The Detector must be allowed to prompt (else v1 marks the session
    /// Suppressed for its whole life), and the mic card — named after the event —
    /// replaces the calendar card through `present`; the event stays asked.
    #[test]
    fn a_mic_prompt_replaces_the_one_minute_card_and_is_named_after_its_event() {
        assert!(mic_may_prompt(None), "no card up");
        assert!(mic_may_prompt(Some("calendar:e1")), "the one-minute card gives way to the mic card");
        assert!(!mic_may_prompt(Some("com.google.Chrome")), "a mic card up: v1's one card at a time");
        let now = 1_790_000_000;
        let cal = CalendarState::with_events(vec![meet_event("e1", now + 30)]);
        assert_eq!(choose(&cal, None, false, false, now).map(|p| p.key), Some("calendar:e1".to_string()));
        // The calendar card is showing (card_shown = true) when the mic prompt arrives.
        let p = choose(&cal, Some(chrome_prompt()), true, false, now + 20).unwrap();
        assert_eq!((p.source, p.key.as_str(), p.event.as_ref().map(|e| e.id.as_str())), (CardSource::Mic, "com.google.Chrome", Some("e1")));
        assert_eq!(choose(&cal, None, false, false, now + 21), None, "E stays asked: no second one-minute card");
    }
}
