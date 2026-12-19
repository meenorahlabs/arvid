//! `arvid-index check <folder>`: reads a folder of meeting folders with the index's own reader into a temporary index
//! that is removed afterwards, and prints which folders were read fine, which couldn't be read, which are not
//! meetings, which were read only in part and which were passed over without looking, each with its plain reason. It
//! writes nothing in the folder, keeps no log and prints nothing on stderr. Exit 0 when no folder couldn't be read, 1
//! when some couldn't, 2 for a wrong call, 3 when the folder itself can't be opened or the temporary index can't be
//! made. Read failures are injected through the observer, so the report is checked on every system; the real "not
//! allowed" and a real link are the Unix-only test at the end.

#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/process.rs"]
mod process;

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use arvid_index::check::{check, Report};
use arvid_index::scan::{ScanObserver, MAX_TEXT_BYTES};

use fixtures::*;
use process::run_closed;

const USAGE: &str = "arvid-index: usage: arvid-index --events <folder> --index <folder>/<index file> [--logs <folder> --arvid-version <version>] [--team <folder>], or arvid-index mcp [--index <folder>/<index file>], or arvid-index check <folder>\n";
const MAC_NOTE: &str = "On a Mac, \"isn't allowed\" here can be about Terminal: allow Terminal to open this folder under System Settings > Privacy & Security > Files & Folders (or Full Disk Access), then check again.\n";
const NOT_MEETINGS: &str = "2 are not meetings:\n  ask_2026-11-01_120000: This is one of Arvid's own Help questions, not a meeting. (help_question)\n  lydfil_2026-06-01_100000: There is no transcript and no meeting details in this folder. (no_meeting_files)\n";
const IN_PART: &str = "1 was read only in part:\n  budsjett_2026-08-01_090000: The meeting details file couldn't be read, so the meeting is listed by its folder name. (details_unreadable)\n";
const HIDDEN_LINE: &str = "  .skjult_2026-01-01_000000: Its name starts with a dot, so Arvid treats it as hidden. (hidden)\n";
#[cfg(unix)]
const LINK_LINE: &str =
    "  lenket_2026-01-01_000000: This is a link to a folder elsewhere; Arvid reads only real folders, so copy the folder itself. (link)\n";
const DOTS_LINE: &str = "  to..punkt_2026-01-01_000000: Arvid can't use this folder name (it has a colon, two dots in a row, or characters it can't read). (name_not_usable)\n";
const FOOTER: &str = "Nothing was written in this folder.\n";

/// Fails the reads of the named folders with an error whose message must never be printed.
#[derive(Default)]
struct Fail(Vec<(&'static str, ErrorKind)>);

impl ScanObserver for Fail {
    fn before_read(&mut self, meeting: &str) -> io::Result<()> {
        match self.0.iter().find(|(m, _)| *m == meeting) {
            Some((_, kind)) => Err(io::Error::new(*kind, "zqxhemmelig")),
            None => Ok(()),
        }
    }
}

/// A check of `folder` with its temporary index under a fresh folder, which must be empty again afterwards.
fn checked(folder: &Path, mut fail: Fail, cap: usize, mac_note: bool) -> Report {
    let temp = tempfile::tempdir().unwrap();
    let r = check(folder, temp.path(), &mut fail, cap, mac_note);
    assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 0, "the temporary index was left behind");
    assert!(!r.text.contains("zqxhemmelig"), "an error message was printed: {}", r.text);
    r
}

fn head(folder: &Path, found: &str) -> String {
    format!("Checked with Arvid's own reader: {}\n{found}\n\n", folder.display())
}

/// Every file and folder under `dir`, with its size and change time.
fn snapshot(dir: &Path) -> BTreeMap<PathBuf, (u64, SystemTime)> {
    let mut out = BTreeMap::new();
    let mut todo = vec![dir.to_path_buf()];
    while let Some(d) = todo.pop() {
        for e in fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            let m = fs::symlink_metadata(&p).unwrap();
            if m.is_dir() {
                todo.push(p.clone());
            }
            out.insert(p, (m.len(), m.modified().unwrap()));
        }
    }
    out
}

#[test]
fn the_report_names_every_folder_with_its_plain_reason_and_writes_nothing() {
    let f = tree();
    let before = snapshot(&f.events);
    let r = checked(&f.events, Fail(vec![(UPLOAD, ErrorKind::PermissionDenied)]), MAX_TEXT_BYTES, false);
    let want = format!(
        "{}5 read fine.\n\n1 couldn't be read:\n  {UPLOAD}: Arvid isn't allowed to open this folder or a file in it. (denied)\n\n{NOT_MEETINGS}\n{IN_PART}\n2 were passed over without looking:\n{HIDDEN_LINE}{DOTS_LINE}\n{FOOTER}",
        head(&f.events, "Found 11 folders.")
    );
    assert_eq!(r.text, want);
    assert_eq!(r.code, 1);
    assert_eq!(snapshot(&f.events), before, "nothing was written in the folder");
}

