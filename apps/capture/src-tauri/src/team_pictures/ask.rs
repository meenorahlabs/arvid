//! Which photo a request may fetch: a colleague's meeting the team area holds and a photo its record lists. The
//! address comes from the record's own spelling, never from the request.

use std::path::Path;

use base64::Engine;
use tauri::Url;

use super::Code;
use crate::meeting_storage::names::segment_ok;
use crate::meeting_storage::plan::allowed;
use crate::meeting_storage::put::name_url;
use crate::team_area::area::local_folders;
use crate::team_area::area::read_kept;

/// A photo the record lists, with the parts of its address.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wanted {
    pub email: String,
    /// The area's own spelling of the meeting folder.
    pub folder: String,
    /// The email as the storage spells it, from the record.
    pub listed_email: String,
    pub name: String,
    /// The record's md5, base64.
    pub md5: String,
}

fn md5_bytes(b64: &str) -> Option<Vec<u8>> {
    if b64.len() != 24 {
        return None;
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
    (bytes.len() == 16).then_some(bytes)
}

/// The photo `name` of the colleague's meeting `id` (`<email>/<folder>`), when the area holds that meeting and its record
/// lists the photo with a well-formed md5.
pub fn wanted(area: &Path, id: &str, name: &str) -> Result<Wanted, Code> {
    let (email, folder) = id.split_once('/').ok_or(Code::NotFound)?;
    if !segment_ok(email) || !segment_ok(folder) || folder.contains('/') {
        return Err(Code::NotFound);
    }
    if !local_folders(area).iter().any(|(e, f)| e == email && f == folder) {
        return Err(Code::NotFound);
    }
    let kept = read_kept(&area.join(email).join(folder)).ok_or(Code::NotFound)?;
    if !segment_ok(&kept.listed_email) || kept.listed_email.to_lowercase() != email {
        return Err(Code::NotFound);
    }
    if !allowed(name) || !name.starts_with("photo_") {
        return Err(Code::NotFound);
    }
    let md5 = kept.pictures.get(name).filter(|m| md5_bytes(m).is_some()).ok_or(Code::NotFound)?;
    Ok(Wanted { email: email.to_string(), folder: folder.to_string(), listed_email: kept.listed_email.clone(), name: name.to_string(), md5: md5.clone() })
}

/// The photo's address under the storage's base address, built from the record.
pub fn url(base: &str, w: &Wanted) -> Url {
    name_url(base, &format!("{}/{}/{}", w.listed_email, w.folder, w.name))
}

/// The md5's 16 bytes in lower-case hex.
pub fn md5_hex(b64: &str) -> Option<String> {
    Some(md5_bytes(b64)?.iter().map(|b| format!("{b:02x}")).collect())
}
