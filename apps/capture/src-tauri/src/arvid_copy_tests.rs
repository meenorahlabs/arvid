//! Copy my meetings from Arvid (Arvid Staging only): production Arvid's meeting folders copied into Arvid Staging's
//! own events folder, Arvid's side only read. Real files in temp folders and the press time passed in; Arvid's folder
//! is compared before and after. Made-up meetings only. Wired from `lib.rs` as `#[cfg(test)] mod arvid_copy_tests;`.
//! Its name holds neither `index_` nor `assistant_link`, so the Windows job compiles these tests and runs none.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::json;

use crate::arvid_copy::{
    copy_meetings, copy_on, copy_with, file_allowed, offered_call, passage_name, photo_name, run_call, safe_to_write, since_of,
    write_whole, Answer, Counts, Since, SPAN_SECS,
};
use crate::identity::Build;
use crate::index::{Fresh, SupState, Why};
use crate::index_fake::{eventually, rig, Behaviour};
use crate::meeting_name::Refused;
use crate::meeting_storage::plan::{kept_private, shared_with_team};
use crate::meeting_visibility_edit::drop_visibility;
use crate::panel::MAIN_LABEL;

/// The press: 2026-12-19 12:00:00 UTC.
const NOW: i64 = 1_797_681_600;

/// The files of a meeting folder the meetings list reads, besides `meeting.json`, with made-up words.
const KEPT: [(&str, &str); 12] = [
    ("import.json", "{\"url\":\"https://example.com/talk\"}\n"),
    ("transcript.txt", "[10:15:04] Kari: The agreement is signed.\n"),
    ("notes.txt", "Send the offer.\n"),
    ("visual.txt", "A whiteboard with three boxes.\n"),
    ("assistant-notes.txt", "Follow up on Friday.\n"),
    ("summary_en.txt", "The summary.\n"),
    ("summary_nb-NO.txt", "Sammendraget.\n"),
    ("translated_de.txt", "Die Übersetzung.\n"),
    ("translated_abcdefghij123456.txt", "A language tag of sixteen.\n"),
    ("photo_01.jpg", "a photo"),
    ("photo_1.jpeg", "another photo"),
    ("photo_0003.png", "a third photo"),
];
/// Files a meeting folder may hold that are never copied: sound, the records of sending and of an Arvid account,
/// a temporary file, a name the list does not read.
const LEFT: [&str; 12] = [
    "audio_source.mp3",
    "audio_you.m4a",
    "audio_them.wav",
    "storage-sync.json",
    "arvid-account.json",
    "team-copy.json",
    "assist.txt",
    "photo_01.jpg.tmp",
    "summary_abcdefghij1234567.txt",
    "meeting.json.tmp",
    "transcript.txt.part",
    "notes.md",
];

/// A Documents folder with production Arvid's `events` and Arvid Staging's, both there and empty.
struct Docs {
    tmp: tempfile::TempDir,
    from: PathBuf,
    to: PathBuf,
}

fn docs() -> Docs {
    let tmp = tempfile::tempdir().unwrap();
    let from = tmp.path().join("Arvid").join("events");
    let to = tmp.path().join("Arvid Staging").join("events");
    fs::create_dir_all(&from).unwrap();
    fs::create_dir_all(&to).unwrap();
    Docs { tmp, from, to }
}

/// `meeting.json` as Arvid writes it, with `visibility` after the name when one is given.
fn details(started: &str, vis: Option<&str>) -> String {
    let vis = vis.map_or(String::new(), |w| format!("  \"visibility\": \"{w}\",\n"));
    format!(
        "{{\n  \"schemaVersion\": 2,\n  \"name\": \"Kundemøte\",\n{vis}  \"recordedBy\": \"arvid-open\",\n  \"owner\": \"kari@example.com\",\n  \"deviceId\": \"dev-1\",\n  \"startedAt\": \"{started}\"\n}}\n"
    )
}

/// A meeting folder as production Arvid leaves it: `meeting.json` (when given), the files the list reads, the files
/// never copied, its `.thumbnails` and a subfolder.
fn meeting(events: &Path, name: &str, json: Option<&str>) -> PathBuf {
    let d = events.join(name);
    fs::create_dir_all(d.join(".thumbnails")).unwrap();
    fs::create_dir_all(d.join("sub")).unwrap();
    if let Some(j) = json {
        fs::write(d.join("meeting.json"), j).unwrap();
    }
    for (f, text) in KEPT {
        fs::write(d.join(f), text).unwrap();
    }
    for f in LEFT {
        fs::write(d.join(f), b"never copied").unwrap();
    }
    fs::write(d.join(".thumbnails").join("photo_01.jpg"), b"small").unwrap();
    fs::write(d.join("sub").join("notes.txt"), b"inside a subfolder").unwrap();
    d
}

/// The names directly under a folder, hidden ones too, sorted.
fn entries(dir: &Path) -> Vec<String> {
    let mut out: Vec<String> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    out.sort();
    out
}

/// The meetings a list of the events folder shows: plain names of real folders (never through a link), sorted.
fn listed(events: &Path) -> Vec<String> {
    entries(events).into_iter().filter(|n| !n.starts_with('.') && fs::symlink_metadata(events.join(n)).is_ok_and(|m| m.is_dir())).collect()
}

