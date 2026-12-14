//! The steps report a Windows screenshot press sends to main (the event `screenshot:steps`), and the pieces it is
//! made of, all in code that compiles on every system so the rules run here: the report's exact keys, their words
//! and `null` for a value that is absent; the caps and the character filter on the text that comes from other
//! programs (the tool's `reason`, the result set's key names, the clipboard's registered format names); which number
//! forms of the tool's `code` are a code; which `IPropertyValue` getter belongs to which kind; the clipboard error's
//! one word. The Windows-only calls (`ffi/winrt.rs`, `ffi/winrt/launch.rs`, `ffi/clipboard.rs`'s format read) are
//! compiled by CI only and run only on a real Windows machine, so their shape is read from their source here. Wired
//! from `lib.rs` as `#[cfg(test)] mod screenshot_steps_tests;`.

use serde_json::{json, Value};

use crate::ffi::launched::{slot_for, FailedAt, NumberSlot, RawNumber};
use crate::screenshot::{
    fit_i32, hresult_hex, shape_formats, shape_keys, shape_reason, Attempt, Foreground, ImageError, MainAside, Origin, Seen, Steps,
    TookFrom, FORMATS_CAP, FORMAT_NAME_CAP, KEYS_CAP, KEY_CAP, REASON_CAP, STEPS_EVENT,
};

/// The report's keys and an attempt's keys, sorted: the webview copies exactly these into the trace line.
const REPORT_KEYS: [&str; 15] = [
    "attempts", "clipboardMoved", "clipboardMs", "formats", "image", "imageError", "mainAside", "mainFocused", "mainMinimized",
    "mainShown", "origin", "outcome", "panelHidden", "panelOnScreen", "tookFrom",
];
const ATTEMPT_KEYS: [&str; 9] = ["answerMs", "code", "codeKind", "failedAt", "foreground", "hresult", "keys", "reason", "status"];

fn keys_of(v: &Value) -> Vec<String> {
    let mut keys: Vec<String> = v.as_object().expect("an object").keys().cloned().collect();
    keys.sort();
    keys
}

fn word<T: serde::Serialize>(v: T) -> String {
    serde_json::to_value(v).unwrap().as_str().expect("one word").to_string()
}

fn no_attempt() -> Attempt {
    Attempt { answer_ms: None, foreground: Foreground::None, status: None, code: None, code_kind: None, reason: None, keys: vec![], hresult: None, failed_at: None }
}

/// A press from main's button: the first launch failed at once, the second took the snip.
fn a_report() -> Steps {
    Steps {
        origin: Origin::Main,
        panel_on_screen: true,
        main_shown: true,
        main_minimized: false,
        main_focused: true,
        panel_hidden: true,
        main_aside: MainAside::Quiet,
        attempts: vec![
            Attempt { answer_ms: Some(40), foreground: Foreground::Main, hresult: Some("0x80070005".into()), failed_at: Some(FailedAt::Window), ..no_attempt() },
            Attempt {
                answer_ms: Some(9000),
                foreground: Foreground::Other,
                status: Some(0),
                code: Some(200),
                code_kind: Some(4),
                reason: Some("Success".into()),
                keys: vec!["code".into(), "reason".into()],
                hresult: None,
                failed_at: None,
            },
        ],
        clipboard_moved: true,
        clipboard_ms: Some(9400),
        image: Seen::Picture { width: 3, height: 2 },
        image_error: Some(ImageError::Occupied),
        formats: Some(vec!["8".into(), "49161:PNG".into()]),
        took_from: TookFrom::AfterAnswer,
        outcome: "taken",
    }
}

#[test]
fn the_event_and_the_caps() {
    assert_eq!(STEPS_EVENT, "screenshot:steps");
    assert_eq!((REASON_CAP, KEYS_CAP, KEY_CAP, FORMATS_CAP, FORMAT_NAME_CAP), (64, 16, 32, 32, 64));
}

