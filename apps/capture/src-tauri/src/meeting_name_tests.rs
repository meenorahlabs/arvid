//! Renaming a meeting on disk: the whole file or nothing, and a refusal changes nothing in the folder. Made-up
//! meetings in temp folders only.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::meeting_name::{get_for, own_name, set_for, set_name, set_name_with, Refused, Steps};

const ID: &str = "kickoff_2026-12-07_090000";
const PRETTY: &str = "{\n  \"schemaVersion\": 2,\n  \"topic\": \"Prices\",\n  \"startedAt\": \"2026-12-07T09:00:00.000Z\",\n  \"x\": 2.0\n}\n";

struct Setup {
    _tmp: tempfile::TempDir,
    events: PathBuf,
}
impl Setup {
    fn folder(&self) -> PathBuf {
        self.events.join(ID)
    }
    fn file(&self) -> PathBuf {
        self.folder().join("meeting.json")
    }
    fn text(&self) -> String {
        fs::read_to_string(self.file()).unwrap()
    }
}

fn with(json: &str) -> Setup {
    let tmp = tempfile::tempdir().unwrap();
    let events = tmp.path().join("events");
    fs::create_dir_all(events.join(ID)).unwrap();
    fs::write(events.join(ID).join("meeting.json"), json).unwrap();
    fs::write(events.join(ID).join("transcript.txt"), "[00:00:01] THEM: hello\n").unwrap();
    Setup { events, _tmp: tmp }
}

