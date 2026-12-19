//! The byte edit of `visibility` in meeting.json: only its own place changes, every other byte stays, and a refusal
//! returns an error with nothing else done. Made-up meetings only.

use serde_json::Value;

use crate::meeting_name::Refused;
use crate::meeting_visibility_edit::{with_visibility, Visibility};

fn set(src: &str, v: Visibility) -> String {
    String::from_utf8(with_visibility(src.as_bytes(), v).unwrap()).unwrap()
}
fn refused(src: &str, v: Visibility) -> Refused {
    with_visibility(src.as_bytes(), v).unwrap_err()
}

const TEAM: &str = "{\n  \"schemaVersion\": 2,\n  \"name\": \"Kundemøte\",\n  \"visibility\": \"team\",\n  \"x\": 2.0\n}\n";
const NONE: &str = "{\n  \"schemaVersion\": 2,\n  \"name\": \"Kundemøte\",\n  \"x\": 2.0\n}\n";

#[test]
fn replaces_only_the_value() {
    assert_eq!(set(TEAM, Visibility::Private), TEAM.replace("\"team\"", "\"private\""));
    assert_eq!(set("{\"visibility\":\"private\",\"a\":1}", Visibility::Team), "{\"visibility\":\"team\",\"a\":1}");
    assert_eq!(set("{\"visibility\":\"public\"}", Visibility::Private), "{\"visibility\":\"private\"}", "any text is replaced");
}

#[test]
fn a_missing_member_goes_in_after_schema_version_or_first_in_the_files_own_spacing() {
    assert_eq!(set(NONE, Visibility::Private), "{\n  \"schemaVersion\": 2,\n  \"visibility\": \"private\",\n  \"name\": \"Kundemøte\",\n  \"x\": 2.0\n}\n");
    assert_eq!(set("{\"topic\":\"x\"}", Visibility::Team), "{\"visibility\":\"team\",\"topic\":\"x\"}");
    assert_eq!(set("{}", Visibility::Private), "{\"visibility\":\"private\"}");
    assert!(crate::meeting_storage::plan::shared_with_team(&set(NONE, Visibility::Team)), "what is written passes the uploader's gate");
}

#[test]
fn the_same_value_gives_the_same_bytes_and_unknown_keys_and_numbers_stay() {
    assert_eq!(set(TEAM, Visibility::Team), TEAM);
    let odd = "{\"schemaVersion\":2,\"visibility\":\"private\",\"future\":{\"visibility\":\"team\"},\"n\":1e2}";
    assert_eq!(set(odd, Visibility::Private), odd);
    let shared = set(odd, Visibility::Team);
    assert_eq!(shared, odd.replacen("\"private\"", "\"team\"", 1), "a nested member is not the meeting's");
    let (a, b): (Value, Value) = (serde_json::from_str(odd).unwrap(), serde_json::from_str(&shared).unwrap());
    assert_eq!(a["future"], b["future"]);
}

#[test]
fn two_members_or_a_value_that_is_not_text_is_damaged() {
    for src in [
        "{\"visibility\":\"team\",\"visibility\":\"private\"}",
        "{\"visibility\":\"team\",\"vis\\u0069bility\":\"team\"}",
        "{\"visibility\":true}",
        "{\"visibility\":null}",
        "{\"visibility\":[\"team\"]}",
        "{\"visibility\":\"team\"",
        "[]",
        "",
    ] {
        assert_eq!(refused(src, Visibility::Private), Refused::Damaged, "{src}");
    }
}

#[test]
fn the_version_rule_is_the_renames_and_only_two_words_are_read() {
    assert_eq!(refused("{\"source\":\"ask\"}", Visibility::Team), Refused::NoDetails);
    assert_eq!(refused("{\"schemaVersion\":3}", Visibility::Team), Refused::Newer);
    assert_eq!(refused("{\"schemaVersion\":\"2\"}", Visibility::Team), Refused::Damaged);
    assert_eq!((Visibility::Team.word(), Visibility::Private.word()), ("team", "private"));
    assert_eq!((Visibility::from_word("team"), Visibility::from_word("private")), (Some(Visibility::Team), Some(Visibility::Private)));
    for w in ["Team", "", "public", " private", "private "] {
        assert_eq!(Visibility::from_word(w), None, "{w:?}");
    }
}

#[test]
fn the_files_first_bytes_stay_and_a_byte_order_mark_is_damaged() {
    assert_eq!(set("\n  {\"a\":1}", Visibility::Team), "\n  {\"visibility\":\"team\",\"a\":1}");
    assert_eq!(set("  {\n  \"a\": 1\n}\n", Visibility::Private), "  {\n  \"visibility\": \"private\",\n  \"a\": 1\n}\n");
    assert_eq!(set(" \t{\"visibility\":\"team\"}", Visibility::Private), " \t{\"visibility\":\"private\"}");
    assert_eq!(set("{\"a\":1}", Visibility::Team), "{\"visibility\":\"team\",\"a\":1}", "the brace at the first byte");
    assert_eq!(refused("\u{feff}{\"visibility\":\"team\"}", Visibility::Private), Refused::Damaged);
}

#[test]
fn an_escaped_key_keeps_its_spelling_and_an_escaped_value_is_written_plain() {
    let escaped_key = set("{\"visibilit\\u0079\":\"team\",\"a\":1}", Visibility::Private);
    assert_eq!(escaped_key, "{\"visibilit\\u0079\":\"private\",\"a\":1}");
    assert!(crate::meeting_storage::plan::kept_private(&escaped_key), "the gate reads the key decoded");
    assert_eq!(set("{\"visibility\":\"te\\u0061m\"}", Visibility::Team), "{\"visibility\":\"team\"}");
}