/// The whole report, value for value: the key set is pinned here and nowhere else may a key come from.
#[test]
fn a_report_is_exactly_these_keys_in_camel_case_with_numbers_and_fixed_words_only() {
    let v = serde_json::to_value(a_report()).unwrap();
    assert_eq!(
        v,
        json!({
            "origin": "main", "panelOnScreen": true, "mainShown": true, "mainMinimized": false, "mainFocused": true,
            "panelHidden": true, "mainAside": "quiet",
            "attempts": [
                { "answerMs": 40, "foreground": "main", "status": null, "code": null, "codeKind": null, "reason": null, "keys": [],
                  "hresult": "0x80070005", "failedAt": "window" },
                { "answerMs": 9000, "foreground": "other", "status": 0, "code": 200, "codeKind": 4, "reason": "Success",
                  "keys": ["code", "reason"], "hresult": null, "failedAt": null },
            ],
            "clipboardMoved": true, "clipboardMs": 9400, "image": "3x2", "imageError": "occupied", "formats": ["8", "49161:PNG"],
            "tookFrom": "after-answer", "outcome": "taken",
        })
    );
    assert_eq!(keys_of(&v), REPORT_KEYS);
    for attempt in v["attempts"].as_array().unwrap() {
        assert_eq!(keys_of(attempt), ATTEMPT_KEYS);
    }
}

#[test]
fn an_absent_value_is_null_and_every_key_is_still_there() {
    let mut r = a_report();
    r.attempts = vec![no_attempt()];
    (r.clipboard_ms, r.image_error, r.formats) = (None, None, None);
    let v = serde_json::to_value(&r).unwrap();
    assert_eq!(keys_of(&v), REPORT_KEYS);
    assert_eq!(
        v["attempts"][0],
        json!({ "answerMs": null, "foreground": "none", "status": null, "code": null, "codeKind": null, "reason": null, "keys": [],
                "hresult": null, "failedAt": null })
    );
    assert_eq!([&v["clipboardMs"], &v["imageError"], &v["formats"]], [&Value::Null, &Value::Null, &Value::Null]);
}

#[test]
fn every_word_field_says_one_of_its_fixed_words() {
    assert_eq!([Origin::Panel, Origin::Main, Origin::Shortcut].map(word), ["panel", "main", "shortcut"]);
    assert_eq!([MainAside::Quiet, MainAside::None].map(word), ["quiet", "none"]);
    assert_eq!([Foreground::Main, Foreground::Other, Foreground::None].map(word), ["main", "other", "none"]);
    assert_eq!(
        [TookFrom::ClipboardBeforeAnswer, TookFrom::AfterAnswer, TookFrom::None].map(word),
        ["clipboard-before-answer", "after-answer", "none"]
    );
    assert_eq!(
        [ImageError::NotAvailable, ImageError::Occupied, ImageError::Conversion, ImageError::Unknown].map(word),
        ["notAvailable", "occupied", "conversion", "unknown"]
    );
    assert_eq!([Seen::Picture { width: 1920, height: 1080 }, Seen::Unreadable, Seen::Nothing].map(word), ["1920x1080", "unreadable", "none"]);
    let steps = [
        FailedAt::Init,
        FailedAt::Uri,
        FailedAt::Options,
        FailedAt::Family,
        FailedAt::Window,
        FailedAt::Launch,
        FailedAt::Wait,
        FailedAt::Results,
        FailedAt::Status,
        FailedAt::Set,
    ];
    assert_eq!(steps.map(word), ["init", "uri", "options", "family", "window", "launch", "wait", "results", "status", "set"]);
}

#[test]
fn the_window_in_front_at_a_launch_is_main_another_window_or_none() {
    assert_eq!(Foreground::of(0x1234, 0x1234), Foreground::Main);
    assert_eq!(Foreground::of(0x9999, 0x1234), Foreground::Other);
    assert_eq!(Foreground::of(0, 0x1234), Foreground::None);
}

#[test]
fn an_hresult_reads_as_0x_and_eight_upper_case_hex_digits() {
    assert_eq!(hresult_hex(0x8000_4004_u32 as i32), "0x80004004");
    assert_eq!(hresult_hex(0x8000_FFFF_u32 as i32), "0x8000FFFF");
    assert_eq!(hresult_hex(0), "0x00000000");
    assert_eq!(hresult_hex(1), "0x00000001");
}

