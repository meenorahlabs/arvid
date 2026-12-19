//! The rule for a name that meets the storage: a folder or a sign-in name Arvid sends under, and later a name read
//! from it. Every name Arvid writes passes; anything a disk on a Mac or Windows could not hold, or that could climb
//! out of its folder, fails. Wired from `lib.rs` as `#[cfg(test)] mod meeting_storage_names_tests;`.

use crate::meeting_storage::names::{segment_ok, MAX_SEGMENT_BYTES};

#[test]
fn every_allowed_character_passes_and_the_names_arvid_writes_pass() {
    for ok in [
        "kari@example.com",
        "kari.nordmann+team@acme.no",
        "kari_example.com#EXT#@acme.onmicrosoft.com",
        "capture_2026-12-16_101500",
        "kundemote-fjordlys_2026-12-07_090000",
        "kundemote-fjordlys_2026-12-07_090000-2",
        "Budget review 2026",
        "Møte med Ås",
        "a(b),c'd",
        "storage-sync.json",
        "photo_01.jpg",
        "summary_no.txt",
    ] {
        assert!(segment_ok(ok), "{ok}");
    }
}

#[test]
fn a_character_outside_the_rule_or_a_control_character_fails() {
    for bad in [
        "a/b", "a\\b", "a:b", "a*b", "a?b", "a\"b", "a<b", "a>b", "a|b", "a&b", "a;b", "a%b", "a=b", "a!b", "a~b", "a$b", "a[b",
        "a{b", "a\u{0}b", "a\nb", "a\tb", "a\u{7f}b", "a\u{85}b", "a\u{200b}b", "a\u{1F600}b",
    ] {
        assert!(!segment_ok(bad), "{bad:?}");
    }
}

#[test]
fn an_empty_or_dot_name_and_a_leading_or_trailing_space_or_dot_fail() {
    for bad in ["", ".", "..", " ", " a", "a ", ".a", "a.", "a. ", "\u{a0}a"] {
        assert!(!segment_ok(bad), "{bad:?}");
    }
}

#[test]
fn a_reserved_windows_name_fails_in_any_case_with_or_without_an_extension() {
    for bad in ["CON", "con", "Con", "PRN", "AUX", "NUL", "nul.json", "CON.txt", "con.tar.gz", "COM1", "com9", "COM5.x", "LPT1", "lpt9.log"] {
        assert!(!segment_ok(bad), "{bad}");
    }
    for ok in ["COM0", "LPT0", "COM10", "CONS", "CONSOLE", "AUXILIARY", "NULL.txt", "PRN2", "x.CON"] {
        assert!(segment_ok(ok), "{ok}");
    }
}

#[test]
fn a_segment_is_at_most_120_bytes() {
    assert_eq!(MAX_SEGMENT_BYTES, 120);
    assert!(segment_ok(&"a".repeat(120)));
    assert!(!segment_ok(&"a".repeat(121)));
    assert!(segment_ok(&"ø".repeat(60)), "120 bytes in 60 letters");
    assert!(!segment_ok(&format!("{}a", "ø".repeat(60))));
}
