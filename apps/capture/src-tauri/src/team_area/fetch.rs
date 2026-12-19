//! One pass over the team's storage: it lists the whole container, keeps the team area in step with what the listing
//! holds and leaves one log line. Listing, markers and files go through the uploader's own request loop, so a retry, a
//! fresh token and a refusal mean here what they mean there. A listing that was cut, unreadable or longer than the page
//! cap acts on nothing: nothing is fetched and nothing is removed.

use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use tauri::Url;

use super::area::{self, Fetched};
use super::backup::Runner;
use super::caps::{self, Candidate, Limits};
use super::listing::{self, Folder};
use super::marker::{self, Kept, Theirs, MAX_MARKER_BYTES};
use super::pull::{self, Job, Went};
use crate::login::access::{Issued, StorageDenied};
use crate::meeting_storage::list::{self, MAX_PAGE_BYTES};
use crate::meeting_storage::plan::MARKER;
use crate::meeting_storage::put::classify;
use crate::meeting_storage::put::list_headers;
use crate::meeting_storage::put::list_url;
use crate::meeting_storage::put::name_url;
use crate::meeting_storage::request::{self, Requests, Tried};
use crate::meeting_storage::safe_code;
use crate::team::refusal::Answer as Refusal;

/// What one pass needs of the app: the requests, a read of the storage, the person's own names, and the team state.
pub(crate) trait FetchIo: Requests {
    /// One GET: the status, `x-ms-error-code` and the body read to `max_bytes` plus one byte.
    async fn get(&self, url: &Url, token: &str, headers: &[(&'static str, String)], max_bytes: usize) -> (Option<u16>, Option<String>, Vec<u8>);
    /// The names the person's own meetings sit under in this storage, `today` first.
    fn own(&self, today: &str) -> Vec<String>;
    /// Whether the pass may go on; asked before each file.
    fn still(&self) -> bool;
    /// Whether the team state says access has ended.
    fn ended(&self) -> bool;
    fn now_ms(&self) -> i64;
}

/// Why a pass runs; the words are the log's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Why {
    Start,
    Timer,
    TakeBack,
    Meetings,
}

impl Why {
    pub(crate) fn word(self) -> &'static str {
        match self {
            Why::Start => "start",
            Why::Timer => "timer",
            Why::TakeBack => "take_back",
            Why::Meetings => "meetings",
        }
    }

    pub(crate) fn of(s: &str) -> Option<Why> {
        [Why::Start, Why::Timer, Why::TakeBack, Why::Meetings].into_iter().find(|w| w.word() == s)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Counts {
    pub listed: u32,
    pub fetched: u32,
    pub removed: u32,
    pub skipped: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Passed {
    pub counts: Counts,
    /// A code made of letters and digits, or one of the fetch's own words.
    pub error: Option<String>,
    pub changed: bool,
    pub wiped: bool,
}

/// The token a pass goes on with, and whether a success was recorded yet.
pub(crate) struct Link {
    issued: Issued,
    fresh: bool,
    worked: bool,
}

/// What one request gave: the bytes, a failure of this request alone, or a stop of the whole pass (the code).
pub(crate) enum Ask {
    Got(Vec<u8>),
    Failed(String),
    Stop(String),
}

fn denied_code(d: &StorageDenied) -> String {
    match d {
        StorageDenied::Refused(c) => safe_code(c),
        _ => "token".to_string(),
    }
}

/// One GET through the shared request loop. `list` picks the table of a list page, where a 404 is a refusal; for a
/// blob a 404 only means that one blob is gone. `Worked` is recorded at the first answer that is not a refusal.
pub(crate) async fn ask(io: &impl FetchIo, link: &mut Link, url: &Url, max_bytes: usize, list: bool) -> Ask {
    let headers = list_headers();
    let (u, h) = (url, &headers);
    let send = |token: String| async move { io.get(u, &token, h, max_bytes).await };
    let tried = if list {
        request::attempt(io, &mut link.issued, &mut link.fresh, send, classify).await
    } else {
        let gone: fn(Option<u16>, Option<&str>, bool) -> _ =
            |s, c, f| if s == Some(404) && c == Some("BlobNotFound") { classify(Some(400), c, f) } else { classify(s, c, f) };
        request::attempt(io, &mut link.issued, &mut link.fresh, send, gone).await
    };
    let mut worked = || {
        if !link.worked {
            link.worked = true;
            io.record(Refusal::Worked);
        }
    };
    match tried {
        Tried::Done(body) => {
            worked();
            Ask::Got(body)
        }
        Tried::Failed(c) => {
            worked();
            Ask::Failed(safe_code(&c))
        }
        Tried::Refused(c) => Ask::Stop(safe_code(&c)),
        Tried::Gave(c) => Ask::Stop(c.map_or_else(|| "network".to_string(), |c| safe_code(&c))),
        Tried::Denied(d) => Ask::Stop(denied_code(&d)),
    }
}

/// Every listed blob, from at most `limits.pages` pages, and how many encoded names were passed over.
async fn whole_listing(io: &impl FetchIo, base: &str, limits: &Limits, link: &mut Link) -> Result<(Vec<list::Listed>, u32), String> {
    let (mut blobs, mut encoded, mut from) = (Vec::new(), 0, None::<String>);
    for _ in 0..limits.pages {
        let url = list_url(base, "", from.as_deref());
        let body = match ask(io, link, &url, MAX_PAGE_BYTES, true).await {
            Ask::Got(b) => b,
            Ask::Failed(c) | Ask::Stop(c) => return Err(c),
        };
        let page = list::read_page(&body).map_err(|e| e.code.to_string())?;
        blobs.extend(page.blobs);
        encoded += page.encoded_skipped;
        match page.next.filter(|n| !n.is_empty()) {
            Some(next) => from = Some(next),
            None => return Ok((blobs, encoded)),
        }
    }
    Err("more".to_string())
}

/// A folder read this pass: its marker was fetched and agrees with the listing.
struct Read<'a> {
    folder: &'a Folder,
    theirs: Theirs,
    record: Option<&'a Kept>,
    start: i64,
}

/// A marker is fetched and read; `None` when it cannot be used (too large, unreadable, or it names a taken file the
/// listing does not hold or holds with another md5). `Err` ends the pass.
async fn read_marker(io: &impl FetchIo, link: &mut Link, base: &str, f: &Folder) -> Result<Option<Theirs>, String> {
    if !io.still() {
        return Err("stopped".to_string());
    }
    if f.marker_len.is_some_and(|n| n > MAX_MARKER_BYTES as u64) {
        return Ok(None);
    }
    let url = name_url(base, &format!("{}/{}/{MARKER}", f.listed_email, f.name));
    let bytes = match ask(io, link, &url, MAX_MARKER_BYTES, false).await {
        Ask::Got(b) => b,
        Ask::Failed(_) => return Ok(None),
        Ask::Stop(c) => return Err(c),
    };
    let Some(theirs) = marker::read_theirs(&bytes) else { return Ok(None) };
    let agrees = theirs.files.iter().filter(|(n, _)| pull::cap_of(n).is_some()).all(|(n, md5)| f.files.get(n).is_some_and(|l| l.md5.as_deref() == Some(md5.as_str())));
    Ok(agrees.then_some(theirs))
}

fn wipe(io: &impl FetchIo, area: &Path) -> bool {
    let gone = matches!(area::remove_area(area), Ok(true));
    if gone {
        io.trace("team: area removed why=access_ended");
    }
    gone
}

/// One pass. Nothing is written for a pass that stops before its listing is whole.
pub(crate) async fn pass(io: &impl FetchIo, runner: &impl Runner, base: &str, area: &Path, limits: &Limits, why: Why) -> Passed {
    let t0 = io.now_ms();
    let mut counts = Counts::default();
    let mut wiped = io.ended() && wipe(io, area);
    let error = match work(io, runner, base, area, limits, &mut counts).await {
        Ok(()) => {
            let ms = (io.now_ms() - t0).max(0);
            io.trace(&format!("team: fetch why={} listed={} fetched={} removed={} skipped={} ms={ms}", why.word(), counts.listed, counts.fetched, counts.removed, counts.skipped));
            None
        }
        Err(code) => {
            wiped |= io.ended() && wipe(io, area);
            io.trace(&format!("team: fetch why={} error={code}", why.word()));
            Some(code)
        }
    };
    Passed { counts, error, changed: counts.fetched > 0 || counts.removed > 0 || wiped, wiped }
}

async fn work(io: &impl FetchIo, runner: &impl Runner, base: &str, area: &Path, limits: &Limits, counts: &mut Counts) -> Result<(), String> {
    let (issued, fresh) = request::first_token(io).await.map_err(|d| denied_code(&d))?;
    let mut link = Link { issued, fresh, worked: false };
    let (blobs, encoded) = whole_listing(io, base, limits, &mut link).await?;
    let seen = listing::fold(&blobs, encoded, &io.own(&link.issued.email));
    counts.listed = seen.listed;
    counts.skipped = seen.skipped;

    if area::prepare(area, runner).map_err(|_| "area".to_string())?.is_some() {
        io.trace("team: area backup_exclusion=failed");
    }
    area::clear_parts(area);
    area::clear_cut_writes(area);
    let local: BTreeMap<(String, String), Option<Kept>> =
        area::local_folders(area).into_iter().map(|k| (area::read_kept(&area.join(&k.0).join(&k.1)), k)).map(|(r, k)| (k, r)).collect();

    // Which folders fit, which are unchanged, and which are to be read.
    let mut cands: Vec<Candidate> = Vec::new();
    let mut changed: Vec<(&Folder, u64)> = Vec::new();
    for f in &seen.folders {
        let bytes = f.marker_len.unwrap_or(0) + f.files.iter().filter_map(|(n, l)| l.len.filter(|len| pull::cap_of(n).is_some_and(|cap| *len <= cap))).sum::<u64>();
        if bytes > limits.folder_bytes {
            counts.skipped += 1;
            continue;
        }
        let key = (f.email.clone(), f.name.clone());
        let record = local.get(&key).and_then(|r| r.as_ref());
        if record.is_some_and(|r| f.marker_md5.as_deref() == Some(r.marker.as_str()) && r.listed_email == f.listed_email) {
            cands.push(Candidate { start: record.and_then(|r| r.started).unwrap_or(0), key, bytes });
        } else {
            changed.push((f, bytes));
        }
    }
    let keys: Vec<(String, String)> = changed.iter().map(|(f, _)| (f.email.clone(), f.name.clone())).collect();
    let order = caps::to_read(&keys, limits);
    let mut reads: Vec<Read> = Vec::new();
    for key in &order {
        let Some((f, bytes)) = changed.iter().find(|(f, _)| (&f.email, &f.name) == (&key.0, &key.1)) else { continue };
        let record = local.get(key).and_then(|r| r.as_ref());
        if area::held_as_another(area, &f.email, &f.name) {
            counts.skipped += 1;
            continue;
        }
        match read_marker(io, &mut link, base, f).await? {
            Some(theirs) => {
                let start = record.and_then(|r| r.started).or(theirs.at).unwrap_or(0);
                cands.push(Candidate { key: key.clone(), start, bytes: *bytes });
                reads.push(Read { folder: f, theirs, record, start });
            }
            None => {
                counts.skipped += 1;
                if local.contains_key(key) {
                    cands.push(Candidate { key: key.clone(), start: record.and_then(|r| r.started).unwrap_or(0), bytes: *bytes });
                }
            }
        }
    }
    // A folder left for the next pass keeps the copy that is here, ranked by its record.
    for (f, bytes) in &changed {
        let key = (f.email.clone(), f.name.clone());
        if !order.contains(&key) && local.contains_key(&key) {
            cands.push(Candidate { start: local[&key].as_ref().and_then(|r| r.started).unwrap_or(0), key, bytes: *bytes });
        }
    }

    let (kept, full) = caps::keep(&cands, limits);
    for key in local.keys().filter(|k| !kept.contains(*k)) {
        if area::remove_folder(area, &key.0, &key.1).is_ok() {
            counts.removed += 1;
        }
    }

    let kept: &BTreeSet<(String, String)> = &kept;
    reads.retain(|r| kept.contains(&(r.folder.email.clone(), r.folder.name.clone())));
    reads.sort_by(|a, b| (Reverse(a.start), &a.folder.email, &a.folder.name).cmp(&(Reverse(b.start), &b.folder.email, &b.folder.name)));
    for r in &reads {
        match pull::folder(io, &mut link, base, area, &Job { folder: r.folder, theirs: &r.theirs, record: r.record }, counts).await {
            Went::On => {}
            Went::Stopped => return Err("stopped".to_string()),
            Went::Stop(code) => return Err(code),
        }
    }
    let _ = area::write_fetched(area, Fetched { at: io.now_ms(), full });
    Ok(())
}
