//! The team area on disk: where it lives, how it is made (private, and left out of Time Machine once), how a file and
//! a folder appear only whole, and what may be removed: only a real folder inside the area, never through a link,
//! never the person's own events. Temporary folders only. Wired from `lib.rs` as
//! `#[cfg(test)] mod team_area_disk_tests;`.

use std::cell::RefCell;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

use crate::team_area::area::{self, Fetched, FETCHED_FILE};
use crate::team_area::backup::{command_for, Runner};
use crate::team_area::marker::{Kept, KEPT_FILE};

const KARI: &str = "kari@example.com";
const OLA: &str = "ola@example.com";
const F: &str = "hinge-review_2026-11-20_101500";
const G: &str = "standup_2026-11-21_090000";

/// A runner that only notes what it was asked to run.
struct Seen {
    calls: RefCell<Vec<(String, Vec<OsString>)>>,
    ok: bool,
}

impl Runner for Seen {
    fn run(&self, program: &str, args: &[OsString]) -> bool {
        self.calls.borrow_mut().push((program.to_string(), args.to_vec()));
        self.ok
    }
}

fn seen(ok: bool) -> Seen {
    Seen { calls: RefCell::new(vec![]), ok }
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

/// A file's own code, without its tests.
fn prod(src: &'static str) -> &'static str {
    src.split_once(concat!("#[cfg(test)]\n", "mod tests {")).map_or(src, |(p, _)| p)
}

#[test]
fn the_team_area_lives_beside_the_index_in_app_local_data() {
    let local = Path::new("/x/local");
    assert_eq!(area::dir(local, false), PathBuf::from("/x/local/team"));
    assert_eq!(area::dir(local, true), PathBuf::from("/x/local/team-dev"));
    let index_folder = crate::index::index_file(local, false).parent().unwrap().to_path_buf();
    assert_eq!(area::dir(local, false).parent(), index_folder.parent(), "beside the index's folder, never under Documents");
}

#[test]
fn the_area_is_made_private_and_left_out_of_backups_once() {
    let tmp = tempfile::tempdir().unwrap();
    let a = tmp.path().join("team");
    let runner = seen(true);
    assert_eq!(area::prepare(&a, &runner).unwrap(), None);
    assert!(a.is_dir());
    assert_eq!(area::prepare(&a, &runner).unwrap(), None, "already there");
    let asked: Vec<(String, Vec<OsString>)> = command_for(&a, std::env::consts::OS).into_iter().map(|(p, args)| (p.to_string(), args)).collect();
    assert_eq!(*runner.calls.borrow(), asked, "asked once, when the area is made, with exactly these arguments");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&a).unwrap().permissions().mode() & 0o777, 0o700);
    }
    // A failed exclusion is told, and never stops the area from being made.
    let b = tmp.path().join("team-b");
    let failing = seen(false);
    let told = area::prepare(&b, &failing).unwrap();
    assert!(b.is_dir());
    let expected = if command_for(&b, std::env::consts::OS).is_some() { Some("backup_exclusion") } else { None };
    assert_eq!(told, expected);
}

#[test]
fn on_a_mac_the_exclusion_is_tmutil_addexclusion_on_the_area_and_nothing_elsewhere() {
    let a = Path::new("/Users/kari/Library/Application Support/com.example.arvid/team");
    assert_eq!(command_for(a, "macos"), Some(("tmutil", vec![OsString::from("addexclusion"), a.as_os_str().to_owned()])));
    for os in ["windows", "linux", "ios"] {
        assert_eq!(command_for(a, os), None, "{os}");
    }
    let src = prod(include_str!("team_area/backup.rs"));
    assert!(src.contains("std::process::Command"), "the system's own program, no crate");
    assert!(!src.contains("\"-p\""), "the exclusion follows the folder; a fixed-path one needs an administrator");
    assert!(src.contains("try_wait"), "a program that does not end is stopped, never waited on for good");
}

#[test]
fn a_file_is_written_whole_through_a_temporary_name() {
    let tmp = tempfile::tempdir().unwrap();
    let f = tmp.path().join(KARI).join(F);
    std::fs::create_dir_all(&f).unwrap();
    area::write_file(&f, "notes.txt", b"hello").unwrap();
    area::write_file(&f, "notes.txt", b"hello again").unwrap();
    assert_eq!(std::fs::read(f.join("notes.txt")).unwrap(), b"hello again");
    assert_eq!(tree(&f), ["notes.txt"], "no temporary file left");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(f.join("notes.txt")).unwrap().permissions().mode() & 0o777, 0o600);
    }
}