/// The tool documents `code` as an Int32; any other number form that holds a whole number fitting `i32` is read as
/// the same code, and anything else is no code (so an Esc sent as a 64-bit number is still an Esc).
#[test]
fn a_code_is_any_number_form_holding_a_whole_number_that_fits_i32_and_nothing_else() {
    let cases = [
        (RawNumber::Int(200), Some(200)),
        (RawNumber::Int(-1), Some(-1)),
        (RawNumber::Int(i32::MAX as i64), Some(i32::MAX)),
        (RawNumber::Int(i32::MIN as i64), Some(i32::MIN)),
        (RawNumber::Int(i32::MAX as i64 + 1), None),
        (RawNumber::Int(i32::MIN as i64 - 1), None),
        (RawNumber::Int(i64::MAX), None),
        (RawNumber::UInt(499), Some(499)),
        (RawNumber::UInt(i32::MAX as u64), Some(i32::MAX)),
        (RawNumber::UInt(i32::MAX as u64 + 1), None),
        (RawNumber::UInt(u64::MAX), None),
        (RawNumber::Float(200.0), Some(200)),
        (RawNumber::Float(-0.0), Some(0)),
        (RawNumber::Float(2_147_483_647.0), Some(i32::MAX)),
        (RawNumber::Float(2_147_483_648.0), None),
        (RawNumber::Float(408.5), None),
        (RawNumber::Float(f64::NAN), None),
        (RawNumber::Float(f64::INFINITY), None),
        (RawNumber::Float(-3.0e9), None),
        (RawNumber::Text("499".into()), Some(499)),
        (RawNumber::Text(" 200 ".into()), Some(200)),
        (RawNumber::Text("-1".into()), Some(-1)),
        (RawNumber::Text("200.0".into()), None),
        (RawNumber::Text("0x1F4".into()), None),
        (RawNumber::Text("ok".into()), None),
        (RawNumber::Text(String::new()), None),
        (RawNumber::Text("99999999999".into()), None),
    ];
    for (raw, want) in cases {
        assert_eq!(fit_i32(&raw), want, "{raw:?}");
    }
}

/// `PropertyType` (windows.foundation.h): each number kind and String has its own `IPropertyValue` getter; every other
/// kind (Empty, Char16, Boolean, Inspectable, DateTime, TimeSpan, Guid, Point, Size, Rect, OtherType, the arrays from
/// 1025 up, anything unknown) has none here, so no getter is ever called for it.
#[test]
fn each_number_kind_has_its_own_getter_and_no_other_kind_has_one() {
    let table = [
        (1, NumberSlot::U8),
        (2, NumberSlot::I16),
        (3, NumberSlot::U16),
        (4, NumberSlot::I32),
        (5, NumberSlot::U32),
        (6, NumberSlot::I64),
        (7, NumberSlot::U64),
        (8, NumberSlot::Single),
        (9, NumberSlot::Double),
        (12, NumberSlot::Text),
    ];
    for (kind, slot) in table {
        assert_eq!(slot_for(kind), Some(slot), "PropertyType {kind}");
    }
    for kind in [0, 10, 11, 13, 14, 15, 16, 17, 18, 19, 20, 21, 1025, 1028, 1036, -1] {
        assert_eq!(slot_for(kind), None, "PropertyType {kind}");
    }
}

/// The clipboard plugin's error is arboard's fixed sentence; only its one word goes into the report.
#[test]
fn the_clipboard_s_error_text_becomes_one_of_four_words() {
    let cases = [
        ("The clipboard contents were not available in the requested format or the clipboard is empty.", ImageError::NotAvailable),
        ("The native clipboard is not accessible due to being held by another party.", ImageError::Occupied),
        (
            "The image or the text that was about the be transferred to/from the clipboard could not be converted to the appropriate format.",
            ImageError::Conversion,
        ),
        ("The selected clipboard is not supported with the current system configuration.", ImageError::Unknown),
        ("Unknown error while interacting with the clipboard: the device is busy", ImageError::Unknown),
        ("the native clipboard is not accessible due to being held by another party.", ImageError::Unknown),
        ("", ImageError::Unknown),
    ];
    for (text, want) in cases {
        assert_eq!(ImageError::from_text(text), want, "{text:?}");
    }
}

/// Text from another program keeps letters, digits, space and `-_.` only, then at most its cap of characters.
#[test]
fn the_tool_s_reason_keeps_letters_digits_space_and_dash_underscore_dot_and_at_most_64_of_them() {
    assert_eq!(shape_reason("Success"), "Success");
    assert_eq!(shape_reason("a-b_c.d 9"), "a-b_c.d 9");
    assert_eq!(shape_reason("User cancelled (Esc) — C:\\Users\\x\\a.png\n\"ok\"; <b>"), "User cancelled Esc  CUsersxa.pngok b");
    assert_eq!(shape_reason("Brukeren avbrøt"), "Brukeren avbrøt");
    assert_eq!(shape_reason("ok\t🙂{}"), "ok");
    assert_eq!(shape_reason(&"a".repeat(100)), "a".repeat(REASON_CAP));
    assert_eq!(shape_reason(&"ø".repeat(70)), "ø".repeat(64), "64 characters, not 64 bytes");
    assert_eq!(shape_reason(&"/a".repeat(70)), "a".repeat(64), "filtered first, then cut");
}

