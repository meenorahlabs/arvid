//! "Open in…": which assistants are installed, and the link that opens one with a first message. Arvid asks the system
//! once per link scheme, `claude` (Claude and Cowork both come from the one Claude app) and `codex`,
//! through `assistant_link::has_app`, which answers the ask that found an app (`workspace` on the Mac,
//! `FRIENDLYAPPNAME` or `APPID` on Windows) or `None`. Only the first test calls the system; every other test takes a
//! fake in its place. This module's name holds `assistant_link`, the filter the Windows pull-request job runs
//! (`pr-rust-windows.yml`), so every test here runs on Windows CI as well, and none is Mac-only. Wired from `lib.rs`
//! as `#[cfg(test)] mod assistant_link_tests;`.

use std::cell::RefCell;
use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;

use serde_json::{json, Value};

use crate::assistant_link::{
    address, encode, has_app, links_call, open_call, windows_answer, LINKS, MAX_ADDRESS, MAX_TEXT, SCHEMES,
};

/// A scheme no computer has an app for.
const MADE_UP: &str = "arvid-no-such-scheme-qzxv";
/// How long one real check may take before the test fails instead of hanging.
const BOUND: Duration = Duration::from_secs(10);

/// The real check, on a thread of its own, given at most `BOUND`.
fn real(scheme: &'static str) -> Option<&'static str> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(has_app(scheme));
    });
    rx.recv_timeout(BOUND).unwrap_or_else(|_| panic!("the check for {scheme:?} did not answer within {BOUND:?}"))
}

/// The real check: NSWorkspace on the Mac, AssocQueryStringW on Windows, each on a thread that is not the main thread
/// (as in the app, where each command runs it on a blocking-pool thread). Both build machines have a browser, so
/// `https` must answer yes and a made-up scheme no: a check that always answers no fails the first half, one that
/// answers yes on an error fails the second. If `https` answers no on the Windows runner, that is a finding about the
/// check: the builder stops and reports it, and never drops or loosens the yes half to get green.
#[cfg(any(target_os = "macos", windows))]
#[test]
fn the_real_check_finds_an_app_for_https_and_none_for_a_made_up_scheme() {
    let https = real("https");
    #[cfg(target_os = "macos")]
    assert_eq!(https, Some("workspace"), "the Mac asks NSWorkspace");
    #[cfg(windows)]
    assert!(matches!(https, Some("FRIENDLYAPPNAME") | Some("APPID")), "Windows asks AssocQueryStringW: {https:?}");
    assert_eq!(real(MADE_UP), None, "no app for a made-up scheme");
    for not_a_scheme in ["", "https:", "https://", "ht tps", "cla\0ude", "https/x", "1https"] {
        assert_eq!(real(not_a_scheme), None, "{not_a_scheme:?} is not a plain scheme and is never asked");
    }
}

/// Windows answers yes only when `AssocQueryStringW` succeeded with a name. `S_FALSE` is what a call without an output
/// buffer answers (it gives a size, not a name), so it is never a yes; nor is a success with an empty name.
#[test]
fn a_windows_answer_is_yes_only_for_s_ok_with_a_name() {
    let name: Vec<u16> = "Microsoft Edge".encode_utf16().collect();
    assert!(windows_answer(0, &name), "S_OK with a name");
    assert!(!windows_answer(0, &[]), "S_OK with an empty name");
    assert!(!windows_answer(1, &name), "S_FALSE is never yes");
    assert!(!windows_answer(2, &name), "any other success code");
    assert!(!windows_answer(0x8007_0483_u32 as i32, &[]), "no app for the scheme (ERROR_NO_ASSOCIATION)");
    assert!(!windows_answer(0x8007_007A_u32 as i32, &name), "the buffer was too small");
    assert!(!windows_answer(0x8000_4005_u32 as i32, &name), "any other failure");
}

