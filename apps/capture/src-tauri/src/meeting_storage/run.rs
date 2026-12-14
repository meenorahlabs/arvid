//! One pass over a meeting folder, and the sweep over all of them: the decision loop, over a trait so the tests run it
//! against a fake and never touch the network, the disk or the clock. `mod.rs` implements the trait for the app.
//!
//! The rules: a folder is this build's own (a plain name, `meeting.json` with the mark) or it is skipped and never
//! listed. Files go up in `plan::order`, each with its own retries (a network error, 408, 429 or 5xx is tried 3 times,
//! after 1 s and 5 s; a 401 gets one fresh token). The marker is written after every file, and uploaded as its own
//! blob last, only when every file of the pass went up. A refusal (401 after a fresh token, 403, 404, a refused
//! Storage token) latches the uploader off until the next sign-in; a transient failure ends the pass as `partial` and
//! latches nothing. There is no delete call here at all.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use tauri::Url;

use super::plan::{self, Marker, Uploaded, MARKER};
use super::put::{self, Answer};
use crate::identity::OPEN_RECORDED_BY;
use crate::login::access::{Issued, StorageDenied};

/// How long to wait before the second and the third try of one file.
const RETRY_WAITS: [Duration; 2] = [Duration::from_secs(1), Duration::from_secs(5)];

/// The uploader is off for the rest of this sign-in (`session`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Latch {
    pub session: u64,
    pub code: String,
}

