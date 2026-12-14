//! The one-minute card's state machine. Pruned to the cache on every `observe`.

use std::collections::HashSet;

use super::model::CalendarEvent;
use super::rules::{about_to_start, is_meeting};

#[derive(Debug, Default)]
pub struct CalendarPrompter {
    asked: HashSet<String>,
    declined: HashSet<String>,
}

impl CalendarPrompter {
    /// One tick. Returns the event to ask about now (marked asked), or nothing.
    /// `busy` and `can_prompt` only postpone: the window is a minute long and
    /// the next free tick asks.
    pub fn observe(&mut self, events: &[CalendarEvent], now: i64, busy: bool, can_prompt: bool) -> Option<CalendarEvent> {
        let present = |id: &String| events.iter().any(|e| &e.id == id);
        self.asked.retain(present);
        self.declined.retain(present);
        if busy || !can_prompt {
            return None;
        }
        let next = events
            .iter()
            .filter(|e| {
                is_meeting(e) && e.conference.is_some() && about_to_start(e, now)
                    && !self.asked.contains(&e.id) && !self.declined.contains(&e.id)
            })
            .min_by_key(|e| e.start)?;
        self.asked.insert(next.id.clone());
        Some(next.clone())
    }

    /// A mic card named this event: the calendar does not ask about it too.
    pub fn mark_asked(&mut self, id: &str) {
        self.asked.insert(id.to_string());
    }

    /// "Not now" on a card that named this event: no card of either kind for it.
    pub fn declined(&mut self, id: &str) {
        self.declined.insert(id.to_string());
    }

    pub fn is_declined(&self, id: &str) -> bool {
        self.declined.contains(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar::fixtures::*;
    use crate::calendar::CalendarEvent;

    #[test]
    fn the_prompter_asks_once_inside_the_window_and_never_after_the_start() {
        let mut p = CalendarPrompter::default();
        let events = vec![event("a", T0)];
        assert_eq!(p.observe(&events, T0 - 120, false, true), None);
        assert_eq!(p.observe(&events, T0 - 60, false, true).map(|e| e.id), Some("a".to_string()));
        assert_eq!(p.observe(&events, T0 - 30, false, true), None, "once");
        let mut fresh = CalendarPrompter::default();
        assert_eq!(fresh.observe(&events, T0, false, true), None, "the window closed: the mic signal takes over");
    }

    #[test]
    fn the_prompter_waits_while_a_card_is_up_or_arvid_is_busy_and_asks_on_the_next_free_tick() {
        let mut p = CalendarPrompter::default();
        let events = vec![event("a", T0)];
        assert_eq!(p.observe(&events, T0 - 60, false, false), None, "a card is up");
        assert_eq!(p.observe(&events, T0 - 50, true, true), None, "Arvid is recording");
        assert_eq!(p.observe(&events, T0 - 40, false, true).map(|e| e.id), Some("a".to_string()));
    }

    #[test]
    fn the_prompter_skips_events_without_a_link_and_events_the_skip_list_names() {
        let mut p = CalendarPrompter::default();
        let events = vec![CalendarEvent { conference: None, ..event("room", T0) }, CalendarEvent { transparent: true, ..event("free", T0) }];
        assert_eq!(p.observe(&events, T0 - 30, false, true), None);
    }

    #[test]
    fn the_earliest_of_two_eligible_events_is_asked_first() {
        let mut p = CalendarPrompter::default();
        let events = vec![event("b", T0 + 20), event("a", T0)];
        assert_eq!(p.observe(&events, T0 - 30, false, true).map(|e| e.id), Some("a".to_string()));
        assert_eq!(p.observe(&events, T0 - 29, false, true).map(|e| e.id), Some("b".to_string()));
    }

    #[test]
    fn a_declined_event_is_never_asked_again() {
        let mut p = CalendarPrompter::default();
        let events = vec![event("a", T0)];
        p.declined("a");
        assert!(p.is_declined("a"));
        assert_eq!(p.observe(&events, T0 - 60, false, true), None);
        assert!(!p.is_declined("zzz"));
    }

    #[test]
    fn an_event_a_mic_card_already_named_is_not_asked_by_the_calendar() {
        let mut p = CalendarPrompter::default();
        let events = vec![event("a", T0)];
        p.mark_asked("a");
        assert_eq!(p.observe(&events, T0 - 60, false, true), None);
    }

    #[test]
    fn ids_that_left_the_cache_are_forgotten() {
        let mut p = CalendarPrompter::default();
        p.declined("gone");
        p.mark_asked("gone-too");
        p.observe(&[event("a", T0)], T0 - 600, false, true);
        assert!(!p.is_declined("gone"), "pruned on observe: the window moved on, or the event was deleted");
    }
}