/// Everything under `root`, never following a link: its kind, size, modification time and bytes, by path.
type Snap = BTreeMap<String, (&'static str, u64, Option<SystemTime>, Vec<u8>)>;

fn snap(root: &Path) -> Snap {
    fn walk(dir: &Path, rel: &str, out: &mut Snap) {
        for name in entries(dir) {
            let path = dir.join(&name);
            let at = format!("{rel}/{name}");
            let m = fs::symlink_metadata(&path).unwrap();
            if m.file_type().is_symlink() {
                out.insert(at, ("link", 0, None, fs::read_link(&path).unwrap().to_string_lossy().into_owned().into_bytes()));
            } else if m.is_dir() {
                out.insert(at.clone(), ("folder", 0, m.modified().ok(), vec![]));
                walk(&path, &at, out);
            } else {
                out.insert(at, ("file", m.len(), m.modified().ok(), fs::read(&path).unwrap()));
            }
        }
    }
    let mut out = Snap::new();
    walk(root, "", &mut out);
    out
}

fn copy(d: &Docs, since: Since) -> Result<Counts, &'static str> {
    copy_meetings(&d.from, &d.to, NOW, since)
}

fn counts(copied: u32, here: u32, failed: u32) -> Result<Counts, &'static str> {
    Ok(Counts { copied, here, failed })
}

#[test]
fn the_choice_is_exactly_30d_or_all() {
    assert_eq!(since_of(Some("30d")), Ok(Since::Last30Days));
    assert_eq!(since_of(Some("all")), Ok(Since::All));
    for bad in [Some("7d"), Some("ALL"), Some("All"), Some(" all"), Some("30"), Some(""), None] {
        assert_eq!(since_of(bad), Err("wrong_since"), "{bad:?}");
    }
}

/// The text files are the ones the index helper reads (`passages::file_kind`): the four fixed names, and a summary or
/// a translation with a language of 1 to 16 letters, digits or `-`.
#[test]
fn the_text_names_are_the_ones_the_meetings_list_reads() {
    for ok in [
        "transcript.txt",
        "notes.txt",
        "visual.txt",
        "assistant-notes.txt",
        "summary_en.txt",
        "summary_nb-NO.txt",
        "summary_yue.txt",
        "summary_x.txt",
        "translated_de.txt",
        "translated_abcdefghij123456.txt",
    ] {
        assert!(passage_name(ok), "{ok}");
    }
    for no in [
        "summary_.txt",
        "summary_abcdefghij1234567.txt",
        "summary_en.md",
        "summary_e n.txt",
        "summary_en_GB.txt",
        "translated_.txt",
        "Transcript.txt",
        "transcript.txt.tmp",
        "assistant-notes.md",
        "meeting.json",
        "import.json",
        "photo_01.jpg",
        "audio_source.mp3",
    ] {
        assert!(!passage_name(no), "{no}");
    }
}

/// The photos are the ones the index helper counts: `photo_`, digits, a dot, then letters or digits only.
#[test]
fn the_photo_names_are_the_ones_the_meetings_list_counts() {
    for ok in ["photo_01.jpg", "photo_1.jpeg", "photo_0003.png", "photo_12.heic", "photo_7.JPG"] {
        assert!(photo_name(ok), "{ok}");
    }
    for no in ["photo_01.jpg.tmp", "photo_.jpg", "photo_01.", "photo_ab.jpg", "photo_1a.jpg", "photo_01", "photo_01.jp-g", "Photo_01.jpg", "photo-01.jpg", "screenshot_01.png"] {
        assert!(!photo_name(no), "{no}");
    }
}

#[test]
fn every_other_name_is_left_out() {
    assert!(file_allowed("meeting.json") && file_allowed("import.json"));
    for (f, _) in KEPT {
        assert!(file_allowed(f), "{f}");
    }
    for f in LEFT {
        assert!(!file_allowed(f), "{f}");
    }
    for f in [".thumbnails", "sub", ".DS_Store", "Thumbs.db", "meeting.json.part", "storage-sync.json.tmp", "MEETING.json", ""] {
        assert!(!file_allowed(f), "{f:?}");
    }
}

/// Production's meeting arrives with exactly the files the list reads, each byte for byte, and nothing else: no sound,
/// no record of sending or of an Arvid account, no `.thumbnails`, no subfolder, and no hidden folder left.
#[test]
fn a_meeting_arrives_with_exactly_the_files_the_meetings_list_reads() {
    let d = docs();
    let src = meeting(&d.from, "kundemote_2026-12-18_101500", Some(&details("2026-12-18T10:15:00.000Z", None)));
    assert_eq!(copy(&d, Since::All), counts(1, 0, 0));
    let got = d.to.join("kundemote_2026-12-18_101500");
    let mut want: Vec<String> = KEPT.iter().map(|(f, _)| f.to_string()).collect();
    want.push("meeting.json".into());
    want.sort();
    assert_eq!(entries(&got), want, "the files the list reads, and nothing else");
    for f in &want {
        assert_eq!(fs::read(got.join(f)).unwrap(), fs::read(src.join(f)).unwrap(), "{f} byte for byte");
    }
    assert_eq!(entries(&d.to), ["kundemote_2026-12-18_101500"]);
}