/// The Windows call as declared by hand: `shlwapi` linked as `raw-dylib`, the call's own shape, the values from the
/// SDK, and never the program path or command of an app (a Store-packaged app has none there) nor a NULL output buffer.
#[cfg(windows)]
#[test]
fn shlwapi_s_association_query_is_declared_with_its_values() {
    use crate::ffi::shell_assoc;
    let query: unsafe extern "system" fn(u32, i32, *const u16, *const u16, *mut u16, *mut u32) -> i32 = shell_assoc::AssocQueryStringW;
    assert_ne!(std::hint::black_box(query as usize), 0);
    assert_eq!(shell_assoc::ASSOCF_IS_PROTOCOL, 0x1000);
    assert_eq!(shell_assoc::ASSOCSTR_FRIENDLYAPPNAME, 4);
    assert_eq!(shell_assoc::ASSOCSTR_APPID, 21);
    let _: fn(&str, i32) -> (i32, Vec<u16>) = shell_assoc::query;
    let own = include_str!("ffi/shell_assoc.rs");
    assert_eq!(own.matches("#[link(name = \"shlwapi\", kind = \"raw-dylib\")]").count(), 1);
    for never in ["ASSOCSTR_EXECUTABLE =", "ASSOCSTR_COMMAND =", "null_mut()"] {
        assert!(!own.contains(never), "ffi/shell_assoc.rs holds {never}");
    }
}

/// A made-up first message with a made-up meeting (never a real one in open code).
const TEXT: &str =
    "I'm in the Arvid meeting \"Kundemøte Fjordlys\", started 10:05. Use the Arvid plugin, and save short notes in the meeting when I ask.";
/// `TEXT` encoded byte for byte.
const Q: &str = "I%27m%20in%20the%20Arvid%20meeting%20%22Kundem%C3%B8te%20Fjordlys%22%2C%20started%2010%3A05.%20Use%20the%20Arvid%20plugin%2C%20and%20save%20short%20notes%20in%20the%20meeting%20when%20I%20ask.";

/// `links_call` with a fake check that answers `by` for the schemes in `yes`: the answer, the schemes asked, the lines.
fn list(label: &str, on: bool, yes: &[&str], by: &'static str) -> (Result<Vec<&'static str>, &'static str>, Vec<String>, Vec<String>) {
    let asked = RefCell::new(Vec::new());
    let check = |s: &str| {
        asked.borrow_mut().push(s.to_string());
        yes.contains(&s).then_some(by)
    };
    let mut lines = Vec::new();
    let got = links_call(label, on, &check, &mut |l: &str| lines.push(l.to_string()));
    (got, asked.into_inner(), lines)
}

/// `open_call` with a fake opener that answers `answer`: the answer, the addresses opened, the lines.
fn open(label: &str, on: bool, app: &str, text: &str, answer: Result<(), String>) -> (Result<(), &'static str>, Vec<String>, Vec<String>) {
    let mut opened = Vec::new();
    let mut lines = Vec::new();
    let got = open_call(
        label,
        on,
        app,
        text,
        &mut |a: &str| {
            opened.push(a.to_string());
            answer.clone()
        },
        &mut |l: &str| lines.push(l.to_string()),
    );
    (got, opened, lines)
}

/// The three rows, in the order the lists show them, each its scheme's address with one parameter and no working
/// folder (a folder would give Codex its own file tools over the meeting's files).
#[test]
fn the_table_holds_three_rows_in_order_each_its_scheme_s_new_conversation_and_no_folder() {
    let rows: Vec<_> = LINKS.iter().map(|l| (l.key, l.scheme, l.start)).collect();
    assert_eq!(
        rows,
        vec![
            ("claude", "claude", "claude://claude.ai/new?q="),
            ("cowork", "claude", "claude://cowork/new?q="),
            ("codex", "codex", "codex://threads/new?prompt="),
        ]
    );
    assert_eq!(SCHEMES, ["claude", "codex"]);
    for l in &LINKS {
        assert!(l.start.starts_with(&format!("{}://", l.scheme)), "{}", l.key);
        assert_eq!((l.start.matches('?').count(), l.start.matches('=').count(), l.start.ends_with('=')), (1, 1, true), "{}", l.key);
        for word in ["folder", "path", "cwd", "dir", "&"] {
            assert!(!l.start.contains(word), "{} holds {word}", l.key);
        }
    }
    assert_eq!((MAX_TEXT, MAX_ADDRESS), (600, 2000));
}

