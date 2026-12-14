//! This computer's id for meetings: 16 random bytes made once, shown as a version 4 id and kept in the app-data folder
//! as `device-id.json`. It is made from randomness alone, so it says nothing about the computer or the person, and it
//! is written whole (a temporary file, then a rename) so a stop half way never leaves a broken file.

use std::fs;
use std::path::Path;

use crate::oauth::fill_random;

pub(crate) const DEVICE_ID_FILE: &str = "device-id.json";
const TEMP_FILE: &str = "device-id.json.tmp";
static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Exactly 36 characters: lowercase hex in groups of 8-4-4-4-12, version digit `4`, variant digit `8`, `9`, `a` or `b`.
pub(crate) fn is_device_id(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, &c)| match i {
            8 | 13 | 18 | 23 => c == b'-',
            14 => c == b'4',
            19 => matches!(c, b'8' | b'9' | b'a' | b'b'),
            _ => c.is_ascii_digit() || (b'a'..=b'f').contains(&c),
        })
}

fn new_id() -> Result<String, String> {
    let mut b = [0u8; 16];
    fill_random(&mut b).map_err(|_| "The device id could not be made".to_string())?;
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    Ok(format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32]))
}

fn kept_in(dir: &Path) -> Option<String> {
    let text = fs::read_to_string(dir.join(DEVICE_ID_FILE)).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    v.get("deviceId")?.as_str().filter(|s| is_device_id(s)).map(String::from)
}

/// The id kept in `dir`, or a new one written there. An `Err` is a plain sentence without a path.
pub(crate) fn device_id_in(dir: &Path) -> Result<String, String> {
    // Two Starts can ask at once; one id is made and kept.
    let _one_at_a_time = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(id) = kept_in(dir) {
        return Ok(id);
    }
    let id = new_id()?;
    fs::create_dir_all(dir).map_err(|_| "The app-data folder could not be made".to_string())?;
    let tmp = dir.join(TEMP_FILE);
    let body = serde_json::json!({ "deviceId": id }).to_string();
    fs::write(&tmp, body).map_err(|_| "The device id could not be saved".to_string())?;
    fs::rename(&tmp, dir.join(DEVICE_ID_FILE)).map_err(|_| {
        let _ = fs::remove_file(&tmp);
        "The device id could not be saved".to_string()
    })?;
    Ok(id)
}
