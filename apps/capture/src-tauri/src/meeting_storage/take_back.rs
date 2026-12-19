//! Take back: a Team meeting its owner made Private is taken out of the company's storage, and a folder that comes
//! back after that is deleted again. These are the only deletes Arvid sends, and only for the owner's own meetings.
//!
//! What may be deleted is only a name the storage's list answer gave, that starts with exactly
//! `<recorded name>/<folder>/` (bytes, no case folding) and whose rest is one segment passing the name rule, for a
//! folder whose local `meeting.json` says exactly one `"private"`. A name is never built from anything else, and the
//! recorded name is the one the local marker holds, never today's. The marker blob goes first, so other computers drop
//! the meeting at once. Every request goes through `request::attempt`; a list answer the reader refuses ends the call
//! with nothing more deleted. Before the first request the local note stops reading as all there and keeps only where
//! the meeting went, who sent it and `meeting.json`, so Team again sends everything. Traces carry fixed words, counts and a safe code, never a name.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use tauri::Url;

use super::list::{self, Page};
use super::names::segment_ok;
use super::own;
use super::plan::{self, Marker, Sent, Uploaded};
use super::put;
use super::request::{self, Requests, Tried};
use super::run::safe_code;
use crate::login::access::{Issued, StorageDenied};
use crate::team::refusal::Answer as Refusal;

/// The most list pages one call reads for one prefix.
pub(crate) const MAX_PAGES: usize = 100;