#[test]
fn at_most_16_key_names_of_at_most_32_allowed_characters_each() {
    let long = "k".repeat(40);
    let mut keys: Vec<String> = ["code", "reason", "file-access-token", "a/b\\c:d", long.as_str()].map(String::from).to_vec();
    keys.extend((0..20).map(|i| format!("extra{i}")));
    let shaped = shape_keys(&keys);
    assert_eq!(shaped.len(), KEYS_CAP);
    assert_eq!(shaped[..5], ["code", "reason", "file-access-token", "abcd", "k".repeat(KEY_CAP).as_str()]);
    assert_eq!(shaped[15], "extra10");
    assert_eq!(shape_keys(&[]), Vec::<String>::new());
}

/// A standard format is its id; a registered one (0xC000 up) is `<id>:<name>`, the name shaped and cut to 64; a name
/// with nothing left after the filter, or none at all, leaves the id alone. At most 32 entries, in the clipboard's order.
#[test]
fn the_format_list_is_at_most_32_ids_in_order_with_a_shaped_name_from_0xc000_up() {
    let raw: Vec<(u32, Option<String>)> = vec![
        (13, None),
        (8, Some("a standard format's name is never used".into())),
        (0xC009, Some("PNG".into())),
        (0xC0FF, Some(format!("Odd/Name\u{0}{}", "x".repeat(100)))),
        (0xC100, None),
        (0xC200, Some("//".into())),
        (0xBFFF, None),
    ];
    let odd = format!("49407:OddName{}", "x".repeat(FORMAT_NAME_CAP - 7));
    assert_eq!(shape_formats(&raw), ["13", "8", "49161:PNG", odd.as_str(), "49408", "49664", "49151"]);
    let many: Vec<(u32, Option<String>)> = (0..40).map(|id| (id, None)).collect();
    assert_eq!(shape_formats(&many), (0..FORMATS_CAP).map(|id| id.to_string()).collect::<Vec<_>>());
}

// ---- the Windows-only calls, read from their source (CI compiles them; only a real Windows machine runs them)

/// The text of the first `fn <name>(` in `src`, up to the closing brace at the start of a line.
fn body<'a>(file: &str, src: &'a str, name: &str) -> &'a str {
    let start = src.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("{file}: fn {name}"));
    let len = src[start..].find("\n}\n").unwrap_or_else(|| panic!("{file}: the end of {name}"));
    &src[start..start + len]
}

/// IPropertyValue's slots after IInspectable's six, in the SDK header's order (windows.foundation.h): get_Type,
/// get_IsNumericScalar, GetUInt8, GetInt16, GetUInt16, GetInt32, GetUInt32, GetInt64, GetUInt64, GetSingle, GetDouble,
/// GetChar16, GetBoolean, GetString. Every getter this code calls is named with its own out type; the three it never
/// calls stay plain `usize` place holders.
#[test]
fn the_property_value_table_names_each_getter_in_the_sdk_s_order_with_its_own_out_type() {
    let src = include_str!("ffi/winrt.rs");
    let start = src.find("struct PropertyValue {").expect("ffi/winrt.rs: struct PropertyValue");
    let table = &src[start..start + src[start..].find("\n}").unwrap()];
    let fields: Vec<(&str, &str)> = table
        .lines()
        .skip(1)
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("//"))
        .map(|l| l.split_once(": ").map(|(n, t)| (n, t.trim_end_matches(','))).expect("a field"))
        .collect();
    let names: Vec<&str> = fields.iter().map(|(n, _)| *n).collect();
    assert_eq!(
        names,
        [
            "base", "kind", "_is_numeric_scalar", "get_u8", "get_i16", "get_u16", "get_i32", "get_u32", "get_i64", "get_u64", "get_single",
            "get_double", "_get_char16", "_get_boolean", "get_string",
        ]
    );
    let getters = [
        ("get_u8", "u8"),
        ("get_i16", "i16"),
        ("get_u16", "u16"),
        ("get_i32", "i32"),
        ("get_u32", "u32"),
        ("get_i64", "i64"),
        ("get_u64", "u64"),
        ("get_single", "f32"),
        ("get_double", "f64"),
        ("get_string", "HSTRING"),
    ];
    for (getter, out) in getters {
        let ty = fields.iter().find(|(n, _)| *n == getter).unwrap().1;
        assert_eq!(ty, format!("unsafe extern \"system\" fn(*mut c_void, *mut {out}) -> HRESULT"), "{getter}");
    }
    for unused in ["_is_numeric_scalar", "_get_char16", "_get_boolean"] {
        assert_eq!(fields.iter().find(|(n, _)| *n == unused).unwrap().1, "usize", "{unused} is never called");
    }
}

