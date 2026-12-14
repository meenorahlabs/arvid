//! Which video call an event is, from whatever the provider gives: its own
//! link field (Google's `hangoutLink`, Outlook's `onlineMeeting.joinUrl`), its
//! video entry points, or a known conference URL pasted into the location or
//! the description (how Zoom, Teams and Webex invites arrive). A URL of an
//! unknown host in the text is not a conference. Provider-neutral on purpose.

use super::model::{Conference, ConferenceKind};

fn kind_of(url: &str) -> ConferenceKind {
    let host = tauri::Url::parse(url).ok().and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase())).unwrap_or_default();
    if host == "meet.google.com" {
        ConferenceKind::Meet
    } else if host == "zoom.us" || host.ends_with(".zoom.us") || host.ends_with(".zoom.com") {
        ConferenceKind::Zoom
    } else if host.ends_with("teams.microsoft.com") || host.ends_with("teams.live.com") {
        ConferenceKind::Teams
    } else if host.ends_with(".webex.com") || host == "webex.com" {
        ConferenceKind::Webex
    } else {
        ConferenceKind::Other
    }
}

/// The provider's own link first, then a video entry point (Meet or an add-on),
/// then a known conference URL in the text.
pub fn conference_of(primary: Option<&str>, video_entry_points: &[String], location: Option<&str>, description: Option<&str>) -> Option<Conference> {
    if let Some(p) = primary.filter(|p| !p.is_empty()) {
        return Some(Conference { kind: kind_of(p), url: p.to_string() });
    }
    if let Some(u) = video_entry_points.first() {
        return Some(Conference { kind: kind_of(u), url: u.clone() });
    }
    for text in [location, description].into_iter().flatten() {
        for token in text.split(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"' | '\'' | '(' | ')' | ',' | ';')) {
            if token.starts_with("https://") {
                let kind = kind_of(token);
                if kind != ConferenceKind::Other {
                    return Some(Conference { kind, url: token.to_string() });
                }
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conference_detection_table() {
        let k = |c: Option<Conference>| c.map(|c| c.kind);
        assert_eq!(k(conference_of(Some("https://meet.google.com/abc-defg-hij"), &[], None, None)), Some(ConferenceKind::Meet));
        assert_eq!(k(conference_of(None, &["https://meet.google.com/abc".into()], None, None)), Some(ConferenceKind::Meet));
        assert_eq!(k(conference_of(None, &[], Some("https://us02web.zoom.us/j/123?pwd=x"), None)), Some(ConferenceKind::Zoom));
        assert_eq!(k(conference_of(None, &[], Some("Room 4"), Some("Join: <https://teams.microsoft.com/l/meetup-join/19%3a...>"))), Some(ConferenceKind::Teams));
        assert_eq!(k(conference_of(None, &[], None, Some("https://acme.webex.com/meet/kari"))), Some(ConferenceKind::Webex));
        assert_eq!(k(conference_of(Some("https://teams.microsoft.com/l/meetup-join/x"), &[], None, None)), Some(ConferenceKind::Teams), "a provider's primary link of any kind (Outlook's joinUrl)");
        assert_eq!(k(conference_of(None, &["https://example.com/room/1".into()], None, None)), Some(ConferenceKind::Other), "an add-on video entry point is still a link");
        assert_eq!(conference_of(None, &[], Some("https://example.com/agenda.pdf"), Some("see https://docs.google.com/x")), None, "a plain link in the text is not a conference");
        assert_eq!(conference_of(Some(""), &[], None, None), None);
    }
}