pub(crate) trait StorageIo {
    /// The sign-in counter as it is now (`LoginInner::session`).
    fn session(&self) -> u64;
    fn latch(&self) -> Option<Latch>;
    fn set_latch(&self, latch: Latch);
    fn clear_latch(&self);
    async fn token(&self, force: bool) -> Result<Issued, StorageDenied>;
    /// One Put Blob, the file streamed from disk. `(None, _)` is a network error; the second is `x-ms-error-code`.
    async fn put(&self, url: &Url, file: &Path, token: &str) -> (Option<u16>, Option<String>);
    /// A folder name under the events folder to the folder itself, or why it is not one of ours.
    fn resolve(&self, name: &str) -> Result<PathBuf, String>;
    /// `meeting.json` as text and its modification time (unix seconds), if the folder has one.
    fn meeting_json(&self, folder: &Path) -> Option<(String, i64)>;
    /// The names `plan::allowed` lets through, each with its md5 (base64).
    async fn list(&self, folder: &Path, audio: bool) -> Result<Vec<(String, String)>, String>;
    fn read_marker(&self, folder: &Path) -> Marker;
    /// Written to a temporary file, then renamed over the old one.
    fn write_marker(&self, folder: &Path, marker: &Marker) -> Result<(), String>;
    /// The upload time written into the marker.
    fn now(&self) -> String;
    async fn sleep(&self, d: Duration);
    /// A line for the session trace: a status and a code, never a URL or a token.
    fn trace(&self, line: &str);
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderResult {
    /// `synced`, `partial`, `off` or `skipped`.
    pub status: &'static str,
    pub uploaded: u32,
    pub failed: u32,
    /// Azure's or Entra's error code (or `HTTP <status>`), never a URL or a token.
    pub code: Option<String>,
}

impl FolderResult {
    pub(crate) fn off(code: Option<String>) -> Self {
        Self { status: "off", uploaded: 0, failed: 0, code }
    }
    fn skipped(reason: &str) -> Self {
        Self { status: "skipped", uploaded: 0, failed: 0, code: Some(reason.to_string()) }
    }
    fn rank(&self) -> u8 {
        match self.status {
            "off" => 3,
            "partial" => 2,
            "synced" => 1,
            _ => 0,
        }
    }
}

/// The latch for the sign-in in force. A latch from an earlier sign-in is dropped here: a new sign-in clears it.
fn live_latch(io: &impl StorageIo) -> Option<String> {
    let l = io.latch()?;
    if l.session == io.session() {
        Some(l.code)
    } else {
        io.clear_latch();
        None
    }
}

enum Outcome {
    Done,
    /// The uploader is off (the code).
    Latch(String),
    /// This file cannot be stored; the next may be.
    Failed(String),
    /// The service stayed unavailable for three tries: end the pass.
    Gave(Option<String>),
}

/// One file: up to three tries, one fresh token after a first 401.
async fn put_file(io: &impl StorageIo, issued: &mut Issued, base: &str, folder_name: &str, name: &str, path: &Path) -> Outcome {
    let url = put::blob_url(base, &issued.email, folder_name, name);
    let (mut tries, mut fresh) = (0usize, false);
    loop {
        let (status, code) = io.put(&url, path, &issued.token).await;
        match put::classify(status, code.as_deref(), fresh) {
            Answer::Done => return Outcome::Done,
            Answer::Latch(c) => return Outcome::Latch(c),
            Answer::FailFile(c) => return Outcome::Failed(c),
            Answer::RetryLater => {
                tries += 1;
                if tries >= 3 {
                    return Outcome::Gave(code.filter(|c| !c.is_empty()).or(status.map(|s| format!("HTTP {s}"))));
                }
                io.sleep(RETRY_WAITS[tries - 1]).await;
            }
            Answer::FreshTokenOnce => match io.token(true).await {
                Ok(i) => {
                    *issued = i;
                    fresh = true;
                }
                Err(StorageDenied::Refused(c)) => return Outcome::Latch(c),
                Err(_) => return Outcome::Gave(None),
            },
        }
    }
}

fn latch_off(io: &impl StorageIo, session: u64, code: String, uploaded: u32, failed: u32) -> FolderResult {
    io.trace(&format!("storage sync: off ({code})"));
    io.set_latch(Latch { session, code: code.clone() });
    FolderResult { status: "off", uploaded, failed, code: Some(code) }
}

/// One folder. `folder_name` is its name under the events folder and `folder` its resolved path.
pub(crate) async fn sync_folder(io: &impl StorageIo, base: &str, folder_name: &str, folder: &Path, audio: bool) -> FolderResult {
    if !plan::folder_ok(folder_name) {
        io.trace("storage sync: skipped (not a plain folder name)");
        return FolderResult::skipped("folder-name");
    }
    if let Some(code) = live_latch(io) {
        return FolderResult::off(Some(code));
    }
    let Some((meeting, _)) = io.meeting_json(folder) else {
        io.trace("storage sync: skipped (no meeting.json)");
        return FolderResult::skipped("no-meeting");
    };
    if !plan::has_mark(&meeting, OPEN_RECORDED_BY) {
        io.trace("storage sync: skipped (not recorded by this build)");
        return FolderResult::skipped("not-ours");
    }
    let listing = match io.list(folder, audio).await {
        Ok(l) => l,
        Err(_) => {
            io.trace("storage sync: the folder could not be listed");
            return FolderResult { status: "partial", uploaded: 0, failed: 1, code: Some("list".into()) };
        }
    };
    let mut marker = io.read_marker(folder);
    let todo = plan::to_upload(&listing, &marker, audio);
    // Nothing to send is `synced` only when the marker blob is up as well: a marker whose upload failed goes up alone.
    if todo.is_empty() && !marker.blob_stale() {
        return FolderResult { status: "synced", uploaded: 0, failed: 0, code: None };
    }
    let mut issued = match io.token(false).await {
        Ok(i) => i,
        Err(StorageDenied::Refused(code)) => return latch_off(io, io.session(), code, 0, 0),
        Err(StorageDenied::Offline(_)) => {
            io.trace("storage sync: partial (offline)");
            return FolderResult { status: "partial", uploaded: 0, failed: (todo.len() as u32).max(1), code: None };
        }
        Err(_) => {
            io.trace("storage sync: off (not signed in with Microsoft)");
            return FolderResult::off(None);
        }
    };
    let (mut uploaded, mut failed, mut code) = (0u32, 0u32, None::<String>);
    for name in &todo {
        match put_file(io, &mut issued, base, folder_name, name, &folder.join(name)).await {
            Outcome::Done => {
                let md5 = listing.iter().find(|(n, _)| n == name).map(|(_, m)| m.clone()).unwrap_or_default();
                marker.files.insert(name.clone(), Uploaded { md5_b64: md5, uploaded_at: io.now() });
                if io.write_marker(folder, &marker).is_err() {
                    io.trace("storage sync: the marker could not be written");
                    return FolderResult { status: "partial", uploaded: uploaded + 1, failed: failed + 1, code: Some("marker".into()) };
                }
                uploaded += 1;
            }
            Outcome::Latch(c) => return latch_off(io, issued.session, c, uploaded, failed),
            Outcome::Failed(c) => {
                failed += 1;
                code.get_or_insert(c);
            }
            Outcome::Gave(c) => {
                failed += 1;
                io.trace("storage sync: partial (the service did not answer)");
                return FolderResult { status: "partial", uploaded, failed, code: code.or(c) };
            }
        }
    }
    if failed == 0 {
        // Every file is up: the marker goes last, as its own blob, so the container shows what was copied. `sent`
        // records that it went up; without it a failed marker blob would be sent again only after another file changed.
        match put_file(io, &mut issued, base, folder_name, MARKER, &folder.join(MARKER)).await {
            Outcome::Done => {
                marker.sent = Some(marker.digest());
                if io.write_marker(folder, &marker).is_err() {
                    io.trace("storage sync: the marker could not be written");
                    return FolderResult { status: "partial", uploaded, failed: 1, code: Some("marker".into()) };
                }
            }
            Outcome::Latch(c) => return latch_off(io, issued.session, c, uploaded, failed),
            Outcome::Failed(c) | Outcome::Gave(Some(c)) => {
                failed += 1;
                code = Some(c);
            }
            Outcome::Gave(None) => failed += 1,
        }
    }
    let status = if failed == 0 { "synced" } else { "partial" };
    io.trace(&format!("storage sync: {status}, {uploaded} uploaded, {failed} failed"));
    FolderResult { status, uploaded, failed, code }
}

/// The launch sweep: every folder of `names` that started after `since` (or already holds a marker), except
/// `exclude`, one after the other. The result is the worst status over the folders it tried; a latch ends the sweep.
pub(crate) async fn sweep(io: &impl StorageIo, base: &str, names: Vec<String>, since: i64, audio: bool, exclude: Option<&str>) -> FolderResult {
    let mut total = FolderResult { status: "synced", uploaded: 0, failed: 0, code: None };
    let mut names = names;
    names.sort();
    for name in names {
        if exclude == Some(name.as_str()) || !plan::folder_ok(&name) {
            continue;
        }
        if let Some(code) = live_latch(io) {
            return FolderResult { uploaded: total.uploaded, failed: total.failed, ..FolderResult::off(Some(code)) };
        }
        let Ok(folder) = io.resolve(&name) else {
            io.trace("storage sync: skipped (not inside the events folder)");
            continue;
        };
        let Some((meeting, mtime)) = io.meeting_json(&folder) else { continue };
        if !plan::has_mark(&meeting, OPEN_RECORDED_BY) {
            io.trace("storage sync: skipped (not recorded by this build)");
            continue;
        }
        let has_marker = !io.read_marker(&folder).files.is_empty();
        if !plan::sweep_includes(plan::started_at(&meeting, mtime), since, has_marker) {
            continue;
        }
        let r = sync_folder(io, base, &name, &folder, audio).await;
        total.uploaded += r.uploaded;
        total.failed += r.failed;
        if r.rank() > total.rank() {
            total.status = r.status;
            total.code = r.code.clone();
        }
        if r.status == "off" {
            break;
        }
    }
    total
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};
    use std::collections::{HashMap, VecDeque};

