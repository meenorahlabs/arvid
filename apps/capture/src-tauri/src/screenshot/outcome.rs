//! What a screenshot press can end in, and the exact shape the webview receives for each: a taken picture as raw bytes
//! (never inside JSON), every other outcome as one small JSON object.
#![allow(dead_code)] // each flow builds the outcomes it can end in

use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeResponseBody, Response};

/// Where the press came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    Panel,
    Main,
    Shortcut,
}

/// The two systems that have a screenshot tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Platform {
    Mac,
    Windows,
}

impl Platform {
    /// The system this build runs on, `None` where there is no tool to run.
    pub(crate) fn current() -> Option<Platform> {
        if cfg!(target_os = "macos") {
            Some(Platform::Mac)
        } else if cfg!(windows) {
            Some(Platform::Windows)
        } else {
            None
        }
    }
}

/// A taken picture: the Mac's PNG file as it is, or Windows' pixels (RGBA, rows from the top).
#[derive(Clone, PartialEq, Eq)]
pub enum Image {
    Png { data: Vec<u8> },
    Rgba { data: Vec<u8>, width: u32, height: u32 },
}

/// The size only: a picture never reaches a log line by accident.
impl std::fmt::Debug for Image {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Image::Png { data } => write!(f, "Png({} bytes)", data.len()),
            Image::Rgba { data, width, height } => write!(f, "Rgba({width}x{height}, {} bytes)", data.len()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Taken { image: Image },
    Cancelled,
    Denied,
    Unavailable,
    NoImage,
    Timeout,
}

impl Outcome {
    /// The one word of the outcome, for a trace and for the JSON answer.
    pub fn word(&self) -> &'static str {
        match self {
            Outcome::Taken { .. } => "taken",
            Outcome::Cancelled => "cancelled",
            Outcome::Denied => "denied",
            Outcome::Unavailable => "unavailable",
            Outcome::NoImage => "noImage",
            Outcome::Timeout => "timeout",
        }
    }
}

/// The first four bytes of a pixel answer; a PNG starts with its own 8-byte signature instead.
pub(crate) const RGBA_MAGIC: &[u8; 4] = b"RGBA";

/// The command's answer. A taken picture is a raw body (an `ArrayBuffer` in the webview): the PNG as it is, or the
/// 12-byte header (`RGBA_MAGIC`, width, height, both little-endian `u32`) followed by the pixels. Every other
/// outcome is `{"outcome":"<word>"}`.
pub(crate) fn answer(outcome: Outcome) -> Response {
    let body = match outcome {
        Outcome::Taken { image: Image::Png { data } } => InvokeResponseBody::Raw(data),
        Outcome::Taken { image: Image::Rgba { data, width, height } } => {
            let mut bytes = Vec::with_capacity(12 + data.len());
            bytes.extend_from_slice(RGBA_MAGIC);
            bytes.extend_from_slice(&width.to_le_bytes());
            bytes.extend_from_slice(&height.to_le_bytes());
            bytes.extend_from_slice(&data);
            InvokeResponseBody::Raw(bytes)
        }
        other => InvokeResponseBody::Json(format!("{{\"outcome\":\"{}\"}}", other.word())),
    };
    Response::new(body)
}
