//! Removes a meeting's own voice files once its transcript is saved. The window asks with the meeting's folder name
//! after the sound writers have closed their files; the folder is resolved the way the uploader resolves it, and only
//! `audio_you.mp3`, `audio_them.mp3` and `audio_source.<ending>` directly inside it are removed, each only when it is a
//! regular file (a link is left alone). A missing `transcript.txt`, one with no line outside its header, and a `meeting.json` with `transcriptLost: true` (the server ended the
//! meeting for lost transcription) keep them, and so does `keepSound: true`
//! in the setup document (`ai::config::read_keep_sound`). The answer is a count and a reason, never a path. A launch
//! sweep (`voice_files_sweep`) takes the same rule to every meeting that ended after `since`, the time this code first
//! ran on this computer (`voice-files.json` in the app-data folder, written once, never moved), so a
//! removal the running app did not get to (a quit, a crash, a file another program held) is made at the next start.
//! Meetings that ended before `since` are never touched. Nothing here logs.

use std::fs;
use std::path::Path;

use serde::Serialize;
use serde_json::Value;
use tauri::Manager;

use crate::ai::config as ai_config;
use crate::identity;
use crate::index::events_dir;
use crate::meeting_storage::resolve_folder;
use crate::panel::MAIN_LABEL;

const SINCE_FILE: &str = "voice-files.json";

/// `since` in unix seconds: read from the app-data folder, or written now the first time (a missing or unreadable file
/// is made afresh). It is never written again once it reads.
pub(crate) fn ensure_since(dir: &Path, now: i64) -> i64 {
    let read = fs::read_to_string(dir.join(SINCE_FILE)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v["since"].as_i64());
    if let Some(since) = read {
        return since;
    }
    let _ = fs::create_dir_all(dir);
    let tmp = dir.join(format!("{SINCE_FILE}.tmp"));
    let _ = fs::write(&tmp, format!("{{ \"since\": {now} }}\n")).and_then(|_| fs::rename(&tmp, dir.join(SINCE_FILE)));
    now
}

/// What became of one meeting's voice files: how many went, how many could not, and why they stayed when none were tried.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub(crate) struct Report {
    pub removed: usize,
    pub failed: usize,
    pub kept: Option<&'static str>,
}

impl Report {
    fn kept(why: &'static str) -> Self {
        Report { removed: 0, failed: 0, kept: Some(why) }
    }
}

fn is_voice_name(name: &str) -> bool {
    matches!(name, "audio_you.mp3" | "audio_them.mp3")
        || name.strip_prefix("audio_source.").is_some_and(|e| !e.is_empty() && e.bytes().all(|b| b.is_ascii_alphanumeric()))
}

/// Whether the folder's `transcript.txt` is a regular file with at least one line outside its header: a line that is
/// not blank, does not start with `# ` and is not only dashes (the header is the `# Meeting: …` lines and a rule).
fn has_transcript(dir: &Path) -> bool {
    let path = dir.join("transcript.txt");
    let said = |l: &str| {
        let l = l.trim();
        !l.is_empty() && !l.starts_with("# ") && !l.chars().all(|c| c == '-')
    };
    fs::symlink_metadata(&path).is_ok_and(|m| m.is_file()) && fs::read_to_string(&path).is_ok_and(|t| t.lines().any(said))
}

/// Whether `meeting.json` says the server ended the meeting because transcription was lost (`transcriptLost: true`):
/// then the sound is the only whole record, and it stays.
fn transcript_lost(dir: &Path) -> bool {
    let path = dir.join("meeting.json");
    fs::symlink_metadata(&path).is_ok_and(|m| m.is_file())
        && fs::read(&path).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).is_some_and(|v| v.get("transcriptLost") == Some(&Value::Bool(true)))
}

/// One removal, tried a second time after a moment: on Windows another program may hold the file for a short while.
fn remove_with_retry(path: &Path) -> bool {
    if fs::remove_file(path).is_ok() {
        return true;
    }
    std::thread::sleep(std::time::Duration::from_millis(100));
    fs::remove_file(path).is_ok()
}

