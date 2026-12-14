//! The byte edit of `name` in meeting.json: only the name's own place changes, every other byte stays, and a
//! refusal returns an error with nothing else done. Made-up meetings only.

use serde_json::Value;

use crate::meeting_name::{with_name, Refused};

fn set(src: &str, name: &str) -> String {
    String::from_utf8(with_name(src.as_bytes(), Some(name)).unwrap()).unwrap()
}
fn clear(src: &str) -> String {
    String::from_utf8(with_name(src.as_bytes(), None).unwrap()).unwrap()
}
fn refused(src: &str, name: Option<&str>) -> Refused {
    with_name(src.as_bytes(), name).unwrap_err()
}

const PRETTY: &str = "{\n  \"schemaVersion\": 2,\n  \"name\": \"Old\",\n  \"topic\": \"Prices\",\n  \"dual\": true\n}\n";
const NO_NAME: &str = "{\n  \"schemaVersion\": 2,\n  \"topic\": \"Prices\",\n  \"dual\": true\n}\n";

#[test]
fn replaces_only_the_value() {
    assert_eq!(set(PRETTY, "New"), PRETTY.replace("\"Old\"", "\"New\""));
    assert_eq!(set("{\"name\":\"Old\",\"a\":1}", "N"), "{\"name\":\"N\",\"a\":1}");
}

#[test]
fn inserts_after_schema_version_in_the_files_own_spacing() {
    assert_eq!(set(NO_NAME, "New"), PRETTY.replace("Old", "New"));
    assert_eq!(set("{\"schemaVersion\":2,\"topic\":\"x\"}", "N"), "{\"schemaVersion\":2,\"name\":\"N\",\"topic\":\"x\"}");
}

#[test]
fn inserts_first_without_a_schema_version_and_into_empty_objects() {
    assert_eq!(set("{\n  \"topic\": \"x\"\n}\n", "N"), "{\n  \"name\": \"N\",\n  \"topic\": \"x\"\n}\n");
    assert_eq!(set("{\"topic\":\"x\"}", "N"), "{\"name\":\"N\",\"topic\":\"x\"}");
    assert_eq!(set("{}", "N"), "{\"name\":\"N\"}");
    assert_eq!(set(" {} \n", "N"), " {\"name\":\"N\"} \n");
}

#[test]
fn inserts_after_a_last_schema_version() {
    assert_eq!(set("{\n  \"schemaVersion\": 2\n}\n", "N"), "{\n  \"schemaVersion\": 2,\n  \"name\": \"N\"\n}\n");
    assert_eq!(set("{\"a\":1,\n \"schemaVersion\":2}", "N"), "{\"a\":1,\n \"schemaVersion\":2,\n \"name\":\"N\"}");
}

#[test]
fn removes_the_member_with_one_comma() {
    assert_eq!(clear(PRETTY), NO_NAME);
    assert_eq!(clear("{\"a\":1,\"name\":\"x\"}"), "{\"a\":1}");
    assert_eq!(clear("{\"name\":\"x\",\"a\":1}"), "{\"a\":1}");
    assert_eq!(clear("{\"name\":\"x\"}"), "{}");
    assert_eq!(clear("{\n  \"a\": 1,\n  \"name\": \"x\"\n}\n"), "{\n  \"a\": 1\n}\n");
}

#[test]
fn set_then_clear_gives_back_the_original_bytes() {
    for src in [NO_NAME, "{}", "{\"a\":1}", "{\"schemaVersion\":2}", "{\n  \"schemaVersion\": 1\n}\n", "{\"z\": [1, {\"name\": 3}], \"a\" : 2}", "{ }"] {
        let named = set(src, "Någon");
        assert_ne!(named, src);
        assert_eq!(clear(&named), src, "{src}");
    }
}

#[test]
fn numbers_and_unknown_members_stay_byte_for_byte() {
    let src = "{\"schemaVersion\":1,\"x\":2.0,\"y\":1e3,\"big\":123456789012345678901234567890,\"o\":{\"k\":[1, 2 ,{\"name\":\"in\"}],\"s\":\"a}b,c\\\"d\"},\"name\":\"Old\",\"t\":-0.50}";
    assert_eq!(set(src, "N"), src.replace("\"Old\"", "\"N\""));
    assert_eq!(clear(src), src.replace(",\"name\":\"Old\"", ""));
}

#[test]
fn a_nested_name_and_a_name_in_a_string_are_not_the_name() {
    let src = "{\"schemaVersion\":2,\"o\":{\"name\":\"deep\"},\"s\":\"\\\"name\\\": \\\"fake\\\"\"}";
    let named = set(src, "Real");
    assert_eq!(named, "{\"schemaVersion\":2,\"name\":\"Real\",\"o\":{\"name\":\"deep\"},\"s\":\"\\\"name\\\": \\\"fake\\\"\"}");
    assert_eq!(clear(&named), src);
}

#[test]
fn an_escaped_key_is_the_name_by_its_decoded_value() {
    assert_eq!(set("{\"na\\u006de\":\"old\"}", "N"), "{\"na\\u006de\":\"N\"}");
    assert_eq!(refused("{\"name\":\"a\",\"na\\u006de\":\"b\"}", Some("N")), Refused::Damaged);
}

