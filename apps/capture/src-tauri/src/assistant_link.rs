//! "Open in…": which assistants are installed. Arvid asks the system once per link scheme, `claude` (the Claude app
//! serves Claude and Cowork) and `codex`, through `has_app`, which answers the ask that found an app or
//! `None`. The system calls are declared by hand in `ffi/link_app.rs` (Mac) and `ffi/shell_assoc.rs` (Windows).

use std::panic::{catch_unwind, AssertUnwindSafe};

use tauri_plugin_opener::OpenerExt;

use crate::{edition_settings, identity};

/// One way to open an assistant: the key the webview sends, the scheme whose app serves it, and the start of the
/// address, which ends in the one parameter that carries the first message. No working folder is ever named.
pub(crate) struct Link {
    pub(crate) key: &'static str,
    pub(crate) scheme: &'static str,
    pub(crate) start: &'static str,
}

/// The only addresses Arvid opens, in the order the lists show them. The webview names a key, never a scheme.
pub(crate) const LINKS: [Link; 3] = [
    Link { key: "claude", scheme: "claude", start: "claude://claude.ai/new?q=" },
    Link { key: "cowork", scheme: "claude", start: "claude://cowork/new?q=" },
    Link { key: "codex", scheme: "codex", start: "codex://threads/new?prompt=" },
];

/// The schemes the system is asked about, in this order.
pub(crate) const SCHEMES: [&str; 2] = ["claude", "codex"];
/// The longest first message, in Unicode characters.
pub(crate) const MAX_TEXT: usize = 600;
/// The longest finished address, in bytes.
pub(crate) const MAX_ADDRESS: usize = 2000;

/// The text's UTF-8 bytes: `A-Z a-z 0-9 - . _ ~` as they are, every other byte as `%` and two capital hex digits (a
/// space is `%20`, never `+`), so nothing in the text can end the parameter or start another.
pub(crate) fn encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// A row's start followed by the encoded text.
pub(crate) fn address(start: &str, text: &str) -> String {
    format!("{start}{}", encode(text))
}

/// The one place a line is written: stderr, a whole line, like the index's.
fn say(line: &str) {
    eprintln!("{line}");
}

/// The list: the main window only, nothing asked while the switch is off, each scheme asked once in order (a panic is
/// a "no"), one log line, and every key whose scheme answered yes in the table's order.
pub(crate) fn links_call(
    label: &str,
    on: bool,
    check: &dyn Fn(&str) -> Option<&'static str>,
    log: &mut dyn FnMut(&str),
) -> Result<Vec<&'static str>, &'static str> {
    if label != crate::panel::MAIN_LABEL {
        return Err("wrong_window");
    }
    if !on {
        return Ok(vec![]);
    }
    let answers: Vec<(&str, Option<&'static str>)> =
        SCHEMES.iter().map(|s| (*s, catch_unwind(AssertUnwindSafe(|| check(s))).unwrap_or(None))).collect();
    let shown: Vec<String> = answers
        .iter()
        .map(|(s, a)| match a {
            Some(ask) => format!("{s}=yes:{ask}"),
            None => format!("{s}=no"),
        })
        .collect();
    log(&format!("assistant: apps {}", shown.join(" ")));
    Ok(LINKS.iter().filter(|l| answers.iter().any(|(s, a)| *s == l.scheme && a.is_some())).map(|l| l.key).collect())
}

/// The open: window, switch, key, text, length, in that order; only a call that passed them all reaches the opener,
/// once. One log line per call, refusals included, with the key (or `other`) and the result, never the text.
pub(crate) fn open_call(
    label: &str,
    on: bool,
    app: &str,
    text: &str,
    opener: &mut dyn FnMut(&str) -> Result<(), String>,
    log: &mut dyn FnMut(&str),
) -> Result<(), &'static str> {
    let row = LINKS.iter().find(|l| l.key == app);
    let result = (|| {
        if label != crate::panel::MAIN_LABEL {
            return Err("wrong_window");
        }
        if !on {
            return Err("off");
        }
        let Some(row) = row else { return Err("bad_app") };
        let count = text.chars().count();
        if count == 0 || count > MAX_TEXT {
            return Err("bad_text");
        }
        let to = address(row.start, text);
        if to.len() > MAX_ADDRESS {
            return Err("too_long");
        }
        opener(&to).map_err(|_| "failed")
    })();
    log(&format!("assistant: open app={} result={}", row.map_or("other", |l| l.key), result.err().unwrap_or("ok")));
    result
}

/// The keys of the installed assistants, in the table's order; empty while the switch is off. Main window only.
#[tauri::command]
pub async fn assistant_links_get(window: tauri::Window) -> Result<Vec<String>, String> {
    let label = window.label().to_string();
    let on = edition_settings::open_in_assistant(identity::BUILD);
    let got = tauri::async_runtime::spawn_blocking(move || links_call(&label, on, &has_app, &mut say))
        .await
        .unwrap_or(Ok(vec![]));
    got.map(|keys| keys.into_iter().map(String::from).collect()).map_err(String::from)
}

/// Opens an assistant with the first message, through the opener plugin. Main window only.
#[tauri::command]
pub async fn assistant_open(handle: tauri::AppHandle, window: tauri::Window, app: String, text: String) -> Result<(), String> {
    let label = window.label().to_string();
    let on = edition_settings::open_in_assistant(identity::BUILD);
    tauri::async_runtime::spawn_blocking(move || {
        let mut opener = |to: &str| handle.opener().open_url(to, None::<&str>).map_err(|e| e.to_string());
        open_call(&label, on, &app, &text, &mut opener, &mut say)
    })
    .await
    .unwrap_or(Err("failed"))
    .map_err(String::from)
}

/// Only a plain scheme is ever asked about (RFC 3986 section 3.1): a letter, then letters, digits, `+`, `-` and `.`.
fn is_plain_scheme(scheme: &str) -> bool {
    let mut chars = scheme.chars();
    matches!(chars.next(), Some(first) if first.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
}

/// The ask that found an app for `scheme` (`workspace` on the Mac, `FRIENDLYAPPNAME` or `APPID` on Windows), or `None`.
/// It waits for nothing and logs nothing.
pub(crate) fn has_app(scheme: &str) -> Option<&'static str> {
    if !is_plain_scheme(scheme) {
        return None;
    }
    #[cfg(target_os = "macos")]
    {
        crate::ffi::link_app::app_for(scheme).then_some("workspace")
    }
    #[cfg(windows)]
    {
        use crate::ffi::shell_assoc::{query, ASSOCSTR_APPID, ASSOCSTR_FRIENDLYAPPNAME};
        let (hr, name) = query(scheme, ASSOCSTR_FRIENDLYAPPNAME);
        if windows_answer(hr, &name) {
            return Some("FRIENDLYAPPNAME");
        }
        let (hr, id) = query(scheme, ASSOCSTR_APPID);
        windows_answer(hr, &id).then_some("APPID")
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        None
    }
}

/// Windows answers yes only for `S_OK` with a name. `S_FALSE` (a size without a name), any other success code, every
/// failure and an empty name are no.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn windows_answer(hr: i32, name: &[u16]) -> bool {
    hr == 0 && !name.is_empty()
}
