//! What a Snipping Tool launch answered, in types that compile on every system: the answer with the `code`'s kind and
//! raw number, the failure with its HRESULT and the step that failed, and the table that says which `IPropertyValue`
//! getter belongs to which number kind. Only the Windows launch fills them; nothing here calls the system.
#![allow(dead_code)] // only the Windows build constructs most of these

use serde::Serialize;

/// The step of the launch that failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum FailedAt {
    Init,
    Uri,
    Options,
    Family,
    Window,
    Launch,
    Wait,
    Results,
    Status,
    Set,
}

/// A launch the system refused: its HRESULT and the step it failed at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct LaunchFailure {
    pub hresult: i32,
    pub failed_at: FailedAt,
}

/// The `code` as its getter read it: signed kinds widen to `Int`, unsigned to `UInt`, Single and Double to `Float`,
/// String to `Text`.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum RawNumber {
    Int(i64),
    UInt(u64),
    Float(f64),
    Text(String),
}

/// The getter of `IPropertyValue` that reads one number kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NumberSlot {
    U8,
    I16,
    U16,
    I32,
    U32,
    I64,
    U64,
    Single,
    Double,
    Text,
}

/// The getter for a `PropertyType` (windows.foundation.h): 1 to 9 are the number kinds, 12 is String; every other
/// kind has none here.
pub(crate) fn slot_for(kind: i32) -> Option<NumberSlot> {
    match kind {
        1 => Some(NumberSlot::U8),
        2 => Some(NumberSlot::I16),
        3 => Some(NumberSlot::U16),
        4 => Some(NumberSlot::I32),
        5 => Some(NumberSlot::U32),
        6 => Some(NumberSlot::I64),
        7 => Some(NumberSlot::U64),
        8 => Some(NumberSlot::Single),
        9 => Some(NumberSlot::Double),
        12 => Some(NumberSlot::Text),
        _ => None,
    }
}

/// What the launched app answered.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct LaunchResult {
    /// `LaunchUriStatus`: 0 Success, 1 AppUnavailable, 2 ProtocolUnavailable, 3 Unknown.
    pub status: i32,
    /// The `PropertyType` of the `code` value when there is one, even when no getter belongs to it.
    pub code_kind: Option<i32>,
    pub code: Option<RawNumber>,
    /// Raw here; shaped where it is reported.
    pub reason: Option<String>,
    /// The result set's key names only; the value of a key such as `file-access-token` is never read.
    pub keys: Vec<String>,
}