    use tauri::async_runtime::block_on;

    use super::*;

    const BASE: &str = "https://acmearvidmeetings.blob.core.windows.net/meetings/";
    const FOLDER: &str = "hinge-review_2026-11-20_101500";
    const MARKED: &str = r#"{"recordedBy":"arvid-open","startedAt":"2026-11-20T10:15:00Z"}"#;

    type Answers = (Option<u16>, Option<String>);

    /// Every dependency scripted; `log` is the order of the calls that matter.
    struct Fake {
        session: Cell<u64>,
        latch: RefCell<Option<Latch>>,
        tokens: RefCell<VecDeque<Result<Issued, StorageDenied>>>,
        token_calls: RefCell<Vec<bool>>,
        meeting: RefCell<Option<(String, i64)>>,
        listing: RefCell<Vec<(String, String)>>,
        lists: Cell<u32>,
        marker: RefCell<Marker>,
        /// Per file name, the answers in order; a file with none left (or none) is a 201.
        answers: RefCell<HashMap<String, VecDeque<Answers>>>,
        puts: RefCell<Vec<(String, String, String)>>, // (file name, url path, token)
        sleeps: RefCell<Vec<Duration>>,
        log: RefCell<Vec<String>>,
        traces: RefCell<Vec<String>>,
        resolves: RefCell<Vec<String>>,
    }

