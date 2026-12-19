//! One pass of the fetch over a fake storage. The fake answers List Blobs with the storage's own answer text, a page
//! at a time, paged by name as the storage pages, serves each blob's bytes read to the asked bound plus one byte,
//! records every request, keeps the team state by the team's own refusal rules and a fake clock, and never waits:
//! waits are recorded. The team area is a temporary folder. Made-up names only. Wired from `lib.rs` as
//! `#[cfg(test)] mod team_area_fetch_tests;`.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use base64::Engine;
use md5::{Digest, Md5};
use tauri::async_runtime::block_on;
use tauri::Url;

use crate::login::access::{Issued, StorageDenied};
use crate::meeting_storage::list::MAX_PAGE_BYTES;
use crate::meeting_storage::put::name_url;
use crate::meeting_storage::request::Requests;
use crate::team::refusal::{after, Answer as Refusal, Case, Record};
use crate::team_area::area::{self, Fetched};
use crate::team_area::backup::Runner;
use crate::team_area::caps::{Limits, LIMITS};
use crate::team_area::fetch::{pass, Counts, FetchIo, Passed, Why};
use crate::team_area::marker::MAX_MARKER_BYTES;
use crate::team_area::names::MAX_TEXT_BYTES;

const BASE: &str = "https://acmearvidmeetings.blob.core.windows.net/meetings/";
const ME: &str = "nina@example.com";
const KARI: &str = "kari@example.com";
const OLA: &str = "ola@example.com";
const F: &str = "hinge-review_2026-11-20_101500";
const G: &str = "standup_2026-11-21_090000";
const H: &str = "lies_2026-11-22_090000";
const AT: &str = "2026-11-20T10:31:00Z";
const HOUR: i64 = 3_600_000;
const MEETING: &[u8] = br#"{"recordedBy":"arvid-open","visibility":"team","startedAt":"2026-11-20T10:15:00Z"}"#;

