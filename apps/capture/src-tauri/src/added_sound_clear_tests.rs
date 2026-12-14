//! Arvid's own copy of an added sound file is removed once the transcript is written, and nothing else is ever
//! removed. Real files in temp folders; every case that must stay is compared byte for byte afterwards.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::added_sound_clear::clear_for;
use crate::panel::MAIN_LABEL;

const SOUND: &[u8] = b"made-up sound";
type Snap = BTreeMap<String, Vec<u8>>;

fn mark() -> Value {
    json!({"arvidAccount": true, "eventId": "ev-1", "lang": "no", "profile": 2, "goBy": 1.5, "goAt": 2.5, "savedAt": "2026-11-12T13:30:00Z", "later": {"a": [1, 2]}})
}

fn meeting() -> Value {
    json!({"schemaVersion": 2, "name": "Supplier", "source": "file-upload", "addedAt": "2026-11-12T13:05:00Z", "soundFile": "Memo 12.M4A",
           "madeWith": {"transcript": {"service": "arvid-platform", "profile": 2}}})
}

fn put(dir: &Path, name: &str, v: &Value) {
    fs::write(dir.join(name), serde_json::to_vec_pretty(v).unwrap()).unwrap();
}

fn edit(dir: &Path, name: &str, change: impl Fn(&mut Value)) {
    let mut v: Value = serde_json::from_slice(&fs::read(dir.join(name)).unwrap()).unwrap();
    change(&mut v);
    put(dir, name, &v);
}

/// Sets (or with `None` removes) the key a JSON pointer names.
fn set(v: &mut Value, pointer: &str, to: Option<Value>) {
    let (parent, key) = pointer.rsplit_once('/').unwrap();
    let object = v.pointer_mut(parent).unwrap().as_object_mut().unwrap();
    match to {
        Some(x) => object.insert(key.to_string(), x),
        None => object.remove(key),
    };
}

/// A folder as a finished added file leaves it.
fn finished(events: &Path, name: &str) -> PathBuf {
    let dir = events.join(name);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("audio_source.m4a"), SOUND).unwrap();
    fs::write(dir.join("photo_01.jpg"), b"a photo").unwrap();
    fs::write(dir.join("transcript.txt"), "[13:05:04] Kari sends the agreement.\n").unwrap();
    fs::write(dir.join("summary_no.txt"), "The summary.").unwrap();
    put(&dir, "arvid-account.json", &mark());
    put(&dir, "meeting.json", &meeting());
    dir
}

/// Every file under `root` with its bytes; a link as its target's name.
fn snap(root: &Path) -> Snap {
    fn walk(dir: &Path, rel: &str, out: &mut Snap) {
        for e in fs::read_dir(dir).unwrap() {
            let e = e.unwrap();
            let at = format!("{rel}/{}", e.file_name().to_string_lossy());
            let (path, kind) = (e.path(), fs::symlink_metadata(e.path()).unwrap());
            if kind.file_type().is_symlink() {
                out.insert(at, format!("-> {}", fs::read_link(&path).unwrap().display()).into_bytes());
            } else if kind.is_dir() {
                out.insert(format!("{at}/"), vec![]);
                walk(&path, &at, out);
            } else {
                out.insert(at, fs::read(&path).unwrap());
            }
        }
    }
    let mut out = Snap::new();
    walk(root, "", &mut out);
    out
}

fn clear(events: &Path) -> Result<(), String> {
    clear_for(MAIN_LABEL, true, events)
}

/// The meetings folder `<root>/events`, with the person's own file and `adding/` beside it.
fn root() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let events = tmp.path().join("events");
    fs::create_dir_all(&events).unwrap();
    fs::write(tmp.path().join("original.m4a"), b"the person's own recording").unwrap();
    (tmp, events)
}

/// The files of one folder under `/events/`.
fn folder_of(s: &Snap, folder: &str) -> Snap {
    s.iter().filter(|(k, _)| k.starts_with(&format!("/events/{folder}/"))).map(|(k, v)| (k.clone(), v.clone())).collect()
}