/// A Team or Private meeting arrives with no `visibility` member and every other byte as it was, also when the key is
/// written with an escape; a meeting with no member is copied byte for byte. The uploader reads none as Team or
/// Private, and none has a record of sending.
#[test]
fn a_team_or_private_meeting_arrives_with_no_visibility_member_and_every_other_byte_as_it_was() {
    let d = docs();
    let started = "2026-12-18T09:00:00Z";
    meeting(&d.from, "a-team_2026-12-18_090000", Some(&details(started, Some("team"))));
    meeting(&d.from, "b-private_2026-12-18_090000", Some(&details(started, Some("private"))));
    meeting(&d.from, "c-none_2026-12-18_090000", Some(&details(started, None)));
    meeting(&d.from, "d-escaped_2026-12-18_090000", Some("{\"visibilit\\u0079\":\"team\",\"recordedBy\":\"arvid-open\",\"startedAt\":\"2026-12-18T09:00:00Z\"}"));
    assert_eq!(copy(&d, Since::All), counts(4, 0, 0));
    let read = |n: &str| fs::read_to_string(d.to.join(n).join("meeting.json")).unwrap();
    let plain = details(started, None);
    assert_eq!(read("a-team_2026-12-18_090000"), plain);
    assert_eq!(read("b-private_2026-12-18_090000"), plain);
    assert_eq!(read("c-none_2026-12-18_090000"), plain, "a file with no member is copied byte for byte");
    assert_eq!(read("d-escaped_2026-12-18_090000"), "{\"recordedBy\":\"arvid-open\",\"startedAt\":\"2026-12-18T09:00:00Z\"}");
    for n in listed(&d.to) {
        let text = read(&n);
        assert!(!shared_with_team(&text) && !kept_private(&text), "{n}: neither Team nor Private to the uploader");
        assert!(fs::symlink_metadata(d.to.join(&n).join("storage-sync.json")).is_err(), "{n}: no record of sending");
    }
}

/// Two `visibility` members, or a `meeting.json` that cannot be read as JSON while it holds the word: the meeting is
/// not copied, and nothing of it is written, also no hidden folder.
#[test]
fn two_visibility_members_or_an_unreadable_details_file_holding_the_word_is_not_copied() {
    let d = docs();
    meeting(&d.from, "a-two_2026-12-18_090000", Some("{\"visibility\":\"team\",\"visibility\":\"private\",\"startedAt\":\"2026-12-18T09:00:00Z\"}"));
    meeting(&d.from, "b-cut_2026-12-18_090000", Some("{\"visibility\":\"team\",\"startedAt\":"));
    meeting(&d.from, "c-fine_2026-12-18_090000", Some(&details("2026-12-18T09:00:00Z", Some("team"))));
    assert_eq!(copy(&d, Since::All), counts(1, 0, 2));
    assert_eq!(entries(&d.to), ["c-fine_2026-12-18_090000"]);
}

/// The rule that holds whatever the removal did: bytes the uploader reads as Team or as Private are never written.
/// Asked on its own, and through the copy with a removal that misses.
#[test]
fn bytes_that_read_as_team_or_private_are_never_written() {
    let started = "2026-12-18T09:00:00Z";
    for refused in [details(started, Some("team")), details(started, Some("private")), "{\"visibilit\\u0079\":\"team\"}".to_string(), "{\"vis\\u0069bility\":\"private\"}".to_string()] {
        assert!(!safe_to_write(refused.as_bytes()), "{refused}");
    }
    for fine in [details(started, None), "{}".to_string(), "{\"visibility\":\"public\"}".to_string(), "{\"visibility\":\"priv\\u0061te\"}".to_string(), "not json".to_string()] {
        assert!(safe_to_write(fine.as_bytes()), "{fine}");
    }
    let d = docs();
    meeting(&d.from, "a-team_2026-12-18_090000", Some(&details(started, Some("team"))));
    meeting(&d.from, "b-private_2026-12-18_090000", Some(&details(started, Some("private"))));
    meeting(&d.from, "c-none_2026-12-18_090000", Some(&details(started, None)));
    let misses = |b: &[u8]| -> Result<Vec<u8>, Refused> { Ok(b.to_vec()) };
    let got = copy_with(&d.from, &d.to, NOW, Since::All, &mut |p: &Path, b: &[u8]| write_whole(p, b), &misses);
    assert_eq!(got, counts(1, 0, 2));
    assert_eq!(entries(&d.to), ["c-none_2026-12-18_090000"], "nothing of the two is written, also not in a hidden folder");
}

/// A name Arvid Staging already has, a folder with the tester's own note or a file, is skipped and counted, and
/// nothing there changes; a second press copies nothing new.
#[test]
fn a_meeting_whose_name_is_already_here_is_skipped_counted_and_left_as_it_is() {
    let d = docs();
    for n in ["a_2026-12-18_090000", "b_2026-12-18_090000", "c_2026-12-18_090000"] {
        meeting(&d.from, n, Some(&details("2026-12-18T09:00:00Z", None)));
    }
    fs::create_dir(d.to.join("a_2026-12-18_090000")).unwrap();
    fs::write(d.to.join("a_2026-12-18_090000").join("notes.txt"), "Kari's own note in Arvid Staging.\n").unwrap();
    fs::write(d.to.join("b_2026-12-18_090000"), "a file of that name").unwrap();
    let before = snap(&d.to);
    assert_eq!(copy(&d, Since::All), counts(1, 2, 0));
    let after = snap(&d.to);
    for (k, v) in &before {
        assert_eq!(after.get(k), Some(v), "{k} is as it was");
    }
    assert_eq!(entries(&d.to), ["a_2026-12-18_090000", "b_2026-12-18_090000", "c_2026-12-18_090000"]);
    assert_eq!(copy(&d, Since::All), counts(0, 3, 0));
}

/// A link of the meeting's name in Arvid Staging's folder, also one that leads nowhere, counts as already here, and
/// nothing is written through it.
#[cfg(unix)]
#[test]
fn a_link_of_that_name_also_a_dangling_one_counts_as_here_and_nothing_is_written_through_it() {
    use std::os::unix::fs::symlink;
    let d = docs();
    for n in ["a_2026-12-18_090000", "b_2026-12-18_090000"] {
        meeting(&d.from, n, Some(&details("2026-12-18T09:00:00Z", None)));
    }
    let elsewhere = d.tmp.path().join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    symlink(&elsewhere, d.to.join("a_2026-12-18_090000")).unwrap();
    symlink(d.tmp.path().join("gone"), d.to.join("b_2026-12-18_090000")).unwrap();
    assert_eq!(copy(&d, Since::All), counts(0, 2, 0));
    assert!(entries(&elsewhere).is_empty(), "nothing was written through the link");
    assert!(fs::symlink_metadata(d.to.join("b_2026-12-18_090000")).unwrap().file_type().is_symlink(), "the dangling link stays");
    assert!(fs::symlink_metadata(d.tmp.path().join("gone")).is_err(), "and still leads nowhere");
    assert!(entries(&d.to).iter().all(|e| !e.starts_with('.')), "no hidden folder for a meeting that is here");
}

