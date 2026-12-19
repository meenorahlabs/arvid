//! One pass over a meeting folder, and the sweep over all of them: the decision loop, over a trait so the tests run it
//! against a fake and never touch the network, the disk or the clock. `app_io.rs` implements the trait for the app.
//!
//! The rules: a folder is this build's own (a plain name, `meeting.json` with the mark) and the team's (its
//! `meeting.json` says exactly `"visibility": "team"`), or it is skipped and never listed. Files go up in
//! `plan::order`, each with its own retries (a network error, 408, 429 or 5xx is tried 3 times, after 1 s and 5 s; a
//! 401 gets one fresh token). The marker is written after every file, and uploaded as its own blob last, only when
//! every file of the pass went up. A refusal (401 after a fresh token, 403, 404, a refused Storage token) ends the pass
//! as `off` and is recorded in the team state; the next pass starts with a fresh token, and a success clears it. A
//! transient failure ends the pass as `partial` and records nothing. There is no delete call here at all.
//!
//! A folder whose name, or whose sign-in name, fails `names::segment_ok` is skipped (`name`). A folder whose marker
//! says its files went to another storage, under another sign-in name, or to an unrecorded place is skipped
//! (`elsewhere`) before anything is listed or sent. The marker carries `by` and `where` from its first write.

use std::path::{Path, PathBuf};
// The tests' fake records the waits it is asked for.
#[cfg(test)]
use std::time::Duration;

use serde::Serialize;
use tauri::Url;

use super::names;
use super::plan::{self, By, Marker, Place, Sent, Uploaded, MARKER};
use super::put;
use super::request::{self, Requests, Tried};
use crate::identity::OPEN_RECORDED_BY;
use crate::login::access::{Issued, StorageDenied};
use crate::team::refusal::Answer as Refusal;

pub(crate) trait StorageIo: Requests {
    /// One Put Blob, the file streamed from disk. `(None, _)` is a network error; the second is `x-ms-error-code`.
    async fn put(&self, url: &Url, file: &Path, token: &str) -> (Option<u16>, Option<String>);
    /// A folder name under the events folder to the folder itself, or why it is not one of ours.
    fn resolve(&self, name: &str) -> Result<PathBuf, String>;
    /// `meeting.json` as text and its modification time (unix seconds), if the folder has one.
    fn meeting_json(&self, folder: &Path) -> Option<(String, i64)>;
    /// The names `plan::allowed` lets through, each with its md5 (base64).
    async fn list(&self, folder: &Path) -> Result<Vec<(String, String)>, String>;
    fn read_marker(&self, folder: &Path) -> Marker;
    /// Written to a temporary file, then renamed over the old one.
    fn write_marker(&self, folder: &Path, marker: &Marker) -> Result<(), String>;
    /// The upload time written into the marker.
    fn now(&self) -> String;
    /// The storage this pass was made ready with: the account and the container.
    fn place(&self) -> (String, String);
    /// The team sign-in's display name, when it has one.
    fn by_name(&self) -> Option<String>;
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

/// A code that may reach a trace or a result: 1 to 64 ASCII letters and digits (Azure's and Entra's codes), or `HTTP `
/// and three digits. Anything else, such as a text with an address in it, reads as `refused`.
pub(crate) fn safe_code(code: &str) -> String {
    let word = (1..=64).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_alphanumeric());
    let http = code.strip_prefix("HTTP ").is_some_and(|d| d.len() == 3 && d.bytes().all(|b| b.is_ascii_digit()));
    if word || http { code.to_string() } else { "refused".to_string() }
}

enum Outcome {
    Done,
    /// The pass is off and the team state has been told (the safe code, if there is one).
    Off(Option<String>),
    /// This file cannot be stored; the next may be.
    Failed(String),
    /// The service stayed unavailable for three tries: end the pass.
    Gave(Option<String>),
}

/// One file through the shared request loop. `fresh` says the token in use was fetched fresh for this pass.
async fn put_file(io: &impl StorageIo, issued: &mut Issued, fresh: &mut bool, base: &str, folder_name: &str, name: &str, path: &Path) -> Outcome {
    let url = put::blob_url(base, &issued.email, folder_name, name);
    let url = &url;
    let send = |token: String| async move {
        let (status, code) = io.put(url, path, &token).await;
        (status, code, ())
    };
    match request::attempt(io, issued, fresh, send, put::classify).await {
        Tried::Done(()) => Outcome::Done,
        Tried::Refused(c) => Outcome::Off(Some(c)),
        Tried::Failed(c) => Outcome::Failed(c),
        Tried::Gave(c) => Outcome::Gave(c),
        Tried::Denied(StorageDenied::Refused(c)) => Outcome::Off(Some(c)),
        Tried::Denied(StorageDenied::Offline(_)) => Outcome::Gave(None),
        Tried::Denied(_) => Outcome::Off(None),
    }
}