/// Removes the voice files of one meeting folder.
pub(crate) fn remove_voice_files(events: &Path, folder: &str, keep: bool) -> Result<Report, String> {
    if keep {
        return Ok(Report::kept("keepSound"));
    }
    let dir = resolve_folder(events, folder)?;
    if !has_transcript(&dir) {
        return Ok(Report::kept("no-transcript"));
    }
    if transcript_lost(&dir) {
        return Ok(Report::kept("transcript-lost"));
    }
    let mut report = Report { removed: 0, failed: 0, kept: None };
    for entry in fs::read_dir(&dir).map_err(|e| e.kind().to_string())?.flatten() {
        let Some(name) = entry.file_name().to_str().map(String::from) else { continue };
        if is_voice_name(&name) && entry.file_type().is_ok_and(|t| t.is_file()) {
            if remove_with_retry(&entry.path()) {
                report.removed += 1;
            } else {
                report.failed += 1;
            }
        }
    }
    Ok(report)
}

/// Whether the meeting ended after `since`: `meeting.json` is a regular file with an `endedAt` (RFC 3339) later than it.
fn ended_after(dir: &Path, since: i64) -> bool {
    let path = dir.join("meeting.json");
    if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_file()) {
        return false;
    }
    let Some(meeting) = fs::read(&path).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else { return false };
    meeting.get("endedAt").and_then(Value::as_str).and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).is_some_and(|d| d.timestamp() > since)
}

/// The launch sweep: removes the voice files of every meeting that ended after `since`; the number removed.
pub(crate) fn sweep(events: &Path, keep: bool, since: i64) -> usize {
    if keep {
        return 0;
    }
    let Ok(entries) = fs::read_dir(events) else { return 0 };
    let mut removed = 0;
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else { continue };
        let Ok(dir) = resolve_folder(events, &name) else { continue };
        if ended_after(&dir, since) {
            removed += remove_voice_files(events, &name, false).map_or(0, |r| r.removed);
        }
    }
    removed
}

/// Removes the voice files of a finished meeting, in both modes, for the main window only.
#[tauri::command]
pub async fn voice_files_remove(window: tauri::Window, folder: String) -> Result<Report, String> {
    if window.label() != MAIN_LABEL {
        return Err("wrong_window".into());
    }
    let app = window.app_handle();
    let keep = ai_config::read_keep_sound(app.path().app_data_dir().ok(), ai_config::BAKED_AI_JSON);
    let docs = app.path().document_dir().map_err(|_| "no_folder")?;
    let events = events_dir(&docs, identity::BUILD);
    tauri::async_runtime::spawn_blocking(move || remove_voice_files(&events, &folder, keep)).await.map_err(|_| "failed".to_string())?
}

/// The launch sweep with its first-run time: a debug build neither sweeps nor writes `since` (its folders are test
/// data, and a first run there must not fix the time for the real app).
pub(crate) fn launch_sweep(data: &Path, events: &Path, keep: bool, now: i64, debug: bool) -> usize {
    if debug {
        return 0;
    }
    sweep(events, keep, ensure_since(data, now))
}