/// A plain file in Arvid's events folder, even one named like a meeting, and a hidden folder are neither copied nor
/// counted; with nothing else there, there is nothing to copy.
#[test]
fn a_plain_file_or_a_hidden_folder_in_arvids_events_folder_is_neither_copied_nor_counted() {
    let d = docs();
    meeting(&d.from, "a_2026-12-18_090000", Some(&details("2026-12-18T09:00:00Z", None)));
    fs::write(d.from.join("b_2026-12-18_090000"), "a file named like a meeting").unwrap();
    fs::write(d.from.join("notes-draft.txt"), "a draft").unwrap();
    meeting(&d.from, ".c_2026-12-18_090000.part", Some(&details("2026-12-18T09:00:00Z", None)));
    assert_eq!(copy(&d, Since::All), counts(1, 0, 0));
    assert_eq!(entries(&d.to), ["a_2026-12-18_090000"]);
    let e = docs();
    fs::write(e.from.join("b_2026-12-18_090000"), "a file").unwrap();
    meeting(&e.from, ".hidden", None);
    assert_eq!(copy(&e, Since::All), Err("none"));
    assert!(entries(&e.to).is_empty());
}

/// A link in Arvid's events folder (to a meeting elsewhere, or to one of its own meetings under another name) is no
/// meeting, and a linked file in a meeting folder is not copied; Arvid's folder and what the links lead to keep every
/// byte.
#[cfg(unix)]
#[test]
fn a_link_in_arvids_events_folder_and_a_linked_file_in_a_meeting_are_never_followed() {
    use std::os::unix::fs::symlink;
    let d = docs();
    let elsewhere = d.tmp.path().join("elsewhere");
    meeting(&elsewhere, "real_2026-12-18_090000", Some(&details("2026-12-18T09:00:00Z", None)));
    symlink(elsewhere.join("real_2026-12-18_090000"), d.from.join("linked_2026-12-18_090000")).unwrap();
    let a = meeting(&d.from, "a_2026-12-18_090000", Some(&details("2026-12-18T09:00:00Z", None)));
    symlink(&a, d.from.join("second-name_2026-12-18_090000")).unwrap();
    fs::write(elsewhere.join("person.txt"), "a file of the person's, elsewhere").unwrap();
    fs::remove_file(a.join("transcript.txt")).unwrap();
    symlink(elsewhere.join("person.txt"), a.join("transcript.txt")).unwrap();
    let arvid = d.tmp.path().join("Arvid");
    let (before, outside) = (snap(&arvid), snap(&elsewhere));
    assert_eq!(copy(&d, Since::All), counts(1, 0, 0));
    assert_eq!(entries(&d.to), ["a_2026-12-18_090000"], "neither link is a meeting");
    assert!(fs::symlink_metadata(d.to.join("a_2026-12-18_090000").join("transcript.txt")).is_err(), "a linked file is not copied");
    assert!(d.to.join("a_2026-12-18_090000").join("notes.txt").is_file());
    assert_eq!(snap(&arvid), before);
    assert_eq!(snap(&elsewhere), outside);
}

/// Arvid's folder keeps every name, size, time and byte through a copy cut off midway (the third file it writes
/// fails), the press that finishes it and a press with nothing new. The cut-off meeting waits in a hidden folder that
/// no list shows.
#[test]
fn arvids_folder_is_the_same_before_and_after_a_copy_a_cut_off_copy_and_a_second_copy() {
    let d = docs();
    let started = "2026-12-18T09:00:00Z";
    meeting(&d.from, "a-team_2026-12-18_090000", Some(&details(started, Some("team"))));
    meeting(&d.from, "b-private_2026-12-18_100000", Some(&details(started, Some("private"))));
    meeting(&d.from, "c-none_2026-12-18_110000", Some(&details(started, None)));
    let arvid = d.tmp.path().join("Arvid");
    let before = snap(&arvid);
    let mut n = 0;
    let mut cut = |p: &Path, b: &[u8]| {
        n += 1;
        if n == 3 {
            Err(std::io::Error::other("the disk is full"))
        } else {
            write_whole(p, b)
        }
    };
    assert_eq!(copy_with(&d.from, &d.to, NOW, Since::All, &mut cut, &drop_visibility), counts(2, 0, 1));
    assert_eq!(snap(&arvid), before, "after a cut-off copy");
    assert_eq!(listed(&d.to), ["b-private_2026-12-18_100000", "c-none_2026-12-18_110000"], "the cut-off meeting is not listed");
    assert_eq!(entries(&d.to)[0], ".a-team_2026-12-18_090000.part", "it waits in a hidden folder");
    assert_eq!(copy(&d, Since::All), counts(1, 2, 0), "the next press finishes it");
    assert_eq!(snap(&arvid), before, "after the press that finishes it");
    assert_eq!(copy(&d, Since::All), counts(0, 3, 0));
    assert_eq!(snap(&arvid), before, "after a press with nothing new");
    assert_eq!(listed(&d.to), entries(&d.to), "no hidden folder is left");
}