/// Every name under `dir` with its bytes (a link by its target), to compare a folder before and after.
fn snapshot(dir: &Path) -> BTreeMap<String, String> {
    fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<String, String>) {
        for e in fs::read_dir(dir).unwrap() {
            let p = e.unwrap().path();
            let rel = p.strip_prefix(root).unwrap().to_string_lossy().into_owned();
            let meta = fs::symlink_metadata(&p).unwrap();
            if meta.file_type().is_symlink() {
                out.insert(rel, format!("link:{}", fs::read_link(&p).unwrap().display()));
            } else if meta.is_dir() {
                out.insert(rel, "dir".into());
                walk(root, &p, out);
            } else {
                out.insert(rel, format!("{:?}", fs::read(&p).unwrap()));
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, dir, &mut out);
    out
}

fn no_temp(s: &Setup) {
    assert!(fs::symlink_metadata(s.folder().join("meeting.json.tmp")).is_err(), "a temporary file is left");
}

#[test]
fn a_name_is_set_read_and_cleared() {
    let s = with(PRETTY);
    assert_eq!(own_name(&s.events, ID), Ok(None));
    assert_eq!(set_name(&s.events, ID, "  Kickoff Åse "), Ok(()));
    assert_eq!(own_name(&s.events, ID), Ok(Some("Kickoff Åse".into())));
    assert_eq!(s.text(), PRETTY.replace("  \"topic\"", "  \"name\": \"Kickoff Åse\",\n  \"topic\""));
    assert_eq!(set_name(&s.events, ID, "Second"), Ok(()));
    assert_eq!(set_name(&s.events, ID, ""), Ok(()));
    assert_eq!(s.text(), PRETTY);
    assert_eq!(own_name(&s.events, ID), Ok(None));
    no_temp(&s);
}

#[test]
fn own_name_is_trimmed_and_none_when_blank_or_not_text() {
    for (json, want) in [("{\"name\":\"  A \"}", Some("A")), ("{\"name\":\"  \"}", None), ("{\"name\":7}", None), ("{}", None)] {
        let s = with(json);
        assert_eq!(own_name(&s.events, ID), Ok(want.map(String::from)), "{json}");
    }
}

#[test]
fn an_unchanged_name_writes_nothing() {
    let s = with("{\"schemaVersion\":2,\"name\":\"Same\"}");
    let old = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
    fs::OpenOptions::new().write(true).open(s.file()).unwrap().set_modified(old).unwrap();
    let before = snapshot(&s.events);
    assert_eq!(set_name(&s.events, ID, " Same "), Ok(()));
    assert_eq!(snapshot(&s.events), before);
    assert_eq!(fs::metadata(s.file()).unwrap().modified().unwrap(), old, "the file was written");
    let s = with(PRETTY);
    assert_eq!(set_name(&s.events, ID, ""), Ok(()));
    assert_eq!(s.text(), PRETTY);
}

#[test]
fn a_changed_name_changes_the_files_time() {
    let s = with(PRETTY);
    let old = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
    fs::OpenOptions::new().write(true).open(s.file()).unwrap().set_modified(old).unwrap();
    set_name(&s.events, ID, "N").unwrap();
    assert_ne!(fs::metadata(s.file()).unwrap().modified().unwrap(), old);
}

fn refusal(s: &Setup, id: &str, name: &str, want: Refused) {
    let before = snapshot(&s.events);
    assert_eq!(set_name(&s.events, id, name), Err(want));
    assert_eq!(snapshot(&s.events), before, "a refusal changed the folder");
}

#[test]
fn every_refusal_leaves_the_folder_as_it_was() {
    refusal(&with("{\"source\":\"ask\"}"), ID, "N", Refused::NoDetails);
    refusal(&with("{\"schemaVersion\":3}"), ID, "N", Refused::Newer);
    refusal(&with("{\"schemaVersion\":\"2\"}"), ID, "N", Refused::Damaged);
    refusal(&with("{\"name\":\"a\",\"name\":\"b\"}"), ID, "N", Refused::Damaged);
    refusal(&with("not json"), ID, "N", Refused::Damaged);
    refusal(&with("[1]"), ID, "N", Refused::Damaged);
    refusal(&with(PRETTY), ID, "bad\nname", Refused::BadName);
    refusal(&with(PRETTY), ID, &"x".repeat(301), Refused::BadName);
    refusal(&with(PRETTY), "no-such-folder", "N", Refused::NoDetails);
    refusal(&with(PRETTY), "../x", "N", Refused::NoDetails);
    refusal(&with(PRETTY), "a/b", "N", Refused::NoDetails);
    let s = with(PRETTY);
    fs::remove_file(s.file()).unwrap();
    refusal(&s, ID, "N", Refused::NoDetails);
    fs::create_dir(s.file()).unwrap();
    refusal(&s, ID, "N", Refused::NoDetails);
}

#[test]
fn reading_the_name_refuses_the_same_way() {
    assert_eq!(own_name(&with("{\"source\":\"ask\"}").events, ID), Err(Refused::NoDetails));
    assert_eq!(own_name(&with("{\"schemaVersion\":9}").events, ID), Err(Refused::Newer));
    assert_eq!(own_name(&with("{").events, ID), Err(Refused::Damaged));
    assert_eq!(own_name(&with("{}").events, "gone"), Err(Refused::NoDetails));
}

#[test]
fn another_window_is_refused_before_the_disk_is_touched() {
    let s = with(PRETTY);
    let before = snapshot(&s.events);
    assert_eq!(set_for("panel", &s.events, ID, "N"), Err(Refused::WrongWindow));
    assert_eq!(get_for("panel", &s.events, ID), Err(Refused::WrongWindow));
    assert_eq!(snapshot(&s.events), before);
    let missing = s.events.join("not-there");
    assert_eq!(set_for("detect", &missing, ID, "N"), Err(Refused::WrongWindow));
    assert!(!missing.exists());
    assert_eq!(set_for("main", &s.events, ID, "N"), Ok(()));
    assert_eq!(get_for("main", &s.events, ID), Ok(Some("N".into())));
}

#[test]
fn a_stale_temporary_file_is_removed_first_and_none_is_left() {
    let s = with(PRETTY);
    fs::write(s.folder().join("meeting.json.tmp"), "old junk").unwrap();
    assert_eq!(set_name(&s.events, ID, "N"), Ok(()));
    no_temp(&s);
    assert!(s.text().contains("\"name\": \"N\""));
}

#[test]
fn a_read_only_meeting_json_is_refused_before_a_temporary_file_is_made() {
    let s = with(PRETTY);
    let mut perms = fs::metadata(s.file()).unwrap().permissions();
    perms.set_readonly(true);
    fs::set_permissions(s.file(), perms.clone()).unwrap();
    let before = snapshot(&s.events);
    let made = AtomicUsize::new(0);
    let r = steps_with(&|_, _| Ok(()), &|| { made.fetch_add(1, Ordering::SeqCst); }, |st| set_name_with(&s.events, ID, "N", st));
    #[allow(clippy::permissions_set_readonly_false)]
    perms.set_readonly(false);
    let _ = fs::set_permissions(s.file(), perms);
    assert_eq!(r, Err(Refused::Failed));
    assert_eq!(made.load(Ordering::SeqCst), 0, "a temporary file was made");
    assert_eq!(snapshot(&s.events), before);
}

#[test]
fn a_temporary_path_that_is_a_folder_fails_and_changes_nothing() {
    let s = with(PRETTY);
    fs::create_dir(s.folder().join("meeting.json.tmp")).unwrap();
    let before = snapshot(&s.events);
    assert_eq!(set_name(&s.events, ID, "N"), Err(Refused::Failed));
    assert_eq!(snapshot(&s.events), before);
}

fn steps_with<R>(rename: &dyn Fn(&Path, &Path) -> io::Result<()>, after_temp: &dyn Fn(), f: impl FnOnce(&Steps) -> R) -> R {
    f(&Steps { after_temp, rename })
}

#[test]
fn a_failing_rename_is_tried_five_times_then_leaves_the_old_file_and_no_temp() {
    let s = with(PRETTY);
    let calls = AtomicUsize::new(0);
    let before = snapshot(&s.events);
    let r = steps_with(
        &|_, _| {
            calls.fetch_add(1, Ordering::SeqCst);
            Err(io::Error::other("held by another program"))
        },
        &|| {},
        |st| set_name_with(&s.events, ID, "N", st),
    );
    assert_eq!(r, Err(Refused::Failed));
    assert_eq!(calls.load(Ordering::SeqCst), 5);
    assert_eq!(snapshot(&s.events), before);
}

#[test]
fn a_rename_that_works_on_the_third_try_is_done() {
    let s = with(PRETTY);
    let calls = AtomicUsize::new(0);
    let r = steps_with(
        &|a, b| {
            if calls.fetch_add(1, Ordering::SeqCst) < 2 {
                Err(io::Error::other("busy"))
            } else {
                fs::rename(a, b)
            }
        },
        &|| {},
        |st| set_name_with(&s.events, ID, "N", st),
    );
    assert_eq!(r, Ok(()));
    assert_eq!(calls.load(Ordering::SeqCst), 3);
    no_temp(&s);
    assert_eq!(own_name(&s.events, ID), Ok(Some("N".into())));
}

#[test]
fn a_file_changed_between_two_tries_is_not_written_over() {
    let s = with(PRETTY);
    let calls = AtomicUsize::new(0);
    let other = "{\"schemaVersion\":2,\"topic\":\"Saved by the program that held it\"}";
    let r = steps_with(
        &|a, b| {
            if calls.fetch_add(1, Ordering::SeqCst) == 0 {
                fs::write(s.file(), other).unwrap();
                return Err(io::Error::other("held by another program"));
            }
            fs::rename(a, b)
        },
        &|| {},
        |st| set_name_with(&s.events, ID, "N", st),
    );
    assert_eq!(s.text(), other);
    assert_eq!(r, Err(Refused::Failed));
    no_temp(&s);
}

#[cfg(unix)]
#[test]
fn a_file_that_cannot_be_read_for_a_moment_uses_up_a_try() {
    use std::os::unix::fs::PermissionsExt;
    let s = with(PRETTY);
    let calls = AtomicUsize::new(0);
    let r = steps_with(
        &|a, b| {
            if calls.fetch_add(1, Ordering::SeqCst) == 0 {
                let file = s.file();
                fs::set_permissions(&file, fs::Permissions::from_mode(0o000)).unwrap();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(150));
                    fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
                });
                return Err(io::Error::other("held by another program"));
            }
            fs::rename(a, b)
        },
        &|| {},
        |st| set_name_with(&s.events, ID, "N", st),
    );
    assert_eq!(r, Ok(()));
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    no_temp(&s);
    assert_eq!(own_name(&s.events, ID), Ok(Some("N".into())));
}