fn off(io: &impl StorageIo, code: Option<String>, uploaded: u32, failed: u32) -> FolderResult {
    let code = code.map(|c| safe_code(&c));
    match &code {
        Some(c) => io.trace(&format!("storage sync: off ({c})")),
        None => io.trace("storage sync: off"),
    }
    FolderResult { status: "off", uploaded, failed, code }
}

/// One folder. `folder_name` is its name under the events folder and `folder` its resolved path.
pub(crate) async fn sync_folder(io: &impl StorageIo, base: &str, folder_name: &str, folder: &Path) -> FolderResult {
    if !plan::folder_ok(folder_name) {
        io.trace("storage sync: skipped (not a plain folder name)");
        return FolderResult::skipped("folder-name");
    }
    let Some((meeting, _)) = io.meeting_json(folder) else {
        io.trace("storage sync: skipped (no meeting.json)");
        return FolderResult::skipped("no-meeting");
    };
    if !plan::has_mark(&meeting, OPEN_RECORDED_BY) {
        io.trace("storage sync: skipped (not recorded by this build)");
        return FolderResult::skipped("not-ours");
    }
    if !plan::shared_with_team(&meeting) {
        io.trace("storage sync: skipped (private)");
        return FolderResult::skipped("private");
    }
    if !names::segment_ok(folder_name) {
        io.trace("storage sync: skipped (name)");
        return FolderResult::skipped("name");
    }
    let mut marker = io.read_marker(folder);
    let (account, container) = io.place();
    let sent_under = match marker.sent_to() {
        Sent::Nothing => None,
        Sent::To(p) if p.account == account && p.container == container => Some(p.sent_under),
        Sent::To(_) | Sent::Unknown => {
            io.trace("storage sync: skipped (elsewhere)");
            return FolderResult::skipped("elsewhere");
        }
    };
    let listing = match io.list(folder).await {
        Ok(l) => l,
        Err(_) => {
            io.trace("storage sync: the folder could not be listed");
            return FolderResult { status: "partial", uploaded: 0, failed: 1, code: Some("list".into()) };
        }
    };
    let todo = plan::to_upload(&listing, &marker);
    // Nothing to send is `synced` only when the marker blob is up as well: a marker whose upload failed goes up alone.
    if todo.is_empty() && !marker.blob_stale() {
        return FolderResult { status: "synced", uploaded: 0, failed: 0, code: None };
    }
    // After a refusal the pass starts with a fresh token, so what the storage answers to it counts.
    let (mut issued, mut fresh) = match request::first_token(io).await {
        Ok(first) => first,
        Err(d) => {
            return match d {
                StorageDenied::Refused(code) => off(io, Some(code), 0, 0),
                StorageDenied::Offline(_) => {
                    io.trace("storage sync: partial (offline)");
                    FolderResult { status: "partial", uploaded: 0, failed: (todo.len() as u32).max(1), code: None }
                }
                _ => off(io, None, 0, 0),
            };
        }
    };
    if !names::segment_ok(&issued.email) {
        io.trace("storage sync: skipped (name)");
        return FolderResult::skipped("name");
    }
    if sent_under.is_some_and(|u| u != issued.email) {
        io.trace("storage sync: skipped (elsewhere)");
        return FolderResult::skipped("elsewhere");
    }
    marker.place = Some(Place { account, container, sent_under: issued.email.clone() });
    marker.by = Some(By { email: issued.email.clone(), name: io.by_name() });
    let (mut uploaded, mut failed, mut code, mut worked) = (0u32, 0u32, None::<String>, false);
    for name in &todo {
        match put_file(io, &mut issued, &mut fresh, base, folder_name, name, &folder.join(name)).await {
            Outcome::Done => {
                if !worked {
                    worked = true;
                    io.record(Refusal::Worked);
                }
                let md5 = listing.iter().find(|(n, _)| n == name).map(|(_, m)| m.clone()).unwrap_or_default();
                marker.files.insert(name.clone(), Uploaded { md5_b64: md5, uploaded_at: io.now() });
                if io.write_marker(folder, &marker).is_err() {
                    io.trace("storage sync: the marker could not be written");
                    return FolderResult { status: "partial", uploaded: uploaded + 1, failed: failed + 1, code: Some("marker".into()) };
                }
                uploaded += 1;
            }
            Outcome::Off(c) => return off(io, c, uploaded, failed),
            Outcome::Failed(c) => {
                failed += 1;
                code.get_or_insert(c);
            }
            Outcome::Gave(c) => {
                failed += 1;
                io.trace("storage sync: partial (the service did not answer)");
                return FolderResult { status: "partial", uploaded, failed, code: code.or(c).map(|c| safe_code(&c)) };
            }
        }
    }
    if failed == 0 {
        // Every file is up: the marker goes last, as its own blob, so the container shows what was copied. `sent`
        // records that it went up; without it a failed marker blob would be sent again only after another file changed.
        match put_file(io, &mut issued, &mut fresh, base, folder_name, MARKER, &folder.join(MARKER)).await {
            Outcome::Done => {
                if !worked {
                    io.record(Refusal::Worked);
                }
                marker.sent = Some(marker.digest());
                if io.write_marker(folder, &marker).is_err() {
                    io.trace("storage sync: the marker could not be written");
                    return FolderResult { status: "partial", uploaded, failed: 1, code: Some("marker".into()) };
                }
            }
            Outcome::Off(c) => return off(io, c, uploaded, failed),
            Outcome::Failed(c) | Outcome::Gave(Some(c)) => {
                failed += 1;
                code = Some(c);
            }
            Outcome::Gave(None) => failed += 1,
        }
    }
    let status = if failed == 0 { "synced" } else { "partial" };
    io.trace(&format!("storage sync: {status}, {uploaded} uploaded, {failed} failed"));
    FolderResult { status, uploaded, failed, code: code.map(|c| safe_code(&c)) }
}