    fn issued(token: &str, session: u64) -> Issued {
        Issued { token: token.into(), email: "kari@example.com".into(), session }
    }

    impl Fake {
        fn new(files: &[(&str, &str)]) -> Self {
            Fake {
                session: Cell::new(1),
                latch: RefCell::new(None),
                tokens: RefCell::new(VecDeque::new()),
                token_calls: RefCell::new(vec![]),
                meeting: RefCell::new(Some((MARKED.into(), 0))),
                listing: RefCell::new(files.iter().map(|(n, m)| (n.to_string(), m.to_string())).collect()),
                lists: Cell::new(0),
                marker: RefCell::new(Marker::default()),
                answers: RefCell::new(HashMap::new()),
                puts: RefCell::new(vec![]),
                sleeps: RefCell::new(vec![]),
                log: RefCell::new(vec![]),
                traces: RefCell::new(vec![]),
                resolves: RefCell::new(vec![]),
            }
        }
        fn answer(&self, file: &str, a: &[(Option<u16>, Option<&str>)]) {
            self.answers.borrow_mut().insert(file.into(), a.iter().map(|(s, c)| (*s, c.map(String::from))).collect());
        }
        fn token_then(&self, t: Result<Issued, StorageDenied>) {
            self.tokens.borrow_mut().push_back(t);
        }
        fn put_names(&self) -> Vec<String> {
            self.puts.borrow().iter().map(|p| p.0.clone()).collect()
        }
        fn run(&self, audio: bool) -> FolderResult {
            block_on(sync_folder(self, BASE, FOLDER, Path::new("/events/f"), audio))
        }
        fn marker_files(&self) -> Vec<String> {
            self.marker.borrow().files.keys().cloned().collect()
        }
    }

    impl StorageIo for Fake {
        fn session(&self) -> u64 {
            self.session.get()
        }
        fn latch(&self) -> Option<Latch> {
            self.latch.borrow().clone()
        }
        fn set_latch(&self, l: Latch) {
            *self.latch.borrow_mut() = Some(l);
        }
        fn clear_latch(&self) {
            *self.latch.borrow_mut() = None;
        }
        async fn token(&self, force: bool) -> Result<Issued, StorageDenied> {
            self.token_calls.borrow_mut().push(force);
            self.tokens.borrow_mut().pop_front().unwrap_or_else(|| Ok(issued(if force { "fresh" } else { "tok" }, self.session.get())))
        }
        async fn put(&self, url: &Url, file: &Path, token: &str) -> Answers {
            let name = file.file_name().unwrap().to_string_lossy().to_string();
            self.log.borrow_mut().push(format!("put:{name}"));
            self.puts.borrow_mut().push((name.clone(), url.path().to_string(), token.to_string()));
            self.answers.borrow_mut().get_mut(&name).and_then(|q| q.pop_front()).unwrap_or((Some(201), None))
        }
        fn resolve(&self, name: &str) -> Result<PathBuf, String> {
            self.resolves.borrow_mut().push(name.to_string());
            Ok(PathBuf::from("/events").join(name))
        }
        fn meeting_json(&self, _folder: &Path) -> Option<(String, i64)> {
            self.meeting.borrow().clone()
        }
        async fn list(&self, _folder: &Path, _audio: bool) -> Result<Vec<(String, String)>, String> {
            self.lists.set(self.lists.get() + 1);
            Ok(self.listing.borrow().clone())
        }
        fn read_marker(&self, _folder: &Path) -> Marker {
            self.marker.borrow().clone()
        }
        fn write_marker(&self, _folder: &Path, m: &Marker) -> Result<(), String> {
            self.log.borrow_mut().push(format!("marker:{}", m.files.len()));
            *self.marker.borrow_mut() = m.clone();
            Ok(())
        }
        fn now(&self) -> String {
            "2026-11-20T10:20:00Z".into()
        }
        async fn sleep(&self, d: Duration) {
            self.sleeps.borrow_mut().push(d);
        }
        fn trace(&self, line: &str) {
            self.traces.borrow_mut().push(line.to_string());
        }
    }

    const FILES: [(&str, &str); 4] = [("transcript.txt", "T"), ("meeting.json", "M"), ("photo_01.jpg", "P"), ("notes.txt", "N")];

