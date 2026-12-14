//! The index file and the scan:one SQLite file `meetings.sqlite`
//! that is only ever a copy (a wrong id or version, a damaged file or "not a database" is deleted and made again, and
//! only that file), a `vectors.sqlite` beside it that is made once, empty, and never touched again, files readable by
//! this user only, and a scan that re-reads only changed folders, keeps each read file's text beside its passages,
//! keeps the full-text tables in step by hand, and never removes a row because the events folder could not be read.

#[path = "support/fixtures.rs"]
mod fixtures;

use std::fs;
use std::path::{Path, PathBuf};

use arvid_index::scan::{self, ScanError, ScanObserver, UnreadableReason};
use arvid_index::store::{self, Health, Opened, RebuildReason, Recovery, Store, StoreError};
use arvid_index::{APPLICATION_ID, INDEX_FILE, INDEX_VERSION, VECTORS_FILE, VECTORS_VERSION};
use fixtures::*;
use rusqlite::Connection;
use sha2::{Digest, Sha256};

fn count(c: &Connection, sql: &str) -> i64 {
    c.query_row(sql, [], |r| r.get(0)).unwrap()
}

fn pragma(path: &Path, name: &str) -> i64 {
    let c = Connection::open(path).unwrap();
    c.query_row(&format!("PRAGMA {name}"), [], |r| r.get(0)).unwrap()
}

fn hash(path: &Path) -> String {
    Sha256::digest(fs::read(path).unwrap()).iter().map(|b| format!("{b:02x}")).collect()
}

fn word(c: &Connection, w: &str) -> i64 {
    c.query_row("SELECT count(*) FROM passages_word WHERE passages_word MATCH ?1", [format!("\"{w}\"")], |r| r.get(0))
        .unwrap()
}

fn rows(c: &Connection) -> (Vec<(String, String, String)>, Vec<(String, String, i64, i64, String)>) {
    let mut m = c.prepare("SELECT id, title, fingerprint FROM meetings ORDER BY id").unwrap();
    let meetings = m.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().map(Result::unwrap).collect();
    let mut p = c
        .prepare("SELECT meeting_id, file, line_start, line_end, text_sha FROM passages ORDER BY meeting_id, file, line_start")
        .unwrap();
    let passages = p.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).unwrap().map(Result::unwrap).collect();
    (meetings, passages)
}

fn scanned(f: &Fixture) -> Store {
    let (mut s, _) = Store::open(&f.index).unwrap();
    scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    s
}

#[derive(Default)]
struct Watch {
    progress: Vec<(usize, usize)>,
    stop_after: Option<usize>,
    append_once: Option<(PathBuf, String)>,
}

impl ScanObserver for Watch {
    fn progress(&mut self, done: usize, total: usize) {
        self.progress.push((done, total));
    }
    fn should_stop(&self) -> bool {
        self.stop_after.is_some_and(|n| self.progress.len() >= n)
    }
    fn after_read(&mut self, meeting: &str) {
        if meeting == NORWEGIAN {
            if let Some((path, line)) = self.append_once.take() {
                let mut text = fs::read_to_string(&path).unwrap();
                text.push_str(&line);
                fs::write(&path, text).unwrap();
            }
        }
    }
}

#[test]
fn the_names_and_numbers_the_file_carries() {
    assert_eq!((INDEX_FILE, VECTORS_FILE), ("meetings.sqlite", "vectors.sqlite"));
    assert_eq!((INDEX_VERSION, VECTORS_VERSION), (3, 1));
    assert_eq!(APPLICATION_ID, 0x4152_5649);
    assert_eq!(scan::MAX_TEXT_BYTES, 16 * 1024 * 1024, "the text cap equals the answer cap");
    assert_eq!(store::vectors_path(Path::new("/x/index/meetings.sqlite")), PathBuf::from("/x/index/vectors.sqlite"));
}