/// A `.part` folder left by a cut-off copy is used again and nothing in it is trusted: every file is written again in
/// full before the rename.
#[test]
fn a_part_folder_left_from_before_is_written_again_in_full_and_then_renamed() {
    let d = docs();
    let src = meeting(&d.from, "a_2026-12-18_090000", Some(&details("2026-12-18T09:00:00Z", Some("team"))));
    let part = d.to.join(".a_2026-12-18_090000.part");
    fs::create_dir(&part).unwrap();
    fs::write(part.join("transcript.txt"), "[10:15:04] Kari: The agr").unwrap();
    fs::write(part.join("photo_01.jpg"), "a pho").unwrap();
    assert_eq!(copy(&d, Since::All), counts(1, 0, 0));
    let got = d.to.join("a_2026-12-18_090000");
    for (f, _) in KEPT {
        assert_eq!(fs::read(got.join(f)).unwrap(), fs::read(src.join(f)).unwrap(), "{f} written again in full");
    }
    assert_eq!(fs::read_to_string(got.join("meeting.json")).unwrap(), details("2026-12-18T09:00:00Z", None));
    assert_eq!(entries(&d.to), ["a_2026-12-18_090000"]);
}

/// A `.part` folder that holds anything else (a file the source no longer has, a subfolder) is never renamed, the
/// meeting could not be copied, at every press, and the copy deletes nothing.
#[test]
fn a_part_folder_holding_anything_else_is_not_renamed_and_the_meeting_could_not_be_copied() {
    let d = docs();
    for n in ["a_2026-12-18_090000", "b_2026-12-18_090000"] {
        meeting(&d.from, n, Some(&details("2026-12-18T09:00:00Z", None)));
    }
    let pa = d.to.join(".a_2026-12-18_090000.part");
    fs::create_dir(&pa).unwrap();
    fs::write(pa.join("summary_old.txt"), "a file Arvid no longer has").unwrap();
    let pb = d.to.join(".b_2026-12-18_090000.part");
    fs::create_dir_all(pb.join("sub")).unwrap();
    assert_eq!(copy(&d, Since::All), counts(0, 0, 2));
    assert!(listed(&d.to).is_empty(), "neither is listed");
    assert!(pa.join("summary_old.txt").is_file() && pb.join("sub").is_dir(), "the copy deletes nothing");
    assert_eq!(copy(&d, Since::All), counts(0, 0, 2));
}

/// A folder of the meeting's name that turns up in Arvid Staging's folder while the meeting is being written is seen
/// right before the rename: the meeting counts as already here, the hidden folder is never renamed over it, and what
/// turned up stays as it is.
#[test]
fn a_name_that_turns_up_while_the_meeting_is_written_counts_as_here_and_is_never_renamed_over() {
    let d = docs();
    meeting(&d.from, "a_2026-12-18_090000", Some(&details("2026-12-18T09:00:00Z", None)));
    let there = d.to.join("a_2026-12-18_090000");
    let mut first = true;
    let mut meanwhile = |p: &Path, b: &[u8]| {
        if first {
            first = false;
            fs::create_dir(&there).unwrap();
        }
        write_whole(p, b)
    };
    assert_eq!(copy_with(&d.from, &d.to, NOW, Since::All, &mut meanwhile, &drop_visibility), counts(0, 1, 0));
    assert!(entries(&there).is_empty(), "the folder that turned up stays empty");
    assert_eq!(entries(&d.to), [".a_2026-12-18_090000.part", "a_2026-12-18_090000"], "the hidden folder waits");
}

/// Folders and files made read-only, then back, deepest first.
#[cfg(unix)]
fn set_modes(dir: &Path, dirs: u32, files: u32) {
    use std::os::unix::fs::PermissionsExt;
    for name in entries(dir) {
        let p = dir.join(name);
        if fs::symlink_metadata(&p).unwrap().is_dir() {
            set_modes(&p, dirs, files);
        } else {
            fs::set_permissions(&p, fs::Permissions::from_mode(files)).unwrap();
        }
    }
    fs::set_permissions(dir, fs::Permissions::from_mode(dirs)).unwrap();
}

/// Over an Arvid folder made read-only, any write the copy tried there would fail: the copy still copies, and Arvid's
/// folder is as it was. A run with the right to write anywhere cannot make it read-only, and passes over the check.
#[cfg(unix)]
#[test]
fn a_copy_over_a_read_only_arvid_folder_succeeds_and_leaves_it_as_it_was() {
    let d = docs();
    meeting(&d.from, "a-team_2026-12-18_090000", Some(&details("2026-12-18T09:00:00Z", Some("team"))));
    let arvid = d.tmp.path().join("Arvid");
    set_modes(&arvid, 0o555, 0o444);
    if fs::write(d.from.join("probe"), b"x").is_ok() {
        let _ = fs::remove_file(d.from.join("probe"));
        set_modes(&arvid, 0o755, 0o644);
        return;
    }
    let before = snap(&arvid);
    let got = copy(&d, Since::All);
    let after = snap(&arvid);
    set_modes(&arvid, 0o755, 0o644);
    assert_eq!(got, counts(1, 0, 0));
    assert_eq!(after, before);
    assert_eq!(fs::read_to_string(d.to.join("a-team_2026-12-18_090000").join("meeting.json")).unwrap(), details("2026-12-18T09:00:00Z", None));
}