    #[test]
    fn a_good_folder_uploads_in_order_and_the_marker_last() {
        let f = Fake::new(&[FILES[0], FILES[1], FILES[2], FILES[3], ("assist.txt", "A"), ("audio_you.mp3", "U")]);
        let r = f.run(false);
        assert_eq!(r, FolderResult { status: "synced", uploaded: 4, failed: 0, code: None });
        assert_eq!(
            *f.log.borrow(),
            ["put:meeting.json", "marker:1", "put:notes.txt", "marker:2", "put:transcript.txt", "marker:3", "put:photo_01.jpg", "marker:4", "put:storage-sync.json", "marker:4"],
            "text, then photos; the marker is written after each file and goes up last; assist.txt and the off audio never"
        );
        let first = &f.puts.borrow()[0];
        assert_eq!(first.1, format!("/meetings/kari@example.com/{FOLDER}/meeting.json"));
        assert_eq!(first.2, "tok");
        assert_eq!(f.marker.borrow().files["notes.txt"], Uploaded { md5_b64: "N".into(), uploaded_at: "2026-11-20T10:20:00Z".into() });
        assert_eq!(*f.token_calls.borrow(), [false], "one token for the pass");
        // Nothing changed: the next pass sends nothing, not even the marker.
        let before = f.puts.borrow().len();
        assert_eq!(f.run(false), FolderResult { status: "synced", uploaded: 0, failed: 0, code: None });
        assert_eq!(f.puts.borrow().len(), before);
    }

    #[test]
    fn a_pass_after_a_crash_uploads_only_what_is_missing() {
        let f = Fake::new(&FILES);
        // The service goes away on the second file: the pass ends with the first one in the marker.
        f.answer("notes.txt", &[(Some(503), None), (Some(503), None), (Some(503), None)]);
        let r = f.run(false);
        assert_eq!(r.status, "partial");
        assert_eq!(f.marker_files(), ["meeting.json"]);
        assert!(!f.put_names().contains(&"storage-sync.json".to_string()), "the marker blob goes up only after a whole pass");
        f.puts.borrow_mut().clear();
        // The next pass (a restart would read the same marker from disk) sends only the rest.
        let r = f.run(false);
        assert_eq!(r, FolderResult { status: "synced", uploaded: 3, failed: 0, code: None });
        assert_eq!(f.put_names(), ["notes.txt", "transcript.txt", "photo_01.jpg", "storage-sync.json"]);
        // A file edited after its upload goes up again, alone.
        f.puts.borrow_mut().clear();
        f.listing.borrow_mut()[0].1 = "T2".into();
        assert_eq!(f.run(false).uploaded, 1);
        assert_eq!(f.put_names(), ["transcript.txt", "storage-sync.json"]);
        assert_eq!(f.marker.borrow().files["transcript.txt"].md5_b64, "T2");
    }

    #[test]
    fn a_failed_marker_blob_goes_up_on_the_next_pass() {
        let f = Fake::new(&FILES);
        f.answer("storage-sync.json", &[(Some(503), None), (Some(503), None), (Some(503), None)]);
        let r = f.run(false);
        assert_eq!((r.status, r.uploaded, r.failed), ("partial", 4, 1), "every file is up, the marker blob is not");
        assert!(f.marker.borrow().sent.is_none(), "not recorded as sent");
        // Second pass: every file matches, so only the marker goes up, and then the folder is synced.
        f.puts.borrow_mut().clear();
        let r = f.run(false);
        assert_eq!(r, FolderResult { status: "synced", uploaded: 0, failed: 0, code: None });
        assert_eq!(f.put_names(), ["storage-sync.json"]);
        assert_eq!(f.marker.borrow().sent, Some(f.marker.borrow().digest()));
        // Third pass: nothing goes up.
        f.puts.borrow_mut().clear();
        assert_eq!(f.run(false), FolderResult { status: "synced", uploaded: 0, failed: 0, code: None });
        assert!(f.puts.borrow().is_empty());
        // A marker file from an older build (no `sent`) goes up once, and a failing marker-only pass is partial.
        let f = Fake::new(&FILES);
        f.run(false);
        f.marker.borrow_mut().sent = None;
        f.answer("storage-sync.json", &[(Some(503), None), (Some(503), None), (Some(503), None)]);
        assert_eq!(f.run(false).status, "partial");
    }