#[test]
fn the_mac_note_follows_a_folder_that_is_not_allowed_and_a_folder_read_whole_exits_0() {
    let f = tree();
    let r = checked(&f.events, Fail(vec![(UPLOAD, ErrorKind::PermissionDenied), (ACCOUNT, ErrorKind::NotFound)]), MAX_TEXT_BYTES, true);
    let couldnt = format!(
        "2 couldn't be read:\n  {ACCOUNT}: A file disappeared while Arvid was reading it. (missing)\n  {UPLOAD}: Arvid isn't allowed to open this folder or a file in it. (denied)\n{MAC_NOTE}\n"
    );
    assert!(r.text.starts_with(&format!("{}4 read fine.\n\n{couldnt}{NOT_MEETINGS}", head(&f.events, "Found 11 folders."))), "{}", r.text);
    assert_eq!(r.code, 1);
    let r = checked(&f.events, Fail(vec![(ACCOUNT, ErrorKind::TimedOut)]), MAX_TEXT_BYTES, true);
    assert!(r.text.contains(&format!("1 couldn't be read:\n  {ACCOUNT}: Arvid couldn't read a file in this folder. (read_error)\n\n")), "{}", r.text);
    assert!(!r.text.contains("On a Mac"), "no note without a folder that is not allowed: {}", r.text);
    let r = checked(&f.events, Fail::default(), MAX_TEXT_BYTES, true);
    let whole = format!(
        "{}6 read fine.\n\n{NOT_MEETINGS}\n{IN_PART}\n2 were passed over without looking:\n{HIDDEN_LINE}{DOTS_LINE}\n{FOOTER}",
        head(&f.events, "Found 11 folders.")
    );
    assert_eq!((r.text, r.code), (whole, 0));
    let e = empty();
    let r = checked(&e.events, Fail::default(), MAX_TEXT_BYTES, true);
    assert_eq!((r.text, r.code), (format!("{}0 read fine.\n\n{FOOTER}", head(&e.events, "Found 0 folders.")), 0));
}

#[test]
fn a_folder_read_in_part_for_two_reasons_is_one_folder_with_two_lines() {
    let f = empty();
    let line = |n: usize| format!("[10:00:00] {}\n", "x".repeat(n - 12));
    let both = "delvis_2026-03-01_100000";
    write(&f.folder(both), "meeting.json", r#"{"schemaVersion":2,"name":"Delv"#);
    write(&f.folder(both), "notes.txt", line(65));
    write(&f.folder(both), "transcript.txt", line(92));
    let cut = "kuttet_2026-03-02_100000";
    write(&f.folder(cut), "meeting.json", r#"{"schemaVersion":2,"name":"Kuttet","startedAt":"2026-03-02T09:00:00.000Z"}"#);
    write(&f.folder(cut), "transcript.txt", line(80));
    let one = checked(&f.events, Fail::default(), 64, false);
    let want = format!(
        "{}0 read fine.\n\n2 were read only in part:\n  {both}: The meeting details file couldn't be read, so the meeting is listed by its folder name. (details_unreadable)\n  {both}: A file is too long; Arvid read only its first part. (text_cut: notes.txt, transcript.txt)\n  {cut}: A file is too long; Arvid read only its first part. (text_cut: transcript.txt)\n\n{FOOTER}",
        head(&f.events, "Found 2 folders.")
    );
    assert_eq!((one.text, one.code), (want, 0));
    fs::remove_dir_all(f.folder(cut)).unwrap();
    let r = checked(&f.events, Fail::default(), 64, false);
    assert!(r.text.starts_with(&format!("{}0 read fine.\n\n1 was read only in part:\n", head(&f.events, "Found 1 folder."))), "{}", r.text);
}

#[test]
fn a_folder_that_cannot_be_opened_or_a_temporary_index_that_cannot_be_made_is_exit_3() {
    let f = tree();
    let missing = f.events.join("finnes-ikke");
    let r = checked(&missing, Fail::default(), MAX_TEXT_BYTES, true);
    assert_eq!((r.text, r.code), (format!("Arvid couldn't open the folder {} (missing).\n", missing.display()), 3));
    let file = f.folder(NORWEGIAN).join("meeting.json");
    let r = checked(&file, Fail::default(), MAX_TEXT_BYTES, true);
    assert_eq!((r.text, r.code), (format!("Arvid couldn't open the folder {} (not_a_folder).\n", file.display()), 3));
    let temp = tempfile::tempdir().unwrap();
    let r = check(&f.events, &temp.path().join("finnes-ikke"), &mut Fail::default(), MAX_TEXT_BYTES, true);
    assert_eq!((r.text, r.code), ("Arvid couldn't make its temporary index (NotFound).\n".to_string(), 3));
    assert!(!temp.path().join("finnes-ikke").exists(), "a missing temporary folder is never made");
}

/// Stops a check part-way: the first read panics, after noting how many entries the temporary folder held then.
struct Stops {
    temp: PathBuf,
    held: Option<usize>,
}

impl ScanObserver for Stops {
    fn before_read(&mut self, _meeting: &str) -> io::Result<()> {
        self.held = Some(fs::read_dir(&self.temp).unwrap().count());
        panic!("a read that stops part-way");
    }
}

#[test]
fn a_check_that_stops_part_way_still_removes_its_temporary_index() {
    let f = tree();
    let temp = tempfile::tempdir().unwrap();
    let mut stops = Stops { temp: temp.path().to_path_buf(), held: None };
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| check(&f.events, temp.path(), &mut stops, MAX_TEXT_BYTES, false)));
    assert!(r.is_err(), "the check went on past a read that panicked");
    assert_eq!(stops.held, Some(1), "the read that panicked came before the temporary index was made");
    assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 0, "the temporary index was left behind by a check that stopped part-way");
}

