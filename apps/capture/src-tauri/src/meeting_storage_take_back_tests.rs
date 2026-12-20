//! Take back: a Team meeting made Private is taken out of the company's storage, and a folder that comes back is
//! deleted again. The fake storage answers List Blobs with the storage's own answer text, a few names a page, paged
//! by name as the storage pages, and records every request; nothing touches the network, the disk or the clock.
//! Made-up names only. Wired from `lib.rs` as `#[cfg(test)] mod meeting_storage_take_back_tests;`.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::time::Duration;

use tauri::async_runtime::block_on;
use tauri::Url;

use crate::arvid_copy::{copy_meetings, Since};
use crate::login::access::{Issued, StorageDenied};
use crate::meeting_storage::page_line::{meeting_line, Facts, Vis};
use crate::meeting_storage::plan::{By, Marker, Place, Sent, Uploaded, MARKER};
use crate::meeting_storage::put::{blob_url, classify_delete, delete_headers, list_headers, list_url, name_url};
use crate::meeting_storage::request::Requests;
use crate::meeting_storage::run::{sweep, sync_folder, StorageIo};
use crate::meeting_storage::take_back::{delete_again, finish_waiting, take_back, taken_back_note, waiting, TakeBack, TakeBackIo, MAX_PAGES};
use crate::meeting_storage::FolderResult;
use crate::team::connection::{Conn, Here};
use crate::team::refusal::Answer as Refusal;
use crate::team_area::marker::read_theirs;
use crate::team_area::pull::cap_of;

const BASE: &str = "https://acmearvidmeetings.blob.core.windows.net/meetings/";
const FOLDER: &str = "hinge-review_2026-11-20_101500";
const KARI: &str = "kari@example.com";
const PRIVATE: &str = r#"{"recordedBy":"arvid-open","visibility":"private"}"#;
const TEAM: &str = r#"{"recordedBy":"arvid-open","visibility":"team"}"#;
const FILES: [&str; 5] = ["meeting.json", "notes.txt", "photo_01.jpg", "storage-sync.json", "transcript.txt"];

fn here() -> Place {
    Place { account: "acmearvidmeetings".into(), container: "meetings".into(), sent_under: KARI.into() }
}
fn sent(place: Option<Place>) -> Marker {
    let mut m = Marker { place, by: Some(By { email: KARI.into(), name: Some("Kari Nordmann".into()) }), ..Marker::default() };
    m.files.insert("meeting.json".into(), Uploaded { md5_b64: "M".into(), uploaded_at: "x".into() });
    m
}
fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}
fn under(who: &str, folder: &str) -> Vec<String> {
    FILES.iter().map(|f| format!("{who}/{folder}/{f}")).collect()
}

type Status = (Option<u16>, Option<String>);

struct Fake {
    /// The container: every blob name, in the order the storage lists them.
    blobs: RefCell<BTreeSet<String>>,
    page_size: usize,
    /// Names put into the first page of every listing whatever the prefix: a storage that answers what it should not.
    extra: RefCell<Vec<String>>,
    /// Scripted answers before the real one: "list", or a blob name for its delete.
    answers: RefCell<HashMap<String, VecDeque<Status>>>,
    /// Bodies given in place of the real list answer, with a 200.
    bodies: RefCell<VecDeque<Vec<u8>>>,
    /// (method, url, token, headers) of every request.
    requests: RefCell<Vec<(String, Url, String, Vec<(String, String)>)>>,
    deleted: RefCell<Vec<String>>,
    tokens: RefCell<VecDeque<Result<Issued, StorageDenied>>>,
    token_calls: RefCell<Vec<bool>>,
    refused: Cell<bool>,
    records: RefCell<Vec<Refusal>>,
    meetings: RefCell<BTreeMap<String, String>>,
    markers: RefCell<BTreeMap<String, Marker>>,
    log: RefCell<Vec<String>>,
    sleeps: RefCell<Vec<Duration>>,
    traces: RefCell<Vec<String>>,
    /// The local note cannot be written (a full disk, a folder gone read-only).
    rewrite_fails: Cell<bool>,
    /// Each meeting folder's own files on this computer, with their md5: what a pass lists.
    local: RefCell<BTreeMap<String, Vec<(String, String)>>>,
    /// The md5 the storage holds for a blob: the ones a test says were there, and every file a pass put.
    md5s: RefCell<BTreeMap<String, String>>,
    /// The local note as it was when its own blob last went up.
    note_up: RefCell<Option<Marker>>,
}