/// The launch sweep for the main window: removes the voice files of meetings that ended after this code first ran here.
#[tauri::command]
pub async fn voice_files_sweep(window: tauri::Window) -> Result<usize, String> {
    if window.label() != MAIN_LABEL {
        return Err("wrong_window".into());
    }
    if identity::DEBUG {
        return Ok(0);
    }
    let app = window.app_handle();
    let data = app.path().app_data_dir().map_err(|_| "no_folder")?;
    let keep = ai_config::read_keep_sound(Some(data.clone()), ai_config::BAKED_AI_JSON);
    let docs = app.path().document_dir().map_err(|_| "no_folder")?;
    let events = events_dir(&docs, identity::BUILD);
    tauri::async_runtime::spawn_blocking(move || launch_sweep(&data, &events, keep, chrono::Utc::now().timestamp(), identity::DEBUG)).await.map_err(|_| "failed".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const NAME: &str = "2026-12-16_10-00_meeting";

    fn meeting(files: &[(&str, &str)]) -> (tempfile::TempDir, std::path::PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join(NAME);
        fs::create_dir(&dir).unwrap();
        for (n, t) in files {
            fs::write(dir.join(n), t).unwrap();
        }
        (root, dir)
    }

    fn removed(events: &Path, name: &str) -> usize {
        remove_voice_files(events, name, false).unwrap().removed
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
        v.sort();
        v
    }

    const ALL: [(&str, &str); 7] = [
        ("transcript.txt", "[10:00] hello\n"),
        ("meeting.json", "{}"),
        ("notes.txt", "n"),
        ("summary_en.txt", "s"),
        ("audio_you.mp3", "a"),
        ("audio_them.mp3", "b"),
        ("photo_01.jpg", "p"),
    ];

    #[test]
    fn a_saved_transcript_removes_the_voice_files_and_nothing_else() {
        let (root, dir) = meeting(&ALL);
        fs::write(dir.join("audio_source.mp3"), "c").unwrap();
        fs::write(dir.join("audio_source.m4a"), "d").unwrap();
        for other in ["audio_notes.txt", "audio_source.mp3.part", "audio_source", "my_audio_you.mp3", "xaudio_you.mp3", "audio_other.mp3", "audio_source.m-4"] {
            fs::write(dir.join(other), "x").unwrap();
        }
        assert_eq!(removed(root.path(), NAME), 4);
        assert_eq!(
            names(&dir),
            ["audio_notes.txt", "audio_other.mp3", "audio_source", "audio_source.m-4", "audio_source.mp3.part", "meeting.json", "my_audio_you.mp3", "notes.txt", "photo_01.jpg", "summary_en.txt", "transcript.txt", "xaudio_you.mp3"]
        );
    }

    #[test]
    fn keep_sound_true_keeps_the_voice_files() {
        let (root, dir) = meeting(&ALL);
        assert_eq!(remove_voice_files(root.path(), NAME, true), Ok(Report::kept("keepSound")));
        assert_eq!(names(&dir).len(), 7);
    }

    #[test]
    fn an_empty_or_missing_transcript_keeps_the_voice_files() {
        for transcript in [None, Some(""), Some("  \n\t")] {
            let (root, dir) = meeting(&[("audio_you.mp3", "a"), ("audio_them.mp3", "b")]);
            if let Some(t) = transcript {
                fs::write(dir.join("transcript.txt"), t).unwrap();
            }
            assert_eq!(remove_voice_files(root.path(), NAME, false), Ok(Report::kept("no-transcript")), "{transcript:?}");
            assert!(dir.join("audio_you.mp3").exists() && dir.join("audio_them.mp3").exists(), "{transcript:?}");
        }
    }

    #[test]
    fn a_transcript_that_is_a_directory_keeps_the_voice_files() {
        let (root, dir) = meeting(&[("audio_you.mp3", "a")]);
        fs::create_dir(dir.join("transcript.txt")).unwrap();
        assert_eq!(remove_voice_files(root.path(), NAME, false), Ok(Report::kept("no-transcript")));
        assert!(dir.join("audio_you.mp3").exists());
    }

    #[test]
    fn only_a_plain_folder_directly_under_the_events_folder_is_touched() {
        let (root, _dir) = meeting(&ALL);
        for bad in ["..", ".", "a/b", "", "../x", ".hidden"] {
            assert!(remove_voice_files(root.path(), bad, false).is_err(), "{bad:?}");
        }
        assert!(remove_voice_files(root.path(), "no-such-folder", false).is_err());
        // A sibling folder of the events folder holds a voice file; no name reaches it.
        let outside = root.path().parent().unwrap().join("voice-files-outside-test");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("audio_you.mp3"), "a").unwrap();
        fs::write(outside.join("transcript.txt"), "t").unwrap();
        assert!(remove_voice_files(root.path(), "../voice-files-outside-test", false).is_err());
        assert!(outside.join("audio_you.mp3").exists());
        fs::remove_dir_all(&outside).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn links_are_never_followed_or_removed() {
        let (root, dir) = meeting(&ALL);
        let target = root.path().join("elsewhere.mp3");
        fs::write(&target, "keep me").unwrap();
        fs::remove_file(dir.join("audio_them.mp3")).unwrap();
        std::os::unix::fs::symlink(&target, dir.join("audio_them.mp3")).unwrap();
        assert_eq!(removed(root.path(), NAME), 1, "only the regular audio_you.mp3");
        assert!(target.exists(), "the link's target is untouched");
        assert!(fs::symlink_metadata(dir.join("audio_them.mp3")).is_ok(), "the link itself stays");
        // A folder name that is a link to a folder elsewhere is refused.
        let elsewhere = tempfile::tempdir().unwrap();
        fs::write(elsewhere.path().join("transcript.txt"), "t").unwrap();
        fs::write(elsewhere.path().join("audio_you.mp3"), "a").unwrap();
        std::os::unix::fs::symlink(elsewhere.path(), root.path().join("linked")).unwrap();
        assert!(remove_voice_files(root.path(), "linked", false).is_err());
        assert!(elsewhere.path().join("audio_you.mp3").exists());
    }

    #[test]
    fn a_folder_without_voice_files_is_fine() {
        let (root, dir) = meeting(&[("transcript.txt", "hello")]);
        assert_eq!(removed(root.path(), NAME), 0);
        assert_eq!(names(&dir), ["transcript.txt"]);
    }

    fn finished(root: &Path, name: &str, meeting: &str, transcript: &str) {
        let dir = root.join(name);
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("meeting.json"), meeting).unwrap();
        fs::write(dir.join("transcript.txt"), transcript).unwrap();
        fs::write(dir.join("audio_you.mp3"), "a").unwrap();
    }

    const SINCE: i64 = 1_797_000_000; // 2026-12-11T14:40:00Z
    const BEFORE: &str = "2026-12-01T10:00:00Z";
    const AFTER: &str = "2026-12-16T10:00:00Z";

    #[test]
    fn the_sweep_takes_only_meetings_that_ended_after_since() {
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        finished(r, "after", &format!(r#"{{"endedAt":"{AFTER}"}}"#), "hello");
        finished(r, "after-zone", r#"{"endedAt":"2026-12-16T12:00:00+02:00"}"#, "hello");
        finished(r, "before", &format!(r#"{{"endedAt":"{BEFORE}"}}"#), "hello");
        finished(r, "before-newer-version", &format!(r#"{{"appVersion":"9.9.9","endedAt":"{BEFORE}"}}"#), "hello");
        finished(r, "no-end", "{}", "hello");
        finished(r, "bad-end", r#"{"endedAt":"yesterday"}"#, "hello");
        finished(r, "running", r#"{"appVersion":"0.1.15"}"#, "hello");
        finished(r, "no-text", &format!(r#"{{"endedAt":"{AFTER}"}}"#), "  ");
        finished(r, "header-only", &format!(r#"{{"endedAt":"{AFTER}"}}"#), "# Meeting: M\n# Topic: T\n----------------------------------------\n");
        finished(r, "broken", "not json", "hello");
        assert_eq!(sweep(r, false, SINCE), 2);
        for gone in ["after", "after-zone"] {
            assert!(!r.join(gone).join("audio_you.mp3").exists(), "{gone}");
        }
        for kept in ["before", "before-newer-version", "no-end", "bad-end", "running", "no-text", "header-only", "broken"] {
            assert!(r.join(kept).join("audio_you.mp3").exists(), "{kept} keeps its sound");
        }
        assert_eq!(sweep(r, false, SINCE), 0, "a second sweep finds nothing");
    }

    #[test]
    fn the_sweep_does_nothing_when_keep_sound_is_true_or_there_is_no_events_folder() {
        let root = tempfile::tempdir().unwrap();
        finished(root.path(), "now", &format!(r#"{{"endedAt":"{AFTER}"}}"#), "hello");
        assert_eq!(sweep(root.path(), true, SINCE), 0);
        assert!(root.path().join("now").join("audio_you.mp3").exists());
        assert_eq!(sweep(&root.path().join("missing"), false, SINCE), 0);
    }

    #[test]
    fn a_debug_build_never_sweeps_and_never_writes_since() {
        let root = tempfile::tempdir().unwrap();
        let (data, events) = (root.path().join("data"), root.path().join("events"));
        fs::create_dir(&events).unwrap();
        finished(&events, "after", &format!(r#"{{"endedAt":"{AFTER}"}}"#), "hello");
        assert_eq!(launch_sweep(&data, &events, false, 1000, true), 0);
        assert!(events.join("after").join("audio_you.mp3").exists());
        assert!(!data.join("voice-files.json").exists(), "no since from a debug build");
        // The same call in a release build writes it and sweeps what ended after it.
        assert_eq!(launch_sweep(&data, &events, false, 1000, false), 1);
        assert!(data.join("voice-files.json").exists());
    }

    #[test]
    fn since_is_written_once_and_kept() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("app-data"); // not there yet: made
        assert_eq!(ensure_since(&dir, 1000), 1000);
        assert_eq!(ensure_since(&dir, 2000), 1000, "a later launch reads it and does not move it");
        assert_eq!(ensure_since(&dir, 3000), 1000);
        let text = fs::read_to_string(dir.join("voice-files.json")).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&text).unwrap()["since"], 1000);
    }

    #[test]
    fn a_missing_or_unreadable_since_file_is_made_afresh_and_then_nothing_earlier_is_touched() {
        for content in [None, Some(""), Some("not json"), Some(r#"{"since":"soon"}"#), Some("{}")] {
            let root = tempfile::tempdir().unwrap();
            let data = root.path().join("data");
            fs::create_dir(&data).unwrap();
            if let Some(c) = content {
                fs::write(data.join("voice-files.json"), c).unwrap();
            }
            let events = root.path().join("events");
            fs::create_dir(&events).unwrap();
            finished(&events, "earlier", &format!(r#"{{"endedAt":"{BEFORE}"}}"#), "hello");
            let now = chrono::DateTime::parse_from_rfc3339("2026-12-17T08:00:00Z").unwrap().timestamp();
            let since = ensure_since(&data, now);
            assert_eq!(since, now, "{content:?}");
            assert_eq!(sweep(&events, false, since), 0, "{content:?}");
            assert!(events.join("earlier").join("audio_you.mp3").exists(), "{content:?}");
            assert_eq!(ensure_since(&data, now + 500), now, "{content:?}: now it is kept");
        }
    }

    #[test]
    fn a_meeting_ended_for_lost_transcription_keeps_its_voice_files_live_and_in_the_sweep() {
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        finished(r, "lost", &format!(r#"{{"endedAt":"{AFTER}","transcriptLost":true}}"#), "[10:00] ten minutes of text\n");
        finished(r, "short-gap", &format!(r#"{{"endedAt":"{AFTER}","transcriptLost":false}}"#), "[10:00] text\n");
        finished(r, "normal", &format!(r#"{{"endedAt":"{AFTER}"}}"#), "[10:00] text\n");
        assert_eq!(remove_voice_files(r, "lost", false).unwrap(), Report::kept("transcript-lost"));
        assert!(r.join("lost").join("audio_you.mp3").exists());
        assert_eq!(sweep(r, false, SINCE), 2, "the other two go; the lost one stays");
        assert!(r.join("lost").join("audio_you.mp3").exists());
        assert!(!r.join("short-gap").join("audio_you.mp3").exists());
        assert!(!r.join("normal").join("audio_you.mp3").exists());
        assert_eq!(remove_voice_files(r, "lost", false).unwrap().kept, Some("transcript-lost"), "still kept at a later launch");
    }

    #[test]
    fn a_header_only_transcript_keeps_the_voice_files_and_a_partial_one_does_not() {
        let header = "# Meeting: M\n# Participants: A, B\n# Topic: T\n# References: R\n----------------------------------------\n";
        for (text, gone) in [
            (header.to_string(), false),
            (format!("{header}\n\n"), false),
            ("----\n\n  \n".to_string(), false),
            (format!("{header}[10:01] hello\n"), true),
            ("[10:01] only one line after a gap\n".to_string(), true),
            ("Speaker: text without a time\n".to_string(), true),
        ] {
            let (root, dir) = meeting(&[("audio_you.mp3", "a"), ("transcript.txt", &text)]);
            let r = remove_voice_files(root.path(), NAME, false).unwrap();
            assert_eq!(!dir.join("audio_you.mp3").exists(), gone, "{text:?}");
            assert_eq!(r.kept, if gone { None } else { Some("no-transcript") }, "{text:?}");
        }
    }
}