#[test]
fn a_new_index_carries_its_id_and_version_and_vectors_sqlite_is_made_empty_beside_it() {
    let f = empty();
    let (s, opened) = Store::open(&f.index).unwrap();
    assert_eq!(opened, Opened::Created);
    drop(s);
    assert_eq!(pragma(&f.index, "application_id"), APPLICATION_ID as i64);
    assert_eq!(pragma(&f.index, "user_version"), INDEX_VERSION as i64);
    let v = store::vectors_path(&f.index);
    assert_eq!(pragma(&v, "user_version"), VECTORS_VERSION as i64);
    let c = Connection::open(&v).unwrap();
    assert_eq!(count(&c, "SELECT count(*) FROM vector_spaces"), 0);
    assert_eq!(count(&c, "SELECT count(*) FROM passage_vectors"), 0);
    let cols: Vec<String> =
        c.prepare("SELECT name FROM pragma_table_info('vector_spaces')").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert_eq!(cols, ["space", "family", "model", "dim", "format", "norm", "metric", "created_at"]);
    let cols: Vec<String> =
        c.prepare("SELECT name FROM pragma_table_info('passage_vectors')").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert_eq!(cols, ["text_sha", "space", "vec", "created_at"]);
    let (_s, opened) = Store::open(&f.index).unwrap();
    assert_eq!(opened, Opened::Kept);
}

#[cfg(unix)]
#[test]
fn the_index_folder_is_0700_and_every_file_in_it_0600() {
    use std::os::unix::fs::PermissionsExt;
    let f = tree();
    let s = scanned(&f);
    let folder = f.index.parent().unwrap();
    assert_eq!(fs::metadata(folder).unwrap().permissions().mode() & 0o777, 0o700, "the helper made the folder");
    let mut seen = Vec::new();
    for e in fs::read_dir(folder).unwrap() {
        let e = e.unwrap();
        seen.push(e.file_name().to_string_lossy().into_owned());
        assert_eq!(e.metadata().unwrap().permissions().mode() & 0o777, 0o600, "{:?}", e.file_name());
    }
    assert!(seen.contains(&"meetings.sqlite".to_string()) && seen.contains(&"vectors.sqlite".to_string()), "{seen:?}");
    drop(s);
}