/// The launch sweep: every folder of `names` that started after `since` (or already holds a marker), except
/// `exclude`, one after the other. The result is the worst status over the folders it tried; a latch ends the sweep.
pub(crate) async fn sweep(io: &impl StorageIo, base: &str, names: Vec<String>, since: i64, exclude: Option<&str>) -> FolderResult {
    let mut total = FolderResult { status: "synced", uploaded: 0, failed: 0, code: None };
    let mut names = names;
    names.sort();
    for name in names {
        if exclude == Some(name.as_str()) || !plan::folder_ok(&name) {
            continue;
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
        if !plan::shared_with_team(&meeting) {
            continue;
        }
        let has_marker = !io.read_marker(&folder).files.is_empty();
        if !plan::sweep_includes(plan::started_at(&meeting, mtime), since, has_marker) {
            continue;
        }
        let r = sync_folder(io, base, &name, &folder).await;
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
    const MARKED: &str = r#"{"recordedBy":"arvid-open","startedAt":"2026-11-20T10:15:00Z","visibility":"team"}"#;

    use crate::team::refusal::Answer as Refusal;

    type Answers = (Option<u16>, Option<String>);

    /// Every dependency scripted; `log` is the order of the calls that matter.
    struct Fake {
        /// What the team state says: the last answer was a refusal.
        refused: Cell<bool>,
        /// Every answer the run recorded, in order.
        records: RefCell<Vec<Refusal>>,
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
                refused: Cell::new(false),
                records: RefCell::new(vec![]),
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
        fn run(&self) -> FolderResult {
            block_on(sync_folder(self, BASE, FOLDER, Path::new("/events/f")))
        }
        fn marker_files(&self) -> Vec<String> {
            self.marker.borrow().files.keys().cloned().collect()
        }
    }

    use crate::meeting_storage::request::Requests;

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
            self.tokens.borrow_mut().pop_front().unwrap_or_else(|| Ok(issued(if force { "fresh" } else { "tok" }, 1)))
        }
        async fn sleep(&self, d: Duration) {
            self.sleeps.borrow_mut().push(d);
        }
        fn trace(&self, line: &str) {
            self.traces.borrow_mut().push(line.to_string());
        }
    }

    impl StorageIo for Fake {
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
        async fn list(&self, _folder: &Path) -> Result<Vec<(String, String)>, String> {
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
        fn place(&self) -> (String, String) {
            ("acmearvidmeetings".into(), "meetings".into())
        }
        fn by_name(&self) -> Option<String> {
            Some("Kari Nordmann".into())
        }
    }

    const FILES: [(&str, &str); 4] = [("transcript.txt", "T"), ("meeting.json", "M"), ("photo_01.jpg", "P"), ("notes.txt", "N")];

    #[test]
    fn a_good_folder_uploads_in_order_and_the_marker_last() {
        let f = Fake::new(&[FILES[0], FILES[1], FILES[2], FILES[3], ("assist.txt", "A"), ("audio_you.mp3", "U")]);
        let r = f.run();
        assert_eq!(r, FolderResult { status: "synced", uploaded: 4, failed: 0, code: None });
        assert_eq!(
            *f.log.borrow(),
            ["put:meeting.json", "marker:1", "put:notes.txt", "marker:2", "put:transcript.txt", "marker:3", "put:photo_01.jpg", "marker:4", "put:storage-sync.json", "marker:4"],
            "text, then photos; the marker is written after each file and goes up last; assist.txt and the sound never"
        );
        let first = &f.puts.borrow()[0];
        assert_eq!(first.1, format!("/meetings/kari@example.com/{FOLDER}/meeting.json"));
        assert_eq!(first.2, "tok");
        assert_eq!(f.marker.borrow().files["notes.txt"], Uploaded { md5_b64: "N".into(), uploaded_at: "2026-11-20T10:20:00Z".into() });
        assert_eq!(*f.token_calls.borrow(), [false], "one token for the pass");
        // Nothing changed: the next pass sends nothing, not even the marker.
        let before = f.puts.borrow().len();
        assert_eq!(f.run(), FolderResult { status: "synced", uploaded: 0, failed: 0, code: None });
        assert_eq!(f.puts.borrow().len(), before);
    }

    #[test]
    fn a_pass_after_a_crash_uploads_only_what_is_missing() {
        let f = Fake::new(&FILES);
        // The service goes away on the second file: the pass ends with the first one in the marker.
        f.answer("notes.txt", &[(Some(503), None), (Some(503), None), (Some(503), None)]);
        let r = f.run();
        assert_eq!(r.status, "partial");
        assert_eq!(f.marker_files(), ["meeting.json"]);
        assert!(!f.put_names().contains(&"storage-sync.json".to_string()), "the marker blob goes up only after a whole pass");
        f.puts.borrow_mut().clear();
        // The next pass (a restart would read the same marker from disk) sends only the rest.
        let r = f.run();
        assert_eq!(r, FolderResult { status: "synced", uploaded: 3, failed: 0, code: None });
        assert_eq!(f.put_names(), ["notes.txt", "transcript.txt", "photo_01.jpg", "storage-sync.json"]);
        // A file edited after its upload goes up again, alone.
        f.puts.borrow_mut().clear();
        f.listing.borrow_mut()[0].1 = "T2".into();
        assert_eq!(f.run().uploaded, 1);
        assert_eq!(f.put_names(), ["transcript.txt", "storage-sync.json"]);
        assert_eq!(f.marker.borrow().files["transcript.txt"].md5_b64, "T2");
    }

    #[test]
    fn a_failed_marker_blob_goes_up_on_the_next_pass() {
        let f = Fake::new(&FILES);
        f.answer("storage-sync.json", &[(Some(503), None), (Some(503), None), (Some(503), None)]);
        let r = f.run();
        assert_eq!((r.status, r.uploaded, r.failed), ("partial", 4, 1), "every file is up, the marker blob is not");
        assert!(f.marker.borrow().sent.is_none(), "not recorded as sent");
        // Second pass: every file matches, so only the marker goes up, and then the folder is synced.
        f.puts.borrow_mut().clear();
        let r = f.run();
        assert_eq!(r, FolderResult { status: "synced", uploaded: 0, failed: 0, code: None });
        assert_eq!(f.put_names(), ["storage-sync.json"]);
        assert_eq!(f.marker.borrow().sent, Some(f.marker.borrow().digest()));
        // Third pass: nothing goes up.
        f.puts.borrow_mut().clear();
        assert_eq!(f.run(), FolderResult { status: "synced", uploaded: 0, failed: 0, code: None });
        assert!(f.puts.borrow().is_empty());
        // A marker file from an older build (no `sent`) goes up once, and a failing marker-only pass is partial.
        let f = Fake::new(&FILES);
        f.run();
        f.marker.borrow_mut().sent = None;
        f.answer("storage-sync.json", &[(Some(503), None), (Some(503), None), (Some(503), None)]);
        assert_eq!(f.run().status, "partial");
    }

    #[test]
    fn an_edited_file_whose_marker_blob_failed_sends_the_marker_next_pass() {
        let f = Fake::new(&FILES);
        assert_eq!(f.run().status, "synced");
        assert!(f.marker.borrow().sent.is_some(), "the marker blob is up and recorded");
        // One file is edited; its upload works but the marker blob fails: the pass is partial.
        f.listing.borrow_mut()[0].1 = "T2".into();
        f.puts.borrow_mut().clear();
        f.answer("storage-sync.json", &[(Some(503), None), (Some(503), None), (Some(503), None)]);
        let r = f.run();
        assert_eq!((r.status, r.uploaded, r.failed), ("partial", 1, 1));
        assert_eq!(f.put_names(), ["transcript.txt", "storage-sync.json", "storage-sync.json", "storage-sync.json"], "the marker blob is tried three times");
        // The next pass: every file matches, `sent` is set but from the older list, so only the marker goes up.
        f.puts.borrow_mut().clear();
        let r = f.run();
        assert_eq!(r, FolderResult { status: "synced", uploaded: 0, failed: 0, code: None });
        assert_eq!(f.put_names(), ["storage-sync.json"]);
        assert_eq!(f.marker.borrow().sent, Some(f.marker.borrow().digest()));
    }

    #[test]
    fn a_401_gets_one_fresh_token_then_the_pass_stops_and_says_so() {
        // 401, then the fresh token works.
        let f = Fake::new(&[FILES[1]]);
        f.answer("meeting.json", &[(Some(401), Some("InvalidAuthenticationInfo"))]);
        assert_eq!(f.run().status, "synced");
        assert_eq!(*f.token_calls.borrow(), [false, true], "one forced refresh");
        let tokens: Vec<_> = f.puts.borrow().iter().map(|p| p.2.clone()).collect();
        assert_eq!(&tokens[..2], ["tok", "fresh"], "the retry carries the fresh token");
        assert_eq!(*f.records.borrow(), [Refusal::Worked], "one success, recorded once");
        // 401 again after the fresh token: this pass is off, with the code; the storage cannot be reached.
        let f = Fake::new(&FILES);
        f.answer("meeting.json", &[(Some(401), None), (Some(401), Some("InvalidAuthenticationInfo"))]);
        let r = f.run();
        assert_eq!(r, FolderResult { status: "off", uploaded: 0, failed: 0, code: Some("InvalidAuthenticationInfo".into()) });
        assert_eq!(*f.token_calls.borrow(), [false, true], "no second fresh token");
        assert_eq!(*f.records.borrow(), [Refusal::Unreachable]);
        // Nothing is latched: the next pass tries again, with a fresh token from the start.
        f.puts.borrow_mut().clear();
        f.token_calls.borrow_mut().clear();
        assert_eq!(f.run().status, "synced");
        assert_eq!(f.token_calls.borrow().first(), Some(&true));
    }

    #[test]
    fn a_403_stops_the_pass_and_is_recorded_as_a_mismatch() {
        let f = Fake::new(&FILES);
        f.answer("notes.txt", &[(Some(403), Some("AuthorizationPermissionMismatch"))]);
        let r = f.run();
        assert_eq!(r, FolderResult { status: "off", uploaded: 1, failed: 0, code: Some("AuthorizationPermissionMismatch".into()) });
        assert_eq!(f.put_names(), ["meeting.json", "notes.txt"], "the pass stops at the refusal");
        assert_eq!(*f.records.borrow(), [Refusal::Worked, Refusal::Mismatch { fresh: false }], "a cached token's refusal");
        assert!(f.sleeps.borrow().is_empty(), "a refusal is not retried");
        // The pass after a refusal starts with a fresh token, so its refusal counts.
        let f = Fake::new(&[FILES[1]]);
        f.refused.set(true);
        f.answer("meeting.json", &[(Some(403), Some("AuthorizationPermissionMismatch"))]);
        assert_eq!(f.run().status, "off");
        assert_eq!(*f.token_calls.borrow(), [true]);
        assert_eq!(*f.records.borrow(), [Refusal::Mismatch { fresh: true }]);
        // Any other 403 cannot reach the storage and is never counted towards the end of access.
        let f = Fake::new(&[FILES[1]]);
        f.answer("meeting.json", &[(Some(403), Some("AuthorizationFailure"))]);
        assert_eq!(f.run().code.as_deref(), Some("AuthorizationFailure"));
        assert_eq!(*f.records.borrow(), [Refusal::Unreachable]);
    }

    #[test]
    fn a_404_stops_the_pass_and_the_next_pass_tries_again() {
        let f = Fake::new(&[FILES[1]]);
        f.answer("meeting.json", &[(Some(404), Some("ContainerNotFound"))]);
        assert_eq!(f.run().code.as_deref(), Some("ContainerNotFound"));
        assert_eq!(*f.records.borrow(), [Refusal::Unreachable]);
        assert_eq!(f.run().status, "synced", "nothing is latched");
        assert_eq!(f.puts.borrow().len(), 3, "the refused put, then the file and the marker");
    }

    #[test]
    fn a_503_is_retried_after_1s_and_5s_then_the_file_fails_and_the_pass_is_partial() {
        let f = Fake::new(&FILES);
        f.answer("meeting.json", &[(Some(503), Some("ServerBusy")), (Some(503), Some("ServerBusy")), (Some(503), Some("ServerBusy"))]);
        let r = f.run();
        assert_eq!(r, FolderResult { status: "partial", uploaded: 0, failed: 1, code: Some("ServerBusy".into()) });
        assert_eq!(f.put_names(), ["meeting.json"; 3], "three tries in all");
        assert_eq!(*f.sleeps.borrow(), [Duration::from_secs(1), Duration::from_secs(5)]);
        assert!(f.records.borrow().is_empty(), "a busy service is no refusal");
        // A network error and a 429 are the same kind of failure; the third try can succeed.
        let f = Fake::new(&[FILES[1]]);
        f.answer("meeting.json", &[(None, None), (Some(429), None)]);
        assert_eq!(f.run().status, "synced");
        assert_eq!(f.put_names().len(), 4, "two failures, the success, and the marker");
        assert_eq!(*f.sleeps.borrow(), [Duration::from_secs(1), Duration::from_secs(5)]);
    }

    #[test]
    fn a_400_fails_that_file_and_the_pass_goes_on() {
        let f = Fake::new(&FILES);
        f.answer("notes.txt", &[(Some(400), Some("Md5Mismatch"))]);
        let r = f.run();
        assert_eq!(r, FolderResult { status: "partial", uploaded: 3, failed: 1, code: Some("Md5Mismatch".into()) });
        assert_eq!(f.marker_files(), ["meeting.json", "photo_01.jpg", "transcript.txt"]);
        assert!(!f.put_names().contains(&"storage-sync.json".to_string()));
        assert_eq!(*f.records.borrow(), [Refusal::Worked], "a file the storage refuses is no refusal of access");
    }

    #[test]
    fn a_refused_storage_token_stops_the_pass_and_an_offline_one_is_a_blip() {
        let f = Fake::new(&FILES);
        f.token_then(Err(StorageDenied::Refused("AADSTS65001".into())));
        let r = f.run();
        assert_eq!(r, FolderResult { status: "off", uploaded: 0, failed: 0, code: Some("AADSTS65001".into()) });
        assert_eq!(*f.records.borrow(), [Refusal::Unreachable]);
        assert!(f.puts.borrow().is_empty());
        // A session that ended, whatever its code: the team token has ended the team sign-in; the run records nothing.
        for code in ["AADSTS70043", "AADSTS50057", "invalid_grant"] {
            let f = Fake::new(&FILES);
            f.token_then(Err(StorageDenied::Ended(code.into())));
            assert_eq!(f.run(), FolderResult::off(None), "{code}");
            assert!(f.records.borrow().is_empty() && f.puts.borrow().is_empty(), "{code}");
        }
        // Offline: partial, nothing recorded, and the next pass works.
        let f = Fake::new(&FILES);
        f.token_then(Err(StorageDenied::Offline("token: error sending request for url (https://login.example/x)".into())));
        let r = f.run();
        assert_eq!(r, FolderResult { status: "partial", uploaded: 0, failed: 4, code: None });
        assert!(f.records.borrow().is_empty());
        assert!(f.traces.borrow().iter().all(|t| !t.contains("https://")), "no URL in a trace");
        assert_eq!(f.run().status, "synced");
        // Not signed in, server mode: off, nothing recorded.
        for d in [StorageDenied::NotSignedIn, StorageDenied::NotMicrosoft, StorageDenied::DirectOff] {
            let f = Fake::new(&FILES);
            f.token_then(Err(d));
            assert_eq!(f.run(), FolderResult::off(None));
            assert!(f.records.borrow().is_empty());
        }
    }

    #[test]
    fn a_pass_after_a_refusal_starts_with_a_fresh_token_and_a_success_clears_it() {
        let f = Fake::new(&[FILES[1]]);
        f.answer("meeting.json", &[(Some(403), Some("AuthorizationPermissionMismatch"))]);
        assert_eq!(f.run().status, "off");
        assert!(f.refused.get());
        f.token_calls.borrow_mut().clear();
        assert_eq!(f.run().status, "synced", "let in again: it works without a new import");
        assert_eq!(*f.token_calls.borrow(), [true], "the pass after a refusal never trusts a cached token");
        assert_eq!(f.records.borrow().last(), Some(&Refusal::Worked));
        assert!(!f.refused.get());
    }

    #[test]
    fn a_folder_without_the_mark_is_skipped_and_never_listed() {
        for meeting in [r#"{"schemaVersion":1}"#, r#"{"recordedBy":"arvid-capture"}"#, "not json"] {
            let f = Fake::new(&FILES);
            *f.meeting.borrow_mut() = Some((meeting.into(), 0));
            let r = f.run();
            assert_eq!(r, FolderResult { status: "skipped", uploaded: 0, failed: 0, code: Some("not-ours".into()) }, "{meeting}");
            assert_eq!(f.lists.get(), 0, "never listed");
            assert!(f.token_calls.borrow().is_empty() && f.puts.borrow().is_empty());
            assert!(!f.traces.borrow().is_empty(), "traced");
        }
        let f = Fake::new(&FILES);
        *f.meeting.borrow_mut() = None;
        assert_eq!(f.run().status, "skipped");
        // A name that climbs out is skipped before anything is read.
        let f = Fake::new(&FILES);
        let r = block_on(sync_folder(&f, BASE, "../x", Path::new("/events/../x")));
        assert_eq!(r.status, "skipped");
        assert_eq!(f.lists.get(), 0);
    }

    #[test]
    fn sound_never_goes_up() {
        let with_audio = [FILES[1], ("audio_you.mp3", "U"), ("audio_them.mp3", "H")];
        let f = Fake::new(&with_audio);
        // The fake lists everything it is given; the plan filters, as the real listing does.
        f.run();
        assert_eq!(f.put_names(), ["meeting.json", "storage-sync.json"], "no sound goes up, whatever the folder holds");
    }

    #[test]
    fn a_private_meeting_is_never_listed_or_sent_even_when_asked_by_name() {
        for v in [r#""visibility":"private""#, r#""visibility":"Team""#, r#""other":1"#] {
            let f = Fake::new(&FILES);
            *f.meeting.borrow_mut() = Some((MARKED.replace(r#""visibility":"team""#, v), 0));
            let r = f.run();
            assert_eq!(r, FolderResult { status: "skipped", uploaded: 0, failed: 0, code: Some("private".into()) }, "{v}");
            assert_eq!(f.lists.get(), 0, "never listed");
            assert!(f.token_calls.borrow().is_empty() && f.puts.borrow().is_empty() && f.records.borrow().is_empty());
        }
    }

    #[test]
    fn no_trace_or_result_carries_a_name_an_address_or_an_email() {
        let odd = "bad kari@example.com https://acmearvidmeetings.blob.core.windows.net/x";
        let f = Fake::new(&FILES);
        f.answer("notes.txt", &[(Some(400), Some(odd))]);
        let r1 = f.run();
        let g = Fake::new(&[FILES[1]]);
        g.answer("meeting.json", &[(Some(403), Some(odd))]);
        let r2 = g.run();
        let h = Fake::new(&FILES);
        h.token_then(Err(StorageDenied::Refused("the refreshed token names ola@example.com".into())));
        let r3 = h.run();
        assert_eq!((r1.code.as_deref(), r2.code.as_deref(), r3.code.as_deref()), (Some("refused"), Some("refused"), Some("refused")), "what is not a code reads as refused");
        let long = "A".repeat(64);
        assert_eq!(safe_code(&long), long, "64 letters and digits are a code");
        for not_a_code in ["A".repeat(65), String::new(), "HTTP 4031".into(), "HTTP 40".into(), "a-b".into(), "AADSTS 1".into()] {
            assert_eq!(safe_code(&not_a_code), "refused", "{not_a_code:?}");
        }
        for code in ["AuthorizationPermissionMismatch", "AADSTS65001", "HTTP 403", "X"] {
            assert_eq!(safe_code(code), code);
        }
        let mut lines: Vec<String> = [&f, &g, &h].iter().flat_map(|x| x.traces.borrow().clone()).collect();
        lines.extend([format!("{r1:?}"), format!("{r2:?}"), format!("{r3:?}")]);
        for line in &lines {
            for bad in ["@", "https://", "acmearvidmeetings", FOLDER] {
                assert!(!line.contains(bad), "{bad} in {line}");
            }
        }
    }

    fn sweep_fake() -> Fake {
        let f = Fake::new(&[FILES[1]]);
        *f.meeting.borrow_mut() = Some((MARKED.into(), 0));
        f
    }

    fn run_sweep(f: &Fake, names: &[&str], since: i64, exclude: Option<&str>) -> FolderResult {
        block_on(sweep(f, BASE, names.iter().map(|n| n.to_string()).collect(), since, exclude))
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
        f.marker.borrow_mut().place = Some(here());
        assert_eq!(run_sweep(&f, &["a"], started + 10, None).uploaded, 1);
        // An unmarked or foreign folder is skipped.
        let f = sweep_fake();
        *f.meeting.borrow_mut() = Some((r#"{"startedAt":"2026-11-20T10:15:00Z"}"#.into(), 0));
        assert_eq!(run_sweep(&f, &["a"], 0, None).uploaded, 0);
        assert!(f.puts.borrow().is_empty());
    }

    #[test]
    fn the_sweep_reports_the_worst_status_and_a_refusal_ends_it() {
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
        // A Private meeting in the sweep is passed over without a look at its files or a token.
        let f = sweep_fake();
        *f.meeting.borrow_mut() = Some((MARKED.replace(r#""visibility":"team""#, r#""visibility":"private""#), 0));
        let r = run_sweep(&f, &["a", "b"], 0, None);
        assert_eq!((r.status, r.uploaded), ("synced", 0));
        assert_eq!(f.lists.get(), 0);
        assert!(f.puts.borrow().is_empty() && f.token_calls.borrow().is_empty());
    }

    fn here() -> plan::Place {
        plan::Place { account: "acmearvidmeetings".into(), container: "meetings".into(), sent_under: "kari@example.com".into() }
    }

    #[test]
    fn the_marker_says_who_sent_it_and_where_from_its_first_write() {
        let f = Fake::new(&FILES);
        f.answer("notes.txt", &[(Some(503), None), (Some(503), None), (Some(503), None)]);
        assert_eq!(f.run().status, "partial");
        let m = f.marker.borrow().clone();
        assert_eq!(m.files.len(), 1, "one file up, the marker written once");
        assert_eq!(m.place, Some(here()));
        assert_eq!(m.by, Some(plan::By { email: "kari@example.com".into(), name: Some("Kari Nordmann".into()) }));
        assert_eq!(f.run().status, "synced", "the next pass, to the same storage, goes on");
        assert_eq!(f.marker.borrow().place, Some(here()));
    }

    #[test]
    fn a_meeting_whose_names_fail_the_rule_is_not_sent() {
        for folder in ["R&D kickoff", "CON", "notes.", "møte 😀"] {
            let f = Fake::new(&FILES);
            let r = block_on(sync_folder(&f, BASE, folder, &Path::new("/events").join(folder)));
            assert_eq!(r, FolderResult { status: "skipped", uploaded: 0, failed: 0, code: Some("name".into()) }, "{folder}");
            assert_eq!(f.lists.get(), 0, "never listed");
            assert!(f.token_calls.borrow().is_empty() && f.puts.borrow().is_empty());
        }
        // The sign-in name the folder would go under fails the rule: nothing goes up and the marker is not touched.
        let f = Fake::new(&FILES);
        f.token_then(Ok(Issued { token: "tok".into(), email: "kari&co@example.com".into(), session: 1 }));
        let r = f.run();
        assert_eq!((r.status, r.code.as_deref()), ("skipped", Some("name")));
        assert!(f.puts.borrow().is_empty());
        assert!(f.marker.borrow().files.is_empty() && f.marker.borrow().place.is_none());
    }

    #[test]
    fn a_marker_from_another_storage_or_without_where_is_not_sent_again() {
        let sent = |place: Option<plan::Place>| {
            let f = Fake::new(&FILES);
            let mut m = Marker::default();
            m.files.insert("meeting.json".into(), Uploaded { md5_b64: "OLD".into(), uploaded_at: "x".into() });
            m.place = place;
            *f.marker.borrow_mut() = m;
            f
        };
        let other = plan::Place { account: "otherarvidmeetings".into(), ..here() };
        let archive = plan::Place { container: "archive".into(), ..here() };
        for place in [None, Some(other), Some(archive)] {
            let f = sent(place.clone());
            let r = f.run();
            assert_eq!(r, FolderResult { status: "skipped", uploaded: 0, failed: 0, code: Some("elsewhere".into()) }, "{place:?}");
            assert_eq!(f.lists.get(), 0, "never listed");
            assert!(f.token_calls.borrow().is_empty() && f.puts.borrow().is_empty());
            assert_eq!(f.marker.borrow().place, place, "the marker is left as it was");
        }
        // The same storage, sent under another sign-in name: nothing goes up under today's name.
        let f = sent(Some(plan::Place { sent_under: "kari.nordmann@example.com".into(), ..here() }));
        let r = f.run();
        assert_eq!((r.status, r.code.as_deref()), ("skipped", Some("elsewhere")));
        assert!(f.puts.borrow().is_empty());
        // The same storage and name: the changed files go up as before.
        let f = sent(Some(here()));
        assert_eq!(f.run().uploaded, 4);
    }

    #[test]
    fn the_new_skips_trace_fixed_words_only() {
        let f = Fake::new(&FILES);
        block_on(sync_folder(&f, BASE, "R&D kickoff", Path::new("/events/R&D kickoff")));
        let g = Fake::new(&FILES);
        g.token_then(Ok(Issued { token: "tok".into(), email: "kari&co@example.com".into(), session: 1 }));
        g.run();
        let h = Fake::new(&FILES);
        h.marker.borrow_mut().files.insert("meeting.json".into(), Uploaded { md5_b64: "OLD".into(), uploaded_at: "x".into() });
        h.marker.borrow_mut().place = Some(plan::Place { account: "otherarvidmeetings".into(), ..here() });
        h.run();
        let lines: Vec<String> = [&f, &g, &h].iter().flat_map(|x| x.traces.borrow().clone()).collect();
        assert!(lines.len() >= 3, "each skip is traced: {lines:?}");
        for line in &lines {
            for bad in ["@", "R&D", "acmearvidmeetings", "otherarvidmeetings", "Kari", FOLDER] {
                assert!(!line.contains(bad), "{bad} in {line}");
            }
        }
    }
}
