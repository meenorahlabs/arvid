//! Keeping the index fresh with no timer: one `scan` asked of the helper after the launch start, once each time
//! the main window says a meeting ended and once when the running meeting's assistant notes changed. The ask returns at once; the wait for the answer is on a thread of its own
//! and goes through `request`, so it measures with the supervisor's clock. One scan or rebuild waits at a time: an
//! ask that finds one waiting is skipped and remembered once, and made when the waiting one leaves `request`.
//! Each ask leaves one `index: fresh_scan …` line with a reason word, counts, milliseconds and codes only.

use std::sync::Arc;

use serde_json::Value;
use tauri::{AppHandle, Manager};

use super::commands::SCAN_WAIT;
use super::supervisor::{lock, Supervisor};
use super::{IndexError, IndexState, SupState, INTERNAL, RESTARTING};

/// Why a fresh scan was asked; its log word is `launch`, `meeting_end`, `assistant_notes`, `team` or `copy`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Why {
    Launch,
    MeetingEnd,
    AssistantNotes,
    Team,
    Copy,
}

impl Why {
    fn word(self) -> &'static str {
        match self {
            Why::Launch => "launch",
            Why::MeetingEnd => "meeting_end",
            Why::AssistantNotes => "assistant_notes",
            Why::Team => "team",
            Why::Copy => "copy",
        }
    }
}

/// What one ask came to: sent to the helper, or skipped with its word.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Fresh {
    Asked,
    Skipped(&'static str),
}

impl Supervisor {
    /// Decides under the lock, marks the scan in flight before answering `Asked`, and sends it on a thread of its own.
    pub(crate) fn fresh_scan(self: &Arc<Self>, why: Why) -> Fresh {
        let decision = {
            let mut inner = lock(&self.inner);
            match inner.state {
                SupState::Off => Err("off"),
                SupState::NotStarted => Err("not_started"),
                SupState::Restarting => Err("restarting"),
                SupState::Unavailable => Err("unavailable"),
                SupState::Stopping => Err("stopping"),
                SupState::Running if inner.scans_waiting > 0 => {
                    inner.follow_up.get_or_insert(why);
                    Err("running")
                }
                SupState::Running => {
                    inner.scans_waiting += 1;
                    Ok(())
                }
            }
        };
        if let Err(word) = decision {
            self.say(&format!("fresh_scan why={} skipped={word}", why.word()));
            return Fresh::Skipped(word);
        }
        let t0 = self.clock.now();
        let me = self.clone();
        let spawned = std::thread::Builder::new().name("arvid-index-fresh".into()).spawn(move || {
            let answer = me.request_raw("scan", None, SCAN_WAIT);
            let next = me.scan_left();
            me.say(&line(why, &answer, me.since(t0).as_millis()));
            if let Some(next) = next {
                me.fresh_scan(next);
            }
        });
        if spawned.is_err() {
            let next = self.scan_left();
            self.say(&format!("fresh_scan why={} skipped=unavailable", why.word()));
            if let Some(next) = next {
                self.fresh_scan(next);
            }
            return Fresh::Skipped("unavailable");
        }
        Fresh::Asked
    }
}

fn line(why: Why, answer: &Result<Value, IndexError>, ms: u128) -> String {
    match answer {
        Ok(v) => {
            let n = |k: &str| v.get(k).and_then(Value::as_u64).unwrap_or(0);
            format!(
                "fresh_scan why={} ms={ms} seen={} added={} changed={} removed={} failed={}",
                why.word(),
                n("seen"),
                n("added"),
                n("changed"),
                n("removed"),
                n("failed")
            )
        }
        Err(e) => format!("fresh_scan why={} error={} ms={ms}", why.word(), e.code),
    }
}

/// The meeting-end ask: main window only, `restarting` before setup. A skip is not an error.
pub(crate) fn fresh_scan_call(sup: Option<&Arc<Supervisor>>, label: &str) -> Result<Fresh, IndexError> {
    if label != crate::panel::MAIN_LABEL {
        return Err(IndexError::new(super::WRONG_WINDOW, "wrong_window"));
    }
    let Some(sup) = sup else { return Err(IndexError::new(RESTARTING, "restarting")) };
    Ok(sup.fresh_scan(Why::MeetingEnd))
}

/// The team area's ask, after a fetch changed it; `None` before setup.
pub(crate) fn team_scan(app: &AppHandle) -> Option<Fresh> {
    let sup = app.try_state::<IndexState>().and_then(|s| s.get().cloned())?;
    Some(sup.team_changed())
}

#[tauri::command]
pub async fn index_fresh_scan(app: AppHandle, window: tauri::Window) -> Result<(), IndexError> {
    let label = window.label().to_string();
    let sup = app.try_state::<IndexState>().and_then(|s| s.get().cloned());
    tauri::async_runtime::spawn_blocking(move || fresh_scan_call(sup.as_ref(), &label))
        .await
        .unwrap_or_else(|_| Err(IndexError::new(INTERNAL, "internal")))
        .map(|_| ())
}