/// Every ASCII byte, and every two-byte character: kept only for `A-Z a-z 0-9 - . _ ~`, otherwise `%` and two capitals
/// per byte. So a quote, `&`, `#`, `?`, `%`, `+`, a line break or a control character can never end the parameter or
/// start another one, and a space is `%20`, never `+`.
#[test]
fn the_encoder_keeps_only_letters_digits_and_four_marks_and_writes_every_other_byte_as_percent_and_two_capitals() {
    for b in 0u8..=0x7f {
        let c = b as char;
        let want = if c.is_ascii_alphanumeric() || "-._~".contains(c) { c.to_string() } else { format!("%{b:02X}") };
        assert_eq!(encode(&c.to_string()), want, "byte {b:#04x}");
    }
    for cp in 0x80u32..=0x7ff {
        let s = char::from_u32(cp).unwrap().to_string();
        let want: String = s.bytes().map(|b| format!("%{b:02X}")).collect();
        assert_eq!(encode(&s), want, "U+{cp:04X}");
    }
    assert_eq!(encode(""), "");
    assert_eq!(encode(" "), "%20");
    assert_eq!(encode("a b"), "a%20b");
    assert_eq!(encode("Az09-._~"), "Az09-._~");
    assert_eq!(encode("&#?%+=\"'/:"), "%26%23%3F%25%2B%3D%22%27%2F%3A");
    assert_eq!(encode("æøå"), "%C3%A6%C3%B8%C3%A5");
    assert_eq!(encode("🎉"), "%F0%9F%8E%89");
    assert_eq!(encode("\u{2028}"), "%E2%80%A8");
    assert_eq!(encode("\r\n\t"), "%0D%0A%09");
    assert_eq!(encode(TEXT), Q);
}

/// The whole address for each row, as the opener gets it.
#[test]
fn each_row_s_address_is_its_start_and_the_encoded_text() {
    assert_eq!(address("claude://claude.ai/new?q=", TEXT), format!("claude://claude.ai/new?q={Q}"));
    for l in &LINKS {
        let (got, opened, _) = open("main", true, l.key, TEXT, Ok(()));
        assert_eq!(got, Ok(()), "{}", l.key);
        assert_eq!(opened, vec![format!("{}{Q}", l.start)], "{}", l.key);
    }
}

/// One ask per scheme, `claude` then `codex`; Claude's two rows follow `claude`'s answer; the answer keeps the
/// table's order.
#[test]
fn the_list_answers_the_keys_whose_scheme_has_an_app_in_the_table_s_order_asking_each_scheme_once() {
    for (yes, want) in [
        (&[][..], vec![]),
        (&["claude"][..], vec!["claude", "cowork"]),
        (&["codex"][..], vec!["codex"]),
        (&["codex", "claude"][..], vec!["claude", "cowork", "codex"]),
    ] {
        let (got, asked, lines) = list("main", true, yes, "workspace");
        assert_eq!(got, Ok(want), "{yes:?}");
        assert_eq!(asked, ["claude", "codex"], "{yes:?}");
        assert_eq!(lines.len(), 1, "{yes:?}");
    }
}