#[test]
fn vectors_sqlite_is_never_written_again() {
    let f = tree();
    let (s, _) = Store::open(&f.index).unwrap();
    drop(s);
    let v = store::vectors_path(&f.index);
    Connection::open(&v)
        .unwrap()
        .execute("INSERT INTO vector_spaces VALUES ('test/model@1/8/plain','embed','model',8,'f32','unit','cosine',1)", [])
        .unwrap();
    let before = hash(&v);
    let mut s = scanned(&f);
    scan::rebuild(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    drop(s);
    Connection::open(&f.index).unwrap().execute_batch("PRAGMA user_version = 99").unwrap();
    let (s, opened) = Store::open(&f.index).unwrap();
    assert_eq!(opened, Opened::Rebuilt(RebuildReason::WrongVersion));
    drop(s);
    fs::write(&f.index, b"not a database at all").unwrap();
    let (s, _) = Store::open(&f.index).unwrap();
    drop(s);
    assert_eq!(hash(&v), before, "vectors.sqlite changed");
}

#[test]
fn a_vectors_file_that_is_not_a_database_is_left_as_it_is() {
    let f = empty();
    fs::create_dir_all(f.index.parent().unwrap()).unwrap();
    let v = store::vectors_path(&f.index);
    fs::write(&v, b"someone else's file").unwrap();
    let (s, _) = Store::open(&f.index).unwrap();
    drop(s);
    assert_eq!(fs::read(&v).unwrap(), b"someone else's file");
}

#[test]
fn a_wrong_application_id_or_version_is_deleted_and_made_again_and_nothing_else_is() {
    for (sql, reason) in [
        ("PRAGMA application_id = 7", RebuildReason::WrongApplication),
        ("PRAGMA user_version = 2", RebuildReason::WrongVersion),
        ("PRAGMA user_version = 4", RebuildReason::WrongVersion),
    ] {
        let f = tree();
        drop(scanned(&f));
        let folder = f.index.parent().unwrap();
        fs::write(folder.join("notes.txt"), b"keep me").unwrap();
        Connection::open(&f.index).unwrap().execute_batch(sql).unwrap();
        let (s, opened) = Store::open(&f.index).unwrap();
        assert_eq!(opened, Opened::Rebuilt(reason), "{sql}");
        assert_eq!(count(s.conn(), "SELECT count(*) FROM meetings"), 0, "{sql}: rows survived");
        assert_eq!(count(s.conn(), "PRAGMA user_version"), INDEX_VERSION as i64);
        assert_eq!(count(s.conn(), "PRAGMA application_id"), APPLICATION_ID as i64);
        assert_eq!(fs::read(folder.join("notes.txt")).unwrap(), b"keep me");
        assert!(store::vectors_path(&f.index).exists());
    }
}

#[test]
fn not_a_database_is_deleted_with_its_wal_and_shm_and_made_again() {
    let f = empty();
    let folder = f.index.parent().unwrap().to_path_buf();
    fs::create_dir_all(&folder).unwrap();
    fs::write(&f.index, b"hello, this is text").unwrap();
    fs::write(folder.join("meetings.sqlite-wal"), b"junk wal").unwrap();
    fs::write(folder.join("meetings.sqlite-shm"), b"junk shm").unwrap();
    let (s, opened) = Store::open(&f.index).unwrap();
    assert_eq!(opened, Opened::Rebuilt(RebuildReason::NotADatabase));
    assert_eq!(count(s.conn(), "PRAGMA application_id"), APPLICATION_ID as i64);
    for side in ["meetings.sqlite-wal", "meetings.sqlite-shm"] {
        let p = folder.join(side);
        assert!(!p.exists() || !fs::read(&p).unwrap().starts_with(b"junk"), "{side} kept its old bytes");
    }
}

#[test]
fn a_damaged_file_fails_its_quick_check_and_is_made_again() {
    let f = tree();
    drop(scanned(&f));
    let mut bytes = fs::read(&f.index).unwrap();
    let page = u16::from_be_bytes([bytes[16], bytes[17]]) as usize;
    assert!(bytes.len() > page * 3, "the fixture index is several pages");
    for b in &mut bytes[page..] {
        *b = 0x5A;
    }
    fs::write(&f.index, bytes).unwrap();
    let (s, opened) = Store::open(&f.index).unwrap();
    assert_eq!(opened, Opened::Rebuilt(RebuildReason::Damaged));
    assert_eq!(count(s.conn(), "SELECT count(*) FROM meetings"), 0);
    store::integrity_check(s.conn()).unwrap();
}

#[test]
fn an_index_not_named_meetings_sqlite_is_refused_and_nothing_is_deleted() {
    let f = empty();
    let folder = f.index.parent().unwrap().to_path_buf();
    fs::create_dir_all(&folder).unwrap();
    for name in ["vectors.sqlite", "other.sqlite", "meetings.sqlite.old"] {
        let p = folder.join(name);
        fs::write(&p, b"not mine").unwrap();
        assert!(matches!(Store::open(&p), Err(StoreError::BadName)), "{name}");
        assert_eq!(fs::read(&p).unwrap(), b"not mine");
    }
    assert!(!f.index.exists());
}

#[test]
fn a_scan_indexes_the_meetings_and_keeps_the_full_text_tables_in_step() {
    let f = tree();
    let (mut s, _) = Store::open(&f.index).unwrap();
    let mut w = Watch::default();
    let r = scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut w).unwrap();
    assert_eq!((r.seen, r.added, r.changed, r.removed, r.unchanged, r.failed), (7, 7, 0, 0, 0, 0));
    let c = s.conn();
    assert_eq!(count(c, "SELECT count(*) FROM meetings"), 7);
    assert_eq!(count(c, "SELECT count(*) FROM passages"), PASSAGES as i64);
    assert_eq!(count(c, "SELECT count(*) FROM people WHERE meeting_id = 'kundemote-fjordlys_2026-11-12_091405'"), 5);
    assert_eq!(count(c, "SELECT count(*) FROM files WHERE meeting_id = 'weekly-with-acme_2026-11-03_140000'"), 5);
    assert_eq!(count(c, "SELECT count(*) FROM meetings WHERE id = 'ask_2026-11-01_120000'"), 0);
    store::integrity_check(c).unwrap();
    assert_eq!(word(c, "styremøtet"), 1);
    assert_eq!(w.progress.last(), Some(&(FOLDERS, FOLDERS)));
    assert_eq!(w.progress.len(), FOLDERS, "a first scan reads every folder: one progress each");
    let read_at: String = c.query_row("SELECT value FROM meta WHERE key = 'last_read_at'", [], |r| r.get(0)).unwrap();
    assert!(read_at.parse::<i64>().unwrap() > 1_600_000_000_000);
}

#[test]
fn a_second_scan_reads_nothing_that_did_not_change() {
    let f = tree();
    let mut s = scanned(&f);
    let r = scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!((r.seen, r.added, r.changed, r.removed, r.unchanged), (7, 0, 0, 0, 7));
}