    #[test]
    fn an_edited_file_whose_marker_blob_failed_sends_the_marker_next_pass() {
        let f = Fake::new(&FILES);
        assert_eq!(f.run(false).status, "synced");
        assert!(f.marker.borrow().sent.is_some(), "the marker blob is up and recorded");
        // One file is edited; its upload works but the marker blob fails: the pass is partial.
        f.listing.borrow_mut()[0].1 = "T2".into();
        f.puts.borrow_mut().clear();
        f.answer("storage-sync.json", &[(Some(503), None), (Some(503), None), (Some(503), None)]);
        let r = f.run(false);
        assert_eq!((r.status, r.uploaded, r.failed), ("partial", 1, 1));
        assert_eq!(f.put_names(), ["transcript.txt", "storage-sync.json", "storage-sync.json", "storage-sync.json"], "the marker blob is tried three times");
        // The next pass: every file matches, `sent` is set but from the older list, so only the marker goes up.
        f.puts.borrow_mut().clear();
        let r = f.run(false);
        assert_eq!(r, FolderResult { status: "synced", uploaded: 0, failed: 0, code: None });
        assert_eq!(f.put_names(), ["storage-sync.json"]);
        assert_eq!(f.marker.borrow().sent, Some(f.marker.borrow().digest()));
    }

    #[test]
    fn a_401_gets_one_fresh_token_then_latches() {
        // 401, then the fresh token works.
        let f = Fake::new(&[FILES[1]]);
        f.answer("meeting.json", &[(Some(401), Some("InvalidAuthenticationInfo"))]);
        assert_eq!(f.run(false).status, "synced");
        assert_eq!(*f.token_calls.borrow(), [false, true], "one forced refresh");
        let tokens: Vec<_> = f.puts.borrow().iter().map(|p| p.2.clone()).collect();
        assert_eq!(&tokens[..2], ["tok", "fresh"], "the retry carries the fresh token");
        assert!(f.latch.borrow().is_none());
        // 401 again after the fresh token: off, with the code, for this sign-in.
        let f = Fake::new(&FILES);
        f.answer("meeting.json", &[(Some(401), None), (Some(401), Some("InvalidAuthenticationInfo"))]);
        let r = f.run(false);
        assert_eq!(r, FolderResult { status: "off", uploaded: 0, failed: 0, code: Some("InvalidAuthenticationInfo".into()) });
        assert_eq!(*f.token_calls.borrow(), [false, true], "no second fresh token");
        assert_eq!(*f.latch.borrow(), Some(Latch { session: 1, code: "InvalidAuthenticationInfo".into() }));
        // The next call does nothing at all.
        f.puts.borrow_mut().clear();
        f.token_calls.borrow_mut().clear();
        assert_eq!(f.run(false).status, "off");
        assert!(f.puts.borrow().is_empty() && f.token_calls.borrow().is_empty());
    }

    #[test]
    fn a_403_latches_with_its_code_and_stops_the_pass() {
        let f = Fake::new(&FILES);
        f.answer("notes.txt", &[(Some(403), Some("AuthorizationPermissionMismatch"))]);
        let r = f.run(false);
        assert_eq!(r, FolderResult { status: "off", uploaded: 1, failed: 0, code: Some("AuthorizationPermissionMismatch".into()) });
        assert_eq!(f.put_names(), ["meeting.json", "notes.txt"], "the pass stops at the refusal");
        assert_eq!(f.latch.borrow().as_ref().map(|l| l.code.as_str()), Some("AuthorizationPermissionMismatch"));
        assert!(f.sleeps.borrow().is_empty(), "a refusal is not retried");
    }

    #[test]
    fn a_404_latches() {
        let f = Fake::new(&[FILES[1]]);
        f.answer("meeting.json", &[(Some(404), Some("ContainerNotFound"))]);
        assert_eq!(f.run(false).code.as_deref(), Some("ContainerNotFound"));
        assert!(f.latch.borrow().is_some());
        assert_eq!(f.run(false).status, "off");
        assert_eq!(f.puts.borrow().len(), 1);
    }