/// What a cleared folder is: the sound gone, the mark with `soundGone` and every key it had, the rest as it was.
fn assert_cleared(before: &Snap, after: &Snap, folder: &str) {
    let at = |s: &str| format!("/events/{folder}/{s}");
    let (mut was, mut now) = (folder_of(before, folder), folder_of(after, folder));
    assert!(was.remove(&at("audio_source.m4a")).is_some(), "{folder}: the test folder had a sound");
    let (old, new) = (was.remove(&at("arvid-account.json")).unwrap(), now.remove(&at("arvid-account.json")).unwrap());
    assert_eq!(was, now, "{folder}: only the sound is gone");
    let (mut old, new): (Value, Value) = (serde_json::from_slice(&old).unwrap(), serde_json::from_slice(&new).unwrap());
    old["soundGone"] = json!(true);
    assert_eq!(old, new, "{folder}: the mark keeps its keys and says soundGone");
}

#[test]
fn a_finished_folder_loses_its_sound_and_nothing_else_and_twice_changes_nothing() {
    let (tmp, events) = root();
    finished(&events, "supplier_2026-11-12_130500");
    let before = snap(tmp.path());
    assert_eq!(clear(&events), Ok(()));
    let once = snap(tmp.path());
    assert_cleared(&before, &once, "supplier_2026-11-12_130500");
    assert_eq!(clear(&events), Ok(()));
    assert_eq!(snap(tmp.path()), once);
}