#[test]
fn a_file_changed_after_it_was_read_is_not_written_over() {
    let s = with(PRETTY);
    let renamed = AtomicUsize::new(0);
    let other = "{\"schemaVersion\":2,\"topic\":\"Changed meanwhile\"}";
    let r = steps_with(
        &|a, b| {
            renamed.fetch_add(1, Ordering::SeqCst);
            fs::rename(a, b)
        },
        &|| fs::write(s.file(), other).unwrap(),
        |st| set_name_with(&s.events, ID, "N", st),
    );
    assert_eq!(r, Err(Refused::Failed));
    assert_eq!(renamed.load(Ordering::SeqCst), 0);
    assert_eq!(s.text(), other);
    no_temp(&s);
}

#[test]
fn the_temporary_file_holds_the_whole_new_file_before_the_rename() {
    let s = with(PRETTY);
    let seen = std::cell::RefCell::new(String::new());
    let r = steps_with(
        &|a, b| {
            *seen.borrow_mut() = fs::read_to_string(a).unwrap();
            fs::rename(a, b)
        },
        &|| {},
        |st| set_name_with(&s.events, ID, "N", st),
    );
    assert_eq!(r, Ok(()));
    assert_eq!(*seen.borrow(), s.text());
}

#[test]
fn renames_at_the_same_time_all_land_whole() {
    let s = with(PRETTY);
    let events = s.events.clone();
    let handles: Vec<_> = (0..8)
        .map(|t| {
            let events = events.clone();
            std::thread::spawn(move || (0..15).map(|i| set_name(&events, ID, &format!("Name {t}-{i}"))).collect::<Vec<_>>())
        })
        .collect();
    for h in handles {
        assert!(h.join().unwrap().iter().all(|r| r == &Ok(())));
    }
    no_temp(&s);
    assert!(serde_json::from_str::<serde_json::Value>(&s.text()).is_ok());
}