    #[test]
    fn a_503_is_retried_after_1s_and_5s_then_the_file_fails_and_the_pass_is_partial() {
        let f = Fake::new(&FILES);
        f.answer("meeting.json", &[(Some(503), Some("ServerBusy")), (Some(503), Some("ServerBusy")), (Some(503), Some("ServerBusy"))]);
        let r = f.run(false);
        assert_eq!(r, FolderResult { status: "partial", uploaded: 0, failed: 1, code: Some("ServerBusy".into()) });
        assert_eq!(f.put_names(), ["meeting.json"; 3], "three tries in all");
        assert_eq!(*f.sleeps.borrow(), [Duration::from_secs(1), Duration::from_secs(5)]);
        assert!(f.latch.borrow().is_none(), "a busy service latches nothing");
        // A network error and a 429 are the same kind of failure; the third try can succeed.
        let f = Fake::new(&[FILES[1]]);
        f.answer("meeting.json", &[(None, None), (Some(429), None)]);
        assert_eq!(f.run(false).status, "synced");
        assert_eq!(f.put_names().len(), 4, "two failures, the success, and the marker");
        assert_eq!(*f.sleeps.borrow(), [Duration::from_secs(1), Duration::from_secs(5)]);
    }

    #[test]
    fn a_400_fails_that_file_and_the_pass_goes_on() {
        let f = Fake::new(&FILES);
        f.answer("notes.txt", &[(Some(400), Some("Md5Mismatch"))]);
        let r = f.run(false);
        assert_eq!(r, FolderResult { status: "partial", uploaded: 3, failed: 1, code: Some("Md5Mismatch".into()) });
        assert_eq!(f.marker_files(), ["meeting.json", "photo_01.jpg", "transcript.txt"]);
        assert!(!f.put_names().contains(&"storage-sync.json".to_string()));
        assert!(f.latch.borrow().is_none());
    }

    #[test]
    fn a_refused_storage_token_latches_and_an_offline_one_does_not() {
        let f = Fake::new(&FILES);
        f.token_then(Err(StorageDenied::Refused("AADSTS65001".into())));
        let r = f.run(false);
        assert_eq!(r, FolderResult { status: "off", uploaded: 0, failed: 0, code: Some("AADSTS65001".into()) });
        assert_eq!(*f.latch.borrow(), Some(Latch { session: 1, code: "AADSTS65001".into() }));
        assert!(f.puts.borrow().is_empty());
        // Offline: partial, no latch, and the next pass works.
        let f = Fake::new(&FILES);
        f.token_then(Err(StorageDenied::Offline("token: error sending request for url (https://login.example/x)".into())));
        let r = f.run(false);
        assert_eq!(r, FolderResult { status: "partial", uploaded: 0, failed: 4, code: None });
        assert!(f.latch.borrow().is_none());
        assert!(f.traces.borrow().iter().all(|t| !t.contains("https://")), "no URL in a trace");
        assert_eq!(f.run(false).status, "synced");
        // Not signed in, not Microsoft, server mode: off, but nothing is remembered.
        for d in [StorageDenied::NotSignedIn, StorageDenied::NotMicrosoft, StorageDenied::DirectOff] {
            let f = Fake::new(&FILES);
            f.token_then(Err(d));
            assert_eq!(f.run(false), FolderResult::off(None));
            assert!(f.latch.borrow().is_none());
        }
    }

    #[test]
    fn a_latch_clears_on_a_new_sign_in_session() {
        let f = Fake::new(&[FILES[1]]);
        f.answer("meeting.json", &[(Some(403), Some("AuthorizationPermissionMismatch"))]);
        assert_eq!(f.run(false).status, "off");
        assert_eq!(f.run(false).status, "off", "same sign-in: still off");
        f.session.set(2);
        let r = f.run(false);
        assert_eq!(r.status, "synced", "a new sign-in tries again");
        assert!(f.latch.borrow().is_none());
        // A latch set by a pass that was running when the person signed in again is stale at once.
        f.set_latch(Latch { session: 2, code: "X".into() });
        f.session.set(3);
        assert!(live_latch(&f).is_none());
    }

    #[test]
    fn a_folder_without_the_mark_is_skipped_and_never_listed() {
        for meeting in [r#"{"schemaVersion":1}"#, r#"{"recordedBy":"arvid-capture"}"#, "not json"] {
            let f = Fake::new(&FILES);
            *f.meeting.borrow_mut() = Some((meeting.into(), 0));
            let r = f.run(false);
            assert_eq!(r, FolderResult { status: "skipped", uploaded: 0, failed: 0, code: Some("not-ours".into()) }, "{meeting}");
            assert_eq!(f.lists.get(), 0, "never listed");
            assert!(f.token_calls.borrow().is_empty() && f.puts.borrow().is_empty());
            assert!(!f.traces.borrow().is_empty(), "traced");
        }
        let f = Fake::new(&FILES);
        *f.meeting.borrow_mut() = None;
        assert_eq!(f.run(false).status, "skipped");
        // A name that climbs out is skipped before anything is read.
        let f = Fake::new(&FILES);
        let r = block_on(sync_folder(&f, BASE, "../x", Path::new("/events/../x"), false));
        assert_eq!(r.status, "skipped");
        assert_eq!(f.lists.get(), 0);
    }