/// Each of these keeps every byte, among finished folders that are cleared in the same call.
fn stays() -> Vec<(String, Box<dyn Fn(&Path)>)> {
    let mut all: Vec<(String, Box<dyn Fn(&Path)>)> = Vec::new();
    let mut add = |name: &str, f: Box<dyn Fn(&Path)>| all.push((name.to_string(), f));
    add("live meeting with a mark", Box::new(|d| {
        for f in ["audio_source.m4a", "meeting.json"] { fs::remove_file(d.join(f)).unwrap(); }
        for f in ["audio_source.mp3", "audio_you.mp3", "audio_them.mp3"] { fs::write(d.join(f), SOUND).unwrap(); }
        put(d, "meeting.json", &json!({"schemaVersion": 2, "startedAt": "2026-11-12T13:05:00Z"}));
        put(d, "arvid-account.json", &json!({"arvidAccount": true, "eventId": "ev-2", "savedAt": "2026-11-12T14:00:00Z"}));
    }));
    add("live meeting without a mark", Box::new(|d| {
        for f in ["audio_source.m4a", "arvid-account.json"] { fs::remove_file(d.join(f)).unwrap(); }
        fs::write(d.join("audio_source.mp3"), SOUND).unwrap();
        put(d, "meeting.json", &json!({"schemaVersion": 2}));
    }));
    add("the team build's upload", Box::new(|d| put(d, "meeting.json", &json!({"schemaVersion": 2, "source": "file-upload"}))));
    add("still working or stopped", Box::new(|d| fs::remove_file(d.join("transcript.txt")).unwrap()));
    add("an empty transcript", Box::new(|d| fs::write(d.join("transcript.txt"), "").unwrap()));
    add("a transcript that is a folder", Box::new(|d| {
        fs::remove_file(d.join("transcript.txt")).unwrap();
        fs::create_dir(d.join("transcript.txt")).unwrap();
        fs::write(d.join("transcript.txt").join("inside"), b"inside").unwrap();
    }));
    add("damaged meeting.json", Box::new(|d| fs::write(d.join("meeting.json"), "{\"source\": \"file-up").unwrap()));
    add("meeting.json that is no object", Box::new(|d| fs::write(d.join("meeting.json"), "[1]").unwrap()));
    add("damaged mark", Box::new(|d| fs::write(d.join("arvid-account.json"), "{\"arvidAcc").unwrap()));
    add("no mark", Box::new(|d| fs::remove_file(d.join("arvid-account.json")).unwrap()));
    add("no meeting.json", Box::new(|d| fs::remove_file(d.join("meeting.json")).unwrap()));
    add("two sounds", Box::new(|d| fs::write(d.join("audio_source.mp3"), b"another").unwrap()));
    add("another ending than soundFile", Box::new(|d| fs::rename(d.join("audio_source.m4a"), d.join("audio_source.mp3")).unwrap()));
    add("the ending in capitals", Box::new(|d| fs::rename(d.join("audio_source.m4a"), d.join("audio_source.M4A")).unwrap()));
    add("a sound that is a folder", Box::new(|d| {
        fs::remove_file(d.join("audio_source.m4a")).unwrap();
        fs::create_dir(d.join("audio_source.m4a")).unwrap();
        fs::write(d.join("audio_source.m4a").join("inside"), b"inside").unwrap();
    }));
    add("soundGone and a sound a person put there", Box::new(|d| edit(d, "arvid-account.json", |v| set(v, "/soundGone", Some(json!(true))))));
    let rows: [(&str, &str, Option<Value>); 25] = [
        ("arvid-account.json", "/arvidAccount", Some(json!(false))), ("arvid-account.json", "/arvidAccount", Some(json!("true"))), ("arvid-account.json", "/arvidAccount", None),
        ("arvid-account.json", "/eventId", None), ("arvid-account.json", "/eventId", Some(json!(""))), ("arvid-account.json", "/eventId", Some(json!(5))),
        ("arvid-account.json", "/goAt", None), ("arvid-account.json", "/goAt", Some(json!("5"))), ("arvid-account.json", "/goAt", Some(Value::Null)),
        ("meeting.json", "/source", None), ("meeting.json", "/source", Some(json!("live"))), ("meeting.json", "/source", Some(json!(5))),
        ("meeting.json", "/addedAt", None), ("meeting.json", "/addedAt", Some(json!(""))), ("meeting.json", "/addedAt", Some(json!(5))),
        ("meeting.json", "/soundFile", None), ("meeting.json", "/soundFile", Some(json!(""))), ("meeting.json", "/soundFile", Some(json!(5))),
        ("meeting.json", "/madeWith", None), ("meeting.json", "/madeWith/transcript", None), ("meeting.json", "/madeWith/transcript/service", None),
        ("meeting.json", "/madeWith/transcript/service", Some(json!("other"))), ("meeting.json", "/madeWith/transcript/service", Some(json!(5))),
        ("meeting.json", "/soundFile", Some(json!("no ending"))), ("meeting.json", "/madeWith/summary", Some(json!({"service": "arvid-platform"}))),
    ];
    for (file, pointer, to) in rows {
        // The last row is a control: a summary beside a missing transcript service.
        let label = format!("{file} {pointer} = {to:?}");
        let control = pointer == "/madeWith/summary";
        add(&label, Box::new(move |d| {
            edit(d, file, |v| set(v, pointer, to.clone()));
            if control { edit(d, file, |v| set(v, "/madeWith/transcript", None)); }
        }));
    }
    all
}

#[test]
fn what_must_stay_keeps_every_byte_among_finished_folders_that_are_cleared() {
    let (tmp, events) = root();
    let names: Vec<String> = stays().into_iter().map(|(name, make)| {
        let folder = format!("case-{}", name.replace(['/', ' ', '"'], "_"));
        make(&finished(&events, &folder));
        folder
    }).collect();
    finished(&events, "y-finished_2026-11-12_130500");
    finished(&events, "z-finished_2026-11-12_130600");
    fs::write(events.join("stray.txt"), b"a file beside the folders").unwrap();
    let before = snap(tmp.path());
    assert_eq!(clear(&events), Ok(()));
    let after = snap(tmp.path());
    for folder in &names {
        assert_eq!(folder_of(&before, folder), folder_of(&after, folder), "{folder}");
    }
    let (mut was, mut now) = (before.clone(), after.clone());
    for folder in ["y-finished_2026-11-12_130500", "z-finished_2026-11-12_130600"] {
        assert_cleared(&before, &after, folder);
        was.retain(|k, _| !k.starts_with(&format!("/events/{folder}/")));
        now.retain(|k, _| !k.starts_with(&format!("/events/{folder}/")));
    }
    assert_eq!(was, now, "everything else is as it was: the person's file, the stray file, every other folder");
}