/// `number_of` reads the value's Type first, asks `slot_for` which getter belongs to it, and calls each getter once,
/// in the arm of its own kind: a getter is never called for another kind's value.
#[test]
fn each_getter_is_called_only_in_the_arm_of_its_own_kind_after_the_type_is_read() {
    let src = include_str!("ffi/winrt/launch.rs");
    let number = body("ffi/winrt/launch.rs", src, "number_of");
    let type_read = number.find("(vt.kind)(").expect("number_of reads the value's Type");
    assert!(number.contains("slot_for("), "number_of asks slot_for which getter belongs to the kind");
    let getters = [
        ("U8", "get_u8"),
        ("I16", "get_i16"),
        ("U16", "get_u16"),
        ("I32", "get_i32"),
        ("U32", "get_u32"),
        ("I64", "get_i64"),
        ("U64", "get_u64"),
        ("Single", "get_single"),
        ("Double", "get_double"),
        ("Text", "get_string"),
    ];
    for (slot, getter) in getters {
        let call = format!("(vt.{getter})(");
        assert_eq!(number.matches(&call).count(), 1, "number_of calls {getter} exactly once");
        let at = number.find(&call).unwrap();
        assert!(type_read < at, "{getter} is called after the Type read");
        let arm = number[..at].rfind("NumberSlot::").expect("each getter sits in a NumberSlot arm") + "NumberSlot::".len();
        let named: String = number[arm..].chars().take_while(|c| c.is_alphanumeric()).collect();
        assert_eq!(named, slot, "{getter} is called in the arm of NumberSlot::{slot} only");
    }
}

/// An error from the launch names the step that failed, one of ten words, beside its HRESULT. The result set's
/// values are read for `code` and `reason` only, in one place: the value of any other key (a file access token) is
/// never read.
#[test]
fn the_launch_reports_which_of_its_ten_steps_failed() {
    let src = include_str!("ffi/winrt/launch.rs");
    let launch = body("ffi/winrt/launch.rs", src, "launch_for_results");
    assert!(launch.contains("-> Result<LaunchResult, LaunchFailure>"), "launch_for_results answers a LaunchFailure on error");
    for step in ["Init", "Uri", "Options", "Family", "Window", "Launch", "Wait", "Results", "Status", "Set"] {
        assert!(launch.contains(&format!("FailedAt::{step}")), "launch_for_results names the step FailedAt::{step}");
    }
    let set = body("ffi/winrt/launch.rs", src, "read_set");
    assert!(set.contains("key == \"code\" || key == \"reason\""), "read_set reads the values of code and reason only");
    assert_eq!(set.matches(".value)(").count(), 1, "read_set reads a value in one place only");
}

/// The format list is names only: the read opens and closes the clipboard itself and never takes any format's data.
/// Nothing in `ffi/` or in the report's module logs.
#[test]
fn the_format_read_lists_formats_and_never_their_data_and_nothing_here_logs() {
    let clip = include_str!("ffi/clipboard.rs");
    assert!(clip.contains("pub(crate) fn formats() -> Option<Vec<(u32, Option<String>)>>"), "ffi/clipboard.rs: formats()");
    let formats = body("ffi/clipboard.rs", clip, "formats");
    for call in ["OpenClipboard(", "EnumClipboardFormats(", "GetClipboardFormatNameW(", "CloseClipboard("] {
        assert!(formats.contains(call), "formats() calls {call}");
    }
    for never in ["GetClipboardData", "GlobalLock"] {
        assert!(!clip.contains(never), "ffi/clipboard.rs must not use {never}: it reads a format's data");
    }
    for never in ["read_text", "read_image", "image("] {
        assert!(!formats.contains(never), "formats() must not use {never}");
    }
    let files = [
        ("ffi/clipboard.rs", clip),
        ("ffi/launched.rs", include_str!("ffi/launched.rs")),
        ("ffi/winrt.rs", include_str!("ffi/winrt.rs")),
        ("ffi/winrt/launch.rs", include_str!("ffi/winrt/launch.rs")),
        ("screenshot/steps.rs", include_str!("screenshot/steps.rs")),
    ];
    for (file, src) in files {
        for never in ["println!", "eprintln!", "dbg!", "log::", "tracing::"] {
            assert!(!src.contains(never), "{file} must not log ({never})");
        }
    }
}