/// "The last 30 days" takes a meeting that started at or after the press less 30 × 24 hours, by `startedAt` (an
/// offset is honoured; a start after the press takes part too), never by the folder name's date. Every count covers
/// only the meetings that take part.
#[test]
fn the_last_30_days_take_a_meeting_that_started_at_or_after_the_press_less_30_days() {
    assert_eq!(SPAN_SECS, 30 * 24 * 60 * 60);
    let d = docs();
    for (name, started) in [
        ("a-later_2026-12-24_120000", "2026-12-24T12:00:00Z"),
        ("b-inside_2025-01-01_090000", "2026-11-19T12:00:01Z"),
        ("c-edge_2026-11-19_120000", "2026-11-19T12:00:00.000Z"),
        ("d-edge-offset_2026-11-19_130000", "2026-11-19T13:00:00+01:00"),
        ("e-outside_2026-12-18_090000", "2026-11-19T11:59:59Z"),
    ] {
        meeting(&d.from, name, Some(&details(started, None)));
    }
    assert_eq!(copy(&d, Since::Last30Days), counts(4, 0, 0));
    assert_eq!(listed(&d.to), ["a-later_2026-12-24_120000", "b-inside_2025-01-01_090000", "c-edge_2026-11-19_120000", "d-edge-offset_2026-11-19_130000"]);
    assert_eq!(copy(&d, Since::Last30Days), counts(0, 4, 0), "the older meeting is neither copied nor counted");
    assert_eq!(copy(&d, Since::All), counts(1, 4, 0));
    assert_eq!(copy(&d, Since::Last30Days), counts(0, 4, 0), "the older meeting is here now and still not counted");
}

/// Without a readable `startedAt`, the time `meeting.json` was saved decides; a folder without `meeting.json` takes
/// part only with All, and a meeting folder with no file to copy arrives as an empty folder.
#[test]
fn without_a_start_time_the_details_file_time_decides_and_without_a_details_file_only_all_takes_it() {
    let d = docs();
    let saved = |dir: &Path, secs: i64| {
        let f = fs::File::options().write(true).open(dir.join("meeting.json")).unwrap();
        f.set_modified(UNIX_EPOCH + Duration::from_secs(secs as u64)).unwrap();
    };
    saved(&meeting(&d.from, "a-saved-at-the-edge", Some("{\"schemaVersion\":2}")), NOW - SPAN_SECS);
    saved(&meeting(&d.from, "b-unreadable-start", Some("{\"schemaVersion\":2,\"startedAt\":\"Friday\"}")), NOW - SPAN_SECS - 1);
    meeting(&d.from, "c-no-details", None);
    fs::create_dir(d.from.join("d-empty")).unwrap();
    assert_eq!(copy(&d, Since::Last30Days), counts(1, 0, 0));
    assert_eq!(listed(&d.to), ["a-saved-at-the-edge"]);
    assert_eq!(copy(&d, Since::All), counts(3, 1, 0));
    assert_eq!(listed(&d.to), ["a-saved-at-the-edge", "b-unreadable-start", "c-no-details", "d-empty"]);
    assert!(entries(&d.to.join("d-empty")).is_empty(), "an empty meeting folder arrives empty");
}

/// No meetings folder, an empty one, meetings none of which is recent, or an events folder that cannot be read: an
/// answer in words, and nothing written.
#[test]
fn nothing_to_take_answers_in_words_and_writes_nothing() {
    let d = docs();
    let gone = d.tmp.path().join("no-such-folder").join("events");
    for since in [Since::Last30Days, Since::All] {
        assert_eq!(copy_meetings(&gone, &d.to, NOW, since), Err("none"), "no meetings folder");
        assert_eq!(copy(&d, since), Err("none"), "an empty one");
    }
    meeting(&d.from, "a-old_2026-10-01_090000", Some(&details("2026-10-01T09:00:00Z", None)));
    assert_eq!(copy(&d, Since::Last30Days), Err("noneRecent"));
    assert!(entries(&d.to).is_empty());
    let e = docs();
    fs::remove_dir(&e.from).unwrap();
    fs::write(&e.from, "not a folder").unwrap();
    for since in [Since::Last30Days, Since::All] {
        assert_eq!(copy(&e, since), Err("unreadable"));
    }
    assert!(entries(&e.to).is_empty());
    assert!(fs::symlink_metadata(&gone).is_err());
}

/// The settings line as the command reads it.
const ON: bool = true;
/// How long a thread waits for the other before it gives up: a wrong lock fails the test instead of hanging.
const BOUND: Duration = Duration::from_secs(10);

/// One press through the command's rule on a lock of its own, with a copy that records its calls and answers
/// `answer`: what the command answers, the choices the copy was called with, the scans asked and the log lines.
fn press(label: &str, build: Build, line: bool, since: Option<&str>, busy: bool, answer: Result<Counts, &'static str>) -> (Result<Answer, &'static str>, Vec<Since>, u32, Vec<String>) {
    let one = Mutex::new(());
    let (mut copies, mut scans, mut log) = (Vec::new(), 0u32, Vec::new());
    let got = run_call(label, build, line, since, busy, &one, &mut |s| {
        copies.push(s);
        answer
    }, &mut || scans += 1, &mut |l: &str| log.push(l.to_string()));
    (got, copies, scans, log)
}

