//! Who sees a meeting, on disk: the window's choice written into meeting.json with the rename's care, Team only while
//! team meetings are connected, and a refusal changes nothing in the folder. Made-up meetings in temp folders only.

use std::fs;
use std::path::PathBuf;

use crate::meeting_name::{set_name, Refused};
use crate::meeting_visibility::{set_visibility, visibility_for};
use crate::meeting_visibility_edit::Visibility;

const ID: &str = "kundemote-fjordlys_2026-12-07_090000";
const MEETING: &str = "{\n  \"schemaVersion\": 2,\n  \"recordedBy\": \"arvid-open\",\n  \"visibility\": \"private\",\n  \"x\": 2.0\n}\n";

struct Setup {
    _tmp: tempfile::TempDir,
    events: PathBuf,
}
impl Setup {
    fn file(&self) -> PathBuf {
        self.events.join(ID).join("meeting.json")
    }
    fn text(&self) -> String {
        fs::read_to_string(self.file()).unwrap()
    }
    fn names(&self) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(self.events.join(ID)).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        v.sort();
        v
    }
}

fn with(json: &str) -> Setup {
    let tmp = tempfile::tempdir().unwrap();
    let events = tmp.path().join("events");
    fs::create_dir_all(events.join(ID)).unwrap();
    fs::write(events.join(ID).join("meeting.json"), json).unwrap();
    fs::write(events.join(ID).join("transcript.txt"), "[00:00:01] THEM: hei\n").unwrap();
    Setup { events, _tmp: tmp }
}

#[test]
fn a_visibility_is_written_on_disk_and_a_rename_keeps_it() {
    let s = with(MEETING);
    assert_eq!(set_visibility(&s.events, ID, Visibility::Team), Ok(()));
    assert_eq!(s.text(), MEETING.replace("\"private\"", "\"team\""));
    assert_eq!(set_name(&s.events, ID, "Kundemøte"), Ok(()));
    assert!(s.text().contains("\"visibility\": \"team\""));
    assert_eq!(set_visibility(&s.events, ID, Visibility::Private), Ok(()));
    assert!(s.text().contains("\"visibility\": \"private\"") && s.text().contains("\"name\": \"Kundemøte\""));
    assert_eq!(s.names(), ["meeting.json", "transcript.txt"], "no temporary file is left");
}

#[test]
fn the_same_value_writes_nothing_and_a_read_only_file_is_refused_for_a_change() {
    let s = with(MEETING);
    let mut perms = fs::metadata(s.file()).unwrap().permissions();
    perms.set_readonly(true);
    fs::set_permissions(s.file(), perms.clone()).unwrap();
    assert_eq!(set_visibility(&s.events, ID, Visibility::Private), Ok(()), "nothing to write, so nothing is tried");
    assert_eq!(set_visibility(&s.events, ID, Visibility::Team), Err(Refused::Failed));
    assert_eq!(s.text(), MEETING);
    assert_eq!(s.names(), ["meeting.json", "transcript.txt"]);
    #[allow(clippy::permissions_set_readonly_false)]
    perms.set_readonly(false);
    fs::set_permissions(s.file(), perms).unwrap();
}

#[test]
fn team_is_refused_unless_team_sync_lets_it_and_nothing_changes() {
    let s = with(MEETING);
    assert_eq!(visibility_for("main", &s.events, ID, "team", false), Err(Refused::NoTeam));
    assert_eq!(s.text(), MEETING);
    assert_eq!(visibility_for("main", &s.events, ID, "team", true), Ok(()));
    assert!(s.text().contains("\"team\""));
    assert_eq!(visibility_for("main", &s.events, ID, "private", false), Ok(()), "Private is always allowed");
    assert!(s.text().contains("\"private\""));
}

#[test]
fn a_word_other_than_team_or_private_is_refused_before_the_disk_is_touched() {
    let s = with(MEETING);
    for w in ["Team", "public", "", " team", "private "] {
        assert_eq!(visibility_for("main", &s.events, ID, w, true), Err(Refused::BadVisibility), "{w:?}");
    }
    assert_eq!(visibility_for("main", &s.events, "../x", "bogus", true), Err(Refused::BadVisibility));
    assert_eq!(s.text(), MEETING);
    assert_eq!((Refused::BadVisibility.word(), Refused::NoTeam.word()), ("bad_visibility", "no_team"));
}

#[test]
fn another_window_is_refused_before_anything_else() {
    let s = with(MEETING);
    for label in ["panel", "detect", ""] {
        assert_eq!(visibility_for(label, &s.events, ID, "team", true), Err(Refused::WrongWindow), "{label}");
    }
    assert_eq!(s.text(), MEETING);
}

#[test]
fn a_meeting_that_is_not_there_a_link_or_a_question_is_refused_like_the_rename() {
    let s = with(MEETING);
    assert_eq!(set_visibility(&s.events, "nope_2026-12-07_090000", Visibility::Team), Err(Refused::NoDetails));
    assert_eq!(set_visibility(&s.events, "../events", Visibility::Team), Err(Refused::NoDetails));
    let q = with("{\"source\":\"ask\"}");
    assert_eq!(set_visibility(&q.events, ID, Visibility::Team), Err(Refused::NoDetails));
    #[cfg(unix)]
    {
        let l = with(MEETING);
        let real = l.events.join("elsewhere.json");
        fs::write(&real, MEETING).unwrap();
        fs::remove_file(l.file()).unwrap();
        std::os::unix::fs::symlink(&real, l.file()).unwrap();
        assert_eq!(set_visibility(&l.events, ID, Visibility::Team), Err(Refused::NoDetails));
        assert_eq!(fs::read_to_string(&real).unwrap(), MEETING, "a link is never followed");
    }
}