fn md5(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(Md5::digest(bytes))
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// A colleague's marker as the uploader writes it: each file's md5 and upload time, `by`, and `where` (any member
/// could write either).
fn marker_for(files: &[(&str, &[u8])], at: &str, name: &str, sent_under: &str) -> Vec<u8> {
    let entries: Vec<String> = files.iter().map(|(n, b)| format!(r#""{n}":{{"md5B64":"{}","uploadedAt":"{at}"}}"#, md5(b))).collect();
    format!(
        r#"{{"files":{{{}}},"sent":"x","by":{{"email":"{sent_under}","name":"{name}"}},"where":{{"account":"acmearvidmeetings","container":"meetings","sentUnder":"{sent_under}"}}}}"#,
        entries.join(",")
    )
    .into_bytes()
}

fn meeting_at(start: &str) -> Vec<u8> {
    format!(r#"{{"recordedBy":"arvid-open","visibility":"team","startedAt":"{start}"}}"#).into_bytes()
}

struct NoBackup;

impl Runner for NoBackup {
    fn run(&self, _program: &str, _args: &[std::ffi::OsString]) -> bool {
        true
    }
}

type Status = (Option<u16>, Option<String>);

struct Store {
    /// The container: every blob's name and bytes.
    blobs: RefCell<BTreeMap<String, Vec<u8>>>,
    /// What the listing says in place of a blob's own md5 or length.
    md5_over: RefCell<HashMap<String, String>>,
    len_over: RefCell<HashMap<String, u64>>,
    /// More `<Blob>` elements, as raw text, on the first page.
    extra: RefCell<String>,
    /// List answers given in place of the real one, with a 200.
    bodies: RefCell<VecDeque<Vec<u8>>>,
    page_size: Cell<usize>,
    /// Scripted answers before the real one: "list", or a blob's name.
    answers: RefCell<HashMap<String, VecDeque<Status>>>,
    /// ("list", prefix, bound) or ("get", name, bound) of every request.
    requests: RefCell<Vec<(String, String, usize)>>,
    tokens: RefCell<VecDeque<Result<Issued, StorageDenied>>>,
    token_calls: RefCell<Vec<bool>>,
    rec: RefCell<Record>,
    clock: Cell<i64>,
    sleeps: RefCell<Vec<Duration>>,
    traces: RefCell<Vec<String>>,
    /// How many files the pass may ask for before it is told to stop.
    still_for: Cell<Option<usize>>,
    file_gets: Cell<usize>,
    /// Set while a removal waits for the pass lock, as `AreaState::stop` is: `still()` reads it.
    stop: AtomicBool,
    /// The person's own events folder, for their own names.
    events: Option<PathBuf>,
}

impl Store {
    fn new() -> Self {
        Self::with_events(None)
    }
    fn with_events(events: Option<PathBuf>) -> Self {
        Store {
            blobs: RefCell::new(BTreeMap::new()),
            md5_over: RefCell::new(HashMap::new()),
            len_over: RefCell::new(HashMap::new()),
            extra: RefCell::new(String::new()),
            bodies: RefCell::new(VecDeque::new()),
            page_size: Cell::new(5_000),
            answers: RefCell::new(HashMap::new()),
            requests: RefCell::new(vec![]),
            tokens: RefCell::new(VecDeque::new()),
            token_calls: RefCell::new(vec![]),
            rec: RefCell::new(Record::default()),
            clock: Cell::new(1_795_170_700_000),
            sleeps: RefCell::new(vec![]),
            traces: RefCell::new(vec![]),
            still_for: Cell::new(None),
            file_gets: Cell::new(0),
            stop: AtomicBool::new(false),
            events,
        }
    }
    /// A folder as the uploader leaves it: its files, then its marker, sent under `who`.
    fn meeting(&self, who: &str, folder: &str, files: &[(&str, &[u8])], at: &str, name: &str) {
        let mut b = self.blobs.borrow_mut();
        for (n, bytes) in files {
            b.insert(format!("{who}/{folder}/{n}"), bytes.to_vec());
        }
        b.insert(format!("{who}/{folder}/storage-sync.json"), marker_for(files, at, name, who));
    }
    fn answer(&self, key: &str, a: &[(Option<u16>, Option<&str>)]) {
        self.answers.borrow_mut().insert(key.into(), a.iter().map(|(s, c)| (*s, c.map(String::from))).collect());
    }
    fn scripted(&self, key: &str) -> Option<Status> {
        self.answers.borrow_mut().get_mut(key).and_then(|q| q.pop_front())
    }
    fn page(&self, prefix: &str, from: Option<String>) -> Vec<u8> {
        let blobs = self.blobs.borrow();
        let rest: Vec<&String> = blobs.keys().filter(|b| b.starts_with(prefix) && from.as_deref().map_or(true, |m| b.as_str() >= m)).collect();
        let size = self.page_size.get();
        let next = rest.get(size).map_or_else(|| "<NextMarker />".to_string(), |n| format!("<NextMarker>{}</NextMarker>", esc(n)));
        let listed: String = rest
            .iter()
            .take(size)
            .map(|n| {
                let md5 = self.md5_over.borrow().get(*n).cloned().unwrap_or_else(|| md5(&blobs[*n]));
                let len = self.len_over.borrow().get(*n).copied().unwrap_or(blobs[*n].len() as u64);
                format!("<Blob><Name>{}</Name><Properties><Content-Length>{len}</Content-Length><Content-MD5>{md5}</Content-MD5></Properties><OrMetadata /></Blob>", esc(n))
            })
            .collect();
        let extra = if from.is_none() { self.extra.borrow().clone() } else { String::new() };
        format!(
            r#"<?xml version="1.0" encoding="utf-8"?><EnumerationResults ServiceEndpoint="https://acmearvidmeetings.blob.core.windows.net/" ContainerName="meetings"><Prefix>{}</Prefix><Blobs>{listed}{extra}</Blobs>{next}</EnumerationResults>"#,
            esc(prefix)
        )
        .into_bytes()
    }
    fn gets(&self) -> Vec<String> {
        self.requests.borrow().iter().filter(|r| r.0 == "get").map(|r| r.1.clone()).collect()
    }
    fn lists(&self) -> usize {
        self.requests.borrow().iter().filter(|r| r.0 == "list").count()
    }
    fn forget(&self) {
        self.requests.borrow_mut().clear();
        self.traces.borrow_mut().clear();
        self.token_calls.borrow_mut().clear();
        self.sleeps.borrow_mut().clear();
    }
    fn run(&self, area: &Path, why: Why) -> Passed {
        self.run_with(area, &LIMITS, why)
    }
    fn run_with(&self, area: &Path, limits: &Limits, why: Why) -> Passed {
        block_on(pass(self, &NoBackup, BASE, area, limits, why))
    }
}

impl Requests for Store {
    fn refused_before(&self) -> bool {
        self.rec.borrow().case.is_some()
    }
    fn record(&self, answer: Refusal) {
        let next = after(self.rec.borrow().clone(), answer, self.clock.get());
        *self.rec.borrow_mut() = next;
    }
    async fn token(&self, force: bool) -> Result<Issued, StorageDenied> {
        self.token_calls.borrow_mut().push(force);
        self.tokens.borrow_mut().pop_front().unwrap_or_else(|| Ok(Issued { token: "tok".into(), email: ME.into(), session: 1 }))
    }
    async fn sleep(&self, d: Duration) {
        self.sleeps.borrow_mut().push(d);
    }
    fn trace(&self, line: &str) {
        self.traces.borrow_mut().push(line.to_string());
    }
}

impl FetchIo for Store {
    async fn get(&self, url: &Url, _token: &str, headers: &[(&'static str, String)], max_bytes: usize) -> (Option<u16>, Option<String>, Vec<u8>) {
        assert_eq!(headers, &[("x-ms-version", "2021-12-02".to_string())][..], "the version only; the sender adds the bearer and the date");
        let q: HashMap<String, String> = url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        if q.get("comp").map(String::as_str) == Some("list") {
            assert_eq!(q.get("restype").map(String::as_str), Some("container"));
            let prefix = q.get("prefix").cloned().unwrap_or_default();
            self.requests.borrow_mut().push(("list".into(), prefix.clone(), max_bytes));
            if let Some((s, c)) = self.scripted("list") {
                return (s, c, Vec::new());
            }
            if let Some(body) = self.bodies.borrow_mut().pop_front() {
                return (Some(200), None, body);
            }
            return (Some(200), None, self.page(&prefix, q.get("marker").cloned()));
        }
        let name = self.blobs.borrow().keys().find(|n| name_url(BASE, n) == *url).cloned();
        let Some(name) = name else {
            self.requests.borrow_mut().push(("get".into(), url.path().to_string(), max_bytes));
            return (Some(404), Some("BlobNotFound".into()), Vec::new());
        };
        self.requests.borrow_mut().push(("get".into(), name.clone(), max_bytes));
        if !name.ends_with("/storage-sync.json") {
            self.file_gets.set(self.file_gets.get() + 1);
            // A file's request takes a moment: other work, such as a removal being asked, runs in between.
            tokio::task::yield_now().await;
        }
        if let Some((s, c)) = self.scripted(&name) {
            return (s, c, Vec::new());
        }
        let body: Vec<u8> = self.blobs.borrow()[&name].iter().take(max_bytes + 1).copied().collect();
        (Some(200), None, body)
    }
    fn own(&self, today: &str) -> Vec<String> {
        match &self.events {
            Some(events) => crate::meeting_storage::own_names_here(events, "acmearvidmeetings", "meetings", today),
            None => vec![today.to_string()],
        }
    }
    fn still(&self) -> bool {
        !self.stop.load(Ordering::SeqCst) && self.still_for.get().map_or(true, |n| self.file_gets.get() < n)
    }
    fn ended(&self) -> bool {
        self.rec.borrow().case == Some(Case::AccessEnded)
    }
    fn now_ms(&self) -> i64 {
        self.clock.get()
    }
}

/// Kari's Team meeting, complete.
fn kari(s: &Store) {
    s.meeting(KARI, F, &[("meeting.json", MEETING), ("notes.txt", b"notes"), ("transcript.txt", b"words")], AT, "Kari Nordmann");
}

/// A team area after one good pass over Kari's meeting, with the requests forgotten.
fn connected() -> (tempfile::TempDir, PathBuf, Store) {
    let tmp = tempfile::tempdir().unwrap();
    let area = tmp.path().join("team");
    let s = Store::new();
    kari(&s);
    assert_eq!(s.run(&area, Why::Start).error, None);
    s.forget();
    (tmp, area, s)
}

/// Every path under `dir`, relative, with `/`, sorted; a link is listed, never followed.
fn tree(dir: &Path) -> Vec<String> {
    fn walk(root: &Path, d: &Path, out: &mut Vec<String>) {
        for e in std::fs::read_dir(d).unwrap() {
            let p = e.unwrap().path();
            out.push(p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/"));
            if std::fs::symlink_metadata(&p).unwrap().is_dir() {
                walk(root, &p, out);
            }
        }
    }
    let mut out = vec![];
    if dir.is_dir() {
        walk(dir, dir, &mut out);
    }
    out.sort();
    out
}

fn snapshot(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    tree(dir).into_iter().filter(|p| dir.join(p).is_file()).map(|p| (p.clone(), std::fs::read(dir.join(&p)).unwrap())).collect()
}

/// A file's own code, without its tests.
fn prod(src: &'static str) -> &'static str {
    src.split_once(concat!("#[cfg(test)]\n", "mod tests {")).map_or(src, |(p, _)| p)
}

/// The only lines the fetch writes: one per pass, a removal of the whole area, a failed backup exclusion.
fn form_ok(line: &str) -> bool {
    if let Some(why) = line.strip_prefix("team: area removed why=") {
        return ["access_ended", "off", "not_connected", "index_off", "disconnect"].contains(&why);
    }
    if line == "team: area backup_exclusion=failed" {
        return true;
    }
    let Some(rest) = line.strip_prefix("team: fetch why=") else { return false };
    let Some((why, rest)) = rest.split_once(' ') else { return false };
    if !["start", "timer", "take_back", "meetings"].contains(&why) {
        return false;
    }
    if let Some(code) = rest.strip_prefix("error=") {
        let word = !code.is_empty() && code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
        let http = code.strip_prefix("HTTP ").is_some_and(|d| d.len() == 3 && d.bytes().all(|b| b.is_ascii_digit()));
        return word || http;
    }
    let parts: Vec<&str> = rest.split(' ').collect();
    parts.len() == 5
        && ["listed=", "fetched=", "removed=", "skipped=", "ms="]
            .iter()
            .zip(&parts)
            .all(|(k, p)| p.strip_prefix(k).is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit())))
}

#[test]
fn a_pass_fetches_the_complete_folders_of_colleagues_with_their_record_and_nothing_else() {
    let tmp = tempfile::tempdir().unwrap();
    let area = tmp.path().join("team");
    let s = Store::new();
    kari(&s);
    // Still being sent: no marker yet.
    s.blobs.borrow_mut().insert(format!("{OLA}/{G}/meeting.json"), MEETING.to_vec());
    // The person's own meeting: it is in their own events folder already.
    s.meeting(ME, "mine_2026-11-19_090000", &[("meeting.json", MEETING)], "2026-11-19T09:30:00Z", "Nina");
    let p = s.run(&area, Why::Start);
    assert_eq!(p, Passed { counts: Counts { listed: 7, fetched: 3, removed: 0, skipped: 0 }, error: None, changed: true, wiped: false });
    let k = area.join(KARI).join(F);
    assert_eq!(std::fs::read(k.join("meeting.json")).unwrap(), MEETING);
    assert_eq!(std::fs::read(k.join("notes.txt")).unwrap(), b"notes");
    assert_eq!(std::fs::read(k.join("transcript.txt")).unwrap(), b"words");
    let kept = area::read_kept(&k).expect("the folder's record");
    assert_eq!(kept.marker, md5(&s.blobs.borrow()[&format!("{KARI}/{F}/storage-sync.json")]));
    assert_eq!(kept.name.as_deref(), Some("Kari Nordmann"));
    assert_eq!(kept.started, Some(1_795_169_700), "meeting.json's start time");
    assert_eq!(kept.files.keys().map(String::as_str).collect::<Vec<_>>(), ["meeting.json", "notes.txt", "transcript.txt"]);
    assert_eq!(kept.files["notes.txt"], md5(b"notes"));
    let rel = format!("{KARI}/{F}");
    let mut whole = vec![".fetched.json".to_string(), KARI.to_string(), rel.clone()];
    whole.extend(["meeting.json", "notes.txt", "team-copy.json", "transcript.txt"].map(|n| format!("{rel}/{n}")));
    assert_eq!(tree(&area), whole, "the files, their record and the last-fetched file; nothing else");
    assert_eq!(area::read_fetched(&area), Some(Fetched { at: 1_795_170_700_000, full: false }));
    assert_eq!(*s.traces.borrow(), ["team: fetch why=start listed=7 fetched=3 removed=0 skipped=0 ms=0"]);
    // One list of the whole container, then the marker, then each file, each read with its own bound.
    let req = s.requests.borrow().clone();
    assert_eq!(req[0], ("list".to_string(), String::new(), MAX_PAGE_BYTES));
    assert_eq!(req[1], ("get".to_string(), format!("{KARI}/{F}/storage-sync.json"), MAX_MARKER_BYTES));
    assert_eq!(req.len(), 5);
    assert!(req[2..].iter().all(|r| r.0 == "get" && r.2 == MAX_TEXT_BYTES as usize), "{req:?}");
}

#[test]
fn an_unchanged_folder_asks_only_the_list_and_a_changed_file_is_fetched_alone() {
    let (_tmp, area, s) = connected();
    let p = s.run(&area, Why::Timer);
    assert_eq!((p.counts, p.changed), (Counts { listed: 4, fetched: 0, removed: 0, skipped: 0 }, false), "nothing changed: the index is not asked");
    assert!(s.gets().is_empty());
    // Kari edits her notes: the file and the marker change together.
    s.meeting(KARI, F, &[("meeting.json", MEETING), ("notes.txt", b"notes, edited"), ("transcript.txt", b"words")], "2026-11-20T11:00:00Z", "Kari Nordmann");
    s.forget();
    let p = s.run(&area, Why::Timer);
    assert_eq!((p.counts.fetched, p.changed), (1, true));
    assert_eq!(s.gets(), [format!("{KARI}/{F}/storage-sync.json"), format!("{KARI}/{F}/notes.txt")]);
    assert_eq!(std::fs::read(area.join(KARI).join(F).join("notes.txt")).unwrap(), b"notes, edited");
}

#[test]
fn a_folder_whose_marker_is_gone_leaves_this_computer_at_the_next_pass() {
    let (_tmp, area, s) = connected();
    s.meeting(OLA, G, &[("meeting.json", MEETING)], AT, "Ola");
    s.run(&area, Why::Timer);
    s.forget();
    // Kari makes her meeting private: her Arvid deletes the marker blob first.
    s.blobs.borrow_mut().remove(&format!("{KARI}/{F}/storage-sync.json"));
    let p = s.run(&area, Why::TakeBack);
    assert_eq!((p.counts.removed, p.changed), (1, true));
    assert!(!area.join(KARI).exists(), "the folder, and Kari's folder left empty");
    assert!(area.join(OLA).join(G).join("meeting.json").exists());
    assert_eq!(*s.traces.borrow(), ["team: fetch why=take_back listed=5 fetched=0 removed=1 skipped=0 ms=0"]);
}

#[test]
fn hostile_names_and_content_never_reach_the_disk_and_each_is_counted() {
    let tmp = tempfile::tempdir().unwrap();
    let area = tmp.path().join("team");
    let s = Store::new();
    s.meeting(KARI, F, &[("meeting.json", MEETING), ("notes.txt", b"notes"), ("audio_you.mp3", b"sound")], AT, "Kari Nordmann");
    for bad in ["../x", "kari@example.com/../meeting.json", "kari@example.com/CON/meeting.json", "kari@example.com/name./meeting.json", "kari@example.com/ name/meeting.json"] {
        s.blobs.borrow_mut().insert(bad.to_string(), b"x".to_vec());
    }
    let big = "big-marker_2026-11-21_100000";
    s.meeting(OLA, big, &[("meeting.json", MEETING)], AT, "Ola");
    let pad = "x".repeat(MAX_MARKER_BYTES);
    s.blobs.borrow_mut().insert(format!("{OLA}/{big}/storage-sync.json"), format!(r#"{{"files":{{}},"pad":"{pad}"}}"#).into_bytes());
    let not_json = "not-json_2026-11-21_100000";
    s.meeting(OLA, not_json, &[("meeting.json", MEETING)], AT, "Ola");
    s.blobs.borrow_mut().insert(format!("{OLA}/{not_json}/storage-sync.json"), b"not json".to_vec());
    // A marker naming a file the listing does not hold.
    let more = "names-more_2026-11-21_100000";
    s.blobs.borrow_mut().insert(format!("{OLA}/{more}/meeting.json"), MEETING.to_vec());
    s.blobs.borrow_mut().insert(format!("{OLA}/{more}/storage-sync.json"), marker_for(&[("meeting.json", MEETING), ("transcript.txt", b"t")], AT, "Ola", OLA));
    // The listing and the marker agree; the bytes served do not.
    let wrong = "wrong-md5_2026-11-21_100000";
    s.meeting(OLA, wrong, &[("meeting.json", MEETING)], AT, "Ola");
    s.blobs.borrow_mut().insert(format!("{OLA}/{wrong}/meeting.json"), b"tampered".to_vec());
    s.md5_over.borrow_mut().insert(format!("{OLA}/{wrong}/meeting.json"), md5(MEETING));
    // A transcript said to be 3 GiB: never asked for; the rest of that meeting comes.
    let huge = "huge_2026-11-21_100000";
    s.meeting(OLA, huge, &[("meeting.json", MEETING), ("transcript.txt", b"t")], AT, "Ola");
    s.len_over.borrow_mut().insert(format!("{OLA}/{huge}/transcript.txt"), 3 << 30);
    *s.extra.borrow_mut() = "<Blob><Name Encoded=\"true\">kari%40example.com%2Fx%2Fnotes.txt</Name><Properties><Content-Length>1</Content-Length></Properties><OrMetadata /></Blob>".to_string();
    let p = s.run(&area, Why::Start);
    assert_eq!(p.error, None);
    // The sound file, five bad names, the encoded name, the big marker, the marker that is no JSON, the marker naming a
    // file not listed, the tampered meeting and the 3 GiB transcript.
    assert_eq!(p.counts, Counts { listed: 21, fetched: 3, removed: 0, skipped: 12 });
    assert_eq!(area::local_folders(&area), [(KARI.to_string(), F.to_string()), (OLA.to_string(), huge.to_string())]);
    assert_eq!(tree(&area.join(KARI).join(F)), ["meeting.json", "notes.txt", "team-copy.json"]);
    assert_eq!(tree(&area.join(OLA).join(huge)), ["meeting.json", "team-copy.json"]);
    let gets = s.gets();
    let (huge_transcript, big_marker) = (format!("{huge}/transcript.txt"), format!("{big}/storage-sync.json"));
    for never in ["audio_you.mp3", "../", "/CON/", "/name./", "/ name/", huge_transcript.as_str(), big_marker.as_str()] {
        assert!(gets.iter().all(|g| !g.contains(never)), "{never} was asked for: {gets:?}");
    }
    assert_eq!(tree(tmp.path()).iter().filter(|p| !p.starts_with("team")).count(), 0, "nothing outside the team area");
    assert!(tree(&area).iter().all(|p| !p.contains("audio") && !p.ends_with(".part") && !p.ends_with("storage-sync.json")), "{:?}", tree(&area));
}

#[test]
fn a_colleague_s_pictures_stay_in_the_storage_and_the_folder_is_still_fetched() {
    let tmp = tempfile::tempdir().unwrap();
    let area = tmp.path().join("team");
    let s = Store::new();
    s.meeting(
        KARI,
        F,
        &[("meeting.json", MEETING), ("visual.txt", b"a whiteboard with three boxes"), ("photo_01.jpg", b"\xff\xd8 a picture"), ("photo_02.png", b"a png")],
        AT,
        "Kari Nordmann",
    );
    let p = s.run(&area, Why::Timer);
    assert_eq!(p.counts, Counts { listed: 5, fetched: 2, removed: 0, skipped: 0 }, "the pictures are passed over by design, never counted as skipped");
    assert_eq!(p.error, None);
    let k = area.join(KARI).join(F);
    assert_eq!(std::fs::read(k.join("visual.txt")).unwrap(), b"a whiteboard with three boxes", "what the pictures show, in words, comes");
    assert!(tree(&area).iter().all(|p| !p.contains("photo_")), "{:?}", tree(&area));
    assert!(s.gets().iter().all(|g| !g.contains("photo_")), "a picture is never asked for");
    assert_eq!(area::read_kept(&k).unwrap().files.keys().map(String::as_str).collect::<Vec<_>>(), ["meeting.json", "visual.txt"]);
    // A second pass leaves the folder as it is: a picture never makes it look changed.
    s.forget();
    assert_eq!(s.run(&area, Why::Timer).counts.fetched, 0);
    assert!(s.gets().is_empty());
}

#[test]
fn the_record_names_a_colleague_s_pictures_and_the_storage_s_spelling_and_no_picture_is_fetched() {
    let tmp = tempfile::tempdir().unwrap();
    let area = tmp.path().join("team");
    let s = Store::new();
    let spelled = "Kari@Example.com";
    let picture: &[u8] = b"\xff\xd8 a picture";
    s.meeting(spelled, F, &[("meeting.json", MEETING), ("visual.txt", b"a whiteboard"), ("photo_01.jpg", picture)], AT, "Kari Nordmann");
    assert_eq!(s.run(&area, Why::Start).error, None);
    let k = area.join(KARI).join(F);
    let kept = area::read_kept(&k).expect("the folder's record");
    assert_eq!(kept.pictures.iter().map(|(n, m)| (n.as_str(), m.clone())).collect::<Vec<_>>(), [("photo_01.jpg", md5(picture))], "the record names the picture and its md5");
    assert_eq!(kept.listed_email, spelled, "the storage's own spelling, for a picture's address later");
    assert!(!k.join("photo_01.jpg").exists());
    assert!(tree(&area).iter().all(|p| !p.contains("photo_")), "{:?}", tree(&area));
    assert!(s.gets().iter().all(|g| !g.contains("photo_")), "nothing fetches the picture");
    // The same meeting listed under another spelling: only its marker is read again, and the record follows.
    let respelled: BTreeMap<String, Vec<u8>> = s.blobs.borrow().iter().map(|(n, b)| (n.replacen(spelled, KARI, 1), b.clone())).collect();
    *s.blobs.borrow_mut() = respelled;
    s.forget();
    let p = s.run(&area, Why::Timer);
    assert_eq!((p.error, p.counts.fetched), (None, 0));
    assert_eq!(s.gets(), [format!("{KARI}/{F}/storage-sync.json")]);
    assert_eq!(area::read_kept(&k).unwrap().listed_email, KARI);
}

#[test]
fn a_pass_reads_at_most_its_bound_of_folders_and_the_rest_follow_at_the_next_pass() {
    let tmp = tempfile::tempdir().unwrap();
    let s = Store::new();
    let add = |folder: &str, hour: u32, notes: Option<&[u8]>| {
        let meeting = meeting_at(&format!("2026-11-20T{hour:02}:00:00Z"));
        let mut files: Vec<(&str, &[u8])> = vec![("meeting.json", meeting.as_slice())];
        let sent = match notes {
            Some(n) => {
                files.push(("notes.txt", n));
                "2026-11-20T13:00:00Z".to_string()
            }
            None => format!("2026-11-20T{hour:02}:30:00Z"),
        };
        s.meeting(KARI, folder, &files, &sent, "Kari Nordmann");
    };
    let (a, b, c) = ("a_2026-11-20_090000", "b_2026-11-20_100000", "c_2026-11-20_110000");
    add(a, 9, None);
    add(b, 10, None);
    add(c, 11, None);
    let markers = || s.gets().iter().filter(|g| g.ends_with("storage-sync.json")).count();
    let names = |at: &Path| area::local_folders(at).into_iter().map(|(_, f)| f).collect::<Vec<_>>();
    // At the bound: all three in one pass.
    let at = tmp.path().join("at");
    let p = s.run_with(&at, &Limits { reads: 3, ..LIMITS }, Why::Start);
    assert_eq!((p.counts.fetched, p.counts.skipped, markers()), (3, 0, 3));
    assert_eq!(names(&at), [a, b, c]);
    // One over: the two newest now, the third at the next pass; a folder left for later is not skipped.
    let over = tmp.path().join("over");
    let two = Limits { reads: 2, ..LIMITS };
    s.forget();
    let p = s.run_with(&over, &two, Why::Start);
    assert_eq!((p.counts.fetched, p.counts.skipped, markers()), (2, 0, 2));
    assert_eq!(names(&over), [b, c]);
    s.forget();
    let p = s.run_with(&over, &two, Why::Timer);
    assert_eq!((p.counts.fetched, p.counts.removed, markers()), (1, 0, 1), "the folders already here are not read again");
    assert_eq!(names(&over), [a, b, c]);
    // All three change: the oldest keeps its copy until its turn, and is never removed for waiting.
    add(a, 9, Some(&b"later a"[..]));
    add(b, 10, Some(&b"later b"[..]));
    add(c, 11, Some(&b"later c"[..]));
    s.forget();
    let p = s.run_with(&over, &two, Why::Timer);
    assert_eq!((p.counts.fetched, p.counts.removed, markers()), (2, 0, 2));
    assert_eq!(names(&over), [a, b, c]);
    assert!(!over.join(KARI).join(a).join("notes.txt").exists(), "the oldest waits");
    assert!(over.join(KARI).join(c).join("notes.txt").exists());
    s.forget();
    let p = s.run_with(&over, &two, Why::Timer);
    assert_eq!((p.counts.fetched, markers()), (1, 1));
    assert_eq!(std::fs::read(over.join(KARI).join(a).join("notes.txt")).unwrap(), b"later a");
}

#[test]
fn a_text_file_of_16_mib_is_fetched_and_one_byte_more_is_not() {
    let tmp = tempfile::tempdir().unwrap();
    let area = tmp.path().join("team");
    let s = Store::new();
    let cap = MAX_TEXT_BYTES as usize;
    let at_cap = vec![b'a'; cap];
    s.meeting(KARI, F, &[("meeting.json", MEETING), ("transcript.txt", &at_cap)], AT, "Kari Nordmann");
    s.meeting(OLA, G, &[("meeting.json", MEETING), ("transcript.txt", b"short")], AT, "Ola");
    s.len_over.borrow_mut().insert(format!("{OLA}/{G}/transcript.txt"), MAX_TEXT_BYTES + 1);
    // A file that says it is small and is not: read one byte past its bound, then dropped.
    let lies = vec![b'b'; cap + 1];
    s.meeting(OLA, H, &[("meeting.json", MEETING), ("notes.txt", &lies)], AT, "Ola");
    s.len_over.borrow_mut().insert(format!("{OLA}/{H}/notes.txt"), 5);
    let p = s.run(&area, Why::Timer);
    assert_eq!((p.counts.fetched, p.counts.skipped), (4, 2));
    assert_eq!(std::fs::metadata(area.join(KARI).join(F).join("transcript.txt")).unwrap().len(), MAX_TEXT_BYTES);
    assert!(!area.join(OLA).join(G).join("transcript.txt").exists());
    assert!(!s.gets().contains(&format!("{OLA}/{G}/transcript.txt")), "a declared size over the bound is never asked for");
    assert!(!area.join(OLA).join(H).join("notes.txt").exists());
    assert!(area.join(OLA).join(H).join("meeting.json").exists(), "the rest of that meeting comes");
    let asked: Vec<usize> = s.requests.borrow().iter().filter(|r| r.1.ends_with(".txt")).map(|r| r.2).collect();
    assert!(!asked.is_empty() && asked.iter().all(|m| *m == cap), "each text file is read to its bound: {asked:?}");
}

#[test]
fn the_caps_on_a_folder_and_on_the_area_keep_the_newest_meetings() {
    let tmp = tempfile::tempdir().unwrap();
    let area = tmp.path().join("team");
    let s = Store::new();
    let add = |folder: &str, hour: u32| {
        let start = format!("2026-11-20T{hour:02}:00:00Z");
        let sent = format!("2026-11-20T{hour:02}:30:00Z");
        s.meeting(KARI, folder, &[("meeting.json", &meeting_at(&start))], &sent, "Kari Nordmann");
    };
    add("a_2026-11-20_090000", 9);
    add("b_2026-11-20_100000", 10);
    add("c_2026-11-20_110000", 11);
    let two = Limits { folders: 2, ..LIMITS };
    let p = s.run_with(&area, &two, Why::Start);
    assert_eq!((p.counts.fetched, p.counts.skipped), (2, 0), "a meeting that does not fit is not skipped: Settings says so");
    let names = |a: &Path| area::local_folders(a).into_iter().map(|(_, f)| f).collect::<Vec<_>>();
    assert_eq!(names(&area), ["b_2026-11-20_100000", "c_2026-11-20_110000"]);
    assert_eq!(area::read_fetched(&area).map(|f| f.full), Some(true));
    // A newer meeting comes: the oldest on this computer makes room for it.
    add("d_2026-11-20_120000", 12);
    let p = s.run_with(&area, &two, Why::Timer);
    assert_eq!((p.counts.fetched, p.counts.removed), (1, 1));
    assert_eq!(names(&area), ["c_2026-11-20_110000", "d_2026-11-20_120000"]);
    // A folder exactly at the folder cap is fetched; one byte over it is skipped and counted.
    let tmp2 = tempfile::tempdir().unwrap();
    let one = Store::new();
    one.meeting(OLA, G, &[("meeting.json", MEETING)], AT, "Ola");
    let need = (one.blobs.borrow()[&format!("{OLA}/{G}/meeting.json")].len() + one.blobs.borrow()[&format!("{OLA}/{G}/storage-sync.json")].len()) as u64;
    let p = one.run_with(&tmp2.path().join("at"), &Limits { folder_bytes: need, ..LIMITS }, Why::Timer);
    assert_eq!((p.counts.fetched, p.counts.skipped), (1, 0));
    let p = one.run_with(&tmp2.path().join("over"), &Limits { folder_bytes: need - 1, ..LIMITS }, Why::Timer);
    assert_eq!((p.counts.fetched, p.counts.skipped), (0, 1));
}

#[test]
fn the_page_cap_ends_the_pass_before_anything_is_taken_or_removed() {
    let tmp = tempfile::tempdir().unwrap();
    let area = tmp.path().join("team");
    let s = Store::new();
    s.page_size.set(1);
    s.meeting(KARI, F, &[("meeting.json", MEETING)], AT, "Kari Nordmann");
    s.meeting(OLA, G, &[("meeting.json", MEETING)], AT, "Ola");
    let four = Limits { pages: 4, ..LIMITS };
    let p = s.run_with(&area, &four, Why::Start);
    assert_eq!((p.error, p.counts.fetched, s.lists()), (None, 2, 4), "four names, one a page: the fourth page ends the list");
    let fetched = area::read_fetched(&area);
    s.forget();
    s.blobs.borrow_mut().remove(&format!("{OLA}/{G}/storage-sync.json"));
    s.meeting(OLA, H, &[("meeting.json", MEETING)], AT, "Ola");
    let p = s.run_with(&area, &four, Why::Timer);
    assert_eq!(p.error.as_deref(), Some("more"));
    assert_eq!(s.lists(), 4, "the fifth page is never asked for");
    assert!(s.gets().is_empty());
    assert_eq!(area::local_folders(&area), [(KARI.to_string(), F.to_string()), (OLA.to_string(), G.to_string())], "nothing removed on a listing that did not end");
    assert_eq!(area::read_fetched(&area), fetched);
    assert_eq!(*s.traces.borrow(), ["team: fetch why=timer error=more"]);
}

#[test]
fn an_answer_the_reader_refuses_acts_on_nothing() {
    let (_tmp, area, s) = connected();
    s.blobs.borrow_mut().remove(&format!("{KARI}/{F}/storage-sync.json"));
    s.meeting(OLA, G, &[("meeting.json", MEETING)], AT, "Ola");
    let full = s.page("", None);
    let end = full.windows(21).rposition(|w| w == b"</EnumerationResults>").unwrap();
    let mut bad = full.clone();
    let at = bad.windows(12).position(|w| w == b"meeting.json").unwrap();
    bad[at] = 0xff;
    let fetched_before = area::read_fetched(&area);
    for (body, code) in [(full[..end].to_vec(), "cut"), (bad, "not_utf8")] {
        s.forget();
        s.bodies.borrow_mut().push_back(body);
        let p = s.run(&area, Why::Timer);
        assert_eq!(p.error.as_deref(), Some(code));
        assert!(s.gets().is_empty(), "nothing asked after an answer that was not read");
        assert_eq!(area::local_folders(&area), [(KARI.to_string(), F.to_string())], "Kari's folder stays though her marker is not in what was read");
        assert_eq!(area::read_fetched(&area), fetched_before);
        assert_eq!(*s.traces.borrow(), [format!("team: fetch why=timer error={code}")]);
    }
}

#[test]
fn a_person_never_let_in_keeps_the_area_and_each_pass_asks_again_with_a_fresh_token() {
    let tmp = tempfile::tempdir().unwrap();
    let area = tmp.path().join("team");
    let planted = area.join(KARI).join(F);
    std::fs::create_dir_all(&planted).unwrap();
    std::fs::write(planted.join("notes.txt"), "kept").unwrap();
    let s = Store::new();
    kari(&s);
    let mismatch = [(Some(403), Some("AuthorizationPermissionMismatch"))];
    s.answer("list", &mismatch);
    let p = s.run(&area, Why::Start);
    assert_eq!((p.error.as_deref(), s.rec.borrow().case), (Some("AuthorizationPermissionMismatch"), Some(Case::NotLetIn)));
    s.answer("list", &mismatch);
    s.run(&area, Why::Timer);
    assert_eq!(*s.token_calls.borrow(), [false, true], "the next pass asks with a fresh token");
    assert_eq!(s.rec.borrow().case, Some(Case::NotLetIn), "still never let in: never 'no longer'");
    assert_eq!(std::fs::read_to_string(planted.join("notes.txt")).unwrap(), "kept", "nothing is removed");
    // Let in at last: the list works, the case clears, and the meeting comes.
    let p = s.run(&area, Why::Timer);
    assert_eq!((p.error, s.rec.borrow().case, s.rec.borrow().let_in), (None, None, true));
    assert_eq!(std::fs::read(planted.join("notes.txt")).unwrap(), b"notes");
}

#[test]
fn access_ends_only_after_a_second_fresh_refusal_an_hour_later_across_a_restart_and_then_the_area_goes() {
    let (_tmp, area, s) = connected();
    let mismatch = [(Some(403), Some("AuthorizationPermissionMismatch"))];
    // A refusal right after access worked only says "cannot reach".
    s.answer("list", &mismatch);
    s.run(&area, Why::Timer);
    assert_eq!(s.rec.borrow().case, Some(Case::CannotReach));
    // The first refusal with a fresh token starts the hour.
    s.answer("list", &mismatch);
    s.run(&area, Why::Timer);
    let first = s.rec.borrow().first_refused_at.expect("the hour starts with a fresh refusal");
    // Arvid restarts: the count is kept with the team state.
    let r = Store::new();
    kari(&r);
    *r.rec.borrow_mut() = s.rec.borrow().clone();
    r.clock.set(first + HOUR - 1_000);
    r.answer("list", &mismatch);
    let p = r.run(&area, Why::Start);
    assert_eq!((r.rec.borrow().case, p.wiped), (Some(Case::CannotReach), false), "59:59 after the first");
    assert!(area.join(KARI).join(F).join("notes.txt").exists());
    r.clock.set(first + HOUR);
    r.answer("list", &mismatch);
    let p = r.run(&area, Why::Timer);
    assert_eq!((r.rec.borrow().case, p.wiped, p.changed), (Some(Case::AccessEnded), true, true), "60:00 after the first");
    assert!(area.symlink_metadata().is_err(), "the team's meetings are gone from this computer");
    assert!(r.traces.borrow().contains(&"team: area removed why=access_ended".to_string()));
    // While access has ended a pass removes what is there before it asks again; a list that works fetches again.
    std::fs::create_dir_all(area.join(OLA)).unwrap();
    let p = r.run(&area, Why::Timer);
    assert_eq!((p.error, r.rec.borrow().case), (None, None));
    assert!(!area.join(OLA).exists());
    assert!(area.join(KARI).join(F).join("notes.txt").exists());
}

#[test]
fn other_refusals_and_blips_keep_the_area_and_record_only_what_the_rules_say() {
    for (status, code) in [(403, "AuthorizationFailure"), (403, "SomethingNew"), (404, "ContainerNotFound")] {
        let (_tmp, area, s) = connected();
        s.answer("list", &[(Some(status), Some(code))]);
        let p = s.run(&area, Why::Timer);
        assert_eq!((p.error.as_deref(), p.wiped), (Some(code), false), "{code}");
        assert_eq!(s.rec.borrow().case, Some(Case::CannotReach), "{code}");
        assert!(area.join(KARI).join(F).join("notes.txt").exists(), "{code}: the team's meetings stay");
        assert!(s.gets().is_empty());
        // The next pass asks again with a fresh token, and a list that works clears it.
        let p = s.run(&area, Why::Timer);
        assert_eq!((p.error, s.rec.borrow().case), (None, None), "{code}");
        assert_eq!(s.token_calls.borrow().last(), Some(&true));
    }
    for (answer, code) in [((None, None), "network"), ((Some(408), None), "HTTP 408"), ((Some(429), None), "HTTP 429"), ((Some(503), Some("ServerBusy")), "ServerBusy")] {
        let (_tmp, area, s) = connected();
        let before = s.rec.borrow().clone();
        s.answer("list", &[answer, answer, answer]);
        let p = s.run(&area, Why::Timer);
        assert_eq!(p.error.as_deref(), Some(code));
        assert_eq!(*s.sleeps.borrow(), [Duration::from_secs(1), Duration::from_secs(5)], "{code}: three tries");
        assert_eq!(*s.rec.borrow(), before, "{code}: a blip is no refusal");
        assert!(area.join(KARI).join(F).join("notes.txt").exists());
    }
    // A 401 gets one fresh token, then the list works.
    let (_tmp, area, s) = connected();
    s.answer("list", &[(Some(401), None)]);
    assert_eq!(s.run(&area, Why::Timer).error, None);
    assert_eq!(*s.token_calls.borrow(), [false, true]);
    // No token: nothing is asked of the storage and nothing changes.
    let (_tmp, area, s) = connected();
    s.tokens.borrow_mut().push_back(Err(StorageDenied::NotSignedIn));
    let p = s.run(&area, Why::Timer);
    assert_eq!(p.error.as_deref(), Some("token"));
    assert_eq!(s.lists(), 0);
    assert!(area.join(KARI).join(F).join("notes.txt").exists());
}

#[test]
fn switched_off_mid_file_the_pass_stops_and_leaves_no_half_folder() {
    let tmp = tempfile::tempdir().unwrap();
    let area = tmp.path().join("team");
    let s = Store::new();
    kari(&s);
    s.meeting(OLA, G, &[("meeting.json", MEETING)], AT, "Ola");
    s.still_for.set(Some(1));
    let p = s.run(&area, Why::Timer);
    assert_eq!(p.error.as_deref(), Some("stopped"));
    assert_eq!(s.gets().iter().filter(|g| !g.ends_with("storage-sync.json")).count(), 1, "it stops at its next file");
    assert!(area::local_folders(&area).is_empty(), "no folder appears half");
    assert!(tree(&area).iter().all(|p| !p.ends_with(".part")), "{:?}", tree(&area));
    assert_eq!(area::read_fetched(&area), None, "a stopped pass is not a fetch");
    assert_eq!(*s.traces.borrow(), ["team: fetch why=timer error=stopped"]);
    // Disconnect, "Index my meetings" off or team meetings off then remove the area, and nothing comes back.
    assert!(area::remove_area(&area).unwrap());
    assert!(area.symlink_metadata().is_err());
}

#[test]
fn the_person_s_own_meetings_and_markers_stay_apart_from_the_team_area() {
    let tmp = tempfile::tempdir().unwrap();
    let events = tmp.path().join("events");
    let area = tmp.path().join("team");
    // Two of the person's own meetings, sent under today's name and under an earlier one.
    for (folder, under) in [("mine_2026-11-19_090000", ME), ("older_2026-10-01_090000", "nina.old@example.com")] {
        let f = events.join(folder);
        std::fs::create_dir_all(&f).unwrap();
        std::fs::write(f.join("meeting.json"), MEETING).unwrap();
        let marker = format!(r#"{{"files":{{"meeting.json":{{"md5B64":"M","uploadedAt":"x"}}}},"where":{{"account":"acmearvidmeetings","container":"meetings","sentUnder":"{under}"}}}}"#);
        std::fs::write(f.join("storage-sync.json"), marker).unwrap();
    }
    let before = snapshot(&events);
    let s = Store::with_events(Some(events.clone()));
    // Colleagues' markers carry `where` too; one even names the person's own sign-in name.
    kari(&s);
    s.blobs.borrow_mut().insert(format!("{OLA}/{G}/meeting.json"), MEETING.to_vec());
    s.blobs.borrow_mut().insert(format!("{OLA}/{G}/storage-sync.json"), marker_for(&[("meeting.json", MEETING)], AT, "Ola", ME));
    // The person's own meeting under the earlier name is theirs, not a colleague's.
    s.meeting("nina.old@example.com", "older_2026-10-01_090000", &[("meeting.json", MEETING)], AT, "Nina");
    let p = s.run(&area, Why::Start);
    assert_eq!(p.error, None);
    assert_eq!(snapshot(&events), before, "nothing is written under the person's own events folder");
    assert!(tree(&area).iter().all(|p| !p.ends_with("storage-sync.json")), "no fetched folder holds a marker: {:?}", tree(&area));
    assert_eq!(area::local_folders(&area), [(KARI.to_string(), F.to_string()), (OLA.to_string(), G.to_string())]);
    let own = |dir: &Path| crate::meeting_storage::own_names_here(dir, "acmearvidmeetings", "meetings", ME);
    assert_eq!(own(&events), [ME.to_string(), "nina.old@example.com".to_string()], "only names this computer sent under");
    assert_eq!(own(&area.join(OLA)), [ME.to_string()], "a fetched folder adds no name, even where its marker named the person's own");
}

#[test]
fn nothing_traced_carries_a_name_an_email_a_storage_or_meeting_text() {
    let tmp = tempfile::tempdir().unwrap();
    let area = tmp.path().join("team");
    let s = Store::new();
    let who = "zebulon@example.com";
    let folder = "Zebulon review_2026-11-20_101500";
    s.meeting(who, folder, &[("meeting.json", br#"{"title":"Zebulon","startedAt":"2026-11-20T10:15:00Z"}"#), ("notes.txt", b"Zebulon said so")], AT, "Zebulon Nordmann");
    s.blobs.borrow_mut().insert(format!("{who}/CON/Zebulon.txt"), b"x".to_vec());
    let mismatch = [(Some(403), Some("AuthorizationPermissionMismatch"))];
    s.run(&area, Why::Start);
    s.answer("list", &[(Some(403), Some("Zebulon storage"))]);
    s.run(&area, Why::Timer);
    s.run(&area, Why::Timer);
    s.blobs.borrow_mut().remove(&format!("{who}/{folder}/storage-sync.json"));
    s.run(&area, Why::TakeBack);
    s.answer("list", &mismatch);
    s.run(&area, Why::Timer);
    s.answer("list", &mismatch);
    s.run(&area, Why::Timer);
    s.clock.set(s.clock.get() + HOUR);
    s.answer("list", &mismatch);
    s.run(&area, Why::Timer);
    let lines = s.traces.borrow().clone();
    assert!(lines.len() >= 8, "{lines:?}");
    assert!(lines.contains(&"team: fetch why=timer error=refused".to_string()), "an error code that is not one word is not written: {lines:?}");
    assert!(lines.contains(&"team: area removed why=access_ended".to_string()), "{lines:?}");
    for line in &lines {
        assert!(form_ok(line), "{line}");
        for bad in ["zebulon", "@", "acmearvidmeetings", "/", "nordmann", "con"] {
            assert!(!line.to_lowercase().contains(bad), "{bad} in {line}");
        }
    }
}

#[test]
fn the_storage_s_own_saved_answer_is_read_across_its_pages_and_a_name_no_disk_can_hold_is_skipped() {
    let tmp = tempfile::tempdir().unwrap();
    let area = tmp.path().join("team");
    let s = Store::new();
    // The real List Blobs answer saved at the storage check (made-up names), three pages of two, with its byte-order
    // mark put back as the storage sends it.
    for page in [
        include_str!("meeting_storage/fixtures/list-blobs/page-1.xml"),
        include_str!("meeting_storage/fixtures/list-blobs/page-2.xml"),
        include_str!("meeting_storage/fixtures/list-blobs/page-3.xml"),
    ] {
        s.bodies.borrow_mut().push_back([b"\xef\xbb\xbf".as_slice(), page.as_bytes()].concat());
    }
    let p = s.run(&area, Why::Start);
    assert_eq!(p.error, None);
    assert_eq!(p.counts, Counts { listed: 6, fetched: 0, removed: 0, skipped: 2 }, "two members' folders, one complete, whose name holds an ampersand");
    assert_eq!(s.lists(), 3, "three pages, each asked for with the marker the one before gave");
    assert!(s.gets().is_empty());
    assert!(area::local_folders(&area).is_empty());
}

#[test]
fn the_why_words_are_the_log_s_and_nothing_else() {
    assert_eq!(
        [Why::Start, Why::Timer, Why::TakeBack, Why::Meetings].map(Why::word),
        ["start", "timer", "take_back", "meetings"]
    );
    for w in ["start", "timer", "take_back", "meetings"] {
        assert_eq!(Why::of(w).map(Why::word), Some(w));
    }
    for w in ["", "Start", "Meetings", "meetings ", " meetings", "meeting", "timer ", "launch", "take back"] {
        assert_eq!(Why::of(w), None, "{w:?}");
    }
}

#[test]
fn the_fetch_shares_the_uploader_s_request_loop_and_bounded_reads() {
    let src = [include_str!("team_area/fetch.rs"), include_str!("team_area/pull.rs")].map(prod).join("\n");
    for call in ["request::first_token(", "request::attempt(", "read_page(", "list_url("] {
        assert!(src.contains(call), "the fetch uses {call}");
    }
    for word in ["tokio::time::sleep", "std::thread::sleep", "reqwest", ".token(true)", "eprintln!", "println!"] {
        assert!(!src.contains(word), "the fetch must not use {word}");
    }
    assert!(include_str!("meeting_storage/take_back.rs").contains("own::names_of("), "take back and the fetch share one rule for the person's own names");
    assert!(prod(include_str!("meeting_storage/own.rs")).contains("pub(crate) fn own_names_here("));
}

#[test]
fn a_removal_tells_the_running_pass_to_stop_and_waits_for_it() {
    let tmp = tempfile::tempdir().unwrap();
    let area = tmp.path().join("team");
    let s = Store::new();
    kari(&s);
    s.meeting(OLA, G, &[("meeting.json", MEETING), ("notes.txt", b"notes")], AT, "Ola");
    // The one lock every pass holds; the removal sets the flag the fake's `still()` reads, as `AreaState::stop` is read.
    let lock = tokio::sync::Mutex::new(());
    let (p, (gone, stopped_while_held)) = block_on(async {
        let running = async {
            let _one = lock.lock().await;
            pass(&s, &NoBackup, BASE, &area, &LIMITS, Why::Timer).await
        };
        let removal = async {
            // Asked while the pass is in its first file.
            for _ in 0..10_000 {
                if s.file_gets.get() > 0 {
                    break;
                }
                tokio::task::yield_now().await;
            }
            let held = crate::team_area::run::stop_then_lock(&s.stop, lock.lock()).await;
            let gone = area::remove_area(&area).unwrap();
            let seen = s.stop.load(Ordering::SeqCst);
            drop(held);
            (gone, seen)
        };
        tokio::join!(running, removal)
    });
    assert_eq!(p.error.as_deref(), Some("stopped"));
    assert_eq!(s.file_gets.get(), 1, "the requests stopped at the next file");
    assert!(gone && area.symlink_metadata().is_err(), "the area is gone, and the pass made nothing again");
    assert!(stopped_while_held, "the stop holds while the area is removed");
    assert!(!s.stop.load(Ordering::SeqCst), "and is cleared once the removal is done");
    assert!(lock.try_lock().is_ok());
    assert_eq!(*s.traces.borrow(), ["team: fetch why=timer error=stopped"]);
}

#[test]
fn a_marker_that_names_files_outside_the_record_brings_only_the_record() {
    let tmp = tempfile::tempdir().unwrap();
    let area = tmp.path().join("team");
    let s = Store::new();
    let long = format!("summary_{}.txt", "x".repeat(109));
    assert_eq!(long.len(), 121);
    let planted: &[u8] = br#"{"marker":"planted","listedEmail":"kari@example.com"}"#;
    let files: Vec<(&str, &[u8])> =
        vec![("meeting.json", MEETING), ("notes.txt", b"notes"), ("../x", b"up"), ("storage-sync.json", b"{}"), ("team-copy.json", planted), (long.as_str(), b"long")];
    s.meeting(KARI, F, &files, AT, "Kari Nordmann");
    let p = s.run(&area, Why::Start);
    assert_eq!((p.error, p.counts.fetched), (None, 2));
    let k = area.join(KARI).join(F);
    assert_eq!(tree(&k), ["meeting.json", "notes.txt", "team-copy.json"]);
    let kept = area::read_kept(&k).unwrap();
    assert_eq!(kept.marker, md5(&s.blobs.borrow()[&format!("{KARI}/{F}/storage-sync.json")]), "the record is this computer's own, never the planted one");
    assert_eq!(kept.files.keys().map(String::as_str).collect::<Vec<_>>(), ["meeting.json", "notes.txt"]);
    for g in s.gets() {
        assert!(g.ends_with("/meeting.json") || g.ends_with("/notes.txt") || g.ends_with("/storage-sync.json"), "{g}");
    }
    assert_eq!(tree(tmp.path()).iter().filter(|p| !p.starts_with("team")).count(), 0, "nothing outside the team area");
}

#[cfg(unix)]
#[test]
fn an_area_that_is_a_link_is_never_written_or_emptied_through() {
    let tmp = tempfile::tempdir().unwrap();
    let elsewhere = tmp.path().join("elsewhere");
    std::fs::create_dir_all(elsewhere.join(OLA).join(G)).unwrap();
    std::fs::write(elsewhere.join(OLA).join(G).join("notes.txt"), "kept").unwrap();
    let area = tmp.path().join("team");
    std::os::unix::fs::symlink(&elsewhere, &area).unwrap();
    let s = Store::new();
    kari(&s);
    let p = s.run(&area, Why::Start);
    assert_eq!((p.error.as_deref(), p.counts.removed), (Some("area"), 0));
    assert!(s.gets().is_empty());
    assert_eq!(tree(&elsewhere), [OLA.to_string(), format!("{OLA}/{G}"), format!("{OLA}/{G}/notes.txt")]);
    assert_eq!(*s.traces.borrow(), ["team: fetch why=start error=area"]);
}

#[test]
fn a_401_with_a_fresh_token_and_a_blob_or_container_gone_never_end_access() {
    let (_tmp, area, s) = connected();
    // A 401 even with a fresh token, twice an hour apart: cannot reach, and the team's meetings stay.
    for _ in 0..2 {
        s.answer("list", &[(Some(401), Some("InvalidAuthenticationInfo")), (Some(401), Some("InvalidAuthenticationInfo"))]);
        let p = s.run(&area, Why::Timer);
        assert_eq!((p.error.as_deref(), p.wiped), (Some("InvalidAuthenticationInfo"), false));
        s.clock.set(s.clock.get() + HOUR);
    }
    assert_eq!(s.rec.borrow().case, Some(Case::CannotReach));
    assert!(area.join(KARI).join(F).join("notes.txt").exists());
    s.answer("list", &[]);
    // A marker gone between the list and its request: that folder waits, and nothing is recorded as a refusal.
    s.meeting(OLA, G, &[("meeting.json", MEETING)], AT, "Ola");
    s.answer(&format!("{OLA}/{G}/storage-sync.json"), &[(Some(404), Some("BlobNotFound"))]);
    let p = s.run(&area, Why::Timer);
    assert_eq!((p.error, p.counts.skipped, s.rec.borrow().case), (None, 1, None));
    assert!(!area.join(OLA).exists());
    // The container gone under a file's request: cannot reach, the pass ends, nothing is removed.
    s.answer(&format!("{OLA}/{G}/meeting.json"), &[(Some(404), Some("ContainerNotFound"))]);
    let p = s.run(&area, Why::Timer);
    assert_eq!((p.error.as_deref(), p.wiped, p.counts.removed), (Some("ContainerNotFound"), false, 0));
    assert_eq!(s.rec.borrow().case, Some(Case::CannotReach));
    assert!(area.join(KARI).join(F).join("notes.txt").exists());
}

#[test]
fn what_a_write_cut_short_left_is_cleared_at_the_next_pass() {
    let (_tmp, area, s) = connected();
    let k = area.join(KARI).join(F);
    for left in [k.join(".notes.txt.tmp"), k.join(".team-copy.json.tmp"), area.join(".fetched.json.tmp")] {
        std::fs::write(left, "half").unwrap();
    }
    assert_eq!(s.run(&area, Why::Timer).error, None);
    let rel = format!("{KARI}/{F}");
    let mut whole = vec![".fetched.json".to_string(), KARI.to_string(), rel.clone()];
    whole.extend(["meeting.json", "notes.txt", "team-copy.json", "transcript.txt"].map(|n| format!("{rel}/{n}")));
    assert_eq!(tree(&area), whole, "a team folder holds only the record's files and its own record");
}

#[test]
fn names_a_disk_holds_as_one_never_replace_or_churn_each_other() {
    // Names whose lower case differs but which a disk that folds case fully and Unicode's forms holds as one (a Mac's):
    // ß and ss, a final and a middle sigma, a Hangul syllable and its letters; in the folder, and in the email.
    let folder_twins = [
        ("strasse_2026-11-20_101500", "stra\u{DF}e_2026-11-20_101500"),
        ("\u{3B1}\u{3C3}_2026-11-20_101500", "\u{3B1}\u{3C2}_2026-11-20_101500"),
        ("\u{D55C}_2026-11-20_101500", "\u{1112}\u{1161}\u{11AB}_2026-11-20_101500"),
    ];
    let mut cases: Vec<[(&str, &str, &[u8]); 2]> = folder_twins.iter().map(|(a, b)| [(KARI, *a, &b"one"[..]), (KARI, *b, &b"two"[..])]).collect();
    cases.push([("jeff@example.com", F, &b"one"[..]), ("je\u{FB00}@example.com", G, &b"two"[..])]);
    for case in cases {
        let tmp = tempfile::tempdir().unwrap();
        let area = tmp.path().join("team");
        let s = Store::new();
        for (who, folder, notes) in case {
            s.meeting(who, folder, &[("meeting.json", MEETING), ("notes.txt", notes)], AT, "Kari Nordmann");
        }
        assert_eq!(s.run(&area, Why::Start).error, None);
        let here = area::local_folders(&area);
        assert!(!here.is_empty(), "{case:?}");
        // Every folder on this computer holds what was listed under its own name.
        for (email, folder) in &here {
            let listed = case.iter().find(|(w, f, _)| w.to_lowercase() == *email && f == folder).map(|c| c.2);
            let notes = std::fs::read(area.join(email).join(folder).join("notes.txt")).unwrap();
            assert_eq!(Some(notes.as_slice()), listed, "{case:?}: {email}/{folder} holds another folder's notes");
        }
        // Nothing changed in the storage: the next pass asks only the list, and fetches and removes nothing.
        s.forget();
        let p = s.run(&area, Why::Timer);
        assert_eq!((p.error, p.counts.fetched, p.counts.removed, p.changed), (None, 0, 0, false), "{case:?}");
        assert!(s.gets().is_empty(), "{case:?}: asked again {:?}", s.gets());
        assert_eq!(area::local_folders(&area), here, "{case:?}");
    }
}
