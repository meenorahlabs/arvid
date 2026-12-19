//! A listing of the storage, turned into the complete folders of colleagues.

use std::collections::BTreeMap;

use super::names::{split, want, Want};
use crate::meeting_storage::list::Listed;
use crate::meeting_storage::plan::MARKER;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Folder {
    /// Lower case: the folder's name on this computer.
    pub email: String,
    /// As the storage spells it: what the requests name.
    pub listed_email: String,
    pub name: String,
    pub marker_md5: Option<String>,
    pub marker_len: Option<u64>,
    /// By file name: the names `want` takes.
    pub files: BTreeMap<String, Listed>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Seen {
    pub folders: Vec<Folder>,
    pub listed: u32,
    pub skipped: u32,
}

/// `own` are the person's own email names: their folders are never fetched. A folder without its marker is still
/// being sent and is left out. Two spellings of one folder differ only by case and cannot share a disk: both are
/// skipped.
pub(crate) fn fold(blobs: &[Listed], encoded_skipped: u32, own: &[String]) -> Seen {
    let own: Vec<String> = own.iter().map(|o| o.to_lowercase()).collect();
    let listed = blobs.len() as u32 + encoded_skipped;
    let mut skipped = encoded_skipped;
    let mut spellings: BTreeMap<(String, String), Folder> = BTreeMap::new();
    for blob in blobs {
        let Some([email, folder, file]) = split(&blob.name) else {
            skipped += 1;
            continue;
        };
        if own.contains(&email.to_lowercase()) {
            continue;
        }
        let entry = spellings.entry((email.to_string(), folder.to_string())).or_insert_with(|| Folder {
            email: email.to_lowercase(),
            listed_email: email.to_string(),
            name: folder.to_string(),
            marker_md5: None,
            marker_len: None,
            files: BTreeMap::new(),
        });
        if file == MARKER {
            entry.marker_md5 = blob.md5.clone();
            entry.marker_len = blob.len;
            continue;
        }
        match want(file) {
            Want::Take { .. } => {
                entry.files.insert(file.to_string(), blob.clone());
            }
            Want::PassOver => {}
            Want::Skip => skipped += 1,
        }
    }
    let mut groups: BTreeMap<(String, String), Vec<Folder>> = BTreeMap::new();
    for f in spellings.into_values() {
        groups.entry((f.email.clone(), f.name.to_lowercase())).or_default().push(f);
    }
    let mut folders = Vec::new();
    for mut group in groups.into_values() {
        if group.len() > 1 {
            skipped += group.len() as u32;
        } else if let Some(f) = group.pop().filter(|f| f.marker_md5.is_some() || f.marker_len.is_some()) {
            folders.push(f);
        }
    }
    folders.sort_by(|a, b| (&a.email, &a.name).cmp(&(&b.email, &b.name)));
    Seen { folders, listed, skipped }
}
