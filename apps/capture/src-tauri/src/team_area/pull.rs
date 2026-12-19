//! One folder's files, fetched into place. A new folder is built in its `.part` and appears whole; a changed folder gets
//! each changed file written whole in place and loses the files its marker no longer names. Only the names `want`
//! takes are ever asked for, each to its own cap, and each body must match the md5 the marker gives.

use std::collections::BTreeMap;
use std::path::Path;

use base64::Engine;
use md5::{Digest, Md5};

use super::area;
use super::fetch::{ask, Ask, Counts, FetchIo, Link};
use super::listing::Folder;
use super::marker::{Kept, Theirs};
use super::names::{want, Want};
use crate::meeting_storage::names::segment_ok;
use crate::meeting_storage::put::name_url;

/// A folder to pull: what the listing holds, what its marker says, and the record this computer has of it, if any.
pub(crate) struct Job<'a> {
    pub folder: &'a Folder,
    pub theirs: &'a Theirs,
    pub record: Option<&'a Kept>,
}

/// How the folder ended for the pass: it goes on, it was told to stop, or the request loop stopped it (the code).
pub(crate) enum Went {
    On,
    Stopped,
    Stop(String),
}

/// The most bytes a file of this name may have, when it is taken at all.
pub(crate) fn cap_of(name: &str) -> Option<u64> {
    match want(name) {
        Want::Take { cap } => Some(cap),
        Want::PassOver | Want::Skip => None,
    }
}

fn md5_of(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(Md5::digest(bytes))
}

/// Pulls one folder. What went wrong with this folder alone is counted as skipped; the pass goes on.
pub(crate) async fn folder(io: &impl FetchIo, link: &mut Link, base: &str, area: &Path, job: &Job<'_>, counts: &mut Counts) -> Went {
    let f = job.folder;
    let new = job.record.is_none();
    let dir = if new { area::part_of(area, &f.email, &f.name) } else { area.join(&f.email).join(&f.name) };
    let abandon = || {
        if new {
            let _ = std::fs::remove_dir_all(area::part_of(area, &f.email, &f.name));
        }
    };
    if new {
        if area::held_as_another(area, &f.email, &f.name) {
            counts.skipped += 1;
            return Went::On;
        }
        let _ = std::fs::remove_dir_all(&dir);
        if std::fs::create_dir_all(&dir).is_err() {
            counts.skipped += 1;
            return Went::On;
        }
    }
    let mut files: BTreeMap<String, String> = BTreeMap::new();
    let mut written = 0u32;
    let mut whole = true;
    for (name, md5) in &job.theirs.files {
        let (Some(cap), Some(listed)) = (cap_of(name), f.files.get(name)) else { continue };
        if listed.len.unwrap_or(u64::MAX) > cap {
            counts.skipped += 1;
            continue;
        }
        let in_place = std::fs::symlink_metadata(dir.join(name)).is_ok_and(|m| m.is_file());
        if in_place && job.record.is_some_and(|r| r.files.get(name) == Some(md5)) {
            files.insert(name.clone(), md5.clone());
            continue;
        }
        if !io.still() {
            abandon();
            return Went::Stopped;
        }
        let url = name_url(base, &format!("{}/{}/{}", f.listed_email, f.name, name));
        let body = match ask(io, link, &url, cap as usize, false).await {
            Ask::Got(b) => b,
            Ask::Failed(_) => {
                whole = false;
                break;
            }
            Ask::Stop(code) => {
                abandon();
                return Went::Stop(code);
            }
        };
        if body.len() as u64 > cap {
            counts.skipped += 1;
            continue;
        }
        if md5_of(&body) != *md5 || area::write_file(&dir, name, &body).is_err() {
            whole = false;
            break;
        }
        files.insert(name.clone(), md5.clone());
        written += 1;
    }
    if whole && !finish(area, job, &dir, files) {
        whole = false;
    }
    if !whole {
        counts.skipped += 1;
        abandon();
    }
    if whole || !new {
        counts.fetched += written;
    }
    Went::On
}

/// Removes what the marker no longer names, writes the folder's record and, for a new folder, puts it in place.
fn finish(area: &Path, job: &Job<'_>, dir: &Path, files: BTreeMap<String, String>) -> bool {
    let f = job.folder;
    if let Some(record) = job.record {
        for gone in record.files.keys().filter(|n| !files.contains_key(*n) && segment_ok(n) && cap_of(n).is_some()) {
            let _ = std::fs::remove_file(dir.join(gone));
        }
    }
    let meeting = std::fs::read(dir.join("meeting.json")).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    let kept = Kept {
        marker: f.marker_md5.clone().unwrap_or_default(),
        listed_email: f.listed_email.clone(),
        name: job.theirs.name.clone(),
        started: Some(crate::meeting_storage::plan::started_at(&meeting, job.theirs.at.unwrap_or(0))),
        files,
        pictures: super::marker::pictures_of(job.theirs),
    };
    area::write_kept(dir, &kept).is_ok() && (job.record.is_some() || area::commit(area, &f.email, &f.name).is_ok())
}