#[test]
fn a_new_folder_is_built_hidden_and_appears_only_whole() {
    let tmp = tempfile::tempdir().unwrap();
    let a = tmp.path().join("team");
    std::fs::create_dir_all(&a).unwrap();
    let part = area::part_of(&a, KARI, F);
    assert_eq!(part, a.join(KARI).join(format!(".{F}.part")));
    std::fs::create_dir_all(&part).unwrap();
    area::write_file(&part, "meeting.json", b"{}").unwrap();
    assert!(area::local_folders(&a).is_empty(), "a folder being built is not there yet");
    area::commit(&a, KARI, F).unwrap();
    assert_eq!(area::local_folders(&a), [(KARI.to_string(), F.to_string())]);
    assert!(!part.exists());
    assert_eq!(std::fs::read(a.join(KARI).join(F).join("meeting.json")).unwrap(), b"{}");
    // A pass cut off mid-folder leaves its part behind; the next pass clears it.
    let cut = area::part_of(&a, OLA, G);
    std::fs::create_dir_all(&cut).unwrap();
    area::write_file(&cut, "meeting.json", b"{}").unwrap();
    assert_eq!(area::clear_parts(&a), 1);
    assert!(!cut.exists());
    assert_eq!(area::local_folders(&a), [(KARI.to_string(), F.to_string())]);
    // Only plain folder names that pass the name rule count, and the area's own file is no folder.
    std::fs::write(a.join(FETCHED_FILE), "{}").unwrap();
    std::fs::create_dir_all(a.join(OLA).join(".hidden")).unwrap();
    std::fs::write(a.join(OLA).join("loose.txt"), "x").unwrap();
    std::fs::create_dir_all(a.join("CON").join(F)).unwrap();
    assert_eq!(area::local_folders(&a), [(KARI.to_string(), F.to_string())]);
}

#[test]
fn removal_takes_only_a_real_folder_inside_the_area() {
    let tmp = tempfile::tempdir().unwrap();
    let a = tmp.path().join("team");
    let events = tmp.path().join("events");
    std::fs::create_dir_all(events.join(F)).unwrap();
    std::fs::write(events.join(F).join("meeting.json"), "{}").unwrap();
    std::fs::create_dir_all(a.join(KARI).join(F)).unwrap();
    std::fs::write(a.join(KARI).join(F).join("notes.txt"), "x").unwrap();
    std::fs::create_dir_all(a.join(KARI).join(G)).unwrap();
    area::remove_folder(&a, KARI, F).unwrap();
    assert!(!a.join(KARI).join(F).exists());
    assert!(a.join(KARI).join(G).exists(), "only that folder");
    // An email folder left empty goes with its last meeting.
    area::remove_folder(&a, KARI, G).unwrap();
    assert!(!a.join(KARI).exists());
    // Names that climb out, or are not one plain segment, are refused before anything is touched.
    for (who, folder) in [("..", "events"), (KARI, ".."), (KARI, ""), ("", F), (KARI, "a/b"), (KARI, "CON"), ("..", F)] {
        assert!(area::remove_folder(&a, who, folder).is_err(), "{who:?} {folder:?}");
    }
    assert!(area::remove_folder(&a, OLA, G).is_err(), "a folder that is not there");
    assert!(events.join(F).join("meeting.json").exists());
    #[cfg(unix)]
    {
        // A link in the area pointing at a fake events folder is left, and its target untouched.
        std::os::unix::fs::symlink(&events, a.join(OLA)).unwrap();
        assert!(area::remove_folder(&a, OLA, F).is_err(), "through a link at the email level");
        std::fs::create_dir_all(a.join(KARI)).unwrap();
        std::os::unix::fs::symlink(events.join(F), a.join(KARI).join("linked")).unwrap();
        assert!(area::remove_folder(&a, KARI, "linked").is_err(), "a link at the folder level");
        assert!(a.join(KARI).join("linked").symlink_metadata().is_ok(), "the link is left");
        assert!(events.join(F).join("meeting.json").exists(), "the events folder is untouched");
    }
}