#[test]
fn a_scan_sends_progress_only_for_the_folders_it_reads() {
    let every: Vec<(usize, usize)> = (1..=FOLDERS).map(|done| (done, FOLDERS)).collect();
    let f = tree();
    let (mut s, _) = Store::open(&f.index).unwrap();
    let mut w = Watch::default();
    scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut w).unwrap();
    assert_eq!(w.progress, every, "a first scan reads every folder, the ask and the audio-only folder included");
    let mut w = Watch::default();
    let r = scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut w).unwrap();
    assert_eq!(r.unchanged, 7);
    assert_eq!(w.progress, Vec::<(usize, usize)>::new(), "nothing to read: no progress, and the two folders that are not meetings are not read again");
    drop(s);
    let (mut s, opened) = Store::open(&f.index).unwrap();
    assert_eq!(opened, Opened::Kept);
    let mut w = Watch::default();
    scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut w).unwrap();
    assert_eq!(w.progress, Vec::<(usize, usize)>::new(), "the folders that are not meetings are remembered in the file, past a restart");
    let notes = f.folder(NORWEGIAN).join("notes.txt");
    let mut text = fs::read_to_string(&notes).unwrap();
    text.push_str("[09:26:00] Nyttord her.\n");
    fs::write(&notes, text).unwrap();
    let mut w = Watch::default();
    let r = scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut w).unwrap();
    assert_eq!((r.changed, r.unchanged), (1, 6));
    assert_eq!(w.progress, vec![(1, 1)], "one folder to read: one progress, 1 of 1");
    let mut w = Watch::default();
    scan::rebuild(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut w).unwrap();
    assert_eq!(w.progress, every, "a rebuild reads every folder again");
}

#[cfg(unix)]
#[test]
fn a_folder_whose_read_fails_still_sends_its_progress() {
    use std::os::unix::fs::PermissionsExt;
    let f = tree();
    let notes = f.folder(NORWEGIAN).join("notes.txt");
    fs::set_permissions(&notes, fs::Permissions::from_mode(0o000)).unwrap();
    let (mut s, _) = Store::open(&f.index).unwrap();
    let mut w = Watch::default();
    let r = scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut w).unwrap();
    fs::set_permissions(&notes, fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(r.failed, 1, "the refused file fails its folder's read");
    let every: Vec<(usize, usize)> = (1..=FOLDERS).map(|done| (done, FOLDERS)).collect();
    assert_eq!(w.progress, every, "a failed read sends its notice like any other read: one per folder, the last with done == total");
}

#[test]
fn a_changed_file_is_read_again_without_doubling_its_passages() {
    let f = tree();
    let mut s = scanned(&f);
    let notes = f.folder(NORWEGIAN).join("notes.txt");
    let mut text = fs::read_to_string(&notes).unwrap();
    text.push_str("[09:26:00] Nyttord her.\n");
    fs::write(&notes, text).unwrap();
    let r = scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!((r.changed, r.unchanged), (1, 6));
    let c = s.conn();
    assert_eq!(count(c, "SELECT count(*) FROM passages WHERE meeting_id = 'kundemote-fjordlys_2026-11-12_091405'"), 11);
    assert_eq!(word(c, "nyttord"), 1);
    assert_eq!(word(c, "velkommen"), 3, "the meeting's old passages were not left behind in the word table");
    store::integrity_check(c).unwrap();
    let file_rows = "SELECT count(*) FROM files WHERE meeting_id = 'kundemote-fjordlys_2026-11-12_091405' AND name = 'notes.txt'";
    assert_eq!(count(c, file_rows), 1, "the changed file keeps one row");
    let stored: String =
        c.query_row("SELECT text FROM files WHERE meeting_id = ?1 AND name = 'notes.txt'", [NORWEGIAN], |r| r.get(0)).unwrap();
    assert_eq!(stored, fs::read_to_string(&notes).unwrap(), "its text was replaced by the new one");
}

#[test]
fn a_folder_that_is_gone_goes_with_its_rows() {
    let f = tree();
    let mut s = scanned(&f);
    fs::remove_dir_all(f.folder(UPLOAD)).unwrap();
    let r = scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!((r.seen, r.removed), (6, 1));
    let c = s.conn();
    for t in ["meetings WHERE id", "passages WHERE meeting_id", "people WHERE meeting_id", "files WHERE meeting_id"] {
        assert_eq!(count(c, &format!("SELECT count(*) FROM {t} = 'opplasting-styremote_2026-10-02_143000'")), 0, "{t}");
    }
    assert_eq!(word(c, "styremøtet"), 0);
    assert_eq!(count(c, "SELECT count(*) FROM files WHERE text LIKE '%styremøtet%'"), 0, "its text went with its rows");
    store::integrity_check(c).unwrap();
}

