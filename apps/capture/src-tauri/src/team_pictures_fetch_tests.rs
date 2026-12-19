//! One colleague's photo fetched over a fake storage, as the window and the door both ask for it: checked against the
//! area's record, fetched once through the uploader's request loop with the picture cap as the read's bound, its md5
//! and header checked before anything keeps it, then read from the cache; a removal that arrives meanwhile leaves the
//! cache empty; a refusal is recorded as a pass records it; where the team's meetings do not show, nothing is asked,
//! read or made; nothing traced or logged names a meeting, a person or a picture. The fake never waits. Made-up names only. Wired from `lib.rs` as `#[cfg(test)] mod team_pictures_fetch_tests;`.

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::time::Duration;

use tauri::async_runtime::block_on;
use tauri::Url;

use crate::login::access::{Issued, StorageDenied};
use crate::meeting_storage::put::name_url;
use crate::meeting_storage::request::Requests;
use crate::team::refusal::Answer as Refusal;
use crate::team_area::backup::Runner;
use crate::team_area::fetch::FetchIo;
use crate::team_pictures::app::{answer, line, Why};
use crate::team_pictures::ask::md5_hex;
use crate::team_pictures::cache::{dir_for, follow, Caps, CAPS};
use crate::team_pictures::fetch::{one, Got};
use crate::team_pictures::Code;
use crate::team_pictures_tests::{area_with, jpeg, kari_id, md5, meeting, png, BASE, BUDGET, KARI, KARI_LISTED};

struct NoBackup;

impl Runner for NoBackup {
    fn run(&self, _program: &str, _args: &[std::ffi::OsString]) -> bool {
        true
    }
}

type Status = (Option<u16>, Option<String>);

/// A storage with blobs by address, scripted answers before them, and every request kept; `during` runs once, while
/// the first request is on its way.
#[derive(Default)]
struct Store {
    blobs: RefCell<HashMap<String, Vec<u8>>>,
    answers: RefCell<HashMap<String, VecDeque<Status>>>,
    gets: RefCell<Vec<(String, usize)>>,
    records: RefCell<Vec<Refusal>>,
    traces: RefCell<Vec<String>>,
    during: RefCell<Option<Box<dyn FnOnce()>>>,
}

impl Store {
    fn blob(&self, name: &str, bytes: &[u8]) {
        self.blobs.borrow_mut().insert(name_url(BASE, name).to_string(), bytes.to_vec());
    }
    fn answer(&self, name: &str, a: &[(Option<u16>, Option<&str>)]) {
        self.answers.borrow_mut().insert(name_url(BASE, name).to_string(), a.iter().map(|(s, c)| (*s, c.map(String::from))).collect());
    }
    fn fetch(&self, area: &Path, id: &str, name: &str, caps: &Caps) -> Result<Got, Code> {
        block_on(one(self, &NoBackup, BASE, area, id, name, caps))
    }
}

impl Requests for Store {
    fn refused_before(&self) -> bool {
        false
    }
    fn record(&self, answer: Refusal) {
        self.records.borrow_mut().push(answer);
    }
    async fn token(&self, _force: bool) -> Result<Issued, StorageDenied> {
        Ok(Issued { token: "tok".into(), email: "nina@example.com".into(), session: 1 })
    }
    async fn sleep(&self, _d: Duration) {}
    fn trace(&self, line: &str) {
        self.traces.borrow_mut().push(line.to_string());
    }
}