/// With `OPEN_IN_ASSISTANT` off the list is empty, the system is not asked and nothing is logged.
#[test]
fn off_answers_an_empty_list_and_asks_and_logs_nothing() {
    let (got, asked, lines) = list("main", false, &["claude", "codex"], "workspace");
    assert_eq!(got, Ok(vec![]));
    assert!(asked.is_empty() && lines.is_empty());
    let (got, opened, _) = open("main", false, "claude", TEXT, Ok(()));
    assert_eq!(got, Err("off"));
    assert!(opened.is_empty());
}

/// Only the main window: the panel, the card or any other label is refused before the switch, the system and the
/// opener, so a window that is a view (the panel) can never open a link or learn what is installed.
#[test]
fn only_the_main_window_may_ask_or_open() {
    for label in ["panel", "detect", "", "Main", "main ", "main2"] {
        for on in [true, false] {
            let (got, asked, lines) = list(label, on, &["claude", "codex"], "workspace");
            assert_eq!(got, Err("wrong_window"), "{label:?}");
            assert!(asked.is_empty() && lines.is_empty(), "{label:?}");
            let (got, opened, lines) = open(label, on, "claude", TEXT, Ok(()));
            assert_eq!(got, Err("wrong_window"), "{label:?}");
            assert!(opened.is_empty(), "{label:?}");
            assert_eq!(lines, ["assistant: open app=claude result=wrong_window"], "{label:?}");
        }
    }
}

/// A check that panics is a "no" for its scheme; the other scheme is still asked and the list still answers.
#[test]
fn a_check_that_panics_counts_as_no_and_the_other_scheme_is_still_asked() {
    let check = |s: &str| -> Option<&'static str> {
        if s == "claude" {
            panic!("the system call failed");
        }
        Some("workspace")
    };
    let mut lines = Vec::new();
    assert_eq!(links_call("main", true, &check, &mut |l: &str| lines.push(l.to_string())), Ok(vec!["codex"]));
    assert_eq!(lines, ["assistant: apps claude=no codex=yes:workspace"]);
    let never = |_: &str| -> Option<&'static str> { panic!("always") };
    lines.clear();
    assert_eq!(links_call("main", true, &never, &mut |l: &str| lines.push(l.to_string())), Ok(vec![]));
    assert_eq!(lines, ["assistant: apps claude=no codex=no"]);
}

/// The checks of an open come in one order, the first that fails answers, and only a call that passed them all
/// reaches the opener, once; the opener's error is `failed`.
#[test]
fn open_checks_window_switch_app_text_and_length_in_that_order_then_opens_once() {
    let long = "a".repeat(601);
    let wide = "🎉".repeat(600);
    for (label, on, app, text, want) in [
        ("panel", false, "gemini", "", Err("wrong_window")),
        ("main", false, "gemini", "", Err("off")),
        ("main", true, "gemini", "", Err("bad_app")),
        ("main", true, "claude", "", Err("bad_text")),
        ("main", true, "claude", long.as_str(), Err("bad_text")),
        ("main", true, "claude", wide.as_str(), Err("too_long")),
    ] {
        let (got, opened, _) = open(label, on, app, text, Ok(()));
        assert_eq!(got, want, "{label} {on} {app}");
        assert!(opened.is_empty(), "{label} {on} {app}");
    }
    let (got, opened, _) = open("main", true, "claude", "Hi", Ok(()));
    assert_eq!((got, opened), (Ok(()), vec!["claude://claude.ai/new?q=Hi".to_string()]));
    let (got, opened, _) = open("main", true, "codex", "Hi", Err("no app".into()));
    assert_eq!((got, opened), (Err("failed"), vec!["codex://threads/new?prompt=Hi".to_string()]));
}

/// A key is one of the table's three exactly: no case, space, scheme or address is read as one, and the key the
/// table no longer holds (`code`, which an older panel or a stored choice may still send) is as unknown as any other.
#[test]
fn a_key_not_exactly_in_the_table_is_bad_app() {
    for app in [
        "", "Claude", "CLAUDE", "claude ", " claude", "claude://x", "claude:", "claude.ai", "https", "gemini", "chatgpt",
        "cowork\n", "code", "code\0", "codex2", "claude,codex",
    ] {
        let (got, opened, lines) = open("main", true, app, TEXT, Ok(()));
        assert_eq!(got, Err("bad_app"), "{app:?}");
        assert!(opened.is_empty(), "{app:?}");
        assert_eq!(lines, ["assistant: open app=other result=bad_app"], "{app:?}");
    }
}