/// A live meeting on an Arvid account as the app writes it: no `source`, `addedAt` or `soundFile`.
fn live(events: &Path, name: &str, sounds: &[&str], mark: Option<Value>) -> PathBuf {
    let dir = events.join(name);
    fs::create_dir_all(&dir).unwrap();
    for s in sounds {
        fs::write(dir.join(s), b"the live recording").unwrap();
    }
    fs::write(dir.join("transcript.txt"), "[13:05:04] Kari sends the agreement.\n").unwrap();
    fs::write(dir.join("summary_no.txt"), "The summary.").unwrap();
    put(&dir, "meeting.json", &json!({
        "schemaVersion": 2, "name": "Call", "startedAt": "2026-11-12T13:05:00Z", "endedAt": "2026-11-12T13:35:00Z", "durationSeconds": 1800,
        "dual": sounds.len() > 1, "eventId": "m-live", "recordedBy": "arvid-open", "deviceId": "dev-1", "visibility": "private",
        "owner": {"kind": "arvid-account", "account": "t_fjordlys"}, "madeWith": {"transcript": {"service": "arvid-platform", "profile": 4}}
    }));
    if let Some(m) = mark {
        put(&dir, "arvid-account.json", &m);
    }
    dir
}

#[test]
fn a_live_meetings_own_sound_is_never_reached() {
    let (tmp, events) = root();
    let live_mark = || json!({"arvidAccount": true, "eventId": "m-live", "savedAt": "2026-11-12T13:40:00Z"});
    // A finished added file whose sound is also an mp3, which is cleared in the same call.
    let added = finished(&events, "z-added");
    fs::rename(added.join("audio_source.m4a"), added.join("audio_source.mp3")).unwrap();
    edit(&added, "meeting.json", |v| set(v, "/soundFile", Some(json!("Memo.mp3"))));
    live(&events, "live-1", &["audio_source.mp3"], Some(live_mark()));
    live(&events, "live-2", &["audio_you.mp3", "audio_them.mp3"], Some(live_mark()));
    live(&events, "live-3", &["audio_source.mp3"], None);
    // An added file's whole mark, and meeting.json alone must protect it.
    live(&events, "live-4", &["audio_source.mp3"], Some(mark()));
    // An added file's meeting.json keys with the live mark: the mark alone must protect it.
    let five = live(&events, "live-5", &["audio_source.mp3"], Some(live_mark()));
    edit(&five, "meeting.json", |v| {
        set(v, "/source", Some(json!("file-upload")));
        set(v, "/addedAt", Some(json!("2026-11-12T13:05:00Z")));
        set(v, "/soundFile", Some(json!("Memo.mp3")));
    });
    let before = snap(tmp.path());
    assert_eq!(clear(&events), Ok(()));
    let after = snap(tmp.path());
    for n in 1..=5 {
        assert_eq!(folder_of(&before, &format!("live-{n}")), folder_of(&after, &format!("live-{n}")), "live-{n}");
    }
    assert!(!folder_of(&after, "z-added").contains_key("/events/z-added/audio_source.mp3"), "the added file's own copy is cleared");
}

