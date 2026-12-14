//! Google Calendar — the first calendar provider (MEE-275). Sign-in is the
//! installed-app flow in `oauth/` with Google's particulars below: a Desktop-app
//! client, whose token endpoint still wants `client_secret` (shipped in the
//! build — Google's documented expectation for installed apps), and
//! `access_type=offline&prompt=consent` for a refresh token. Events come from
//! Calendar API v3, the primary calendar, `singleEvents` so recurrences arrive
//! expanded. What is Google's and only Google's lives here: the config value,
//! the field names, the two API calls. A second provider is a second file with
//! the same four names — `OAUTH`, `account`, `fetch_events`, `events_from_json`
//! — plus its arms in `calendar/provider.rs` and `client_config.rs`.
//! The sign-in's config (`SIGN_IN`) lives here too: it is Google's. It names no domain: in both modes the domain comes
//! from `ai.json`'s `signIn.domain` (the full build bakes it in with `ARVID_SETUP_AI_JSON`), with no built-in fallback.

#![cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports))]

use capture_core::calendar::{conference_of, fmt_rfc3339, parse_date, parse_rfc3339, Attendee, CalendarEvent, EventKind, Provider, Response};
use tauri_plugin_http::reqwest;

use crate::oauth::{get_json, FetchError, LoginConfig, ProviderConfig};

pub const OAUTH: ProviderConfig = ProviderConfig {
    auth_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    token_endpoint: "https://oauth2.googleapis.com/token",
    revoke_endpoint: Some("https://oauth2.googleapis.com/revoke"),
    scope: "https://www.googleapis.com/auth/calendar.readonly",
    extra_auth_params: &[("access_type", "offline"), ("prompt", "consent")],
    client_secret_required: true,
};
/// The sign-in's particulars: the same Google and the same Desktop client as the calendar, a separate grant (its own
/// consent, its own refresh token, its own keychain item). `hd` only pre-selects the account picker — Google says not
/// to rely on it — so the `hd` CLAIM is checked at sign-in (a clear message) and by the spec service on every request.
/// No revoke endpoint: a Google revoke is project-wide and would kill the calendar's grant too.
pub const SIGN_IN: ProviderConfig = ProviderConfig {
    auth_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    token_endpoint: "https://oauth2.googleapis.com/token",
    revoke_endpoint: None,
    scope: "openid email profile",
    extra_auth_params: &[("access_type", "offline"), ("prompt", "consent")],
    client_secret_required: true,
};
/// The sign-in's config in server mode, as the owned value the login carries: `SIGN_IN` plus `hd`, the domain the
/// build's `signIn` choice names (the caller has checked it is a domain name), last.
pub fn sign_in_server(domain: &str) -> LoginConfig {
    LoginConfig {
        auth_endpoint: SIGN_IN.auth_endpoint.into(),
        token_endpoint: SIGN_IN.token_endpoint.into(),
        scope: SIGN_IN.scope.into(),
        extra_auth_params: SIGN_IN.extra_auth_params.iter().map(|(k, v)| (k.to_string(), v.to_string())).chain([("hd".to_string(), domain.to_string())]).collect(),
        refresh_scope: None,
    }
}
/// The sign-in in Direct mode: the same grant plus `cloud-platform`, so the one login is also the Vertex AI access, and
/// `hd` is the domain `ai.json` names (the caller has checked it is a domain name).
pub fn sign_in_direct(domain: &str) -> LoginConfig {
    LoginConfig {
        scope: "openid email profile https://www.googleapis.com/auth/cloud-platform".into(),
        extra_auth_params: vec![("access_type".into(), "offline".into()), ("prompt".into(), "consent".into()), ("hd".into(), domain.into())],
        ..sign_in_server(domain)
    }
}
const EVENTS_ENDPOINT: &str = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const PRIMARY_ENDPOINT: &str = "https://www.googleapis.com/calendar/v3/calendars/primary";
/// Only what the rules and the record read — a partial response is smaller and
/// a field the mapping does not know cannot arrive.
const FIELDS: &str = "nextPageToken,items(id,status,summary,start,end,attendees(email,displayName,self,optional,responseStatus),hangoutLink,conferenceData(entryPoints(entryPointType,uri)),transparency,eventType,location,description,htmlLink,organizer(email))";
/// The fetch window (D8): far enough back to see a long block that is still running,
/// far enough ahead for the one-minute card at the next poll.
pub const WINDOW_PAST: i64 = 6 * 3600;
pub const WINDOW_FUTURE: i64 = 2 * 3600;
const PAGE_SIZE: u32 = 50;
const MAX_EVENTS: usize = 200;