#[test]
fn two_names_are_damaged_even_when_nothing_would_change() {
    assert_eq!(refused("{\"name\":\"a\",\"name\":\"a\"}", Some("a")), Refused::Damaged);
    assert_eq!(refused("{\"name\":\"a\",\"name\":\"b\"}", None), Refused::Damaged);
}

#[test]
fn norwegian_letters_quotes_backslash_and_emoji_read_back() {
    for name in ["Møte med Åse på Ærøy", "Say \"hi\"", "C:\\temp\\x", "Plan 🚀 ok"] {
        let out = set(NO_NAME, name);
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["name"], name);
        assert_eq!(clear(&out), NO_NAME);
    }
}

#[test]
fn the_name_is_trimmed_and_a_blank_name_clears() {
    assert_eq!(set(NO_NAME, "  Padded \n"), set(NO_NAME, "Padded"));
    assert_eq!(clear(PRETTY), with_name(PRETTY.as_bytes(), Some("  ")).map(|b| String::from_utf8(b).unwrap()).unwrap());
}

#[test]
fn bad_names_are_refused() {
    let long: String = "å".repeat(301);
    assert_eq!(refused(NO_NAME, Some(&long)), Refused::BadName);
    for bad in ["a\nb", "a\tb", "a\u{0}b", "a\rb", "a\u{7f}b", "a\u{85}b"] {
        assert_eq!(refused(NO_NAME, Some(bad)), Refused::BadName, "{bad:?}");
    }
    let ok: String = "å".repeat(300);
    assert!(with_name(NO_NAME.as_bytes(), Some(&ok)).is_ok());
    let emoji: String = "🚀".repeat(300);
    assert!(with_name(NO_NAME.as_bytes(), Some(&emoji)).is_ok());
}

#[test]
fn the_same_name_returns_the_same_bytes() {
    assert_eq!(with_name(PRETTY.as_bytes(), Some("Old")).unwrap(), PRETTY.as_bytes());
    assert_eq!(with_name(PRETTY.as_bytes(), Some("  Old ")).unwrap(), PRETTY.as_bytes());
    assert_eq!(with_name(NO_NAME.as_bytes(), None).unwrap(), NO_NAME.as_bytes());
    for odd in ["{\"name\":5}", "{\"name\":\"\"}", "{\"name\":\"  \"}", "{\"name\":null}", "{\"name\":{\"a\":1}}"] {
        assert_eq!(with_name(odd.as_bytes(), None).unwrap(), odd.as_bytes(), "{odd}");
    }
}

#[test]
fn a_name_that_is_not_text_is_replaced() {
    assert_eq!(set("{\"name\":5,\"a\":1}", "N"), "{\"name\":\"N\",\"a\":1}");
}

#[test]
fn not_an_object_or_not_json_is_damaged() {
    for src in ["", "[]", "\"x\"", "3", "null", "{\"a\":", "not json", "{\"a\":1,}", "\u{feff}{}"] {
        assert_eq!(refused(src, Some("N")), Refused::Damaged, "{src:?}");
    }
    assert_eq!(with_name(&[0xff, 0xfe, b'{', b'}'], Some("N")), Err(Refused::Damaged));
}

#[test]
fn an_ask_has_no_details_file() {
    assert_eq!(refused("{\"source\":\"ask\",\"name\":\"q\"}", Some("N")), Refused::NoDetails);
    assert_eq!(refused("{\"source\":\"  ask \"}", Some("N")), Refused::NoDetails);
    assert!(with_name(b"{\"source\":\"file-upload\"}", Some("N")).is_ok());
}

#[test]
fn the_version_rule_equals_the_helpers() {
    for ok in ["{}", "{\"schemaVersion\":1}", "{\"schemaVersion\":2}"] {
        assert!(with_name(ok.as_bytes(), Some("N")).is_ok(), "{ok}");
    }
    for newer in ["3", "4", "99", "18446744073709551615"] {
        assert_eq!(refused(&format!("{{\"schemaVersion\":{newer}}}"), Some("N")), Refused::Newer, "{newer}");
    }
    for damaged in ["\"2\"", "2.0", "1e0", "0", "-1", "true", "null", "[2]", "18446744073709551616", "2.5"] {
        assert_eq!(refused(&format!("{{\"schemaVersion\":{damaged}}}"), Some("N")), Refused::Damaged, "{damaged}");
    }
}

#[test]
fn a_metadata_to_json_file_gets_the_name_second() {
    let src = "{\n  \"schemaVersion\": 2,\n  \"topic\": \"Pricing\",\n  \"startedAt\": \"2026-12-07T09:00:00.000Z\",\n  \"dual\": false,\n  \"appVersion\": \"0.1.9\",\n  \"visuals\": [\n    {\n      \"file\": \"photo_01.jpg\"\n    }\n  ],\n  \"visibility\": \"private\"\n}\n";
    let out = set(src, "Kickoff");
    assert!(out.starts_with("{\n  \"schemaVersion\": 2,\n  \"name\": \"Kickoff\",\n  \"topic\""), "{out}");
    assert_eq!(clear(&out), src);
}