/// `bad_text` counts Unicode characters as Rust's `chars()` does: 600 emoji are 600 characters (not 1,200 UTF-16
/// units or 2,400 bytes), so they pass the text check and are stopped by the address's length instead.
#[test]
fn the_text_is_one_to_600_unicode_characters() {
    for (text, want) in [
        ("a".to_string(), Ok(())),
        ("a".repeat(600), Ok(())),
        ("a".repeat(601), Err("bad_text")),
        (String::new(), Err("bad_text")),
        ("🎉".repeat(600), Err("too_long")),
        ("🎉".repeat(601), Err("bad_text")),
    ] {
        let (got, _, _) = open("main", true, "cowork", &text, Ok(()));
        assert_eq!(got, want, "{} characters, {} bytes", text.chars().count(), text.len());
    }
}

/// For every row an address of exactly 2,000 bytes opens and one of 2,001 is `too_long`.
#[test]
fn every_row_opens_an_address_of_2000_bytes_and_refuses_one_of_2001() {
    for l in &LINKS {
        let plain = MAX_ADDRESS - l.start.len() - 6 * 300;
        let fits = format!("{}{}", "ø".repeat(300), "a".repeat(plain));
        assert!(fits.chars().count() <= MAX_TEXT);
        assert_eq!(address(l.start, &fits).len(), 2000, "{}", l.key);
        let (got, opened, _) = open("main", true, l.key, &fits, Ok(()));
        assert_eq!((got, opened[0].len()), (Ok(()), 2000), "{}", l.key);
        let over = format!("{fits}a");
        let (got, opened, lines) = open("main", true, l.key, &over, Ok(()));
        assert_eq!(got, Err("too_long"), "{}", l.key);
        assert!(opened.is_empty(), "{}", l.key);
        assert_eq!(lines, [format!("assistant: open app={} result=too_long", l.key)]);
    }
}

/// The longest first message the button makes: a title of 120 code points of four bytes each (UTF-8's most, so no
/// 120-code-point title is longer), with and without the cut's "…", in both languages. Every row opens it.
#[test]
fn the_longest_first_message_a_120_emoji_title_makes_opens_in_every_row() {
    for (title, en_len, nb_len) in [("🎉".repeat(120), 1607, 1627), (format!("{}…", "🎉".repeat(120)), 1616, 1636)] {
        let en = format!("I'm in the Arvid meeting \"{title}\", started 10:05. Use the Arvid plugin, and save short notes in the meeting when I ask.");
        let nb = format!("Jeg er i Arvid-møtet «{title}», som startet 10:05. Bruk Arvid-tillegget, og lagre korte notater i møtet når jeg ber om det.");
        assert_eq!((encode(&en).len(), encode(&nb).len()), (en_len, nb_len));
        for text in [en, nb] {
            assert!(text.chars().count() <= 240, "{}", text.chars().count());
            for l in &LINKS {
                let (got, opened, _) = open("main", true, l.key, &text, Ok(()));
                assert_eq!(got, Ok(()), "{}", l.key);
                assert!(opened[0].len() <= 1663, "{} {}", l.key, opened[0].len());
            }
        }
    }
}