fn time_of(v: &serde_json::Value) -> Option<(i64, bool)> {
    if let Some(dt) = v["dateTime"].as_str() {
        return parse_rfc3339(dt).map(|t| (t, false));
    }
    v["date"].as_str().and_then(parse_date).map(|t| (t, true))
}

fn attendee_from(v: &serde_json::Value) -> Option<Attendee> {
    Some(Attendee {
        email: v["email"].as_str()?.to_string(),
        name: v["displayName"].as_str().map(String::from),
        is_self: v["self"].as_bool().unwrap_or(false),
        optional: v["optional"].as_bool().unwrap_or(false),
        response: match v["responseStatus"].as_str() {
            Some("accepted") => Response::Accepted,
            Some("declined") => Response::Declined,
            Some("tentative") => Response::Tentative,
            _ => Response::NeedsAction,
        },
    })
}

fn event_from(v: &serde_json::Value) -> Option<CalendarEvent> {
    let id = v["id"].as_str()?.to_string();
    let (start, all_day) = time_of(&v["start"])?;
    let (end, _) = time_of(&v["end"])?;
    let video: Vec<String> = v["conferenceData"]["entryPoints"]
        .as_array()
        .map(|eps| {
            eps.iter()
                .filter(|ep| ep["entryPointType"].as_str() == Some("video"))
                .filter_map(|ep| ep["uri"].as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    Some(CalendarEvent {
        provider: Provider::Google,
        id,
        title: v["summary"].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("(no title)").to_string(),
        start,
        end,
        all_day,
        cancelled: v["status"].as_str() == Some("cancelled"),
        transparent: v["transparency"].as_str() == Some("transparent"),
        kind: match v["eventType"].as_str() {
            None | Some("default") => EventKind::Default,
            Some("outOfOffice") => EventKind::OutOfOffice,
            Some("focusTime") => EventKind::FocusTime,
            Some("workingLocation") => EventKind::WorkingLocation,
            Some(_) => EventKind::Other,
        },
        attendees: v["attendees"].as_array().map(|a| a.iter().filter_map(attendee_from).collect()).unwrap_or_default(),
        conference: conference_of(v["hangoutLink"].as_str(), &video, v["location"].as_str(), v["description"].as_str()),
        organizer: v["organizer"]["email"].as_str().map(String::from),
        link: v["htmlLink"].as_str().map(String::from),
    })
}

/// One page of `events.list`. An item that cannot be mapped (no id, an
/// unparseable time) is dropped, not fatal: one odd event must not blind the
/// whole calendar.
pub fn events_from_json(body: &str) -> Result<(Vec<CalendarEvent>, Option<String>), String> {
    let v: serde_json::Value = serde_json::from_str(body).map_err(|e| format!("events: not json: {e}"))?;
    let items = v["items"].as_array().map(|a| a.iter().filter_map(event_from).collect()).unwrap_or_default();
    Ok((items, v["nextPageToken"].as_str().map(String::from)))
}

pub fn events_url(now: i64, page: Option<&str>) -> String {
    let mut u = tauri::Url::parse(EVENTS_ENDPOINT).expect("a constant URL");
    {
        let mut q = u.query_pairs_mut();
        q.append_pair("timeMin", &fmt_rfc3339(now - WINDOW_PAST))
            .append_pair("timeMax", &fmt_rfc3339(now + WINDOW_FUTURE))
            .append_pair("singleEvents", "true")
            .append_pair("orderBy", "startTime")
            .append_pair("maxResults", &PAGE_SIZE.to_string())
            .append_pair("fields", FIELDS);
        if let Some(p) = page {
            q.append_pair("pageToken", p);
        }
    }
    u.to_string()
}

/// The account's address: the primary calendar's id. No `openid`/`email` scope needed.
pub async fn account(c: &reqwest::Client, access: &str) -> Result<String, FetchError> {
    let body = get_json(c, PRIMARY_ENDPOINT, access).await?;
    let v: serde_json::Value = serde_json::from_str(&body).map_err(|e| FetchError::Transient(format!("primary: {e}")))?;
    v["id"].as_str().map(String::from).ok_or_else(|| FetchError::Transient("primary: no id".into()))
}

pub async fn fetch_events(c: &reqwest::Client, access: &str, now: i64) -> Result<Vec<CalendarEvent>, FetchError> {
    let mut all = Vec::new();
    let mut page: Option<String> = None;
    loop {
        let body = get_json(c, &events_url(now, page.as_deref()), access).await?;
        let (events, next) = events_from_json(&body).map_err(FetchError::Transient)?;
        all.extend(events);
        match next {
            Some(p) if all.len() < MAX_EVENTS => page = Some(p),
            _ => return Ok(all),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use capture_core::calendar::{ConferenceKind, EventKind, Provider, Response};

    #[test]
    fn the_sign_in_config_asks_for_identity_only_and_names_no_domain() {
        let u = crate::oauth::auth_url(&SIGN_IN, "id-1", "http://127.0.0.1:4321", "chal", "st");
        let q: std::collections::HashMap<_, _> = tauri::Url::parse(&u).unwrap().query_pairs().into_owned().collect();
        for (k, v) in [("scope", "openid email profile"), ("access_type", "offline"), ("prompt", "consent")] {
            assert_eq!(q.get(k).map(String::as_str), Some(v), "{k}");
        }
        assert!(!q.contains_key("hd"), "the domain comes from the build's choice, never from the shared config");
        assert_eq!((SIGN_IN.auth_endpoint, SIGN_IN.token_endpoint), (OAUTH.auth_endpoint, OAUTH.token_endpoint), "the same Google, the same Desktop client");
        assert!(SIGN_IN.revoke_endpoint.is_none(), "a Google revoke is project-wide: the login never revokes");
        const { assert!(SIGN_IN.client_secret_required) }
    }

    #[test]
    fn the_direct_sign_in_adds_cloud_platform_and_takes_the_domain_from_the_file() {
        let cfg = sign_in_direct("acme.com");
        let u = crate::oauth::auth_url(&cfg, "id-1", "http://127.0.0.1:4321", "chal", "st");
        let q: std::collections::HashMap<_, _> = tauri::Url::parse(&u).unwrap().query_pairs().into_owned().collect();
        for (k, v) in [("scope", "openid email profile https://www.googleapis.com/auth/cloud-platform"), ("access_type", "offline"), ("prompt", "consent"), ("hd", "acme.com")] {
            assert_eq!(q.get(k).map(String::as_str), Some(v), "{k}");
        }
        assert_eq!((cfg.auth_endpoint.as_str(), cfg.token_endpoint.as_str()), (SIGN_IN.auth_endpoint, SIGN_IN.token_endpoint));
        assert_eq!(cfg.refresh_scope, None, "Google wants no scope on a refresh");
        assert_eq!(u.matches("hd=").count(), 1, "exactly one domain hint");
    }

    #[test]
    fn the_server_sign_in_is_todays_value_as_an_owned_config() {
        let s = sign_in_server("acme.example");
        assert_eq!((s.auth_endpoint.as_str(), s.token_endpoint.as_str(), s.scope.as_str()), (SIGN_IN.auth_endpoint, SIGN_IN.token_endpoint, "openid email profile"));
        assert!(!s.scope.contains("cloud-platform"));
        assert_eq!(
            crate::oauth::auth_url(&s, "id-1", "http://127.0.0.1:4321", "chal", "st"),
            crate::oauth::auth_url(&ProviderConfig { extra_auth_params: &[("access_type", "offline"), ("prompt", "consent"), ("hd", "acme.example")], ..SIGN_IN }, "id-1", "http://127.0.0.1:4321", "chal", "st"),
            "server mode opens today's URL: the same parameters in the same order, hd last"
        );
        assert_eq!(s.refresh_scope, None);
    }

    #[test]
    fn the_auth_url_carries_every_parameter_google_needs_for_a_desktop_client() {
        let u = crate::oauth::auth_url(&OAUTH, "id-1", "http://127.0.0.1:4321", "chal", "st");
        let url = tauri::Url::parse(&u).unwrap();
        assert_eq!(url.origin().unicode_serialization(), "https://accounts.google.com");
        assert_eq!(url.path(), "/o/oauth2/v2/auth");
        let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        for (k, v) in [("scope", "https://www.googleapis.com/auth/calendar.readonly"), ("access_type", "offline"), ("prompt", "consent")] {
            assert_eq!(q.get(k).map(String::as_str), Some(v), "{k}");
        }
        const { assert!(OAUTH.client_secret_required) } // Google's token endpoint wants the secret even for Desktop clients
        assert_eq!(OAUTH.token_endpoint, "https://oauth2.googleapis.com/token");
    }

    const PAGE: &str = r#"{"nextPageToken":"p2","items":[
      {"id":"e1","status":"confirmed","summary":"Design sync","start":{"dateTime":"2026-10-01T10:00:00+02:00"},"end":{"dateTime":"2026-10-01T10:30:00+02:00"},
       "attendees":[{"email":"kari@example.com","self":true,"responseStatus":"accepted"},{"email":"ann@example.com","displayName":"Ann","responseStatus":"needsAction","optional":true}],
       "hangoutLink":"https://meet.google.com/abc-defg-hij","htmlLink":"https://www.google.com/calendar/event?eid=1","organizer":{"email":"ann@example.com"}},
      {"id":"e2","status":"confirmed","start":{"date":"2026-10-01"},"end":{"date":"2026-10-02"},"transparency":"transparent"},
      {"id":"e3","status":"cancelled","start":{"dateTime":"2026-10-01T12:00:00Z"},"end":{"dateTime":"2026-10-01T12:30:00Z"}},
      {"id":"e4","summary":"Focus","eventType":"focusTime","start":{"dateTime":"2026-10-01T13:00:00Z"},"end":{"dateTime":"2026-10-01T14:00:00Z"}},
      {"id":"e5","summary":"Zoom w/ customer","location":"https://zoom.us/j/9","start":{"dateTime":"2026-10-01T15:00:00Z"},"end":{"dateTime":"2026-10-01T15:45:00Z"},
       "conferenceData":{"entryPoints":[{"entryPointType":"phone","uri":"tel:+1"},{"entryPointType":"video","uri":"https://us02web.zoom.us/j/9"}]}},
      {"id":"broken","start":{"dateTime":"not a date"},"end":{}}
    ]}"#;

    #[test]
    fn events_from_json_maps_every_field_and_skips_what_it_cannot_parse() {
        let (events, next) = events_from_json(PAGE).unwrap();
        assert_eq!(next.as_deref(), Some("p2"));
        assert_eq!(events.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), ["e1", "e2", "e3", "e4", "e5"], "the unparseable one is dropped, not fatal");
        let e1 = &events[0];
        assert_eq!((e1.provider, e1.title.as_str()), (Provider::Google, "Design sync"));
        assert_eq!((e1.start, e1.end), (parse_rfc3339("2026-10-01T08:00:00Z").unwrap(), parse_rfc3339("2026-10-01T08:30:00Z").unwrap()));
        assert!(!e1.all_day && !e1.cancelled && !e1.transparent && e1.kind == EventKind::Default);
        assert_eq!(e1.attendees.len(), 2);
        assert!(e1.attendees[0].is_self && e1.attendees[0].response == Response::Accepted && e1.attendees[0].name.is_none());
        assert_eq!(e1.attendees[1].name.as_deref(), Some("Ann"));
        assert!(e1.attendees[1].optional && e1.attendees[1].response == Response::NeedsAction && !e1.attendees[1].is_self);
        assert_eq!(e1.conference.as_ref().map(|c| c.kind), Some(ConferenceKind::Meet));
        assert_eq!(e1.organizer.as_deref(), Some("ann@example.com"));
        assert_eq!(e1.link.as_deref(), Some("https://www.google.com/calendar/event?eid=1"));
        let e2 = &events[1];
        assert!(e2.all_day && e2.transparent && e2.title == "(no title)" && e2.attendees.is_empty());
        assert!(events[2].cancelled);
        assert_eq!(events[3].kind, EventKind::FocusTime);
        assert_eq!(events[4].conference.as_ref().map(|c| (c.kind, c.url.as_str())), Some((ConferenceKind::Zoom, "https://us02web.zoom.us/j/9")), "the video entry point beats the location (a different URL than the location's, so the source is visible)");
        assert!(events_from_json("not json").is_err());
        assert_eq!(events_from_json(r#"{"items":[]}"#).unwrap(), (vec![], None));
    }

    #[test]
    fn the_events_url_asks_for_the_window_expanded_and_ordered() {
        let now = parse_rfc3339("2026-10-01T08:00:00Z").unwrap();
        let u = tauri::Url::parse(&events_url(now, Some("p2"))).unwrap();
        let q: std::collections::HashMap<_, _> = u.query_pairs().into_owned().collect();
        assert_eq!(u.path(), "/calendar/v3/calendars/primary/events");
        assert_eq!(q.get("timeMin").map(String::as_str), Some("2026-10-01T02:00:00Z"));
        assert_eq!(q.get("timeMax").map(String::as_str), Some("2026-10-01T10:00:00Z"));
        assert_eq!(q.get("singleEvents").map(String::as_str), Some("true"));
        assert_eq!(q.get("orderBy").map(String::as_str), Some("startTime"));
        assert_eq!(q.get("maxResults").map(String::as_str), Some("50"));
        assert_eq!(q.get("pageToken").map(String::as_str), Some("p2"));
        assert!(q.get("fields").unwrap().contains("responseStatus"));
        assert!(!tauri::Url::parse(&events_url(now, None)).unwrap().query().unwrap().contains("pageToken"));
    }
}
