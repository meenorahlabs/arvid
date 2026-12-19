//! The running meeting's file, `running-meeting.json`, beside the index file: the plugin's door reads it to know which
//! meeting runs. Arvid writes it only when the main window calls `running_meeting_set` (once when its watcher starts,
//! at each change of the meeting and every minute while one is set), so a window that is gone leaves a file that goes
//! stale and ends as "not running". Each call writes the whole file anew with the alive time it is given, or removes it
//! for "none". With the switch off nothing is written and a left file goes. The launch and the exit remove a left file.
//! Log lines say what happened and never the meeting, its time or a path.

use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::json;
use tauri::{AppHandle, Manager};

use super::fresh::Why;
use super::supervisor::{lock, Supervisor};
use super::{IndexError, IndexState, INTERNAL, RESTARTING, UNAVAILABLE, WRONG_WINDOW};
use crate::{edition_settings, identity};

pub(crate) const RUNNING_FILE: &str = "running-meeting.json";
pub(super) const NOTES_FILE: &str = "assistant-notes.txt";
const TEMP_FILE: &str = "running-meeting.json.tmp";
pub(crate) const RENAME_TRIES: usize = 5;
pub(crate) const RENAME_WAIT: Duration = Duration::from_millis(100);
pub(crate) const BAD_MEETING: i64 = -32602;

/// What the window sends: the meeting's folder name and its start.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningMeeting {
    pub meeting_id: String,
    pub started_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Running {
    Set,
    Cleared,
    Off,
}

