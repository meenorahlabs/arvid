//! Which event a meeting started now belongs to — ONE decision, so the name the
//! setup box shows and the record meeting.json carries cannot disagree.
//! Order: the event on the card they pressed Start on (`picked`: the freshest
//! intent, it beats an earlier prefill), then the event the person's prefill
//! used (`prefer`), then the rule (`linked`). A picked or preferred event counts
//! only while it is in the cache and has not ended. Pure: no state, no app handle.

use capture_core::calendar::{self, CalendarEvent};

pub(crate) fn choose_for_meeting<'a>(events: &'a [CalendarEvent], now: i64, prefer: Option<&str>, picked: Option<&str>) -> Option<&'a CalendarEvent> {
    let live = |id: &str| events.iter().find(|e| e.id == id && now < e.end);
    picked.and_then(live).or_else(|| prefer.and_then(live)).or_else(|| calendar::linked(events, now))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar::fixtures::ev;

    const NOW: i64 = 10_000;
    fn id(e: Option<&CalendarEvent>) -> Option<&str> { e.map(|e| e.id.as_str()) }

    #[test]
    fn picked_beats_prefer_beats_the_rule() {
        let events = vec![ev("a", NOW - 60), ev("b", NOW + 30), ev("c", NOW + 200)];
        assert_eq!(id(choose_for_meeting(&events, NOW, Some("c"), Some("b"))), Some("b"), "the clicked card beats a stale prefill");
        assert_eq!(id(choose_for_meeting(&events, NOW, Some("c"), None)), Some("c"));
        assert_eq!(id(choose_for_meeting(&events, NOW, None, Some("c"))), Some("c"));
        assert_eq!(id(choose_for_meeting(&events, NOW, None, None)), Some("a"));
    }

    #[test]
    fn an_event_that_is_gone_or_has_ended_falls_through() {
        let ended = ev("old", NOW - 3600); // ends NOW - 1800
        let events = vec![ended, ev("b", NOW + 30)];
        assert_eq!(id(choose_for_meeting(&events, NOW, Some("old"), Some("missing"))), Some("b"), "ended, and not in the cache");
        assert_eq!(id(choose_for_meeting(&events, NOW, Some("b"), Some("missing"))), Some("b"), "picked gone: prefer");
        assert_eq!(id(choose_for_meeting(&[], NOW, Some("x"), Some("y"))), None);
    }
}
