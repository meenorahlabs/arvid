//! RFC 3339 both ways, and `YYYY-MM-DD` for all-day events. Every provider's
//! API speaks RFC 3339; the record in meeting.json is written with it.

use time::format_description::well_known::Rfc3339;
use time::{Date, Month, OffsetDateTime};

pub fn parse_rfc3339(s: &str) -> Option<i64> {
    OffsetDateTime::parse(s, &Rfc3339).ok().map(|t| t.unix_timestamp())
}

pub fn fmt_rfc3339(t: i64) -> String {
    OffsetDateTime::from_unix_timestamp(t)
        .ok()
        .and_then(|d| d.format(&Rfc3339).ok())
        .unwrap_or_else(|| "1970-01-01T00:00:00Z".into())
}

/// `YYYY-MM-DD` (an all-day event's date) → midnight UTC. All-day events are
/// skipped by the rules; the value only keeps the struct total.
pub fn parse_date(s: &str) -> Option<i64> {
    let mut it = s.split('-');
    let y: i32 = it.next()?.parse().ok()?;
    let m: u8 = it.next()?.parse().ok()?;
    let d: u8 = it.next()?.parse().ok()?;
    let date = Date::from_calendar_date(y, Month::try_from(m).ok()?, d).ok()?;
    Some(date.midnight().assume_utc().unix_timestamp())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc3339_both_ways() {
        // The absolute number is checked once by hand: `date -u -j -f "%Y-%m-%dT%H:%M:%SZ" "2026-10-01T08:00:00Z" +%s`.
        assert_eq!(parse_rfc3339("2026-10-01T08:00:00Z"), Some(1_790_841_600));
        assert_eq!(parse_rfc3339("2026-10-01T08:00:00Z"), parse_rfc3339("2026-10-01T10:00:00+02:00"), "an offset is the same instant");
        assert_eq!(parse_rfc3339("2026-10-01T08:00:00.000Z"), parse_rfc3339("2026-10-01T08:00:00Z"));
        assert_eq!(parse_rfc3339("2026-10-01"), None);
        let t = parse_rfc3339("2026-10-01T08:00:00Z").unwrap();
        assert_eq!(fmt_rfc3339(t), "2026-10-01T08:00:00Z");
        assert_eq!(parse_date("2026-10-01"), Some(parse_rfc3339("2026-10-01T00:00:00Z").unwrap()));
        assert_eq!(parse_date("2026-13-01"), None);
    }
}