#[test]
fn check_prints_its_report_on_stdout_and_nothing_on_stderr() {
    let f = tree();
    let before = snapshot(&f.events);
    let run = run_closed(&[std::ffi::OsStr::new("check"), f.events.as_os_str()]);
    assert_eq!(run.stderr, "");
    assert_eq!(run.code, Some(0), "{}", run.stdout);
    assert!(run.stdout.starts_with(&format!("{}6 read fine.\n\n{NOT_MEETINGS}", head(&f.events, "Found 11 folders."))), "{}", run.stdout);
    assert!(run.stdout.ends_with(&format!("\n{FOOTER}")), "{}", run.stdout);
    assert_eq!(snapshot(&f.events), before);
    assert!(!f.dir.path().join("index").exists(), "the check made no index beside the fixture");
}

#[test]
fn check_takes_exactly_one_folder_and_anything_else_is_the_usage_line() {
    let f = empty();
    let events = f.events.to_str().unwrap();
    for args in [
        vec!["check"],
        vec!["check", ""],
        vec!["check", "-h"],
        vec!["check", "--events", events],
        vec!["check", events, events],
        vec!["CHECK", events],
    ] {
        let run = run_closed(&args);
        assert_eq!((run.code, run.stdout.as_str(), run.stderr.as_str()), (Some(2), "", USAGE), "{args:?}");
    }
}

#[test]
fn a_folder_check_cannot_open_is_exit_3_with_one_line_on_stdout() {
    let f = empty();
    let missing = f.events.join("finnes-ikke");
    let run = run_closed(&[std::ffi::OsStr::new("check"), missing.as_os_str()]);
    assert_eq!(run.code, Some(3));
    assert_eq!(run.stdout, format!("Arvid couldn't open the folder {} (missing).\n", missing.display()));
    assert_eq!(run.stderr, "");
}

#[test]
fn a_check_never_makes_the_smaller_copies_of_large_pictures() {
    let f = tree();
    let mut img = image::RgbImage::new(800, 800);
    let mut seed: u32 = 7;
    for p in img.pixels_mut() {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        *p = image::Rgb([(seed >> 24) as u8, (seed >> 16) as u8, (seed >> 8) as u8]);
    }
    let mut png = Vec::new();
    img.write_to(&mut io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
    assert!(png.len() > 1_048_576, "a picture the picture pass would copy is over 1 MiB: {} bytes", png.len());
    write(&f.folder(NORWEGIAN), "photo_02.png", &png);
    let before = snapshot(&f.events);
    let r = checked(&f.events, Fail::default(), MAX_TEXT_BYTES, false);
    assert_eq!(r.code, 0, "{}", r.text);
    assert!(!f.folder(NORWEGIAN).join(".thumbnails").exists(), "the check ran the picture pass");
    assert_eq!(snapshot(&f.events), before, "nothing was written in the folder");
}

#[cfg(unix)]
#[test]
fn a_real_link_and_folders_the_user_may_not_open_are_named() {
    use std::os::unix::fs::PermissionsExt;
    let f = tree();
    link_outside(&f);
    let closed = f.dir.path().join("lukket");
    fs::create_dir(&closed).unwrap();
    for dir in [f.folder(LINK), closed.clone()] {
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o000)).unwrap();
    }
    let blocked = fs::read_dir(f.folder(LINK)).is_err();
    let r = checked(&f.events, Fail::default(), MAX_TEXT_BYTES, true);
    let shut = checked(&closed, Fail::default(), MAX_TEXT_BYTES, true);
    for dir in [f.folder(LINK), closed.clone()] {
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
    }
    if !blocked {
        eprintln!("this runner opens a 000 folder (root): the denied case is not observable here");
        return;
    }
    let want = format!(
        "{}5 read fine.\n\n1 couldn't be read:\n  {LINK}: Arvid isn't allowed to open this folder or a file in it. (denied)\n{MAC_NOTE}\n{NOT_MEETINGS}\n{IN_PART}\n3 were passed over without looking:\n{HIDDEN_LINE}{LINK_LINE}{DOTS_LINE}\n{FOOTER}",
        head(&f.events, "Found 12 folders.")
    );
    assert_eq!((r.text, r.code), (want, 1));
    assert_eq!((shut.text, shut.code), (format!("Arvid couldn't open the folder {} (denied).\n{MAC_NOTE}", closed.display()), 3));
}