#[test]
fn a_folder_added_between_two_scans_is_listed() {
    let f = tree();
    let mut s = scanned(&f);
    let id = "ny-mote_2026-11-25_100000";
    write(&f.folder(id), "meeting.json", r#"{"schemaVersion":2,"name":"Nytt møte","startedAt":"2026-11-25T09:00:00.000Z"}"#);
    write(&f.folder(id), "transcript.txt", "[10:00:01] Helt nytt.\n");
    let r = scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!((r.seen, r.added, r.unchanged), (8, 1, 7));
    assert_eq!(count(s.conn(), "SELECT count(*) FROM meetings WHERE id = 'ny-mote_2026-11-25_100000'"), 1);
}

#[test]
fn an_events_folder_that_cannot_be_read_removes_no_rows() {
    let f = tree();
    let mut s = scanned(&f);
    let read_at = |s: &Store| -> String { s.conn().query_row("SELECT value FROM meta WHERE key = 'last_read_at'", [], |r| r.get(0)).unwrap() };
    let before = read_at(&s);
    let gone = f.events.with_file_name("events-moved");
    fs::rename(&f.events, &gone).unwrap();
    assert!(matches!(scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()), Err(ScanError::EventsUnreadable(UnreadableReason::Missing))));
    assert!(matches!(scan::rebuild(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()), Err(ScanError::EventsUnreadable(UnreadableReason::Missing))));
    assert_eq!(count(s.conn(), "SELECT count(*) FROM meetings"), 7);
    assert_eq!(count(s.conn(), "SELECT count(*) FROM passages"), PASSAGES as i64);
    assert_eq!(read_at(&s), before, "a failed read moved the time of the last read");
    fs::rename(&gone, &f.events).unwrap();
}

#[cfg(unix)]
#[test]
fn an_events_folder_the_user_may_not_read_is_denied_and_removes_no_rows() {
    use std::os::unix::fs::PermissionsExt;
    let f = tree();
    let mut s = scanned(&f);
    fs::set_permissions(&f.events, fs::Permissions::from_mode(0o000)).unwrap();
    let still_readable = fs::read_dir(&f.events).is_ok();
    let got = scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ());
    fs::set_permissions(&f.events, fs::Permissions::from_mode(0o755)).unwrap();
    if still_readable {
        eprintln!("this runner reads a 000 folder (root): the denied case is not observable here");
        return;
    }
    assert!(matches!(got, Err(ScanError::EventsUnreadable(UnreadableReason::Denied))), "{got:?}");
    assert_eq!(count(s.conn(), "SELECT count(*) FROM meetings"), 7);
}

#[test]
fn a_broken_meeting_json_keeps_the_previous_fields_until_it_parses_again() {
    let f = tree();
    let mut s = scanned(&f);
    let json = f.folder(NORWEGIAN).join("meeting.json");
    let good = fs::read_to_string(&json).unwrap();
    fs::write(&json, &good[..40]).unwrap();
    scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    let (title, ok): (String, i64) = s
        .conn()
        .query_row("SELECT title, meta_ok FROM meetings WHERE id = ?1", [NORWEGIAN], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!((title.as_str(), ok), ("Kundemøte Fjordlys", 0));
    assert_eq!(count(s.conn(), "SELECT count(*) FROM people WHERE meeting_id = 'kundemote-fjordlys_2026-11-12_091405'"), 5);
    fs::write(&json, good).unwrap();
    let r = scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!(r.changed, 1, "the file is read again at the next scan");
    let ok: i64 = s.conn().query_row("SELECT meta_ok FROM meetings WHERE id = ?1", [NORWEGIAN], |r| r.get(0)).unwrap();
    assert_eq!(ok, 1);
}

#[test]
fn a_file_changed_during_the_read_is_stored_with_the_fingerprint_from_before_and_read_again() {
    let f = tree();
    let (mut s, _) = Store::open(&f.index).unwrap();
    let notes = f.folder(NORWEGIAN).join("notes.txt");
    let before = scan::fingerprint(&f.folder(NORWEGIAN)).unwrap();
    let mut w = Watch { append_once: Some((notes, "[09:30:00] Sentord kom.\n".into())), ..Watch::default() };
    let r = scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut w).unwrap();
    assert_eq!(r.changed_during_read, 1);
    let stored: String =
        s.conn().query_row("SELECT fingerprint FROM meetings WHERE id = ?1", [NORWEGIAN], |r| r.get(0)).unwrap();
    assert_eq!(stored, before);
    assert_ne!(stored, scan::fingerprint(&f.folder(NORWEGIAN)).unwrap());
    assert_eq!(word(s.conn(), "sentord"), 0, "the line came after the read");
    let stored: String =
        s.conn().query_row("SELECT text FROM files WHERE meeting_id = ?1 AND name = 'notes.txt'", [NORWEGIAN], |r| r.get(0)).unwrap();
    assert!(!stored.contains("Sentord"), "the stored text comes from the same read as the passages");
    let r = scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!((r.changed, r.changed_during_read), (1, 0));
    assert_eq!(word(s.conn(), "sentord"), 1);
    let r = scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!(r.unchanged, 7);
}