/// Only Arvid Staging, and only with its line on, offers and copies: production Arvid and the team build answer `off`
/// and never reach the copy, also if their settings file were switched on by mistake.
#[test]
fn only_arvid_staging_with_the_line_on_offers_and_copies_whatever_a_file_says() {
    let c = Counts { copied: 2, here: 0, failed: 0 };
    for line in [true, false] {
        for build in [Build::Closed, Build::Open, Build::Staging] {
            let on = build == Build::Staging && line;
            assert_eq!(copy_on(build, line), on, "{build:?} line={line}");
            assert_eq!(offered_call(MAIN_LABEL, build, line), Ok(on), "{build:?} line={line}");
            let (got, copies, scans, _) = press(MAIN_LABEL, build, line, Some("all"), false, Ok(c));
            if on {
                assert_eq!((got, copies, scans), (Ok(Answer::Counts(c)), vec![Since::All], 1));
            } else {
                assert_eq!((got, copies, scans), (Ok(Answer::Word("off")), vec![], 0), "{build:?} line={line}");
            }
        }
    }
    assert!(copy_on(Build::Staging, crate::edition_settings::copy_from_arvid(Build::Staging)), "Arvid Staging's own file");
    assert!(!copy_on(Build::Open, crate::edition_settings::copy_from_arvid(Build::Open)), "production's");
    assert!(!copy_on(Build::Closed, crate::edition_settings::copy_from_arvid(Build::Closed)), "the team build's, production's");
}

/// The window first, then the build and the line, then the choice: a missing or wrong choice is refused before
/// anything is read, whether a meeting runs or not.
#[test]
fn the_window_comes_first_then_the_build_and_the_line_then_the_choice() {
    let c: Result<Counts, &'static str> = Ok(Counts::default());
    assert_eq!(offered_call("panel", Build::Staging, ON), Err("wrong_window"));
    assert_eq!(press("panel", Build::Staging, ON, Some("all"), false, c).0, Err("wrong_window"));
    assert_eq!(press("panel", Build::Open, false, Some("7d"), true, c).0, Err("wrong_window"), "the window before anything else");
    assert_eq!(press(MAIN_LABEL, Build::Open, ON, Some("7d"), false, c).0, Ok(Answer::Word("off")), "the build before the choice");
    assert_eq!(press(MAIN_LABEL, Build::Staging, false, None, false, c).0, Ok(Answer::Word("off")), "the line before the choice");
    for bad in [Some("7d"), Some("ALL"), Some(""), None] {
        let (got, copies, scans, _) = press(MAIN_LABEL, Build::Staging, ON, bad, true, c);
        assert_eq!((got, copies.len(), scans), (Err("wrong_since"), 0, 0), "{bad:?}");
    }
}

/// Arvid Staging with its line off answers `off` and touches no folder: Arvid Staging's events folder is not even made.
#[test]
fn staging_with_the_line_off_answers_off_and_touches_no_folder() {
    let d = docs();
    meeting(&d.from, "a-team_2026-12-18_090000", Some(&details("2026-12-18T09:00:00Z", Some("team"))));
    fs::remove_dir(&d.to).unwrap();
    let before = snap(d.tmp.path());
    let (one, mut scans, mut log) = (Mutex::new(()), 0u32, Vec::new());
    let got = run_call(MAIN_LABEL, Build::Staging, false, Some("all"), false, &one, &mut |s| copy_meetings(&d.from, &d.to, NOW, s), &mut || scans += 1, &mut |l: &str| {
        log.push(l.to_string())
    });
    assert_eq!((got, scans), (Ok(Answer::Word("off")), 0));
    assert_eq!(snap(d.tmp.path()), before);
    assert!(fs::symlink_metadata(&d.to).is_err());
    assert_eq!(log, ["arvid copy: off"]);
}

#[test]
fn a_running_meeting_answers_busy_and_copies_nothing() {
    let (got, copies, scans, log) = press(MAIN_LABEL, Build::Staging, ON, Some("30d"), true, Ok(Counts { copied: 1, here: 0, failed: 0 }));
    assert_eq!((got, copies.len(), scans), (Ok(Answer::Word("busy")), 0, 0));
    assert_eq!(log, ["arvid copy: busy"]);
}

/// A second press while a copy runs answers `running` at once and copies nothing; once the first is done, a press
/// copies again.
#[test]
fn a_second_press_while_a_copy_runs_answers_running_and_copies_nothing_more() {
    let one = Arc::new(Mutex::new(()));
    let (started_tx, started_rx) = mpsc::channel::<()>();
    let (go_tx, go_rx) = mpsc::channel::<()>();
    let first = {
        let one = one.clone();
        std::thread::spawn(move || {
            let mut copy = |_: Since| {
                started_tx.send(()).unwrap();
                let _ = go_rx.recv_timeout(BOUND);
                Ok(Counts { copied: 1, here: 0, failed: 0 })
            };
            run_call(MAIN_LABEL, Build::Staging, true, Some("all"), false, &one, &mut copy, &mut || {}, &mut |_: &str| {})
        })
    };
    started_rx.recv_timeout(BOUND).expect("the first copy started");
    let (mut copies, mut log) = (0, Vec::new());
    let second = run_call(MAIN_LABEL, Build::Staging, true, Some("30d"), false, &one, &mut |_| {
        copies += 1;
        Ok(Counts::default())
    }, &mut || {}, &mut |l: &str| log.push(l.to_string()));
    let _ = go_tx.send(());
    assert_eq!((second, copies), (Ok(Answer::Word("running")), 0));
    assert_eq!(log, ["arvid copy: running"]);
    assert_eq!(first.join().unwrap(), Ok(Answer::Counts(Counts { copied: 1, here: 0, failed: 0 })));
    let mut again = 0;
    let third = run_call(MAIN_LABEL, Build::Staging, true, Some("all"), false, &one, &mut |_| {
        again += 1;
        Ok(Counts::default())
    }, &mut || {}, &mut |_: &str| {});
    assert_eq!((third, again), (Ok(Answer::Counts(Counts::default())), 1));
}