/// A plain folder name: not empty, no separator, `:`, NUL or `..`, not starting with a dot.
pub(super) fn plain(id: &str) -> bool {
    !id.is_empty() && !id.starts_with('.') && !id.contains("..") && !id.contains(['/', '\\', ':', '\0'])
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// The one form the door reads: `YYYY-MM-DDTHH:MM:SS`, an optional `.` and digits, then `Z` or `±hh:mm`, a real time.
fn time_ok(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() < 20 || !s.is_ascii() || [(4, b'-'), (7, b'-'), (10, b'T'), (13, b':'), (16, b':')].iter().any(|&(i, c)| b[i] != c) {
        return false;
    }
    let num = |a: usize, z: usize| -> Option<i64> {
        if b[a..z].iter().all(u8::is_ascii_digit) {
            s[a..z].parse().ok()
        } else {
            None
        }
    };
    let (Some(y), Some(mo), Some(d), Some(h), Some(mi), Some(sec)) = (num(0, 4), num(5, 7), num(8, 10), num(11, 13), num(14, 16), num(17, 19)) else {
        return false;
    };
    if !(1..=12).contains(&mo) || d < 1 || d > days_in_month(y, mo) || h > 23 || mi > 59 || sec > 59 {
        return false;
    }
    let mut i = 19;
    if b[i] == b'.' {
        let start = i + 1;
        i = start;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == start {
            return false;
        }
    }
    match b.get(i) {
        Some(b'Z') => i + 1 == b.len(),
        Some(b'+') | Some(b'-') => i + 6 == b.len() && b[i + 3] == b':' && matches!((num(i + 1, i + 3), num(i + 4, i + 6)), (Some(oh), Some(om)) if oh <= 23 && om <= 59),
        _ => false,
    }
}

/// Writes `body` as the whole of `folder/RUNNING_FILE`: a temporary file in the same folder (a left one removed first,
/// never followed), written, synced, 0600 on Unix, then renamed over it, tried `RENAME_TRIES` times with `pause` between
/// tries. Any failure removes the temporary file and leaves the old file as it was.
pub(crate) fn write_whole(
    folder: &Path,
    body: &[u8],
    rename: &dyn Fn(&Path, &Path) -> io::Result<()>,
    pause: &dyn Fn(Duration),
) -> io::Result<()> {
    let temp = folder.join(TEMP_FILE);
    let target = folder.join(RUNNING_FILE);
    if fs::symlink_metadata(&temp).is_ok() {
        fs::remove_file(&temp)?;
    }
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp)?;
        file.write_all(body)?;
        file.sync_all()?;
        drop(file);
        let mut last = io::Error::from(io::ErrorKind::Other);
        for attempt in 0..RENAME_TRIES {
            match rename(&temp, &target) {
                Ok(()) => return Ok(()),
                Err(e) => last = e,
            }
            if attempt + 1 < RENAME_TRIES {
                pause(RENAME_WAIT);
            }
        }
        Err(last)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

impl Supervisor {
    /// Removes the file when it is there; true when it was.
    fn running_remove(&self, folder: &Path) -> bool {
        fs::remove_file(folder.join(RUNNING_FILE)).is_ok()
    }

    /// Writes, renews or removes the file for the window's call.
    pub(crate) fn running_set(self: &Arc<Self>, on: bool, meeting: Option<&RunningMeeting>, now_ms: u64) -> Result<Running, IndexError> {
        let turn = lock(&self.running_file);
        let folder = self.index_folder();
        if folder.as_os_str().is_empty() {
            return Err(IndexError::new(UNAVAILABLE, "unavailable"));
        }
        if let Some(m) = meeting {
            if !plain(&m.meeting_id) || !time_ok(&m.started_at) {
                return Err(IndexError::new(BAD_MEETING, "bad_meeting"));
            }
        }
        let meeting = match (on, meeting) {
            (true, Some(m)) => m,
            (true, None) => {
                lock(&self.inner).running_last = None;
                if self.running_remove(&folder) {
                    self.say("running_meeting cleared");
                }
                return Ok(Running::Cleared);
            }
            (false, _) => {
                lock(&self.inner).running_last = None;
                if self.running_remove(&folder) {
                    self.say("running_meeting cleared");
                }
                return Ok(Running::Off);
            }
        };
        if *turn {
            return Ok(Running::Off);
        }
        let body = json!({"version": 1, "meeting_id": meeting.meeting_id, "started_at": meeting.started_at, "alive_at": now_ms});
        let text = serde_json::to_vec(&body).unwrap_or_default();
        let clock = self.clock.clone();
        if let Err(e) = write_whole(&folder, &text, &|from, to| fs::rename(from, to), &|d| clock.sleep(d)) {
            self.say(&format!("running_meeting failed kind={:?}", e.kind()));
            return Err(IndexError::new(INTERNAL, "failed"));
        }
        let mut inner = lock(&self.inner);
        if inner.running_last.as_deref() != Some(meeting.meeting_id.as_str()) {
            inner.running_last = Some(meeting.meeting_id.clone());
            drop(inner);
            self.say("running_meeting set");
        } else {
            drop(inner);
        }
        self.look_at_notes(&meeting.meeting_id);
        Ok(Running::Set)
    }

    /// Looks at the size and time of the running meeting's notes file (never its text, never through a link) and asks
    /// one fresh scan when the file is there and differs from the last look at this meeting.
    fn look_at_notes(self: &Arc<Self>, meeting_id: &str) {
        let path = self.events_folder().join(meeting_id).join(NOTES_FILE);
        let stamp = match fs::symlink_metadata(&path) {
            Ok(m) if m.is_file() => m.modified().ok().map(|t| (m.len(), t)),
            _ => None,
        };
        let changed = {
            let mut inner = lock(&self.inner);
            let before = match &inner.notes_look {
                Some((id, s)) if id == meeting_id => *s,
                _ => None,
            };
            inner.notes_look = Some((meeting_id.to_string(), stamp));
            stamp.is_some() && stamp != before
        };
        if changed {
            self.fresh_scan(Why::AssistantNotes);
        }
    }

    /// At launch, before the helper starts: a file an earlier run left goes.
    pub(crate) fn running_clear_left(&self) {
        let _turn = lock(&self.running_file);
        let folder = self.index_folder();
        if folder.as_os_str().is_empty() {
            return;
        }
        lock(&self.inner).running_last = None;
        if self.running_remove(&folder) {
            self.say("running_meeting left_removed");
        }
    }

    /// At exit: the file goes with the meeting.
    pub(crate) fn running_clear_at_exit(&self) {
        let mut turn = lock(&self.running_file);
        *turn = true;
        let folder = self.index_folder();
        if folder.as_os_str().is_empty() {
            return;
        }
        lock(&self.inner).running_last = None;
        if self.running_remove(&folder) {
            self.say("running_meeting cleared");
        }
    }
}

/// Checks the window, then sets the file.
pub(crate) fn running_set_call(
    sup: Option<&Arc<Supervisor>>,
    label: &str,
    on: bool,
    meeting: Option<RunningMeeting>,
    now_ms: u64,
) -> Result<Running, IndexError> {
    if label != crate::panel::MAIN_LABEL {
        return Err(IndexError::new(WRONG_WINDOW, "wrong_window"));
    }
    let Some(sup) = sup else { return Err(IndexError::new(RESTARTING, "restarting")) };
    sup.running_set(on, meeting.as_ref(), now_ms)
}

#[tauri::command]
pub async fn running_meeting_set(app: AppHandle, window: tauri::Window, meeting: Option<RunningMeeting>) -> Result<(), IndexError> {
    let label = window.label().to_string();
    let sup = app.try_state::<IndexState>().and_then(|s| s.get().cloned());
    let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let on = edition_settings::assistant_notes(identity::BUILD);
    tauri::async_runtime::spawn_blocking(move || running_set_call(sup.as_ref(), &label, on, meeting, now_ms))
        .await
        .unwrap_or_else(|_| Err(IndexError::new(INTERNAL, "internal")))
        .map(|_| ())
}