#[test]
fn a_file_written_by_the_app_gets_the_name_second() {
    let literal = "{\n  \"schemaVersion\": 2,\n  \"topic\": \"Pricing\",\n  \"startedAt\": \"2026-12-07T09:00:00.000Z\",\n  \"dual\": false,\n  \"appVersion\": \"0.1.9\",\n  \"visibility\": \"private\"\n}\n";
    let s = with(literal);
    set_name(&s.events, ID, "Kickoff").unwrap();
    let text = s.text();
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines[1], "  \"schemaVersion\": 2,");
    assert_eq!(lines[2], "  \"name\": \"Kickoff\",");
}

#[cfg(unix)]
mod links {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    #[test]
    fn a_linked_folder_is_refused_and_its_target_untouched() {
        let s = with(PRETTY);
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("meeting.json"), PRETTY).unwrap();
        symlink(outside.path(), s.events.join("linked_2026-12-07_100000")).unwrap();
        let before = (snapshot(&s.events), snapshot(outside.path()));
        assert_eq!(set_name(&s.events, "linked_2026-12-07_100000", "N"), Err(Refused::NoDetails));
        assert_eq!(own_name(&s.events, "linked_2026-12-07_100000"), Err(Refused::NoDetails));
        assert_eq!((snapshot(&s.events), snapshot(outside.path())), before);
    }

    #[test]
    fn a_linked_meeting_json_is_refused_and_its_target_untouched() {
        let s = with(PRETTY);
        let outside = tempfile::tempdir().unwrap();
        let target = outside.path().join("elsewhere.json");
        fs::write(&target, PRETTY).unwrap();
        fs::remove_file(s.file()).unwrap();
        symlink(&target, s.file()).unwrap();
        let before = (snapshot(&s.events), snapshot(outside.path()));
        assert_eq!(set_name(&s.events, ID, "N"), Err(Refused::NoDetails));
        assert_eq!(own_name(&s.events, ID), Err(Refused::NoDetails));
        assert_eq!((snapshot(&s.events), snapshot(outside.path())), before);
    }

    #[test]
    fn a_linked_temporary_file_is_removed_never_followed() {
        let s = with(PRETTY);
        let outside = tempfile::tempdir().unwrap();
        let target = outside.path().join("precious.txt");
        fs::write(&target, "precious").unwrap();
        symlink(&target, s.folder().join("meeting.json.tmp")).unwrap();
        assert_eq!(set_name(&s.events, ID, "N"), Ok(()));
        assert_eq!(fs::read_to_string(&target).unwrap(), "precious");
        no_temp(&s);
        assert!(s.text().contains("\"name\": \"N\""));
    }

    #[test]
    fn the_new_file_keeps_the_old_files_permissions() {
        let s = with(PRETTY);
        fs::set_permissions(s.file(), fs::Permissions::from_mode(0o640)).unwrap();
        set_name(&s.events, ID, "N").unwrap();
        assert_eq!(fs::metadata(s.file()).unwrap().permissions().mode() & 0o777, 0o640);
    }
}

/// By hand: ARVID_PROOF_EVENTS, ARVID_PROOF_ID and ARVID_PROOF_NAME name a made-up meeting; the name is set in it.
#[test]
#[ignore]
fn rename_for_the_proof() {
    let events = std::env::var("ARVID_PROOF_EVENTS").unwrap();
    let id = std::env::var("ARVID_PROOF_ID").unwrap();
    let name = std::env::var("ARVID_PROOF_NAME").unwrap();
    assert_eq!(set_name(Path::new(&events), &id, &name), Ok(()));
}