/// The log: one line per check with the ask that answered each scheme, one line per open with the key and the
/// result, and never the text, the title, the address or a path. A marker word goes through every path.
#[test]
fn the_log_lines_say_which_ask_answered_each_scheme_and_never_the_text() {
    let both = |s: &str| -> Option<&'static str> { Some(if s == "claude" { "FRIENDLYAPPNAME" } else { "APPID" }) };
    let mut lines = Vec::new();
    links_call("main", true, &both, &mut |l: &str| lines.push(l.to_string())).unwrap();
    assert_eq!(lines, ["assistant: apps claude=yes:FRIENDLYAPPNAME codex=yes:APPID"]);
    assert_eq!(list("main", true, &["claude"], "workspace").2, ["assistant: apps claude=yes:workspace codex=no"]);
    assert_eq!(list("main", true, &[], "workspace").2, ["assistant: apps claude=no codex=no"]);
    let marked = format!("{TEXT} zqxmerke");
    let wide = format!("{} zqxmerke", "🎉".repeat(590));
    let mut all = Vec::new();
    for (label, on, app, text, answer, want) in [
        ("main", true, "claude", marked.as_str(), Ok(()), "assistant: open app=claude result=ok"),
        ("main", true, "cowork", marked.as_str(), Err("zqxmerke".to_string()), "assistant: open app=cowork result=failed"),
        ("main", true, "zqxmerke", marked.as_str(), Ok(()), "assistant: open app=other result=bad_app"),
        ("main", true, "claude", "", Ok(()), "assistant: open app=claude result=bad_text"),
        ("main", true, "codex", wide.as_str(), Ok(()), "assistant: open app=codex result=too_long"),
        ("main", false, "claude", marked.as_str(), Ok(()), "assistant: open app=claude result=off"),
        ("panel", true, "claude", marked.as_str(), Ok(()), "assistant: open app=claude result=wrong_window"),
    ] {
        let (_, _, lines) = open(label, on, app, text, answer);
        assert_eq!(lines, [want]);
        all.extend(lines);
    }
    for line in &all {
        for never in ["zqxmerke", "Fjordlys", "Kundem", "%", "://", "?q=", "/", "\n"] {
            assert!(!line.contains(never), "{line:?} holds {never:?}");
        }
    }
}

/// Every `.rs` file under `dir`, as (its path under `src/` with `/`, its text).
fn rust_files(dir: &Path, under: &str, out: &mut Vec<(String, String)>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        let shown = if under.is_empty() { name.clone() } else { format!("{under}/{name}") };
        if path.is_dir() {
            rust_files(&path, &shown, out);
        } else if name.ends_with(".rs") {
            out.push((shown, std::fs::read_to_string(&path).unwrap()));
        }
    }
}

/// The schemes are named in `assistant_link.rs` only (never by the webview, never elsewhere in Rust); both commands read
/// the switch and the window and work on the blocking pool; one opener call, one place that logs; both commands are
/// in the handler list.
#[test]
fn the_schemes_the_opener_and_the_log_are_in_assistant_link_rs_alone() {
    let own = include_str!("assistant_link.rs");
    assert_eq!((own.matches("claude://").count(), own.matches("codex://").count()), (2, 1));
    let mut files = Vec::new();
    rust_files(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), "", &mut files);
    assert!(files.len() > 100, "the walk found the sources");
    for (name, text) in &files {
        if name != "assistant_link.rs" && name != "assistant_link_tests.rs" {
            assert!(!text.contains("claude://") && !text.contains("codex://"), "{name} names an assistant's scheme");
        }
    }
    for (needle, count) in [
        ("open_in_assistant(identity::BUILD)", 2),
        ("window.label()", 2),
        ("spawn_blocking(", 2),
        (".open_url(", 1),
        ("eprintln!(", 1),
        ("println!(", 1), // the one inside `eprintln!(`: no `println!` of its own
        ("pub async fn assistant_links_get(", 1),
        ("pub async fn assistant_open(", 1),
        ("windows_answer(", 3), // its definition and Windows' two asks: the Windows arm decides through it, never by itself
    ] {
        assert_eq!(own.matches(needle).count(), count, "{needle}");
    }
    for never in ["dbg!(", "thread::sleep", "thread::spawn", "open_path(", "reveal_item", "folder="] {
        assert!(!own.contains(never), "assistant_link.rs holds {never}");
    }
    let (friendly, app_id) = (own.find("query(scheme, ASSOCSTR_FRIENDLYAPPNAME)"), own.find("query(scheme, ASSOCSTR_APPID)"));
    assert!(matches!((friendly, app_id), (Some(f), Some(a)) if f < a), "Windows asks for the friendly name, then the app id");
    assert_eq!(own.matches("query(scheme, ").count(), 2, "two asks on Windows");
    // Windows' ask runs without a COM start of its own, as the runner's real check proves it on a thread with none.
    let assoc = include_str!("ffi/shell_assoc.rs");
    for never in ["CoInitialize", "CoUninitialize", "OleInitialize", "RoInitialize"] {
        assert!(!assoc.contains(never), "ffi/shell_assoc.rs holds {never}");
    }
    let lib = include_str!("lib.rs");
    for line in ["mod assistant_link;", "assistant_link::assistant_links_get,", "assistant_link::assistant_open,"] {
        assert_eq!(lib.matches(line).count(), 1, "lib.rs: {line}");
    }
}