#[cfg(unix)]
#[test]
fn a_link_is_never_followed_for_the_sound_the_folder_the_mark_or_meeting_json() {
    use std::os::unix::fs::symlink;
    let (tmp, events) = root();
    let person = tmp.path().join("person");
    fs::create_dir(&person).unwrap();
    // The sound is a link to the person's original.
    let d = finished(&events, "linked-sound");
    fs::remove_file(d.join("audio_source.m4a")).unwrap();
    fs::write(person.join("their.m4a"), b"their original").unwrap();
    symlink(person.join("their.m4a"), d.join("audio_source.m4a")).unwrap();
    // The mark, meeting.json and transcript.txt are links to files elsewhere.
    for (folder, file) in [("linked-mark", "arvid-account.json"), ("linked-meeting", "meeting.json"), ("linked-transcript", "transcript.txt")] {
        let d = finished(&events, folder);
        fs::rename(d.join(file), person.join(folder)).unwrap();
        symlink(person.join(folder), d.join(file)).unwrap();
    }
    // The meeting's folder is a link to a finished folder elsewhere.
    let elsewhere = tmp.path().join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    finished(&elsewhere, "real-folder");
    symlink(elsewhere.join("real-folder"), events.join("linked-folder")).unwrap();
    // A link to a folder of the events folder under another name.
    finished(&events, "z-finished");
    symlink(events.join("z-finished"), events.join("a-second-name")).unwrap();
    let before = snap(tmp.path());
    assert_eq!(clear(&events), Ok(()));
    let after = snap(tmp.path());
    assert_cleared(&before, &after, "z-finished");
    let outside = |s: &Snap| s.iter().filter(|(k, _)| !k.starts_with("/events/z-finished/")).map(|(k, v)| (k.clone(), v.clone())).collect::<Snap>();
    assert_eq!(outside(&before), outside(&after), "the links, what they lead to and the person's files keep every byte");
}

#[cfg(unix)]
#[test]
fn a_removal_that_fails_leaves_the_folder_and_the_next_call_clears_it() {
    use std::os::unix::fs::PermissionsExt;
    let (tmp, events) = root();
    let locked = finished(&events, "a-locked_2026-11-12_130500");
    finished(&events, "b-open_2026-11-12_130600");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o555)).unwrap();
    let probe = locked.join("probe");
    if fs::write(&probe, b"x").is_ok() {
        // Running with the right to write anywhere: the folder can't be made read-only.
        fs::remove_file(&probe).unwrap();
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        return;
    }
    let before = snap(tmp.path());
    let _ = clear(&events);
    let after = snap(tmp.path());
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(folder_of(&before, "a-locked_2026-11-12_130500"), folder_of(&after, "a-locked_2026-11-12_130500"), "the folder is as it was");
    assert_cleared(&before, &after, "b-open_2026-11-12_130600");
    assert_eq!(clear(&events), Ok(()));
    assert_cleared(&before, &snap(tmp.path()), "a-locked_2026-11-12_130500");
}

#[test]
fn a_cut_off_clearing_is_finished_by_writing_the_mark_alone() {
    let (tmp, events) = root();
    let d = finished(&events, "cut-off");
    fs::remove_file(d.join("audio_source.m4a")).unwrap();
    let before = snap(tmp.path());
    assert_eq!(clear(&events), Ok(()));
    let after = snap(tmp.path());
    let mut was = before.clone();
    let (old, new) = (was.remove("/events/cut-off/arvid-account.json").unwrap(), after.get("/events/cut-off/arvid-account.json").unwrap());
    let mut now = after.clone();
    now.remove("/events/cut-off/arvid-account.json");
    assert_eq!(was, now, "no other file is touched and no temporary file is left");
    let mut old: Value = serde_json::from_slice(&old).unwrap();
    old["soundGone"] = json!(true);
    assert_eq!(old, serde_json::from_slice::<Value>(new).unwrap());
}

#[test]
fn files_beside_the_events_folder_wrong_windows_and_server_mode_are_left_alone() {
    let (tmp, events) = root();
    finished(&events, "z-finished");
    // A folder in `adding/` that looks finished, and a finished one under another folder name in the root.
    finished(&tmp.path().join("adding"), "half-copied");
    fs::write(tmp.path().join("adding").join("half-copied").join("audio_source.m4a"), SOUND).unwrap();
    let before = snap(tmp.path());
    assert_eq!(clear_for("panel", true, &events), Err("wrong_window".to_string()));
    assert_eq!(clear_for(MAIN_LABEL, false, &events), Err("off".to_string()));
    assert_eq!(snap(tmp.path()), before, "nothing is done for another window or in server mode");
    assert_eq!(clear(&events), Ok(()));
    let after = snap(tmp.path());
    let outside = |s: &Snap| s.iter().filter(|(k, _)| !k.starts_with("/events/")).map(|(k, v)| (k.clone(), v.clone())).collect::<Snap>();
    assert_eq!(outside(&before), outside(&after), "the person's original and adding/ keep every byte");
    assert_eq!(clear(&tmp.path().join("no-such-folder")), Ok(()), "no events folder is no trouble");
}

