//! The detection log: one JSON line for each microphone card shown and each program left out, appended to
//! `detect_<YYYY-MM>.jsonl` (the UTC month) in the meetings folder's `logs` folder. A line holds the time, the kind,
//! the program's key and the app's name or the reason, never a path, a window title or a calendar event's title. A line
//! that cannot be written is dropped without a word.

#![cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports))]

use std::io::Write;
use std::path::Path;

use chrono::{DateTime, Utc};

use super::names::Held;
use super::CardPayload;
use crate::detect_calendar::CardSource;

pub(super) enum Entry<'a> {
    Card(&'a CardPayload),
    Held(&'a Held),
}

fn at(at_ms: i64) -> DateTime<Utc> {
    DateTime::from_timestamp_millis(at_ms).unwrap_or(DateTime::UNIX_EPOCH)
}

pub(super) fn file_name(at_ms: i64) -> String {
    format!("detect_{}.jsonl", at(at_ms).format("%Y-%m"))
}

pub(super) fn line(entry: &Entry<'_>, at_ms: i64) -> Option<String> {
    let t = at(at_ms).format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    let value = match entry {
        Entry::Card(card) if card.source == CardSource::Mic => {
            serde_json::json!({ "t": t, "type": "card", "data": { "key": card.key, "name": card.name } })
        }
        Entry::Card(_) => return None,
        Entry::Held(held) => {
            serde_json::json!({ "t": t, "type": "heldBack", "data": { "key": held.key, "reason": held.reason.word() } })
        }
    };
    Some(format!("{value}\n"))
}

fn open(dir: &Path, name: &str) -> std::io::Result<std::fs::File> {
    std::fs::OpenOptions::new().create(true).append(true).open(dir.join(name))
}

pub(super) fn append(dir: &Path, at_ms: i64, entry: &Entry<'_>) -> bool {
    let Some(text) = line(entry, at_ms) else { return false };
    let name = file_name(at_ms);
    let file = match open(dir, &name) {
        Ok(file) => Ok(file),
        Err(_) => std::fs::create_dir(dir).and_then(|_| open(dir, &name)),
    };
    match file {
        Ok(mut file) => file.write_all(text.as_bytes()).is_ok(),
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use capture_core::meeting_detect::AppKind;

    use super::*;
    use crate::detect::names::{Held, HeldReason};
    use crate::detect::CardPayload;
    use crate::detect_calendar::{CardSource, EventSummary};

    /// 2026-12-19T08:00:00.000Z
    const AT: i64 = 1_797_667_200_000;
    /// 2026-12-31T23:59:59.999Z
    const LAST_OF_2026: i64 = 1_798_761_599_999;

    fn claude_card(event: Option<EventSummary>, source: CardSource) -> CardPayload {
        CardPayload { kind: AppKind::Other, key: "com.anthropic.claudefordesktop".into(), name: "Claude".into(), source, event }
    }
    fn budget() -> Option<EventSummary> {
        Some(EventSummary { id: "e1".into(), title: "Budget review with the board".into(), conference: None })
    }
    fn node() -> Held {
        Held { key: "node".into(), reason: HeldReason::NoApp }
    }

    #[test]
    fn the_log_file_is_named_by_the_utc_month() {
        assert_eq!(file_name(AT), "detect_2026-12.jsonl");
        assert_eq!(file_name(LAST_OF_2026), "detect_2026-12.jsonl", "the month's last millisecond");
        assert_eq!(file_name(LAST_OF_2026 + 1), "detect_2027-01.jsonl", "the next month's first");
    }

    #[test]
    fn a_card_line_holds_the_time_the_key_and_the_name_and_never_the_event_s_title() {
        let l = line(&Entry::Card(&claude_card(budget(), CardSource::Mic)), AT).expect("a microphone card is logged");
        assert!(l.ends_with('\n') && l.matches('\n').count() == 1, "one line: {l:?}");
        let v: serde_json::Value = serde_json::from_str(&l).unwrap();
        assert_eq!(
            v,
            serde_json::json!({ "t": "2026-12-19T08:00:00.000Z", "type": "card", "data": { "key": "com.anthropic.claudefordesktop", "name": "Claude" } })
        );
        assert!(!l.contains("Budget"), "{l}");
        assert_eq!(line(&Entry::Card(&claude_card(budget(), CardSource::Calendar)), AT), None, "a card from the calendar is not logged");
    }

    #[test]
    fn a_line_for_a_program_left_out_holds_the_time_its_key_and_the_reason() {
        for (reason, word) in [(HeldReason::NoApp, "noApp"), (HeldReason::Unreadable, "unreadable"), (HeldReason::NoName, "noName")] {
            let l = line(&Entry::Held(&Held { key: "node".into(), reason }), AT).expect("logged");
            let v: serde_json::Value = serde_json::from_str(&l).unwrap();
            assert_eq!(v, serde_json::json!({ "t": "2026-12-19T08:00:00.000Z", "type": "heldBack", "data": { "key": "node", "reason": word } }));
        }
    }

    #[test]
    fn the_writer_adds_lines_to_the_month_s_file_with_no_path_in_them_and_drops_a_line_it_cannot_write() {
        let root = tempfile::tempdir().unwrap();
        let logs = root.path().join("logs");
        assert!(append(&logs, AT, &Entry::Card(&claude_card(budget(), CardSource::Mic))), "the logs folder is made when it is missing");
        assert!(append(&logs, AT, &Entry::Held(&node())));
        assert!(!append(&logs, AT, &Entry::Card(&claude_card(None, CardSource::Calendar))), "nothing for a card from the calendar");
        let text = std::fs::read_to_string(logs.join("detect_2026-12.jsonl")).unwrap();
        assert_eq!(text.lines().count(), 2, "{text}");
        for l in text.lines() {
            serde_json::from_str::<serde_json::Value>(l).unwrap();
        }
        assert!(!text.contains('/') && !text.contains('\\'), "no path in the log: {text}");
        assert!(!text.contains("Budget"), "no event's title in the log: {text}");
        let missing = root.path().join("missing").join("logs");
        assert!(!append(&missing, AT, &Entry::Held(&node())), "a line that cannot be written is dropped");
        assert!(!root.path().join("missing").exists(), "a missing parent is never made");
    }
}