impl FetchIo for Store {
    async fn get(&self, url: &Url, _token: &str, _headers: &[(&'static str, String)], max_bytes: usize) -> (Option<u16>, Option<String>, Vec<u8>) {
        self.gets.borrow_mut().push((url.to_string(), max_bytes));
        let during = self.during.borrow_mut().take();
        if let Some(f) = during {
            f();
        }
        if let Some((s, c)) = self.answers.borrow_mut().get_mut(url.as_str()).and_then(VecDeque::pop_front) {
            return (s, c, Vec::new());
        }
        match self.blobs.borrow().get(url.as_str()) {
            Some(b) => (Some(200), None, b[..b.len().min(max_bytes + 1)].to_vec()),
            None => (Some(404), Some("BlobNotFound".into()), Vec::new()),
        }
    }
    fn own(&self, _today: &str) -> Vec<String> {
        vec![]
    }
    fn still(&self) -> bool {
        true
    }
    fn ended(&self) -> bool {
        false
    }
    fn now_ms(&self) -> i64 {
        1_797_606_000_000
    }
}

fn listed(name: &str) -> String {
    format!("{KARI_LISTED}/{BUDGET}/{name}")
}

#[test]
fn a_colleague_s_photo_is_fetched_once_checked_kept_and_then_read_from_the_cache() {
    let t = tempfile::tempdir().unwrap();
    let photo = jpeg(4, 3);
    let area = area_with(t.path(), &[("photo_01.jpg", &photo)]);
    let s = Store::default();
    s.blob(&listed("photo_01.jpg"), &photo);
    let first = s.fetch(&area, &kari_id(), "photo_01.jpg", &CAPS).expect("fetched");
    assert_eq!((first.picture.bytes.clone(), first.picture.mime, first.fetched), (photo.clone(), "image/jpeg", true));
    assert_eq!(*s.gets.borrow(), [(name_url(BASE, &listed("photo_01.jpg")).to_string(), CAPS.picture as usize)], "one request, to the record's address, read to the picture cap");
    assert_eq!(*s.records.borrow(), [Refusal::Worked], "the storage answered: recorded as a pass records it");
    let again = s.fetch(&area, &kari_id(), "photo_01.jpg", &CAPS).expect("from the cache");
    assert_eq!((again.picture.bytes, again.fetched), (photo, false));
    assert_eq!(s.gets.borrow().len(), 1, "the second read asked the storage nothing");
    for (id, name) in [("budget-review_2026-12-18_150000".to_string(), "photo_01.jpg"), (kari_id(), "photo_02.jpg"), (kari_id(), "../photo_01.jpg")] {
        assert_eq!(s.fetch(&area, &id, name, &CAPS).map(|_| ()), Err(Code::NotFound), "{id} {name}");
    }
    assert_eq!(s.gets.borrow().len(), 1, "a request Arvid refuses asks the storage nothing");
}

#[test]
fn bytes_the_record_does_not_name_or_the_limits_do_not_allow_are_refused_and_never_kept() {
    let small = Caps { total: CAPS.total, picture: 64 };
    let mut at_cap = jpeg(4, 3);
    at_cap.resize(64, 0);
    let mut over = jpeg(4, 3);
    over.resize(65, 0);
    let rows: Vec<(Vec<u8>, Vec<u8>, Caps, Result<(), Code>, &str)> = vec![
        (jpeg(4, 3), jpeg(5, 3), CAPS, Err(Code::Md5), "bytes other than the ones the record names"),
        (over.clone(), over, small, Err(Code::TooLarge), "one byte over the picture cap"),
        (at_cap.clone(), at_cap, small, Ok(()), "exactly the picture cap"),
        (jpeg(12_001, 1), jpeg(12_001, 1), CAPS, Err(Code::Header), "over the picture limits"),
        (png(4, 3), png(4, 3), CAPS, Err(Code::Form), "a PNG named .jpg"),
    ];
    for (named, served, caps, want, why) in rows {
        let t = tempfile::tempdir().unwrap();
        let area = area_with(t.path(), &[("photo_01.jpg", &named)]);
        let s = Store::default();
        s.blob(&listed("photo_01.jpg"), &served);
        assert_eq!(s.fetch(&area, &kari_id(), "photo_01.jpg", &caps).map(|_| ()), want, "{why}");
        assert_eq!(s.gets.borrow()[0].1, caps.picture as usize, "{why}: the storage is read to the cap");
        assert_eq!(dir_for(&area).exists(), want.is_ok(), "{why}: kept only when every check passed");
    }
}

#[test]
fn a_removal_that_arrives_while_a_photo_is_fetched_leaves_the_cache_empty() {
    let t = tempfile::tempdir().unwrap();
    let photo = jpeg(4, 3);
    let area = area_with(t.path(), &[("photo_01.jpg", &photo)]);
    let s = Store::default();
    s.blob(&listed("photo_01.jpg"), &photo);
    let a = area.clone();
    *s.during.borrow_mut() = Some(Box::new(move || {
        // Disconnect or "Index my meetings" off: the area goes under the pass lock, then the cache follows it.
        std::fs::remove_dir_all(&a).unwrap();
        follow(&a);
    }));
    assert_eq!(s.fetch(&area, &kari_id(), "photo_01.jpg", &CAPS).map(|_| ()), Err(Code::Gone));
    assert!(!dir_for(&area).exists(), "nothing was kept, and no folder was made again");
}

#[test]
fn where_the_team_s_meetings_do_not_show_the_answer_is_off_and_nothing_is_asked_read_or_made() {
    let t = tempfile::tempdir().unwrap();
    let photo = jpeg(4, 3);
    let area = area_with(t.path(), &[("photo_01.jpg", &photo)]);
    let s = Store::default();
    s.blob(&listed("photo_01.jpg"), &photo);
    let ask = |root: Option<&Path>, io: Option<&Store>| block_on(answer(root, io, BASE, &NoBackup, &kari_id(), "photo_01.jpg", &CAPS)).map(|g| g.fetched);
    assert_eq!(ask(None, Some(&s)), Err(Code::Off), "the index's team rule gave no folder: off, access ended, index off, not connected");
    assert_eq!(ask(Some(&area), None), Err(Code::Off), "no storage connection");
    assert!(s.gets.borrow().is_empty() && s.records.borrow().is_empty(), "the storage was asked nothing");
    assert!(!dir_for(&area).exists(), "no folder was made");
    assert_eq!(ask(Some(&area), Some(&s)), Ok(true), "with the folder the rule gives, the photo is fetched");
    let kept = dir_for(&area).join(KARI).join(BUDGET).join(md5_hex(&md5(&photo)).expect("a well-formed md5"));
    let long_ago = std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000_000);
    std::fs::File::options().write(true).open(&kept).unwrap().set_modified(long_ago).unwrap();
    assert_eq!(ask(None, Some(&s)), Err(Code::Off), "a kept photo is not handed over either");
    assert_eq!(std::fs::metadata(&kept).unwrap().modified().unwrap(), long_ago, "the cache was not read: a read marks the photo as opened now");
    assert_eq!(s.gets.borrow().len(), 1);
}

#[test]
fn a_refusal_is_recorded_as_a_pass_records_it_and_a_missing_photo_is_only_that_photo() {
    let t = tempfile::tempdir().unwrap();
    let area = area_with(t.path(), &[("photo_01.jpg", &jpeg(4, 3))]);
    let s = Store::default();
    s.answer(&listed("photo_01.jpg"), &[(Some(403), Some("AuthorizationPermissionMismatch"))]);
    assert_eq!(s.fetch(&area, &kari_id(), "photo_01.jpg", &CAPS).map(|_| ()), Err(Code::Storage("AuthorizationPermissionMismatch".into())));
    assert_eq!(s.records.borrow().len(), 1);
    assert_ne!(s.records.borrow()[0], Refusal::Worked, "the refusal reaches the team state");
    let s = Store::default();
    assert_eq!(s.fetch(&area, &kari_id(), "photo_01.jpg", &CAPS).map(|_| ()), Err(Code::Storage("BlobNotFound".into())));
    assert_eq!(*s.records.borrow(), [Refusal::Worked], "a photo that is gone is no refusal");
    assert!(!dir_for(&area).exists());
}

#[test]
fn nothing_a_photo_fetch_traces_or_logs_names_a_meeting_a_person_or_a_picture() {
    let marker = "zebrafinke";
    let t = tempfile::tempdir().unwrap();
    let area = t.path().join("team");
    let (email, listed_as, folder) = (format!("kari.{marker}@example.com"), format!("Kari.{marker}@Example.com"), format!("{marker}_2026-12-18_150000"));
    let photo: Vec<u8> = jpeg(4, 3).into_iter().chain(marker.bytes()).collect();
    let other: Vec<u8> = jpeg(4, 3).into_iter().chain(format!("{marker}2").bytes()).collect();
    meeting(&area, &email, &listed_as, &folder, &[("photo_01.jpg", &photo), ("photo_02.jpg", &other)]);
    let id = format!("{email}/{folder}");
    let s = Store::default();
    s.blob(&format!("{listed_as}/{folder}/photo_01.jpg"), &photo);
    s.answer(&format!("{listed_as}/{folder}/photo_02.jpg"), &[(Some(403), Some("AuthorizationFailure"))]);
    let ok = s.fetch(&area, &id, "photo_01.jpg", &CAPS);
    let refused = s.fetch(&area, &id, "photo_02.jpg", &CAPS);
    let cached = s.fetch(&area, &id, "photo_01.jpg", &CAPS);
    assert!(ok.is_ok() && refused.is_err() && cached.is_ok());
    let mut said: Vec<String> = s.traces.borrow().clone();
    said.extend(line(Why::Page, &ok, 12));
    said.extend(line(Why::Door, &refused, 7));
    assert!(said.iter().all(|l| !l.to_lowercase().contains(marker) && !l.contains("photo_0") && !l.contains("example.com") && !l.contains("https")), "{said:?}");
    assert_eq!(line(Why::Page, &ok, 12), Some("team: picture why=page ok ms=12".to_string()));
    assert_eq!(line(Why::Door, &refused, 7), Some("team: picture why=door error=AuthorizationFailure ms=7".to_string()));
    assert_eq!(line(Why::Door, &Err(Code::Md5), 3), Some("team: picture why=door error=md5 ms=3".to_string()));
    assert_eq!(line(Why::Page, &Err(Code::Storage("no such/code".into())), 3), Some("team: picture why=page error=refused ms=3".to_string()), "a code that is not one word is not written");
    assert_eq!(line(Why::Page, &cached, 1), None, "a photo from the cache writes no line");
}

#[test]
fn a_kept_copy_that_no_longer_matches_its_record_is_never_handed_over_and_is_fetched_again() {
    let t = tempfile::tempdir().unwrap();
    let photo = jpeg(4, 3);
    let area = area_with(t.path(), &[("photo_01.jpg", &photo)]);
    let s = Store::default();
    s.blob(&listed("photo_01.jpg"), &photo);
    s.fetch(&area, &kari_id(), "photo_01.jpg", &CAPS).expect("fetched");
    let kept = dir_for(&area).join(KARI).join(BUDGET).join(md5_hex(&md5(&photo)).expect("a well-formed md5"));
    std::fs::write(&kept, jpeg(5, 3)).unwrap();
    let again = s.fetch(&area, &kari_id(), "photo_01.jpg", &CAPS).expect("fetched again");
    assert_eq!((again.picture.bytes, again.fetched), (photo.clone(), true), "a copy whose md5 is not the record's is not handed over");
    assert_eq!(s.gets.borrow().len(), 2, "it is asked of the storage again");
    assert_eq!(std::fs::read(&kept).unwrap(), photo, "and kept whole again");
}