/// A copy that copied asks the index for one fresh scan; one that copied nothing, or answered in a word, asks none.
/// Every call leaves one log line of words and counts, never a name or a path.
#[test]
fn a_copy_that_copied_asks_one_fresh_scan_and_a_copy_that_copied_nothing_asks_none() {
    let c = Counts { copied: 3, here: 9, failed: 1 };
    let (got, _, scans, log) = press(MAIN_LABEL, Build::Staging, ON, Some("all"), false, Ok(c));
    assert_eq!((got, scans), (Ok(Answer::Counts(c)), 1));
    assert_eq!(log, ["arvid copy: since=all copied=3 here=9 failed=1"]);
    for (answer, line) in [
        (Ok(Counts { copied: 0, here: 12, failed: 0 }), "arvid copy: since=30d copied=0 here=12 failed=0"),
        (Ok(Counts { copied: 0, here: 0, failed: 2 }), "arvid copy: since=30d copied=0 here=0 failed=2"),
        (Err("none"), "arvid copy: since=30d none"),
        (Err("noneRecent"), "arvid copy: since=30d noneRecent"),
        (Err("unreadable"), "arvid copy: since=30d unreadable"),
    ] {
        let (got, _, scans, log) = press(MAIN_LABEL, Build::Staging, ON, Some("30d"), false, answer);
        assert_eq!(scans, 0, "{line}");
        assert_eq!(log, [line]);
        assert_eq!(got, Ok(match answer {
            Ok(c) => Answer::Counts(c),
            Err(w) => Answer::Word(w),
        }));
    }
    for (label, build, since, busy, line) in [
        ("panel", Build::Staging, Some("all"), false, "arvid copy: wrong_window"),
        (MAIN_LABEL, Build::Open, Some("all"), false, "arvid copy: off"),
        (MAIN_LABEL, Build::Staging, Some("7d"), false, "arvid copy: wrong_since"),
        (MAIN_LABEL, Build::Staging, Some("all"), true, "arvid copy: busy"),
    ] {
        assert_eq!(press(label, build, ON, since, busy, Ok(c)).3, [line]);
    }
}

#[test]
fn the_answer_reaches_the_window_as_a_word_or_the_three_counts() {
    assert_eq!(serde_json::to_value(Answer::Word("noneRecent")).unwrap(), json!("noneRecent"));
    assert_eq!(serde_json::to_value(Answer::Counts(Counts { copied: 3, here: 9, failed: 1 })).unwrap(), json!({"copied": 3, "here": 9, "failed": 1}));
}

/// The scan a copy asks for leaves the index's one line with the word `copy`, the helper's counts and milliseconds.
#[test]
fn a_scan_asked_after_a_copy_leaves_one_line_with_the_word_copy() {
    let answer = json!({"seen": 5, "added": 3, "changed": 0, "removed": 0, "unchanged": 2, "failed": 0, "changed_during_read": 0, "ms": 9});
    let r = rig(Some(Behaviour { result_for: Some(("scan".into(), answer)), ..Behaviour::default() }));
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == SupState::Running);
    assert_eq!(r.sup.fresh_scan(Why::Copy), Fresh::Asked);
    eventually("the copy's scan line", || {
        r.logs().iter().any(|l| l.starts_with("index: fresh_scan why=copy ms=") && l.ends_with(" seen=5 added=3 changed=0 removed=0 failed=0"))
    });
    let lines: Vec<String> = r.logs().into_iter().filter(|l| l.starts_with("index: fresh_scan ")).collect();
    assert_eq!(lines.len(), 1, "{lines:?}");
}

/// The two commands are registered, read the line through the reader and the build through `identity`, copy from
/// production Arvid's folder into this build's own, gate on a running meeting, ask the scan with `copy`, and write
/// one line; nothing in the file removes or sleeps.
#[test]
fn the_commands_are_registered_and_copy_from_arvids_folder_into_this_builds_own() {
    let own = include_str!("arvid_copy.rs");
    for (needle, count) in [
        ("pub async fn arvid_copy_offered(", 1),
        ("pub async fn arvid_copy_run(", 1),
        ("window.label()", 2),
        ("edition_settings::copy_from_arvid(identity::BUILD)", 2),
        ("identity::OPEN_MEETINGS_ROOT", 1),
        ("index::events_dir(", 1),
        ("any_busy()", 1),
        ("fresh_scan(Why::Copy)", 1),
        ("eprintln!(", 1),
    ] {
        assert_eq!(own.matches(needle).count(), count, "arvid_copy.rs: {needle}");
    }
    for never in ["remove_file", "remove_dir", "set_permissions", "thread::sleep", "STAGING_MEETINGS_ROOT", "option_env!"] {
        assert!(!own.contains(never), "arvid_copy.rs holds {never}");
    }
    let lib = include_str!("lib.rs");
    for line in ["mod arvid_copy;", "arvid_copy::arvid_copy_offered,", "arvid_copy::arvid_copy_run,"] {
        assert_eq!(lib.matches(line).count(), 1, "lib.rs: {line}");
    }
    assert_eq!(include_str!("index/fresh.rs").matches("Why::Copy => \"copy\",").count(), 1, "the scan's log word");
}

/// The press reads production Arvid's folder and writes this build's own, never the other way round: the one call of
/// the copy names Arvid's events folder first and `index::events_dir` second.
#[test]
fn the_press_copies_from_arvids_folder_into_this_builds_own_never_the_other_way() {
    let own = include_str!("arvid_copy.rs");
    let call = "copy_meetings(&docs.join(identity::OPEN_MEETINGS_ROOT).join(\"events\"), &index::events_dir(docs, identity::BUILD), now, s)";
    assert_eq!(own.matches(call).count(), 1, "arvid_copy.rs: the copy from Arvid's folder into this build's own");
    assert_eq!(own.matches("copy_meetings(").count(), 2, "arvid_copy.rs: copy_meetings defined once and called once");
}
