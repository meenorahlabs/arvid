//! `get_picture` for a colleague's meeting: the description the index holds, and the photo itself when the running
//! Arvid fetches it. The index is read first and let go of before Arvid is asked. What Arvid answers is checked again
//! here (the header's format and size) before anything is sent; a photo over 1 MiB goes as a JPEG copy made in memory.
//! Nothing is read from or written to a meeting folder.

use std::panic::{catch_unwind, AssertUnwindSafe};

use image::ImageFormat;
use rusqlite::Connection;
use serde_json::{json, Map, Value};

use crate::list;
use crate::mcp_arvid::Asked;
use crate::mcp_pictures::{base64, index_pictures, not_found_picture, rule_for, PICTURE_MAX_BYTES};
use crate::mcp_team::{TEAM_PICTURE, TEAM_PICTURE_CLOSED};
use crate::mcp_tools::{meeting, Fail, Image, Sent};
use crate::previews;

/// The image format a picture's name says.
fn format_of(file: &str) -> Option<ImageFormat> {
    match file.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => Some(ImageFormat::Jpeg),
        "png" => Some(ImageFormat::Png),
        _ => None,
    }
}

/// The description and one plain line, with no image, no rule and no path.
fn refusal(head: Map<String, Value>, reason: &str, message: &str) -> Result<Sent, Fail> {
    let mut b = head;
    b.insert("reason".into(), json!(reason));
    b.insert("message".into(), json!(message));
    Ok((Value::Object(b), 1, None, None))
}

/// A picture of a colleague's meeting; `ask` fetches it from the running Arvid by the meeting's id and its name.
pub(crate) fn team_picture(conn: &Connection, id: &str, file: &str, ask: &dyn Fn(&str, &str) -> Asked) -> Result<Sent, Fail> {
    let row = list::meeting_row(conn, id)?;
    let known = index_pictures(conn, id)?;
    let Some((kind, description)) = known.get(file).cloned() else { return Err(Fail::NotFound(not_found_picture(file))) };
    let mut head = meeting(conn, &row);
    head.remove("length_min");
    head.insert("file".into(), json!(file));
    head.insert("kind".into(), json!(kind));
    head.insert("description".into(), json!(description));
    let (mime, bytes) = match ask(id, file) {
        Asked::Photo { mime, bytes } => (mime, bytes),
        Asked::Closed => return refusal(head, "arvid_closed", TEAM_PICTURE_CLOSED),
        Asked::Unavailable => return refusal(head, "team_storage", TEAM_PICTURE),
    };
    let plain = head.clone();
    let unusable = || refusal(plain.clone(), "team_storage", TEAM_PICTURE);
    if !previews::fits(&bytes).is_ok_and(|(format, _, _)| Some(format) == format_of(file)) {
        return unusable();
    }
    let rule = Some(rule_for(&kind));
    head.insert("bytes".into(), json!(bytes.len()));
    if bytes.len() <= PICTURE_MAX_BYTES {
        head.insert("mime_type".into(), json!(mime));
        let image: Image = (base64(&bytes), mime);
        return Ok((Value::Object(head), 1, Some(image), rule));
    }
    let Ok(Ok(copy)) = catch_unwind(AssertUnwindSafe(|| previews::make(&bytes))) else { return unusable() };
    if copy.len() > PICTURE_MAX_BYTES {
        return unusable();
    }
    head.insert("mime_type".into(), json!("image/jpeg"));
    head.insert("preview".into(), json!(true));
    head.insert("preview_bytes".into(), json!(copy.len()));
    let image: Image = (base64(&copy), "image/jpeg");
    Ok((Value::Object(head), 1, Some(image), rule))
}