/// What the app gives a pass over its own meetings: the requests, and the disk it reads.
pub(crate) trait TakeBackIo: Requests {
    async fn get(&self, url: &Url, token: &str, headers: &[(&'static str, String)]) -> (Option<u16>, Option<String>, Vec<u8>);
    async fn delete(&self, url: &Url, token: &str, headers: &[(&'static str, String)]) -> (Option<u16>, Option<String>);
    /// The storage this pass was made ready with: the account and the container.
    fn place(&self) -> (String, String);
    fn resolve(&self, name: &str) -> Result<PathBuf, String>;
    fn meeting_json(&self, folder: &Path) -> Option<(String, i64)>;
    fn read_marker(&self, folder: &Path) -> Marker;
    fn remove_marker(&self, folder: &Path) -> Result<(), String>;
    /// The meeting's local note written whole, never half.
    fn rewrite_marker(&self, folder: &Path, marker: &Marker) -> Result<(), String>;
}

/// The local note as a take back leaves it before the first request: where the meeting went and who sent it are kept,
/// `sent` is gone, and only `meeting.json` is named, with no md5, so Team again sends everything.
pub(crate) fn taken_back_note(marker: &Marker) -> Marker {
    let mut note = Marker { by: marker.by.clone(), place: marker.place.clone(), ..Marker::default() };
    note.files.insert("meeting.json".into(), Uploaded::default());
    note
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TakeBack {
    Done,
    Waiting,
    Elsewhere,
    Shared,
}

/// A code for a trace, or none: why a call stopped.
type Code = Option<String>;

/// The token a call goes on with, and whether a success was recorded yet.
struct Pass {
    issued: Issued,
    fresh: bool,
    worked: bool,
}

fn denied_code(d: &StorageDenied) -> Code {
    match d {
        StorageDenied::Refused(c) => Some(c.clone()),
        _ => None,
    }
}

/// What one request means for the call: its value, or the code it stopped with. `Worked` is recorded at the first
/// answer that is not a refusal.
fn settle<T>(io: &impl Requests, pass: &mut Pass, tried: Tried<T>) -> Result<T, Code> {
    let mut worked = || {
        if !pass.worked {
            pass.worked = true;
            io.record(Refusal::Worked);
        }
    };
    match tried {
        Tried::Done(v) => {
            worked();
            Ok(v)
        }
        Tried::Failed(c) => {
            worked();
            Err(Some(c))
        }
        Tried::Refused(c) => Err(Some(c)),
        Tried::Gave(c) => Err(c),
        Tried::Denied(d) => Err(denied_code(&d)),
    }
}

/// One list page of `prefix`, read whole by the reader.
async fn list_page(io: &impl TakeBackIo, base: &str, prefix: &str, marker: Option<&str>, pass: &mut Pass) -> Result<Page, Code> {
    let (url, headers) = (put::list_url(base, prefix, marker), put::list_headers());
    let (u, h) = (&url, &headers);
    let send = |token: String| async move { io.get(u, &token, h).await };
    let tried = request::attempt(io, &mut pass.issued, &mut pass.fresh, send, put::classify).await;
    let body = settle(io, pass, tried)?;
    list::read_page(&body).map_err(|e| Some(e.code.to_string()))
}

async fn delete_name(io: &impl TakeBackIo, base: &str, name: &str, pass: &mut Pass) -> Result<(), Code> {
    let (url, headers) = (put::name_url(base, name), put::delete_headers());
    let (u, h) = (&url, &headers);
    let send = |token: String| async move {
        let (status, code) = io.delete(u, &token, h).await;
        (status, code, ())
    };
    let tried = request::attempt(io, &mut pass.issued, &mut pass.fresh, send, put::classify_delete).await;
    settle(io, pass, tried)
}

/// Takes one folder out: the marker blob alone first, then the folder's pages, each page's names deleted before the
/// next page is asked, at most `MAX_PAGES` pages. Answers how many names went and how many were left alone.
async fn clear_folder(io: &impl TakeBackIo, base: &str, who: &str, folder_name: &str, pass: &mut Pass) -> Result<(u32, u32), Code> {
    let prefix = format!("{who}/{folder_name}/");
    let marker_name = format!("{prefix}{}", plan::MARKER);
    let (mut deleted, mut left) = (0u32, 0u32);
    let first = list_page(io, base, &marker_name, None, pass).await?;
    if first.blobs.iter().any(|b| b.name == marker_name) {
        delete_name(io, base, &marker_name, pass).await?;
        deleted += 1;
    }
    let mut from: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let page = list_page(io, base, &prefix, from.as_deref(), pass).await?;
        left += page.encoded_skipped;
        for blob in &page.blobs {
            if blob.name.strip_prefix(prefix.as_str()).is_some_and(segment_ok) {
                delete_name(io, base, &blob.name, pass).await?;
                deleted += 1;
            } else {
                left += 1;
            }
        }
        match page.next.filter(|n| !n.is_empty()) {
            Some(next) => from = Some(next),
            None => return Ok((deleted, left)),
        }
    }
    Err(Some("more".into()))
}

fn trace_waiting(io: &impl Requests, code: &Code) {
    match code {
        Some(c) => io.trace(&format!("take back: waiting ({})", safe_code(c))),
        None => io.trace("take back: waiting"),
    }
}

/// Takes the folder `folder_name` out of the storage its marker names, then removes the local marker.
pub(crate) async fn take_back(io: &impl TakeBackIo, base: &str, folder_name: &str) -> TakeBack {
    let Ok(folder) = io.resolve(folder_name) else {
        io.trace("take back: nothing sent");
        return TakeBack::Done;
    };
    let marker = io.read_marker(&folder);
    let place = match marker.sent_to() {
        Sent::Nothing => {
            io.trace("take back: nothing sent");
            return TakeBack::Done;
        }
        sent => sent,
    };
    if !io.meeting_json(&folder).is_some_and(|(text, _)| plan::kept_private(&text)) {
        io.trace("take back: shared");
        return TakeBack::Shared;
    }
    let (account, container) = io.place();
    let who = match place {
        Sent::To(p) if p.account == account && p.container == container && segment_ok(&p.sent_under) && segment_ok(folder_name) => p.sent_under,
        _ => {
            io.trace("take back: elsewhere");
            return TakeBack::Elsewhere;
        }
    };
    let (issued, fresh) = match request::first_token(io).await {
        Ok(first) => first,
        Err(d) => {
            trace_waiting(io, &denied_code(&d));
            return TakeBack::Waiting;
        }
    };
    if io.rewrite_marker(&folder, &taken_back_note(&marker)).is_err() {
        trace_waiting(io, &None);
        return TakeBack::Waiting;
    }
    let mut pass = Pass { issued, fresh, worked: false };
    match clear_folder(io, base, &who, folder_name, &mut pass).await {
        Ok((deleted, left)) => match io.remove_marker(&folder) {
            Ok(()) => {
                io.trace(&format!("take back: done, {deleted} deleted, {left} left"));
                TakeBack::Done
            }
            Err(_) => {
                trace_waiting(io, &None);
                TakeBack::Waiting
            }
        },
        Err(code) => {
            trace_waiting(io, &code);
            TakeBack::Waiting
        }
    }
}

/// Whether this folder is a meeting kept private here whose files went to this storage.
fn is_waiting(io: &impl TakeBackIo, name: &str) -> bool {
    let Ok(folder) = io.resolve(name) else { return false };
    if !io.meeting_json(&folder).is_some_and(|(text, _)| plan::kept_private(&text)) {
        return false;
    }
    let (account, container) = io.place();
    matches!(io.read_marker(&folder).sent_to(), Sent::To(p) if p.account == account && p.container == container)
}

/// How many folders of `names` wait to be taken back: local reads only, no request, no token.
pub(crate) fn waiting(io: &impl TakeBackIo, names: &[String]) -> u32 {
    names.iter().filter(|n| is_waiting(io, n)).count() as u32
}

/// Takes back every folder that waits; answers how many still wait.
pub(crate) async fn finish_waiting(io: &impl TakeBackIo, base: &str, names: Vec<String>) -> u32 {
    let mut names: Vec<String> = names.into_iter().filter(|n| is_waiting(io, n)).collect();
    names.sort();
    let mut still = 0;
    for name in names {
        if take_back(io, base, &name).await == TakeBack::Waiting {
            still += 1;
        }
    }
    still
}

/// The folders of `names` that are kept private here and sent nothing: the only ones that may be deleted again.
fn kept_here(io: &impl TakeBackIo, names: &[String]) -> BTreeSet<String> {
    names
        .iter()
        .filter(|n| segment_ok(n))
        .filter(|n| {
            io.resolve(n).is_ok_and(|f| io.meeting_json(&f).is_some_and(|(t, _)| plan::kept_private(&t)) && io.read_marker(&f).sent_to() == Sent::Nothing)
        })
        .cloned()
        .collect()
}

/// The names a person's meetings may sit under: today's sign-in name, and each name a local marker for this storage
/// recorded.
fn own_names(io: &impl TakeBackIo, names: &[String], today: &str) -> Vec<String> {
    let (account, container) = io.place();
    own::names_of(names.iter().filter_map(|n| io.resolve(n).ok()).map(|f| io.read_marker(&f)), &account, &container, today)
}

/// The folders listed under `<who>/` that are among `candidates`, from at most `MAX_PAGES` pages. An error ends the
/// listing with nothing found.
async fn folders_seen(io: &impl TakeBackIo, base: &str, who: &str, candidates: &BTreeSet<String>, pass: &mut Pass) -> Result<BTreeSet<String>, Code> {
    let prefix = format!("{who}/");
    let mut seen = BTreeSet::new();
    let mut from: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let page = list_page(io, base, &prefix, from.as_deref(), pass).await?;
        for blob in &page.blobs {
            let folder = blob.name.strip_prefix(prefix.as_str()).and_then(|r| r.split_once('/')).map(|(f, _)| f);
            if let Some(f) = folder.filter(|f| candidates.contains(*f)) {
                seen.insert(f.to_string());
            }
        }
        match page.next.filter(|n| !n.is_empty()) {
            Some(next) => from = Some(next),
            None => break,
        }
    }
    Ok(seen)
}

/// Deletes again a folder that came back under the person's own name: only a meeting kept private on this computer
/// with nothing waiting for it. Tells nobody, touches no marker; answers how many folders were cleared.
pub(crate) async fn delete_again(io: &impl TakeBackIo, base: &str, names: Vec<String>) -> u32 {
    let (issued, fresh) = match request::first_token(io).await {
        Ok(first) => first,
        Err(d) => {
            match denied_code(&d) {
                Some(c) => io.trace(&format!("deleted again: not now ({})", safe_code(&c))),
                None => io.trace("deleted again: not now"),
            }
            return 0;
        }
    };
    let candidates = kept_here(io, &names);
    let who_list = own_names(io, &names, &issued.email);
    let mut pass = Pass { issued, fresh, worked: false };
    let mut cleared = 0u32;
    for who in who_list {
        let seen = match folders_seen(io, base, &who, &candidates, &mut pass).await {
            Ok(s) => s,
            Err(_) => continue,
        };
        for folder in seen {
            if let Err(code) = clear_folder(io, base, &who, &folder, &mut pass).await {
                match code {
                    Some(c) => io.trace(&format!("deleted again: not now ({})", safe_code(&c))),
                    None => io.trace("deleted again: not now"),
                }
                return cleared;
            }
            cleared += 1;
        }
    }
    io.trace(&format!("deleted again: {cleared} folders"));
    cleared
}