#[test]
fn the_fingerprint_covers_the_read_files_names_sizes_and_times_and_nothing_else() {
    let f = tree();
    let d = f.folder(DUAL);
    let a = scan::fingerprint(&d).unwrap();
    assert_eq!(a, scan::fingerprint(&d).unwrap());
    write(&d, "audio_you.mp3", [1u8, 2, 3]);
    write(&d, "assist.txt", "[14:21:00] another question\n");
    write(&d, "sync.json", r#"{"other":true}"#);
    assert_eq!(scan::fingerprint(&d).unwrap(), a, "audio, Arvid Help and sync markers are not part of it");
    write(&d, "summary_nb.txt", "Ny oppsummering.\n");
    let b = scan::fingerprint(&d).unwrap();
    assert_ne!(b, a);
    write(&d, "import.json", "{}");
    let c = scan::fingerprint(&d).unwrap();
    assert_ne!(c, b, "import.json decides the kind");
    write(&d, "photo_03.jpg", [0xFFu8, 0xD8]);
    assert_ne!(scan::fingerprint(&d).unwrap(), c, "the photo files are part of it (they are counted when there are no visuals)");
}

#[test]
fn rebuild_empties_the_index_and_reads_everything_again_to_the_same_rows() {
    let f = tree();
    let mut s = scanned(&f);
    let before = rows(s.conn());
    let mut w = Watch::default();
    let r = scan::rebuild(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut w).unwrap();
    assert_eq!((r.seen, r.added, r.unchanged), (7, 7, 0));
    assert_eq!(rows(s.conn()), before);
    assert_eq!(w.progress.last(), Some(&(FOLDERS, FOLDERS)));
    store::integrity_check(s.conn()).unwrap();
}

fn stored_text(c: &Connection, id: &str, name: &str) -> String {
    c.query_row("SELECT text FROM files WHERE meeting_id = ?1 AND name = ?2", [id, name], |r| r.get(0)).unwrap()
}

#[test]
fn the_stored_text_is_each_file_s_complete_lines_as_read() {
    let f = tree();
    let s = scanned(&f);
    let c = s.conn();
    let mut n = 0;
    for id in MEETINGS {
        let mut q = c.prepare("SELECT name, size, text FROM files WHERE meeting_id = ?1 ORDER BY name").unwrap();
        let got: Vec<(String, i64, String)> = q.query_map([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().map(Result::unwrap).collect();
        for (name, size, text) in got {
            let bytes = fs::read(f.folder(id).join(&name)).unwrap();
            assert_eq!(size, bytes.len() as i64, "{id} {name}: size is the whole file's");
            let end = bytes.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1);
            assert_eq!(text.as_bytes(), &bytes[..end], "{id} {name}: the file's complete lines, byte for byte");
            n += 1;
        }
    }
    assert_eq!(n, 14, "every read file of the seven meetings has its text");
    assert!(stored_text(c, DUAL, "notes.txt").contains("went up.\r\n"), "the CRLF notes are kept as they are");
    let dual = stored_text(c, DUAL, "transcript.txt");
    assert!(dual.ends_with("tonight.\n") && !dual.contains("zebracorn"), "the half-written last line is not stored");
    assert!(stored_text(c, NORWEGIAN, "transcript.txt").starts_with("# Meeting: Kundemøte Fjordlys\n"), "the header block is kept with the lines");
}

#[test]
fn rebuild_leaves_no_old_text() {
    let f = tree();
    let mut s = scanned(&f);
    fs::remove_dir_all(f.folder(UPLOAD)).unwrap();
    fs::write(f.folder(LINK).join("transcript.txt"), "[00:00:03] Nytt innhold.\n").unwrap();
    scan::rebuild(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    let c = s.conn();
    assert_eq!(count(c, "SELECT count(*) FROM files"), 13);
    assert_eq!(count(c, "SELECT count(*) FROM files WHERE meeting_id = 'opplasting-styremote_2026-10-02_143000'"), 0);
    assert_eq!(count(c, "SELECT count(*) FROM files WHERE text LIKE '%styremøtet%' OR text LIKE '%webinaret%'"), 0, "old text left after a rebuild");
    assert_eq!(stored_text(c, LINK, "transcript.txt"), "[00:00:03] Nytt innhold.\n");
}

#[test]
fn the_text_cap_cuts_at_a_line_end_and_nothing_after_it_is_stored_or_found() {
    let f = notes_tree(&["Første linje her.", "Andre linje her.", "Tredje kappeord her."]);
    let id = "notater_2026-01-02_100000";
    let bytes = fs::read(f.folder(id).join("notes.txt")).unwrap();
    let ends: Vec<usize> = bytes.iter().enumerate().filter(|(_, &b)| b == b'\n').map(|(i, _)| i + 1).collect();
    assert_eq!(ends.len(), 3);
    let (mut s, _) = Store::open(&f.index).unwrap();
    for (cap, kept) in [(ends[1] + 5, ends[1]), (ends[1], ends[1]), (ends[1] - 1, ends[0]), (ends[0] - 1, 0)] {
        scan::rebuild(&mut s, &f.events, cap, &mut ()).unwrap();
        let c = s.conn();
        assert_eq!(stored_text(c, id, "notes.txt").as_bytes(), &bytes[..kept], "cap {cap}: cut at the last line end within it");
        let size: i64 = c.query_row("SELECT size FROM files WHERE name = 'notes.txt'", [], |r| r.get(0)).unwrap();
        assert_eq!(size, bytes.len() as i64, "cap {cap}: the fp stays the whole file's");
        assert_eq!(word(c, "kappeord"), 0, "cap {cap}: the passages come from the same capped text, so no hit points past it");
        assert_eq!(word(c, "andre"), i64::from(kept == ends[1]), "cap {cap}");
        store::integrity_check(c).unwrap();
    }
    scan::rebuild(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!(stored_text(s.conn(), id, "notes.txt").as_bytes(), bytes.as_slice());
    assert_eq!(word(s.conn(), "kappeord"), 1);
}

const SHORT_SUMMARY: &str = "Dette var en meget kort optagelse uden reelt indhold, hvor der blot blev talt til tre.";

fn summary_tree(text: &str) -> (Fixture, &'static str) {
    let f = empty();
    let id = "kort_2026-01-08_100000";
    write(&f.folder(id), "meeting.json", r#"{"schemaVersion":2,"name":"Kort","startedAt":"2026-01-08T09:00:00.000Z"}"#);
    write(&f.folder(id), "summary_da.txt", text);
    (f, id)
}

#[test]
fn a_summary_over_the_cap_without_a_final_line_break_is_still_cut_at_a_line_end() {
    let text = "Første linje her.\nAndre linje her.\nTredje kappeord her";
    let (f, id) = summary_tree(text);
    let bytes = text.as_bytes();
    let first_end = text.find('\n').unwrap() + 1;
    let second_end = first_end + text[first_end..].find('\n').unwrap() + 1;
    let (mut s, _) = Store::open(&f.index).unwrap();
    for (cap, kept) in [(bytes.len() - 1, second_end), (second_end, second_end), (second_end - 1, first_end), (bytes.len(), bytes.len())] {
        scan::rebuild(&mut s, &f.events, cap, &mut ()).unwrap();
        assert_eq!(stored_text(s.conn(), id, "summary_da.txt").as_bytes(), &bytes[..kept], "cap {cap}");
        assert_eq!(word(s.conn(), "kappeord"), i64::from(kept == bytes.len()), "cap {cap}");
    }
}

#[test]
fn an_index_left_by_the_old_reader_is_made_again_with_the_whole_summary() {
    let (f, id) = summary_tree(SHORT_SUMMARY);
    drop(scanned(&f));
    {
        let c = Connection::open(&f.index).unwrap();
        c.execute("UPDATE files SET text = '' WHERE name = 'summary_da.txt'", []).unwrap();
        c.execute_batch("PRAGMA user_version = 1").unwrap();
    }
    let (mut s, opened) = Store::open(&f.index).unwrap();
    assert_eq!(opened, Opened::Rebuilt(RebuildReason::WrongVersion));
    scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!(stored_text(s.conn(), id, "summary_da.txt"), SHORT_SUMMARY);
}

#[test]
fn a_stop_between_folders_ends_the_scan_with_whole_meetings_only() {
    let f = tree();
    let (mut s, _) = Store::open(&f.index).unwrap();
    let mut w = Watch { stop_after: Some(2), ..Watch::default() };
    assert!(matches!(scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut w), Err(ScanError::Stopped)));
    let n = count(s.conn(), "SELECT count(*) FROM meetings");
    assert!(n < 7, "{n} meetings after a stop");
    store::integrity_check(s.conn()).unwrap();
    let r = scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!(r.seen, 7);
}

#[test]
fn no_trigger_and_no_cascade_does_the_full_text_work() {
    let f = tree();
    let s = scanned(&f);
    assert_eq!(count(s.conn(), "SELECT count(*) FROM sqlite_schema WHERE type = 'trigger'"), 0);
    assert_eq!(count(s.conn(), "SELECT count(*) FROM sqlite_schema WHERE upper(sql) LIKE '%CASCADE%'"), 0);
    let fk: i64 = s.conn().query_row("PRAGMA foreign_keys", [], |r| r.get(0)).unwrap();
    assert_eq!(fk, 1);
}

#[test]
fn the_reader_sees_what_the_scan_wrote() {
    let f = tree();
    let s = scanned(&f);
    let r = s.reader().unwrap();
    assert_eq!(count(&r, "SELECT count(*) FROM meetings"), 7);
    assert!(r.execute("DELETE FROM meetings", []).is_err(), "the reader is read-only");
}

#[test]
fn a_corruption_in_a_run_is_rebuilt_once_then_unavailable() {
    let mut h = Health::new();
    assert_eq!(h.on_corruption(), Recovery::Rebuild);
    assert_eq!(h.on_corruption(), Recovery::Unavailable);
    assert_eq!(h.on_corruption(), Recovery::Unavailable);
    use rusqlite::ffi;
    let e = |code| rusqlite::Error::SqliteFailure(ffi::Error::new(code), None);
    assert!(store::is_corruption(&e(ffi::SQLITE_CORRUPT)));
    assert!(store::is_corruption(&e(ffi::SQLITE_NOTADB)));
    assert!(!store::is_corruption(&e(ffi::SQLITE_BUSY)));
    assert!(!store::is_corruption(&rusqlite::Error::QueryReturnedNoRows));
}

#[test]
fn a_remake_waits_for_its_readers_then_makes_the_file_again_and_vectors_stay() {
    use std::io::{Seek, SeekFrom, Write};
    let f = tree();
    let (mut s, _) = Store::open(&f.index).unwrap();
    let r = s.reader().unwrap();
    scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!(count(&r, "SELECT count(*) FROM meetings"), 7);
    let v = store::vectors_path(&f.index);
    let vectors = hash(&v);
    s.conn().query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())).unwrap();
    let len = fs::metadata(&f.index).unwrap().len() as usize;
    let page = {
        let head = fs::read(&f.index).unwrap();
        u16::from_be_bytes([head[16], head[17]]) as usize
    };
    assert!(len > page * 3, "the fixture index is several pages");
    {
        let mut file = fs::OpenOptions::new().write(true).open(&f.index).unwrap();
        file.seek(SeekFrom::Start(page as u64)).unwrap();
        file.write_all(&vec![0x5A; len - page]).unwrap();
    }
    assert!(matches!(s.remake(), Err(StoreError::ReadersOpen)), "a remake while a reader still holds the file");
    assert_eq!(fs::metadata(&f.index).unwrap().len() as usize, len, "a refused remake touched the file");
    drop(r);
    s.remake().unwrap();
    let damaged_page = vec![0x5Au8; page];
    assert!(
        !fs::read(&f.index).unwrap().chunks(page).any(|p| p == damaged_page.as_slice()),
        "the damaged pages are still in meetings.sqlite: it was emptied in place, not made again"
    );
    let r = s.reader().unwrap();
    assert_eq!(count(&r, "SELECT count(*) FROM meetings"), 0);
    assert_eq!(count(&r, "PRAGMA application_id"), APPLICATION_ID as i64);
    assert_eq!(count(&r, "PRAGMA user_version"), INDEX_VERSION as i64);
    let ok: String = r.query_row("PRAGMA quick_check", [], |x| x.get(0)).unwrap();
    assert_eq!(ok, "ok");
    store::integrity_check(s.conn()).unwrap();
    assert_eq!(hash(&v), vectors, "vectors.sqlite changed");
    let again = scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!(again.added, 7, "the next scan fills the new file");
    assert_eq!(count(&r, "SELECT count(*) FROM meetings"), 7, "the new reader sees it");
}
