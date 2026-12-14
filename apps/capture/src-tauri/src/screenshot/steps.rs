//! The steps report of a Windows screenshot press: one `Steps` value, sent to main as the event `screenshot:steps`
//! and written into the meeting's session file. It holds numbers, booleans, fixed words and three kinds of text from
//! other programs (the tool's `reason`, the result set's key names, the clipboard's registered format names), each
//! cut to a character filter and a cap. It never holds a picture byte, any clipboard format's data or text, the value
//! of any result key but `code` and `reason`, a path or a window title. Compiled on every system so its rules run as
//! unit tests.
#![allow(dead_code)] // only the Windows flow builds a report

use serde::{Serialize, Serializer};

use super::outcome::Origin;
use crate::ffi::launched::{FailedAt, RawNumber};

/// The event the report travels in, to the main window only.
pub(crate) const STEPS_EVENT: &str = "screenshot:steps";
/// The longest `reason`, in characters.
pub(crate) const REASON_CAP: usize = 64;
/// The most key names of the result set, and the longest of them in characters.
pub(crate) const KEYS_CAP: usize = 16;
pub(crate) const KEY_CAP: usize = 32;
/// The most clipboard formats listed, and the longest registered name in characters.
pub(crate) const FORMATS_CAP: usize = 32;
pub(crate) const FORMAT_NAME_CAP: usize = 64;

/// The first id of the formats a program registers by name.
const REGISTERED_FROM: u32 = 0xC000;

/// Whether main was put aside for the press.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum MainAside {
    Quiet,
    None,
}

/// Which window was in front when a launch started.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Foreground {
    Main,
    Other,
    None,
}

impl Foreground {
    /// `foreground` and `main` are window handles: 0 is no window, equal is main, anything else another window.
    pub(crate) fn of(foreground: isize, main: isize) -> Foreground {
        if foreground == 0 {
            Foreground::None
        } else if foreground == main {
            Foreground::Main
        } else {
            Foreground::Other
        }
    }
}

/// Why the clipboard's picture read failed, as one word of the clipboard library's fixed sentences.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ImageError {
    NotAvailable,
    Occupied,
    Conversion,
    Unknown,
}

impl ImageError {
    /// An exact match of the library's three sentences (arboard's `Display`); any other text is `Unknown`.
    pub(crate) fn from_text(text: &str) -> ImageError {
        match text {
            "The clipboard contents were not available in the requested format or the clipboard is empty." => ImageError::NotAvailable,
            "The native clipboard is not accessible due to being held by another party." => ImageError::Occupied,
            "The image or the text that was about the be transferred to/from the clipboard could not be converted to the appropriate format." => {
                ImageError::Conversion
            }
            _ => ImageError::Unknown,
        }
    }
}

/// Where the taken picture came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum TookFrom {
    ClipboardBeforeAnswer,
    AfterAnswer,
    None,
}

/// What the clipboard read found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Seen {
    Picture { width: u32, height: u32 },
    Unreadable,
    Nothing,
}

impl Serialize for Seen {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Seen::Picture { width, height } => serializer.serialize_str(&format!("{width}x{height}")),
            Seen::Unreadable => serializer.serialize_str("unreadable"),
            Seen::Nothing => serializer.serialize_str("none"),
        }
    }
}

/// One launch of the tool.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Attempt {
    pub answer_ms: Option<u64>,
    pub foreground: Foreground,
    pub status: Option<i32>,
    pub code: Option<i32>,
    pub code_kind: Option<i32>,
    pub reason: Option<String>,
    pub keys: Vec<String>,
    pub hresult: Option<String>,
    pub failed_at: Option<FailedAt>,
}

/// The whole press. An absent value is `null`; every key is always there.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Steps {
    pub origin: Origin,
    pub panel_on_screen: bool,
    pub main_shown: bool,
    pub main_minimized: bool,
    pub main_focused: bool,
    pub panel_hidden: bool,
    pub main_aside: MainAside,
    pub attempts: Vec<Attempt>,
    pub clipboard_moved: bool,
    pub clipboard_ms: Option<u64>,
    pub image: Seen,
    pub image_error: Option<ImageError>,
    pub formats: Option<Vec<String>>,
    pub took_from: TookFrom,
    pub outcome: &'static str,
}

/// The tool's `code` as an `i32`: a whole number that fits, in any number form; anything else is no code.
pub(crate) fn fit_i32(raw: &RawNumber) -> Option<i32> {
    match raw {
        RawNumber::Int(n) => i32::try_from(*n).ok(),
        RawNumber::UInt(n) => i32::try_from(*n).ok(),
        RawNumber::Float(f) => {
            let whole = f.is_finite() && f.fract() == 0.0;
            (whole && *f >= f64::from(i32::MIN) && *f <= f64::from(i32::MAX)).then(|| *f as i32)
        }
        RawNumber::Text(text) => text.trim().parse().ok(),
    }
}

/// `0x` and the eight upper-case hex digits of an HRESULT's bits.
pub(crate) fn hresult_hex(hr: i32) -> String {
    format!("0x{:08X}", hr as u32)
}

/// Letters, digits, space and `-_.` only, then at most `cap` characters.
fn shaped(text: &str, cap: usize) -> String {
    text.chars().filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.')).take(cap).collect()
}

pub(crate) fn shape_reason(text: &str) -> String {
    shaped(text, REASON_CAP)
}

pub(crate) fn shape_keys(keys: &[String]) -> Vec<String> {
    keys.iter().take(KEYS_CAP).map(|key| shaped(key, KEY_CAP)).collect()
}

/// A standard format is its id; a registered one is `<id>:<name>`; a name with nothing left after the filter is the id.
pub(crate) fn shape_formats(formats: &[(u32, Option<String>)]) -> Vec<String> {
    formats
        .iter()
        .take(FORMATS_CAP)
        .map(|(id, name)| {
            let name = if *id >= REGISTERED_FROM { name.as_deref().map(|n| shaped(n, FORMAT_NAME_CAP)).unwrap_or_default() } else { String::new() };
            if name.is_empty() {
                id.to_string()
            } else {
                format!("{id}:{name}")
            }
        })
        .collect()
}