#[test]
fn removing_the_whole_area_never_follows_a_link() {
    let tmp = tempfile::tempdir().unwrap();
    let a = tmp.path().join("team");
    let events = tmp.path().join("events");
    std::fs::create_dir_all(events.join(F)).unwrap();
    std::fs::write(events.join(F).join("meeting.json"), "{}").unwrap();
    std::fs::create_dir_all(a.join(KARI).join(F)).unwrap();
    std::fs::write(a.join(KARI).join(F).join("notes.txt"), "x").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&events, a.join(OLA)).unwrap();
    assert!(area::remove_area(&a).unwrap(), "something was there");
    assert!(a.symlink_metadata().is_err());
    assert!(!area::remove_area(&a).unwrap(), "nothing there is fine");
    assert_eq!(tree(&events), [F.to_string(), format!("{F}/meeting.json")]);
    #[cfg(unix)]
    {
        // The area itself a link: the link goes, its target stays.
        std::os::unix::fs::symlink(&events, &a).unwrap();
        assert!(area::remove_area(&a).unwrap());
        assert!(a.symlink_metadata().is_err());
        assert_eq!(tree(&events), [F.to_string(), format!("{F}/meeting.json")]);
    }
}

#[test]
fn the_folder_s_record_and_the_last_fetched_time_round_trip_and_a_damaged_one_reads_as_none() {
    let tmp = tempfile::tempdir().unwrap();
    let a = tmp.path().join("team");
    let f = a.join(KARI).join(F);
    std::fs::create_dir_all(&f).unwrap();
    assert_eq!(area::read_kept(&f), None);
    let kept = Kept {
        marker: "bWQ1".into(),
        listed_email: KARI.into(),
        name: Some("Kari Nordmann".into()),
        started: Some(1_795_169_700),
        files: [("notes.txt".to_string(), "Tg==".to_string())].into_iter().collect(),
        pictures: [("photo_01.jpg".to_string(), "MDEyMzQ1Njc4OWFiY2RlZg==".to_string())].into_iter().collect(),
    };
    area::write_kept(&f, &kept).unwrap();
    assert_eq!(area::read_kept(&f), Some(kept));
    assert!(f.join(KEPT_FILE).is_file());
    std::fs::write(f.join(KEPT_FILE), "{not json").unwrap();
    assert_eq!(area::read_kept(&f), None, "a damaged record reads as none: the folder is fetched again");
    assert_eq!(area::read_fetched(&a), None);
    area::write_fetched(&a, Fetched { at: 1_795_170_600_000, full: true }).unwrap();
    assert_eq!(area::read_fetched(&a), Some(Fetched { at: 1_795_170_600_000, full: true }));
    assert_eq!(std::fs::read_to_string(a.join(FETCHED_FILE)).unwrap(), r#"{"at":1795170600000,"full":true}"#);
    assert_eq!(FETCHED_FILE, ".fetched.json");
    assert!(!crate::meeting_storage::names::segment_ok(FETCHED_FILE), "never the name of a colleague's folder");
    assert_eq!(area::local_folders(&a), [(KARI.to_string(), F.to_string())], "the area's own file is no folder");
    std::fs::write(a.join(FETCHED_FILE), "[]").unwrap();
    assert_eq!(area::read_fetched(&a), None);
}

#[test]
fn a_removal_names_the_folder_exactly_as_it_is_on_the_disk() {
    let tmp = tempfile::tempdir().unwrap();
    let a = tmp.path().join("team");
    std::fs::create_dir_all(a.join(KARI).join(F)).unwrap();
    std::fs::write(a.join(KARI).join(F).join("notes.txt"), "x").unwrap();
    // A disk that folds case finds the folder under these names too; only the name it is held under removes it.
    for (who, folder) in [("KARI@EXAMPLE.COM", F), (KARI, "HINGE-REVIEW_2026-11-20_101500")] {
        assert!(area::remove_folder(&a, who, folder).is_err(), "{who} {folder}");
        assert!(a.join(KARI).join(F).join("notes.txt").exists(), "{who} {folder}");
    }
    area::remove_folder(&a, KARI, F).unwrap();
    assert!(!a.join(KARI).exists());
}

#[cfg(unix)]
#[test]
fn a_hard_linked_file_goes_with_its_folder_and_its_other_name_stays() {
    let tmp = tempfile::tempdir().unwrap();
    let a = tmp.path().join("team");
    let events = tmp.path().join("events").join(F);
    std::fs::create_dir_all(&events).unwrap();
    std::fs::write(events.join("notes.txt"), "mine").unwrap();
    std::fs::create_dir_all(a.join(KARI).join(F)).unwrap();
    std::fs::hard_link(events.join("notes.txt"), a.join(KARI).join(F).join("notes.txt")).unwrap();
    area::remove_folder(&a, KARI, F).unwrap();
    assert!(!a.join(KARI).exists());
    assert_eq!(std::fs::read_to_string(events.join("notes.txt")).unwrap(), "mine");
}