impl Fake {
    fn new(page_size: usize) -> Self {
        Fake {
            blobs: RefCell::new(BTreeSet::new()),
            page_size,
            extra: RefCell::new(vec![]),
            answers: RefCell::new(HashMap::new()),
            bodies: RefCell::new(VecDeque::new()),
            requests: RefCell::new(vec![]),
            deleted: RefCell::new(vec![]),
            tokens: RefCell::new(VecDeque::new()),
            token_calls: RefCell::new(vec![]),
            refused: Cell::new(false),
            records: RefCell::new(vec![]),
            meetings: RefCell::new(BTreeMap::new()),
            markers: RefCell::new(BTreeMap::new()),
            log: RefCell::new(vec![]),
            sleeps: RefCell::new(vec![]),
            traces: RefCell::new(vec![]),
            rewrite_fails: Cell::new(false),
            local: RefCell::new(BTreeMap::new()),
            md5s: RefCell::new(BTreeMap::new()),
            note_up: RefCell::new(None),
        }
    }
    /// Kari's meeting, sent to this storage and made Private here.
    fn kari() -> Self {
        let f = Fake::new(2);
        f.blobs.borrow_mut().extend(under(KARI, FOLDER));
        f.blobs.borrow_mut().extend(under(KARI, "other-meeting_2026-11-21_090000"));
        f.blobs.borrow_mut().extend(under(KARI, &format!("{FOLDER}-2")));
        f.blobs.borrow_mut().extend(under("ola@example.com", FOLDER));
        f.meetings.borrow_mut().insert(FOLDER.into(), PRIVATE.into());
        f.markers.borrow_mut().insert(FOLDER.into(), sent(Some(here())));
        f
    }
    fn answer(&self, key: &str, a: &[(Option<u16>, Option<&str>)]) {
        self.answers.borrow_mut().insert(key.into(), a.iter().map(|(s, c)| (*s, c.map(String::from))).collect());
    }
    fn scripted(&self, key: &str) -> Option<Status> {
        self.answers.borrow_mut().get_mut(key).and_then(|q| q.pop_front())
    }
    fn left(&self, who: &str, folder: &str) -> Vec<String> {
        let p = format!("{who}/{folder}/");
        self.blobs.borrow().iter().filter(|b| b.starts_with(&p)).cloned().collect()
    }
    fn deletes(&self) -> Vec<(String, Url, String, Vec<(String, String)>)> {
        self.requests.borrow().iter().filter(|r| r.0 == "DELETE").cloned().collect()
    }
    fn lists(&self) -> Vec<(String, Url, String, Vec<(String, String)>)> {
        self.requests.borrow().iter().filter(|r| r.0 == "GET").cloned().collect()
    }
    fn page(&self, url: &Url) -> Vec<u8> {
        let q: HashMap<String, String> = url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        assert_eq!((q.get("restype").map(String::as_str), q.get("comp").map(String::as_str)), (Some("container"), Some("list")));
        let prefix = q.get("prefix").cloned().unwrap_or_default();
        // The storage pages by name: the marker is where the next page starts, so a page asked after deletes goes on
        // from that name.
        let from = q.get("marker").cloned();
        let rest: Vec<String> =
            self.blobs.borrow().iter().filter(|b| b.starts_with(&prefix) && from.as_deref().map_or(true, |m| b.as_str() >= m)).cloned().collect();
        let mut names: Vec<String> = rest.iter().take(self.page_size).cloned().collect();
        if from.is_none() {
            names.extend(self.extra.borrow().iter().cloned());
        }
        let next = rest.get(self.page_size).map_or_else(|| "<NextMarker />".to_string(), |n| format!("<NextMarker>{}</NextMarker>", esc(n)));
        let blobs: String = names.iter().map(|n| format!("<Blob><Name>{}</Name><Properties><Content-Length>6</Content-Length></Properties><OrMetadata /></Blob>", esc(n))).collect();
        format!(r#"<?xml version="1.0" encoding="utf-8"?><EnumerationResults ServiceEndpoint="https://acmearvidmeetings.blob.core.windows.net/" ContainerName="meetings"><Prefix>{}</Prefix><MaxResults>{}</MaxResults><Blobs>{blobs}</Blobs>{next}</EnumerationResults>"#, esc(&prefix), self.page_size).into_bytes()
    }
}

fn issued(token: &str, email: &str) -> Issued {
    Issued { token: token.into(), email: email.into(), session: 1 }
}
fn owned(h: &[(&'static str, String)]) -> Vec<(String, String)> {
    h.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()
}

impl Requests for Fake {
    fn refused_before(&self) -> bool {
        self.refused.get()
    }
    fn record(&self, a: Refusal) {
        self.refused.set(a != Refusal::Worked);
        self.records.borrow_mut().push(a);
    }
    async fn token(&self, force: bool) -> Result<Issued, StorageDenied> {
        self.token_calls.borrow_mut().push(force);
        self.tokens.borrow_mut().pop_front().unwrap_or_else(|| Ok(issued(if force { "fresh" } else { "tok" }, KARI)))
    }
    async fn sleep(&self, d: Duration) {
        self.sleeps.borrow_mut().push(d);
    }
    fn trace(&self, line: &str) {
        self.traces.borrow_mut().push(line.to_string());
    }
}

impl TakeBackIo for Fake {
    async fn get(&self, url: &Url, token: &str, headers: &[(&'static str, String)]) -> (Option<u16>, Option<String>, Vec<u8>) {
        self.requests.borrow_mut().push(("GET".into(), url.clone(), token.into(), owned(headers)));
        self.log.borrow_mut().push("list".into());
        if let Some((s, c)) = self.scripted("list") {
            return (s, c, vec![]);
        }
        if let Some(body) = self.bodies.borrow_mut().pop_front() {
            return (Some(200), None, body);
        }
        (Some(200), None, self.page(url))
    }
    async fn delete(&self, url: &Url, token: &str, headers: &[(&'static str, String)]) -> (Option<u16>, Option<String>) {
        self.requests.borrow_mut().push(("DELETE".into(), url.clone(), token.into(), owned(headers)));
        let name = self.blobs.borrow().iter().find(|b| name_url(BASE, b) == *url).cloned();
        let Some(name) = name else { return (Some(404), Some("BlobNotFound".into())) };
        if let Some(a) = self.scripted(&name) {
            return a;
        }
        self.log.borrow_mut().push(format!("delete:{name}"));
        self.blobs.borrow_mut().remove(&name);
        self.deleted.borrow_mut().push(name);
        (Some(202), None)
    }
    fn place(&self) -> (String, String) {
        ("acmearvidmeetings".into(), "meetings".into())
    }
    fn resolve(&self, name: &str) -> Result<PathBuf, String> {
        if self.meetings.borrow().contains_key(name) { Ok(PathBuf::from("/events").join(name)) } else { Err("not-ours".into()) }
    }
    fn meeting_json(&self, folder: &Path) -> Option<(String, i64)> {
        self.meetings.borrow().get(folder.file_name()?.to_str()?).map(|m| (m.clone(), 0))
    }
    fn read_marker(&self, folder: &Path) -> Marker {
        folder.file_name().and_then(|n| n.to_str()).and_then(|n| self.markers.borrow().get(n).cloned()).unwrap_or_default()
    }
    fn remove_marker(&self, folder: &Path) -> Result<(), String> {
        let name = folder.file_name().unwrap().to_string_lossy().to_string();
        self.log.borrow_mut().push(format!("remove:{name}"));
        self.markers.borrow_mut().remove(&name);
        Ok(())
    }
    fn rewrite_marker(&self, folder: &Path, marker: &Marker) -> Result<(), String> {
        let name = folder.file_name().unwrap().to_string_lossy().to_string();
        self.log.borrow_mut().push(format!("rewrite:{name}"));
        if self.rewrite_fails.get() {
            return Err("ReadOnlyFilesystem".into());
        }
        self.markers.borrow_mut().insert(name, marker.clone());
        Ok(())
    }
}

/// The same fake as the uploader's pass sees it: the folder's own files, and a storage that keeps what is put, with
/// its md5.
impl StorageIo for Fake {
    async fn put(&self, url: &Url, file: &Path, _token: &str) -> (Option<u16>, Option<String>) {
        let name = file.file_name().unwrap().to_string_lossy().to_string();
        let folder = file.parent().and_then(|p| p.file_name()).unwrap().to_string_lossy().to_string();
        assert_eq!(*url, blob_url(BASE, KARI, &folder, &name), "a pass puts under the name the meeting went under");
        self.log.borrow_mut().push(format!("put:{name}"));
        if name == MARKER {
            *self.note_up.borrow_mut() = self.markers.borrow().get(&folder).cloned();
        } else {
            let md5 = self.local.borrow().get(&folder).and_then(|l| l.iter().find(|(n, _)| *n == name).map(|(_, m)| m.clone())).unwrap_or_default();
            self.md5s.borrow_mut().insert(format!("{KARI}/{folder}/{name}"), md5);
        }
        self.blobs.borrow_mut().insert(format!("{KARI}/{folder}/{name}"));
        (Some(201), None)
    }
    fn resolve(&self, name: &str) -> Result<PathBuf, String> {
        TakeBackIo::resolve(self, name)
    }
    fn meeting_json(&self, folder: &Path) -> Option<(String, i64)> {
        TakeBackIo::meeting_json(self, folder)
    }
    async fn list(&self, folder: &Path) -> Result<Vec<(String, String)>, String> {
        let name = folder.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        self.local.borrow().get(name).cloned().ok_or_else(|| "no-folder".to_string())
    }
    fn read_marker(&self, folder: &Path) -> Marker {
        TakeBackIo::read_marker(self, folder)
    }
    fn write_marker(&self, folder: &Path, marker: &Marker) -> Result<(), String> {
        let name = folder.file_name().unwrap().to_string_lossy().to_string();
        self.markers.borrow_mut().insert(name, marker.clone());
        Ok(())
    }
    fn now(&self) -> String {
        "2026-12-19T10:00:00Z".into()
    }
    fn place(&self) -> (String, String) {
        TakeBackIo::place(self)
    }
    fn by_name(&self) -> Option<String> {
        Some("Kari Nordmann".into())
    }
}

/// Kari's meeting folder on this computer: its four files and their md5.
const LOCAL: [(&str, &str); 4] = [("meeting.json", "M"), ("notes.txt", "N"), ("photo_01.jpg", "P"), ("transcript.txt", "T")];

/// The local note of a meeting all of which reached the team: the four files up, and the note's own blob up as the
/// list is now.
fn complete_note() -> Marker {
    let mut m = Marker { place: Some(here()), by: Some(By { email: KARI.into(), name: Some("Kari Nordmann".into()) }), ..Marker::default() };
    for (n, md5) in LOCAL {
        m.files.insert(n.into(), Uploaded { md5_b64: md5.into(), uploaded_at: "2026-12-18T15:20:00Z".into() });
    }
    m.sent = Some(m.digest());
    m
}

/// Kari's meeting, all of it shared, then made Private here: the storage still holds every file with its md5.
fn shared_then_private() -> Fake {
    let f = Fake::kari();
    f.markers.borrow_mut().insert(FOLDER.into(), complete_note());
    f.local.borrow_mut().insert(FOLDER.into(), LOCAL.iter().map(|(n, m)| (n.to_string(), m.to_string())).collect());
    for (n, md5) in LOCAL {
        f.md5s.borrow_mut().insert(format!("{KARI}/{FOLDER}/{n}"), md5.into());
    }
    f
}

/// The storage stops answering right after the take back deleted the note's own blob: the next delete fails three times.
fn cut_off_after_the_first_delete(f: &Fake) {
    f.answer(&format!("{KARI}/{FOLDER}/meeting.json"), &[(Some(503), None), (Some(503), None), (Some(503), None)]);
}

/// The page's word for the meeting as the note on this computer says now: the page's own rule (`sharing.rs`'s
/// `facts_of`, then `meeting_line`) over the fake's note, with the team connection kept.
fn page_word(f: &Fake) -> Option<&'static str> {
    let note = f.markers.borrow().get(FOLDER).cloned().unwrap_or_default();
    let sent = note.sent_to();
    let complete = matches!(sent, Sent::To(_)) && !note.blob_stale();
    let facts = Facts { vis: Vis::of(&f.meetings.borrow()[FOLDER]), sent, complete, swept: true, name_ok: true };
    let here = Here { account: "acmearvidmeetings".into(), container: "meetings".into(), name: Some("Kari Nordmann".into()), email: Some(KARI.into()) };
    meeting_line(&Conn::Connected(here), &facts).line
}

/// One upload pass over Kari's folder, as the sweep runs it.
fn pass(f: &Fake) -> FolderResult {
    block_on(sync_folder(f, BASE, FOLDER, &PathBuf::from("/events").join(FOLDER)))
}

fn back(f: &Fake) -> TakeBack {
    block_on(take_back(f, BASE, FOLDER))
}

#[test]
fn take_back_deletes_the_marker_blob_first_then_the_rest_then_the_local_marker() {
    let f = Fake::kari();
    assert_eq!(back(&f), TakeBack::Done);
    let p = |n: &str| format!("{KARI}/{FOLDER}/{n}");
    assert_eq!(
        *f.deleted.borrow(),
        [p("storage-sync.json"), p("meeting.json"), p("notes.txt"), p("photo_01.jpg"), p("transcript.txt")],
        "the marker blob first, so other computers drop the meeting at once"
    );
    assert_eq!(f.log.borrow().last().map(String::as_str), Some(format!("remove:{FOLDER}").as_str()), "the local marker goes last");
    assert!(f.left(KARI, FOLDER).is_empty());
    assert_eq!(f.left(KARI, "other-meeting_2026-11-21_090000").len(), 5, "another meeting is not touched");
    assert_eq!(f.left(KARI, &format!("{FOLDER}-2")).len(), 5, "a folder whose name starts the same is not touched");
    assert_eq!(f.left("ola@example.com", FOLDER).len(), 5, "a colleague's folder of the same name is not touched");
    let prefixes: Vec<String> = f.lists().iter().map(|(_, url, _, _)| url.query_pairs().find(|(k, _)| k == "prefix").unwrap().1.into_owned()).collect();
    assert_eq!(
        prefixes,
        [format!("{KARI}/{FOLDER}/storage-sync.json"), format!("{KARI}/{FOLDER}/"), format!("{KARI}/{FOLDER}/")],
        "the marker blob asked for alone, then the other four names, two a page"
    );
    assert_eq!(*f.records.borrow(), [Refusal::Worked]);
    assert!(f.markers.borrow().is_empty());
}

#[test]
fn only_names_under_the_recorded_prefix_are_deleted() {
    let f = Fake::kari();
    *f.extra.borrow_mut() = vec![
        format!("{KARI}/{FOLDER}-2/notes.txt"),
        format!("Kari@Example.com/{FOLDER}/notes.txt"),
        format!("{KARI}/{FOLDER}/sub/notes.txt"),
        format!("{KARI}/{FOLDER}/../other-meeting_2026-11-21_090000/notes.txt"),
        format!("{KARI}/{FOLDER}/"),
        format!("{KARI}/{FOLDER}/CON"),
        format!("ola@example.com/{FOLDER}/meeting.json"),
        format!("kari_example.com#EXT#@acme.onmicrosoft.com/{FOLDER}/meeting.json"),
        format!("{KARI}/other-meeting_2026-11-21_090000/notes.txt"),
    ];
    assert_eq!(back(&f), TakeBack::Done);
    let p = format!("{KARI}/{FOLDER}/");
    for d in f.deleted.borrow().iter() {
        assert!(d.starts_with(&p) && !d[p.len()..].contains('/') && &d[p.len()..] != "CON", "deleted {d}");
    }
    assert_eq!(f.deleted.borrow().len(), 5);
    assert_eq!(f.deletes().len(), 5, "no request for a name outside the rule");
    assert_eq!(f.left("ola@example.com", FOLDER).len(), 5);
}

#[test]
fn take_back_uses_the_recorded_name_never_todays() {
    let f = Fake::kari();
    f.blobs.borrow_mut().extend(under("kari.nordmann@example.com", FOLDER));
    f.markers.borrow_mut().insert(FOLDER.into(), sent(Some(Place { sent_under: "kari.nordmann@example.com".into(), ..here() })));
    assert_eq!(back(&f), TakeBack::Done);
    assert!(f.left("kari.nordmann@example.com", FOLDER).is_empty());
    assert_eq!(f.left(KARI, FOLDER).len(), 5, "today's sign-in name is not where the meeting was sent");
}

#[test]
fn a_marker_without_where_or_from_another_storage_is_elsewhere_and_nothing_is_asked() {
    for place in [None, Some(Place { account: "otherarvidmeetings".into(), ..here() }), Some(Place { container: "archive".into(), ..here() })] {
        let f = Fake::kari();
        f.markers.borrow_mut().insert(FOLDER.into(), sent(place.clone()));
        assert_eq!(back(&f), TakeBack::Elsewhere, "{place:?}");
        assert!(f.requests.borrow().is_empty() && f.token_calls.borrow().is_empty());
        assert!(f.markers.borrow().contains_key(FOLDER), "the local marker stays");
    }
}

#[test]
fn nothing_sent_is_done_at_once_and_a_team_meeting_is_never_taken_back() {
    let f = Fake::kari();
    f.markers.borrow_mut().insert(FOLDER.into(), Marker::default());
    assert_eq!(back(&f), TakeBack::Done);
    assert!(f.requests.borrow().is_empty() && f.token_calls.borrow().is_empty());
    for meeting in [TEAM, r#"{"recordedBy":"arvid-open"}"#, "{"] {
        let f = Fake::kari();
        f.meetings.borrow_mut().insert(FOLDER.into(), meeting.into());
        assert_eq!(back(&f), TakeBack::Shared, "{meeting}");
        assert!(f.requests.borrow().is_empty() && f.token_calls.borrow().is_empty());
        assert_eq!(f.left(KARI, FOLDER).len(), 5);
    }
}

#[test]
fn a_404_counts_as_deleted_and_every_delete_asks_for_snapshots() {
    let f = Fake::kari();
    f.answer(&format!("{KARI}/{FOLDER}/notes.txt"), &[(Some(404), Some("BlobNotFound"))]);
    assert_eq!(back(&f), TakeBack::Done);
    assert!(!f.markers.borrow().contains_key(FOLDER));
    let snapshots = ("x-ms-delete-snapshots".to_string(), "include".to_string());
    let version = ("x-ms-version".to_string(), "2021-12-02".to_string());
    assert_eq!(f.deletes().len(), 5);
    for (_, url, token, headers) in f.deletes() {
        assert!(headers.contains(&snapshots) && headers.contains(&version), "{url}: {headers:?}");
        assert_eq!(token, "tok");
        assert!(!headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("authorization")), "the sender adds the bearer");
    }
    for (_, url, _, headers) in f.lists() {
        assert!(headers.contains(&version) && !headers.contains(&snapshots), "{url}: {headers:?}");
    }
}

#[test]
fn a_busy_storage_is_tried_three_times_then_the_meeting_waits_and_the_next_finish_completes_it() {
    let f = Fake::kari();
    let notes = format!("{KARI}/{FOLDER}/notes.txt");
    f.answer(&notes, &[(Some(503), None), (None, None), (Some(429), Some("ServerBusy"))]);
    assert_eq!(back(&f), TakeBack::Waiting);
    assert_eq!(*f.sleeps.borrow(), [Duration::from_secs(1), Duration::from_secs(5)]);
    assert!(f.markers.borrow().contains_key(FOLDER), "the local marker stays while anything is left");
    assert_eq!(f.deleted.borrow().first(), Some(&format!("{KARI}/{FOLDER}/storage-sync.json")));
    assert!(f.left(KARI, FOLDER).contains(&notes));
    assert_eq!(block_on(finish_waiting(&f, BASE, vec![FOLDER.into(), "other-meeting_2026-11-21_090000".into()])), 0);
    assert!(f.left(KARI, FOLDER).is_empty());
    assert!(!f.markers.borrow().contains_key(FOLDER));
    assert_eq!(f.left(KARI, "other-meeting_2026-11-21_090000").len(), 5, "a folder with no local meeting is not taken back");
}

#[test]
fn offline_leaves_it_waiting_and_the_next_finish_completes_it() {
    let f = Fake::kari();
    f.tokens.borrow_mut().push_back(Err(StorageDenied::Offline("token: error sending request for url (https://login.example/x)".into())));
    assert_eq!(back(&f), TakeBack::Waiting);
    assert!(f.requests.borrow().is_empty() && f.records.borrow().is_empty());
    assert!(f.markers.borrow().contains_key(FOLDER));
    assert_eq!(block_on(finish_waiting(&f, BASE, vec![FOLDER.into()])), 0);
    assert!(f.left(KARI, FOLDER).is_empty());
    // A refused token waits too, and is recorded as the uploader records it.
    let g = Fake::kari();
    g.tokens.borrow_mut().push_back(Err(StorageDenied::Refused("AADSTS65001".into())));
    assert_eq!(block_on(finish_waiting(&g, BASE, vec![FOLDER.into()])), 1, "one take back still waits");
    assert_eq!(*g.records.borrow(), [Refusal::Unreachable]);
    assert!(g.requests.borrow().is_empty());
}

#[test]
fn a_401_gets_one_fresh_token_and_a_403_is_recorded_as_the_uploader_records_it() {
    let f = Fake::kari();
    f.answer("list", &[(Some(401), Some("InvalidAuthenticationInfo"))]);
    assert_eq!(back(&f), TakeBack::Done);
    assert_eq!(*f.token_calls.borrow(), [false, true]);
    assert!(f.deletes().iter().all(|d| d.2 == "fresh"), "the fresh token is used from then on");
    // A 403 on a delete: the meeting waits, and the refusal is recorded.
    let g = Fake::kari();
    g.answer(&format!("{KARI}/{FOLDER}/meeting.json"), &[(Some(403), Some("AuthorizationPermissionMismatch"))]);
    assert_eq!(back(&g), TakeBack::Waiting);
    assert_eq!(g.records.borrow().last(), Some(&Refusal::Mismatch { fresh: false }));
    assert!(g.markers.borrow().contains_key(FOLDER));
    // After a refusal, the next try starts with a fresh token and a success clears it.
    assert_eq!(block_on(finish_waiting(&g, BASE, vec![FOLDER.into()])), 0);
    assert_eq!(g.token_calls.borrow().last(), Some(&true));
    assert_eq!(g.records.borrow().last(), Some(&Refusal::Worked));
}

#[test]
fn a_misread_answer_deletes_nothing() {
    let cut = {
        let full = Fake::kari().page(&list_url(BASE, &format!("{KARI}/{FOLDER}/"), None));
        full[..full.len() - 10].to_vec()
    };
    let bodies: Vec<Vec<u8>> = vec![
        cut,
        include_bytes!("meeting_storage/fixtures/list-blobs/refused-403.xml").to_vec(),
        format!(r#"<EnumerationResults><Blobs><Blob><Name>{KARI}/{FOLDER}/notes.txt</Name></Blob><Surprise /></Blobs><NextMarker /></EnumerationResults>"#).into_bytes(),
        format!("<EnumerationResults><Blobs>{}</Blobs><NextMarker /></EnumerationResults>", "<x>".repeat(40)).into_bytes(),
        b"".to_vec(),
    ];
    for body in bodies {
        let f = Fake::kari();
        f.bodies.borrow_mut().push_back(body.clone());
        assert_eq!(back(&f), TakeBack::Waiting, "{}", String::from_utf8_lossy(&body));
        assert!(f.deletes().is_empty(), "nothing is deleted on an answer that was not read");
        assert!(f.markers.borrow().contains_key(FOLDER));
    }
}

/// A colleague can plant many files under a person's meeting folder. The marker blob still goes first (so other
/// computers drop the meeting at once), each page's names go as they come, and a folder longer than the page cap is
/// taken out a step at a time instead of not at all.
#[test]
fn a_folder_of_many_pages_is_taken_back_a_step_at_a_time() {
    assert_eq!(MAX_PAGES, 100);
    let planted = |n: usize| {
        let f = Fake { page_size: 1, ..Fake::kari() };
        let p = format!("{KARI}/{FOLDER}/");
        f.blobs.borrow_mut().retain(|b| !b.starts_with(&p));
        f.blobs.borrow_mut().insert(format!("{p}storage-sync.json"));
        f.blobs.borrow_mut().extend((0..n).map(|i| format!("{p}photo_{i:03}.jpg")));
        f
    };
    // Exactly 100 pages after the marker blob: done in one call.
    let f = planted(100);
    assert_eq!(back(&f), TakeBack::Done);
    assert!(f.left(KARI, FOLDER).is_empty());
    assert_eq!(f.lists().len(), 1 + 100, "the marker blob's own list, then 100 pages");
    assert!(!f.markers.borrow().contains_key(FOLDER));
    // 101 pages: the marker blob and 100 pages' names go, and the meeting waits; the next call finishes it.
    let g = planted(101);
    assert_eq!(back(&g), TakeBack::Waiting);
    assert_eq!(g.deleted.borrow().first(), Some(&format!("{KARI}/{FOLDER}/storage-sync.json")));
    assert_eq!(g.deleted.borrow().len(), 1 + 100);
    assert_eq!(g.left(KARI, FOLDER), [format!("{KARI}/{FOLDER}/photo_100.jpg")]);
    assert!(g.markers.borrow().contains_key(FOLDER), "the local marker stays while anything is left");
    assert_eq!(back(&g), TakeBack::Done);
    assert!(g.left(KARI, FOLDER).is_empty());
    assert!(!g.markers.borrow().contains_key(FOLDER));
}

#[test]
fn the_pass_that_deletes_again_deletes_only_folders_kept_private_here() {
    let f = Fake::new(3);
    for folder in ["a-private_2026-12-01_090000", "b-team_2026-12-01_090000", "c-damaged_2026-12-01_090000", "d-elsewhere_2026-12-01_090000", "e-waiting_2026-12-01_090000"] {
        f.blobs.borrow_mut().extend(under(KARI, folder));
    }
    f.blobs.borrow_mut().extend(under("ola@example.com", "a-private_2026-12-01_090000"));
    f.meetings.borrow_mut().insert("a-private_2026-12-01_090000".into(), PRIVATE.into());
    f.meetings.borrow_mut().insert("b-team_2026-12-01_090000".into(), TEAM.into());
    f.meetings.borrow_mut().insert("c-damaged_2026-12-01_090000".into(), "{".into());
    f.meetings.borrow_mut().insert("e-waiting_2026-12-01_090000".into(), PRIVATE.into());
    f.markers.borrow_mut().insert("e-waiting_2026-12-01_090000".into(), sent(Some(here())));
    let names: Vec<String> = f.meetings.borrow().keys().cloned().collect();
    assert_eq!(block_on(delete_again(&f, BASE, names)), 1);
    assert!(f.left(KARI, "a-private_2026-12-01_090000").is_empty());
    assert_eq!(f.deleted.borrow().first(), Some(&format!("{KARI}/a-private_2026-12-01_090000/storage-sync.json")));
    for kept in ["b-team_2026-12-01_090000", "c-damaged_2026-12-01_090000", "d-elsewhere_2026-12-01_090000", "e-waiting_2026-12-01_090000"] {
        assert_eq!(f.left(KARI, kept).len(), 5, "{kept}");
    }
    assert_eq!(f.left("ola@example.com", "a-private_2026-12-01_090000").len(), 5);
    for (_, url, _, _) in f.lists() {
        assert!(url.query_pairs().any(|(k, v)| k == "prefix" && v.starts_with(&format!("{KARI}/"))), "only the person's own names are listed: {url}");
    }
    assert!(f.markers.borrow().contains_key("e-waiting_2026-12-01_090000"), "a marker is never touched here");
    assert_eq!(f.traces.borrow().len(), 1, "one line: {:?}", f.traces.borrow());
    assert!(!f.traces.borrow()[0].contains("private_") && !f.traces.borrow()[0].contains('@'));
}

/// A person whose sign-in name changed has older meetings under the earlier name; a folder brought back there is
/// deleted again too. Only names a local marker recorded for this storage are listed, never a colleague's.
#[test]
fn the_pass_that_deletes_again_also_lists_a_name_a_local_marker_recorded_for_this_storage() {
    let f = Fake::new(3);
    let old = "kari.nordmann@example.com";
    let came_back = "a-private_2026-12-01_090000";
    f.blobs.borrow_mut().extend(under(old, came_back));
    f.blobs.borrow_mut().extend(under("ola@example.com", came_back));
    f.meetings.borrow_mut().insert(came_back.into(), PRIVATE.into());
    // A Team meeting still sent under the earlier name, and one a marker says went to another storage under a colleague's.
    f.meetings.borrow_mut().insert("b-team_2026-12-01_090000".into(), TEAM.into());
    f.markers.borrow_mut().insert("b-team_2026-12-01_090000".into(), sent(Some(Place { sent_under: old.into(), ..here() })));
    f.meetings.borrow_mut().insert("c-other_2026-12-01_090000".into(), TEAM.into());
    f.markers.borrow_mut().insert("c-other_2026-12-01_090000".into(), sent(Some(Place { account: "otherarvidmeetings".into(), sent_under: "ola@example.com".into(), ..here() })));
    let names: Vec<String> = f.meetings.borrow().keys().cloned().collect();
    assert_eq!(block_on(delete_again(&f, BASE, names)), 1);
    assert!(f.left(old, came_back).is_empty(), "the folder that came back under the earlier name is deleted again");
    assert_eq!(f.left("ola@example.com", came_back).len(), 5, "a colleague's folder is never touched");
    let prefixes: Vec<String> = f.lists().iter().map(|(_, url, _, _)| url.query_pairs().find(|(k, _)| k == "prefix").unwrap().1.into_owned()).collect();
    assert!(prefixes.contains(&format!("{KARI}/")) && prefixes.contains(&format!("{old}/")), "today's name and the earlier one: {prefixes:?}");
    assert!(prefixes.iter().all(|p| p.starts_with(&format!("{KARI}/")) || p.starts_with(&format!("{old}/"))), "only the person's own names: {prefixes:?}");
}

/// A take back that waits is known without asking the storage, so each meeting's end can make the next pass the
/// whole sweep (`storage_sync_status`'s `retry`).
#[test]
fn a_take_back_that_waits_is_counted_without_asking_the_storage() {
    let f = Fake::kari();
    f.meetings.borrow_mut().insert("team-meeting_2026-11-22_090000".into(), TEAM.into());
    f.markers.borrow_mut().insert("team-meeting_2026-11-22_090000".into(), sent(Some(here())));
    f.meetings.borrow_mut().insert("kept-here_2026-11-23_090000".into(), PRIVATE.into());
    f.meetings.borrow_mut().insert("elsewhere_2026-11-24_090000".into(), PRIVATE.into());
    f.markers.borrow_mut().insert("elsewhere_2026-11-24_090000".into(), sent(Some(Place { account: "otherarvidmeetings".into(), ..here() })));
    let names: Vec<String> = f.meetings.borrow().keys().cloned().collect();
    assert_eq!(waiting(&f, &names), 1, "only the Private meeting sent to this storage waits");
    assert!(f.requests.borrow().is_empty() && f.token_calls.borrow().is_empty(), "counting asks nothing");
    assert_eq!(block_on(finish_waiting(&f, BASE, names.clone())), 0);
    assert_eq!(waiting(&f, &names), 0, "a finished take back no longer waits");
}

/// One request loop for every pass: the put, the list and the delete each go through `request::attempt`, which alone
/// retries, forces a fresh token and records a refusal, and every pass starts with `request::first_token`.
#[test]
fn one_request_loop_serves_put_list_and_delete() {
    let prod = |src: &'static str| src.split_once(concat!("#[cfg(test)]\n", "mod tests {")).map_or(src, |(p, _)| p);
    let request = prod(include_str!("meeting_storage/request.rs"));
    for part in ["RETRY_WAITS", "token(true)", "of_storage(", "of_token(", "fn attempt", "fn first_token"] {
        assert!(request.contains(part), "the loop holds {part}");
    }
    for (file, src) in [("run.rs", prod(include_str!("meeting_storage/run.rs"))), ("take_back.rs", prod(include_str!("meeting_storage/take_back.rs")))] {
        assert!(src.contains("attempt(") && src.contains("first_token("), "{file} sends through the shared loop");
        for own in ["RETRY_WAITS", "token(true)", "of_storage(", "of_token(", "FreshTokenOnce", ".sleep("] {
            assert!(!src.contains(own), "{file} has a loop of its own: {own}");
        }
    }
}

#[test]
fn nothing_traced_carries_a_name_an_email_or_a_storage() {
    let f = Fake::kari();
    back(&f);
    let g = Fake::kari();
    g.answer(&format!("{KARI}/{FOLDER}/notes.txt"), &[(Some(400), Some("bad kari@example.com https://acmearvidmeetings.blob.core.windows.net/x"))]);
    back(&g);
    let h = Fake::kari();
    h.bodies.borrow_mut().push_back(b"<Error/>".to_vec());
    back(&h);
    let i = Fake::kari();
    i.markers.borrow_mut().insert(FOLDER.into(), sent(Some(Place { account: "otherarvidmeetings".into(), ..here() })));
    back(&i);
    let lines: Vec<String> = [&f, &g, &h, &i].iter().flat_map(|x| x.traces.borrow().clone()).collect();
    assert_eq!(lines.len(), 4, "one line a take back: {lines:?}");
    for line in &lines {
        for bad in ["@", "https://", "acmearvidmeetings", "otherarvidmeetings", FOLDER, "Kari", "tok", "notes.txt"] {
            assert!(!line.contains(bad), "{bad} in {line}");
        }
    }
}

#[test]
fn the_list_and_delete_addresses_encode_every_part() {
    let prefix = "kari_example.com#EXT#@acme.onmicrosoft.com/R&D 'kickoff' 50%+ø/";
    let u = list_url(BASE, prefix, Some("2!8!YWJj+/="));
    assert_eq!(u.path(), "/meetings", "the container's own address, without a trailing slash");
    assert_eq!(u.fragment(), None);
    let q = u.query().unwrap();
    assert!(q.starts_with("restype=container&comp=list&prefix="), "{q}");
    assert!(!q.contains('+') && q.contains("%20") && q.contains("%23") && q.contains("%26") && q.contains("%2B") && q.contains("%25"), "{q}");
    let pairs: HashMap<String, String> = u.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
    assert_eq!(pairs["prefix"], prefix);
    assert_eq!(pairs["marker"], "2!8!YWJj+/=");
    assert!(!list_url(BASE, "kari@example.com/", None).query().unwrap().contains("marker"));
    for (who, folder, file) in [("kari@example.com", "R&D 'kickoff'", "meeting.json"), ("kari_example.com#EXT#@acme.onmicrosoft.com", "50% ?x", "notes.txt"), ("kari@example.com", "Møte med Ås", "summary_no.txt")] {
        let n = name_url(BASE, &format!("{who}/{folder}/{file}"));
        assert_eq!(n, blob_url(BASE, who, folder, file));
        assert_eq!((n.fragment(), n.query(), n.path_segments().unwrap().count()), (None, None, 4));
    }
    let h = |v: Vec<(&'static str, String)>| v.into_iter().map(|(k, v)| (k.to_string(), v)).collect::<Vec<_>>();
    assert_eq!(h(list_headers()), [("x-ms-version".to_string(), "2021-12-02".to_string())]);
    let mut d = h(delete_headers());
    d.sort();
    assert_eq!(d, [("x-ms-delete-snapshots".to_string(), "include".to_string()), ("x-ms-version".to_string(), "2021-12-02".to_string())]);
}

/// What a delete's answer means, in the uploader's own answer type: the loop is `attempt`'s, only the table differs
/// (a 404 is gone).
#[test]
fn the_delete_answer_table() {
    use crate::meeting_storage::put::Answer::{self, Done, FailFile, FreshTokenOnce, Refused, RetryLater};
    let rows: [(Option<u16>, Option<&str>, bool, Answer); 13] = [
        (Some(202), None, false, Done),
        (Some(200), None, false, Done),
        (Some(404), Some("BlobNotFound"), false, Done),
        (Some(401), None, false, FreshTokenOnce),
        (Some(401), Some("InvalidAuthenticationInfo"), true, Refused("InvalidAuthenticationInfo".into())),
        (Some(403), Some("AuthorizationPermissionMismatch"), false, Refused("AuthorizationPermissionMismatch".into())),
        (Some(403), None, false, Refused("HTTP 403".into())),
        (Some(408), None, false, RetryLater),
        (Some(429), Some("ServerBusy"), false, RetryLater),
        (Some(503), None, true, RetryLater),
        (None, None, false, RetryLater),
        (Some(409), Some("SnapshotsPresent"), false, FailFile("SnapshotsPresent".into())),
        (Some(412), Some("LeaseIdMissing"), false, FailFile("LeaseIdMissing".into())),
    ];
    for (status, code, fresh, want) in rows {
        assert_eq!(classify_delete(status, code, fresh), want, "{status:?} {code:?} fresh={fresh}");
    }
}

/// A listed name is compared after the answer's references are decoded, with the folder's trailing `/`; what is left
/// must be one segment passing the name rule, and the address of a name that passes keeps every character inside its
/// own segment.
#[test]
fn a_listed_name_is_read_decoded_and_only_one_safe_segment_under_the_folder_is_deleted() {
    let f = Fake::kari();
    let answer = |names: &[String]| {
        let blobs: String = names.iter().map(|n| format!("<Blob><Name>{n}</Name></Blob>")).collect();
        format!("<EnumerationResults><Blobs>{blobs}</Blobs><NextMarker /></EnumerationResults>").into_bytes()
    };
    let p = format!("{KARI}/{FOLDER}");
    f.bodies.borrow_mut().push_back(answer(&[format!("kari&#64;example.com/{FOLDER}/storage-sync.json")]));
    f.bodies.borrow_mut().push_back(answer(&[
        format!("kari&#x40;example.com/{FOLDER}/notes.txt"),
        format!("{p}/a#b"),
        format!("{p}/.."),
        format!("{p}/."),
        p.clone(),
        format!("{p}/50% off"),
        format!("{p}/a?b"),
        format!("{p}/sub%2Fnotes.txt"),
        format!("{p}/a&amp;b"),
    ]));
    assert_eq!(back(&f), TakeBack::Done);
    let urls: Vec<Url> = f.deletes().into_iter().map(|d| d.1).collect();
    let want: Vec<Url> = ["storage-sync.json", "notes.txt", "a#b"].iter().map(|n| name_url(BASE, &format!("{p}/{n}"))).collect();
    assert_eq!(urls, want, "the marker blob, then the two names that pass");
    for u in &urls {
        assert_eq!((u.query(), u.fragment(), u.path_segments().unwrap().count()), (None, None, 4), "{u}");
    }
    assert!(urls[2].path().ends_with("/a%23b"), "{}", urls[2]);
    assert_eq!(f.traces.borrow().last().map(String::as_str), Some("take back: done, 3 deleted, 7 left"));
}

/// The marker blob is deleted by its own name only when a list answer names exactly that name.
#[test]
fn the_marker_blob_is_deleted_only_when_the_list_names_it() {
    let f = Fake::kari();
    let marker = format!("{KARI}/{FOLDER}/storage-sync.json");
    f.blobs.borrow_mut().remove(&marker);
    f.blobs.borrow_mut().insert(format!("{marker}.old"));
    assert_eq!(back(&f), TakeBack::Done);
    let marker_url = name_url(BASE, &marker);
    assert!(f.deletes().iter().all(|d| d.1 != marker_url), "no delete is sent for a marker blob no answer named");
    assert!(f.left(KARI, FOLDER).is_empty());
}

/// A refused token can carry another account's name in its text: a trace keeps only a safe code.
#[test]
fn a_refused_token_s_text_never_reaches_a_trace() {
    let refused = || Err(StorageDenied::Refused("AADSTS50020 kari@example.com is not in acme".into()));
    let f = Fake::kari();
    f.tokens.borrow_mut().push_back(refused());
    assert_eq!(back(&f), TakeBack::Waiting);
    let g = Fake::kari();
    g.tokens.borrow_mut().push_back(refused());
    assert_eq!(block_on(delete_again(&g, BASE, vec![FOLDER.into()])), 0);
    let lines: Vec<String> = [&f, &g].iter().flat_map(|x| x.traces.borrow().clone()).collect();
    assert_eq!(lines, ["take back: waiting (refused)", "deleted again: not now (refused)"]);
}

/// The pass that deletes again reads exactly one `"private"` member, as the uploader's gate does: two members, an
/// escaped value or no member at all is not a meeting kept private, so nothing of it is deleted.
#[test]
fn the_pass_that_deletes_again_leaves_a_meeting_that_does_not_say_exactly_one_private() {
    let f = Fake::new(3);
    let meetings = [
        ("a-two_2026-12-01_090000", r#"{"visibility":"private","visibility":"private"}"#),
        ("b-escaped_2026-12-01_090000", "{\"visibility\":\"priv\\u0061te\"}"),
        ("c-older_2026-12-01_090000", r#"{"recordedBy":"arvid-open"}"#),
        ("d-case_2026-12-01_090000", r#"{"visibility":"Private"}"#),
    ];
    for (folder, json) in meetings {
        f.blobs.borrow_mut().extend(under(KARI, folder));
        f.meetings.borrow_mut().insert(folder.into(), json.into());
    }
    let names: Vec<String> = f.meetings.borrow().keys().cloned().collect();
    assert_eq!(block_on(delete_again(&f, BASE, names)), 0);
    assert!(f.deletes().is_empty(), "{:?}", f.deleted.borrow());
    assert_eq!(*f.traces.borrow(), ["deleted again: 0 folders"]);
}

/// Every delete of the pass that deletes again asks for the file's snapshots too, and a sign-in name outside the name
/// rule is never listed.
#[test]
fn the_pass_that_deletes_again_asks_for_snapshots_and_lists_no_name_outside_the_rule() {
    let f = Fake::new(3);
    f.blobs.borrow_mut().extend(under(KARI, FOLDER));
    f.meetings.borrow_mut().insert(FOLDER.into(), PRIVATE.into());
    assert_eq!(block_on(delete_again(&f, BASE, vec![FOLDER.into()])), 1);
    assert_eq!(f.deletes().len(), 5);
    for (_, url, _, headers) in f.deletes() {
        assert!(headers.contains(&("x-ms-delete-snapshots".to_string(), "include".to_string())), "{url}");
    }
    let g = Fake::new(3);
    g.blobs.borrow_mut().extend(under("kari&co@example.com", FOLDER));
    g.meetings.borrow_mut().insert(FOLDER.into(), PRIVATE.into());
    g.tokens.borrow_mut().push_back(Ok(issued("tok", "kari&co@example.com")));
    assert_eq!(block_on(delete_again(&g, BASE, vec![FOLDER.into()])), 0);
    assert!(g.requests.borrow().is_empty(), "a name outside the rule is never listed");
}

/// A take back cut off after its first delete: colleagues' computers have dropped the meeting, so the note on this
/// computer must stop reading as all there before the storage is asked anything. It keeps where the meeting went and
/// who sent it and names only `meeting.json`, with no md5; the meeting stays Private. Made Team again, the page reads
/// "not yet", and the next pass sends every file and the note's own blob last: only then is it shared again.
#[test]
fn a_take_back_cut_off_after_its_first_delete_leaves_a_note_that_is_not_complete_and_team_again_sends_it_all() {
    let f = shared_then_private();
    cut_off_after_the_first_delete(&f);
    assert_eq!(back(&f), TakeBack::Waiting);
    assert_eq!(*f.deleted.borrow(), [format!("{KARI}/{FOLDER}/storage-sync.json")], "the note's own blob went, then the storage stopped answering");
    let mut want = Marker { place: Some(here()), by: Some(By { email: KARI.into(), name: Some("Kari Nordmann".into()) }), ..Marker::default() };
    want.files.insert("meeting.json".into(), Uploaded::default());
    assert_eq!(f.markers.borrow()[FOLDER], want, "where and who stay; no sent; only meeting.json, with no md5");
    assert_eq!(taken_back_note(&complete_note()), want, "the one rule for the rewritten note");
    assert_eq!(taken_back_note(&want), want, "the same note again when a retried take back rewrites it");
    assert_eq!(f.log.borrow().first().map(String::as_str), Some(format!("rewrite:{FOLDER}").as_str()), "the note is rewritten before the storage is asked anything");
    assert_eq!(f.log.borrow().iter().filter(|l| l.starts_with("rewrite:")).count(), 1);
    assert_eq!(f.meetings.borrow()[FOLDER], PRIVATE, "the meeting's own choice is not touched");
    f.meetings.borrow_mut().insert(FOLDER.into(), TEAM.into());
    assert_eq!(page_word(&f), Some("notYet"), "not shared while the team's copy is gone");
    f.log.borrow_mut().clear();
    let r = pass(&f);
    assert_eq!((r.status, r.uploaded, r.failed), ("synced", 4, 0));
    let puts: Vec<String> = f.log.borrow().iter().filter_map(|l| l.strip_prefix("put:").map(String::from)).collect();
    assert_eq!(puts.len(), 5, "{puts:?}");
    assert_eq!(puts.last().map(String::as_str), Some(MARKER), "the note's own blob goes last");
    for (n, _) in LOCAL {
        assert!(puts.iter().any(|p| p == n), "{n} is sent again");
    }
    assert_eq!(page_word(&f), Some("shared"), "shared once all of it is back with the team");
}

/// A take back that asked the storage nothing (the token refused, or the computer offline) leaves the note as it was:
/// the team's copy is whole, so Team again is shared at once and nothing is sent again. One whose token came but whose
/// first list answer never came has already rewritten the note and deleted nothing: Team again sends it all once more,
/// the safe direction.
#[test]
fn a_take_back_that_asked_nothing_leaves_the_note_and_one_whose_first_list_failed_rewrote_it_and_deleted_nothing() {
    for denied in [StorageDenied::Refused("AADSTS65001".into()), StorageDenied::Offline("token: error sending request".into())] {
        let f = shared_then_private();
        f.tokens.borrow_mut().push_back(Err(denied));
        assert_eq!(back(&f), TakeBack::Waiting);
        assert!(f.requests.borrow().is_empty());
        assert_eq!(f.markers.borrow()[FOLDER], complete_note(), "the note is untouched");
        assert!(!f.log.borrow().iter().any(|l| l.starts_with("rewrite:")), "{:?}", f.log.borrow());
        f.meetings.borrow_mut().insert(FOLDER.into(), TEAM.into());
        assert_eq!(page_word(&f), Some("shared"), "true: the team's copy was never touched");
        assert_eq!(pass(&f).uploaded, 0, "nothing to send again");
    }
    let g = shared_then_private();
    g.answer("list", &[(Some(503), None), (Some(503), None), (Some(503), None)]);
    assert_eq!(back(&g), TakeBack::Waiting);
    assert!(g.deletes().is_empty(), "no delete was sent");
    assert_eq!(g.markers.borrow()[FOLDER], taken_back_note(&complete_note()), "the note was rewritten before the list was asked");
    g.meetings.borrow_mut().insert(FOLDER.into(), TEAM.into());
    assert_eq!(page_word(&g), Some("notYet"));
    assert_eq!(pass(&g).uploaded, 4, "sent once more");
}

/// The cut-off meeting, still Private, still waits to be taken back: the count finds it, the pass that deletes again
/// leaves it alone (its note still says where it went), and a retried take back deletes the rest under the recorded
/// name and removes the note.
#[test]
fn a_cut_off_take_back_still_waits_while_private_and_a_retry_finishes_it() {
    let f = shared_then_private();
    cut_off_after_the_first_delete(&f);
    assert_eq!(back(&f), TakeBack::Waiting);
    assert_eq!(page_word(&f), Some("waiting"), "Private; colleagues stop seeing it once Arvid reaches the storage again");
    let names = vec![FOLDER.to_string()];
    assert_eq!(waiting(&f, &names), 1);
    assert_eq!(block_on(delete_again(&f, BASE, names.clone())), 0, "never deleted again as a folder that came back");
    assert_eq!(f.deleted.borrow().len(), 1);
    assert_eq!(block_on(finish_waiting(&f, BASE, names.clone())), 0);
    assert!(f.left(KARI, FOLDER).is_empty(), "the rest went, under the recorded name");
    assert!(!f.markers.borrow().contains_key(FOLDER), "a take back that ends done removes the note");
    assert_eq!(waiting(&f, &names), 0);
}

/// A note that cannot be rewritten stops the take back before it asks the storage anything: nothing is deleted, the
/// old note still says where the meeting went, and the meeting waits for the next try.
#[test]
fn a_note_that_cannot_be_rewritten_sends_no_request_and_the_meeting_waits() {
    let f = shared_then_private();
    f.rewrite_fails.set(true);
    assert_eq!(back(&f), TakeBack::Waiting);
    assert!(f.requests.borrow().is_empty(), "no list and no delete");
    assert_eq!(f.left(KARI, FOLDER).len(), 5);
    assert_eq!(f.markers.borrow()[FOLDER], complete_note());
    assert_eq!(*f.traces.borrow(), ["take back: waiting"]);
    f.rewrite_fails.set(false);
    assert_eq!(block_on(finish_waiting(&f, BASE, vec![FOLDER.into()])), 0);
    assert!(f.left(KARI, FOLDER).is_empty());
}

/// A file shared once and then removed from the meeting's folder must not be named by the note that goes up after Team
/// again: a colleague's computer takes a meeting only when every file its note names is in the storage with that md5
/// (`team_area/fetch.rs`), and the uploader only adds names. A summary is checked by that rule and a photo is passed
/// over by it, so both are removed here: the note that goes up names exactly the files that pass sent.
#[test]
fn a_file_removed_after_it_was_shared_is_not_named_by_the_note_that_goes_up_after_team_again() {
    let f = shared_then_private();
    let summary = format!("{KARI}/{FOLDER}/summary_en.txt");
    f.blobs.borrow_mut().insert(summary.clone());
    f.md5s.borrow_mut().insert(summary.clone(), "S".into());
    let mut note = complete_note();
    note.files.insert("summary_en.txt".into(), Uploaded { md5_b64: "S".into(), uploaded_at: "2026-12-18T15:20:00Z".into() });
    note.sent = Some(note.digest());
    f.markers.borrow_mut().insert(FOLDER.into(), note);
    f.local.borrow_mut().get_mut(FOLDER).unwrap().retain(|(n, _)| n != "photo_01.jpg");
    cut_off_after_the_first_delete(&f);
    assert_eq!(back(&f), TakeBack::Waiting);
    assert!(f.left(KARI, FOLDER).contains(&summary), "the summary is still in the storage");
    f.meetings.borrow_mut().insert(FOLDER.into(), TEAM.into());
    f.log.borrow_mut().clear();
    assert_eq!(pass(&f).status, "synced");
    let sent: BTreeSet<String> = f.log.borrow().iter().filter_map(|l| l.strip_prefix("put:")).filter(|n| *n != MARKER).map(String::from).collect();
    let up = f.note_up.borrow().clone().expect("the note's own blob went up");
    assert_eq!(up.files.keys().cloned().collect::<BTreeSet<_>>(), sent, "the note names exactly what the pass sent");
    assert!(!up.files.contains_key("photo_01.jpg") && !up.files.contains_key("summary_en.txt"));
    let theirs = read_theirs(&serde_json::to_vec(&up).unwrap()).expect("a colleague's computer reads the note");
    let taken: Vec<(&String, &String)> = theirs.files.iter().filter(|(n, _)| cap_of(n).is_some()).collect();
    assert!(taken.iter().any(|(n, _)| n.as_str() == "meeting.json"), "the check has names to read: {taken:?}");
    for (n, md5) in taken {
        assert_eq!(f.md5s.borrow().get(&format!("{KARI}/{FOLDER}/{n}")), Some(md5), "{n}: the storage holds it with that md5");
    }
    assert_eq!(page_word(&f), Some("shared"));
}

/// A meeting Arvid Staging copied from Arvid, which production Arvid had shared with the team, is never sent from
/// here and never deleted from the team's storage by the pass that deletes again: the copy has no `visibility`
/// member, so the sweep passes over it, and it is not a meeting kept private here. Production's copy in the storage
/// stays where it is, also when Arvid Staging is connected to the same storage.
#[test]
fn a_meeting_copied_from_arvid_is_neither_sent_nor_deleted_again() {
    let tmp = tempfile::tempdir().unwrap();
    let (from, to) = (tmp.path().join("Arvid").join("events"), tmp.path().join("Arvid Staging").join("events"));
    std::fs::create_dir_all(from.join(FOLDER)).unwrap();
    std::fs::write(from.join(FOLDER).join("meeting.json"), r#"{"recordedBy":"arvid-open","startedAt":"2026-11-20T10:15:00Z","visibility":"team"}"#).unwrap();
    assert_eq!(copy_meetings(&from, &to, 1_797_681_600, Since::All).map(|c| c.copied), Ok(1));
    let copied = std::fs::read_to_string(to.join(FOLDER).join("meeting.json")).unwrap();
    assert_eq!(copied, r#"{"recordedBy":"arvid-open","startedAt":"2026-11-20T10:15:00Z"}"#);
    let f = Fake::new(3);
    f.blobs.borrow_mut().extend(under(KARI, FOLDER));
    f.meetings.borrow_mut().insert(FOLDER.into(), copied);
    f.local.borrow_mut().insert(FOLDER.into(), LOCAL.iter().map(|(n, m)| (n.to_string(), m.to_string())).collect());
    let swept = block_on(sweep(&f, BASE, vec![FOLDER.into()], 0, None));
    assert_eq!((swept.status, swept.uploaded, swept.failed), ("synced", 0, 0));
    assert!(!f.log.borrow().iter().any(|l| l.starts_with("put:")), "nothing sent: {:?}", f.log.borrow());
    assert_eq!(block_on(delete_again(&f, BASE, vec![FOLDER.into()])), 0);
    assert!(f.deletes().is_empty(), "nothing deleted: {:?}", f.deleted.borrow());
    assert_eq!(f.left(KARI, FOLDER).len(), 5, "production's shared copy is where it was");
}