    #[test]
    fn audio_goes_up_only_when_on() {
        let with_audio = [FILES[1], ("audio_you.mp3", "U"), ("audio_them.mp3", "H")];
        let f = Fake::new(&with_audio);
        // The fake lists everything it is given; the plan filters, as the real listing does.
        f.run(false);
        assert_eq!(f.put_names(), ["meeting.json", "storage-sync.json"]);
        let f = Fake::new(&with_audio);
        let r = f.run(true);
        assert_eq!(r.uploaded, 3);
        assert_eq!(f.put_names(), ["meeting.json", "audio_them.mp3", "audio_you.mp3", "storage-sync.json"]);
    }

    fn sweep_fake() -> Fake {
        let f = Fake::new(&[FILES[1]]);
        *f.meeting.borrow_mut() = Some((MARKED.into(), 0));
        f
    }

    fn run_sweep(f: &Fake, names: &[&str], since: i64, exclude: Option<&str>) -> FolderResult {
        block_on(sweep(f, BASE, names.iter().map(|n| n.to_string()).collect(), since, false, exclude))
    }

    #[test]
    fn the_sweep_takes_new_folders_skips_old_ones_and_the_excluded_one() {
        let started = 1_795_169_700; // MARKED's startedAt
        let f = sweep_fake();
        let r = run_sweep(&f, &["b", "a", "c"], started - 10, Some("c"));
        // (The fake has one marker for every folder, so the second folder finds its file already up.)
        assert_eq!(r, FolderResult { status: "synced", uploaded: 1, failed: 0, code: None });
        assert_eq!(*f.resolves.borrow(), ["a", "b"], "sorted; the excluded one is not even resolved");
        assert_eq!(f.lists.get(), 2, "both were tried");
        // Everything started before `since`: nothing goes up...
        let f = sweep_fake();
        let r = run_sweep(&f, &["a"], started + 10, None);
        assert_eq!((r.status, r.uploaded), ("synced", 0));
        assert!(f.puts.borrow().is_empty());
        // ...unless a marker from an earlier partial pass is there.
        let f = sweep_fake();
        f.marker.borrow_mut().files.insert("meeting.json".into(), Uploaded { md5_b64: "OLD".into(), uploaded_at: "x".into() });
        assert_eq!(run_sweep(&f, &["a"], started + 10, None).uploaded, 1);
        // An unmarked or foreign folder is skipped.
        let f = sweep_fake();
        *f.meeting.borrow_mut() = Some((r#"{"startedAt":"2026-11-20T10:15:00Z"}"#.into(), 0));
        assert_eq!(run_sweep(&f, &["a"], 0, None).uploaded, 0);
        assert!(f.puts.borrow().is_empty());
    }

    #[test]
    fn the_sweep_reports_the_worst_status_and_a_latch_ends_it() {
        // The first folder is busy (partial), the second goes up: partial overall, and both were tried.
        let f = sweep_fake();
        f.answer("meeting.json", &[(Some(503), None), (Some(503), None), (Some(503), None)]);
        let r = run_sweep(&f, &["a", "b"], 0, None);
        assert_eq!((r.status, r.failed), ("partial", 1));
        assert_eq!(f.lists.get(), 2, "the busy folder did not stop the sweep");
        // A refusal on the first ends the sweep: the second is never tried.
        let f = sweep_fake();
        f.answer("meeting.json", &[(Some(403), Some("AuthorizationPermissionMismatch"))]);
        let r = run_sweep(&f, &["a", "b"], 0, None);
        assert_eq!((r.status, r.code.as_deref()), ("off", Some("AuthorizationPermissionMismatch")));
        assert_eq!(f.puts.borrow().len(), 1);
        // Latched before the sweep starts: off with the code, nothing resolved.
        let f = sweep_fake();
        f.set_latch(Latch { session: 1, code: "ContainerNotFound".into() });
        let r = run_sweep(&f, &["a"], 0, None);
        assert_eq!((r.status, r.code.as_deref()), ("off", Some("ContainerNotFound")));
        assert!(f.resolves.borrow().is_empty());
    }
}