/// A file that can't be removed or replaced while its folder can be written (a held file on Windows acts the same).
#[cfg(target_os = "macos")]
fn hold(path: &Path, on: bool) {
    let flag = if on { "uchg" } else { "nouchg" };
    assert!(std::process::Command::new("/usr/bin/chflags").arg(flag).arg(path).status().unwrap().success());
}

#[cfg(target_os = "macos")]
#[test]
fn a_held_sound_is_never_said_to_be_gone_and_goes_at_the_next_call() {
    let (tmp, events) = root();
    let d = finished(&events, "held");
    let before = snap(tmp.path());
    hold(&d.join("audio_source.m4a"), true);
    let answer = clear(&events);
    let after = snap(tmp.path());
    hold(&d.join("audio_source.m4a"), false);
    assert_eq!(answer, Ok(()));
    assert_eq!(before, after, "the sound is there, so the mark says nothing");
    assert_eq!(clear(&events), Ok(()));
    assert_cleared(&before, &snap(tmp.path()), "held");
}

#[cfg(target_os = "macos")]
#[test]
fn a_held_mark_leaves_no_temporary_file_and_is_written_at_the_next_call() {
    let (tmp, events) = root();
    let d = finished(&events, "held");
    let before = snap(tmp.path());
    hold(&d.join("arvid-account.json"), true);
    let answer = clear(&events);
    let names: Vec<String> = folder_of(&snap(tmp.path()), "held").into_keys().collect();
    hold(&d.join("arvid-account.json"), false);
    assert_eq!(answer, Ok(()));
    assert!(!names.iter().any(|n| n.ends_with(".tmp")), "{names:?}");
    assert_eq!(clear(&events), Ok(()));
    assert_cleared(&before, &snap(tmp.path()), "held");
}

#[cfg(unix)]
#[test]
fn an_old_temporary_mark_is_replaced_and_a_link_of_that_name_is_never_written_through() {
    let (tmp, events) = root();
    let before = {
        finished(&events, "old-tmp");
        finished(&events, "linked-tmp");
        snap(tmp.path())
    };
    fs::write(events.join("old-tmp").join("arvid-account.json.tmp"), "{\"arvidAcc").unwrap();
    std::os::unix::fs::symlink(tmp.path().join("original.m4a"), events.join("linked-tmp").join("arvid-account.json.tmp")).unwrap();
    assert_eq!(clear(&events), Ok(()));
    let after = snap(tmp.path());
    assert_cleared(&before, &after, "old-tmp");
    assert_cleared(&before, &after, "linked-tmp");
    assert_eq!(before["/original.m4a"], after["/original.m4a"], "the person's file is as it was");
}

#[test]
fn the_command_takes_no_argument_asks_the_mode_and_logs_nothing() {
    let (src, lib) = (include_str!("added_sound_clear.rs"), include_str!("lib.rs"));
    assert!(src.contains("pub async fn added_sounds_clear(window: tauri::Window) -> Result<(), String>"));
    assert!(src.contains("direct_mode::on()") && src.contains("spawn_blocking"));
    assert!(src.contains("events_dir(&docs, identity::BUILD)"), "this build's own folder");
    for no in ["println!", "eprintln!", "print!", "dbg!", "log::"] {
        assert!(!src.contains(no), "{no}");
    }
    assert!(lib.contains("added_sound_clear::added_sounds_clear,"));
}