/// No capability of any build grants an assistant's scheme: main's opener entries stay the three of today (the open
/// URLs are the two System Settings links), and the panel and the card stay events only. Read for the team build's
/// files and for the open and Staging builds' inline capabilities.
#[test]
fn no_window_is_granted_an_assistant_s_scheme_and_the_panel_and_the_card_stay_events_only() {
    let files = [
        ("capabilities/default.json", include_str!("../capabilities/default.json")),
        ("capabilities/panel.json", include_str!("../capabilities/panel.json")),
        ("capabilities/detect.json", include_str!("../capabilities/detect.json")),
        ("tauri.open.conf.json", include_str!("../../tauri.open.conf.json")),
        ("tauri.staging.conf.json", include_str!("../../tauri.staging.conf.json")),
    ];
    for (name, text) in files {
        let lower = text.to_lowercase();
        for word in ["claude", "codex", "assistant"] {
            assert!(!lower.contains(word), "{name} names {word}");
        }
    }
    let read = |text: &str| -> Value { serde_json::from_str(text).unwrap() };
    for (text, label) in [(files[1].1, "panel"), (files[2].1, "detect")] {
        let cap = read(text);
        assert_eq!((&cap["windows"], &cap["permissions"]), (&json!([label]), &json!(["core:event:default"])), "{label}");
    }
    let mut mains = vec![read(files[0].1)];
    for (name, text) in [files[3], files[4]] {
        let conf = read(text);
        let caps = conf["app"]["security"]["capabilities"].as_array().unwrap().clone();
        let inline: Vec<Value> = caps.into_iter().filter(|c| c.is_object()).collect();
        assert_eq!(inline.len(), 1, "{name}: one inline capability");
        mains.push(inline[0].clone());
    }
    for main in &mains {
        assert_eq!(main["windows"], json!(["main"]));
        let id = |p: &Value| p.as_str().map(str::to_string).unwrap_or_else(|| p["identifier"].as_str().unwrap().to_string());
        let opener: Vec<&Value> = main["permissions"].as_array().unwrap().iter().filter(|p| id(p).starts_with("opener:")).collect();
        let ids: Vec<String> = opener.iter().map(|p| id(p)).collect();
        assert_eq!(ids, ["opener:default", "opener:allow-open-path", "opener:allow-open-url"]);
        let urls: Vec<&str> = opener[2]["allow"].as_array().unwrap().iter().map(|u| u["url"].as_str().unwrap()).collect();
        assert_eq!(urls.len(), 2);
        assert!(urls.iter().all(|u| u.starts_with("x-apple.systempreferences:com.apple.preference.security?Privacy_")), "{urls:?}");
        assert_eq!(opener[1]["allow"].as_array().unwrap().len(), 1);
    }
}
