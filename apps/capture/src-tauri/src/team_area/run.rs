//! What a call does with the team area, always under the one pass lock: a pass, a removal, and what Settings reads.
//! A removal sets the stop flag first, so a running pass ends at its next file and lets the lock go.

use std::future::Future;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Emitter, Manager};

use super::app_io::{area_dir, AppIo};
use super::area;
use super::backup;
use super::caps;
use super::fetch::{self, Why};
use super::steps::{self, AreaView, Step};
use super::{AreaState, AREA_EVENT};

/// The pass lock's guard and the stop flag; dropping it clears the flag.
pub(crate) struct Held<'a> {
    _lock: tokio::sync::MutexGuard<'a, ()>,
    stop: &'a AtomicBool,
}

impl Drop for Held<'_> {
    fn drop(&mut self) {
        self.stop.store(false, Ordering::SeqCst);
    }
}

/// Sets the flag, then waits for the lock.
pub(crate) async fn stop_then_lock<'a>(stop: &'a AtomicBool, lock: impl Future<Output = tokio::sync::MutexGuard<'a, ()>>) -> Held<'a> {
    stop.store(true, Ordering::SeqCst);
    let _lock = lock.await;
    Held { _lock, stop }
}

/// The lock for a caller that removes things around a running pass.
pub(crate) async fn hold(app: &AppHandle) -> Held<'_> {
    stop_then_lock(&app.state::<AreaState>().inner().stop, app.state::<crate::meeting_storage::StorageState>().inner().one_pass()).await
}

fn removed_line(why: &str) {
    eprintln!("team: area removed why={why}");
}

/// Removes the area; the line is written when something was there.
pub(crate) fn remove_at(area: &Path, why: &'static str) -> Result<(), String> {
    let removed = match area::remove_area(area) {
        Ok(gone) => {
            if gone {
                removed_line(why);
            }
            Ok(())
        }
        Err(_) => Err("Team storage could not be disconnected".to_string()),
    };
    crate::team_pictures::follow(area);
    removed
}

fn announce(app: &AppHandle) {
    let _ = app.emit_to(crate::panel::MAIN_LABEL, AREA_EVENT, view_now(app));
}

/// Removes the area once any running pass has stopped, and tells the main window.
pub(crate) async fn remove_now(app: &AppHandle, why: &'static str) {
    let held = stop_then_lock(&app.state::<AreaState>().inner().stop, app.state::<crate::meeting_storage::StorageState>().inner().one_pass()).await;
    let gone = area_dir(app).is_some_and(|a| area::remove_area(&a).unwrap_or(false));
    if let Some(a) = area_dir(app) {
        crate::team_pictures::follow(&a);
    }
    drop(held);
    if gone {
        removed_line(why);
    }
    announce(app);
}

/// What the "Index my meetings" switch does to the area: off removes it; on tells the main window, so Settings stops
/// saying the switch is off.
pub(crate) async fn index_switched(app: &AppHandle, enabled: bool) {
    if enabled {
        announce(app);
    } else {
        remove_now(app, "index_off").await;
    }
}

/// One call: decides by the team state, acts, asks the index for a fresh scan when the area changed, and tells the
/// main window.
pub(crate) async fn fetch_now(app: &AppHandle, why: Why) {
    let _one = app.state::<crate::meeting_storage::StorageState>().inner().one_pass().await;
    if app.state::<AreaState>().stop.load(Ordering::SeqCst) {
        return;
    }
    let wall_ms = || std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
    if why == Why::Meetings && !steps::meetings_due(app.state::<AreaState>().last_pass_end_ms.load(Ordering::SeqCst), wall_ms()) {
        return;
    }
    let conn = crate::team::connection::now(app);
    let step = steps::step_for(&conn, crate::index::stored_enabled(app), crate::team::connection::ended(app));
    let changed = match step {
        Step::Keep => false,
        Step::Remove(w) => {
            let gone = area_dir(app).is_some_and(|a| area::remove_area(&a).unwrap_or(false));
            if gone {
                removed_line(w);
            }
            gone
        }
        Step::Pass => match (AppIo::of(app), area_dir(app)) {
            (Some(io), Some(dir)) => {
                let done = fetch::pass(&io, &backup::System, &io.base(), &dir, &caps::LIMITS, why).await;
                app.state::<AreaState>().last_pass_end_ms.store(wall_ms(), Ordering::SeqCst);
                done.changed
            }
            _ => false,
        },
    };
    if let Some(dir) = area_dir(app) {
        crate::team_pictures::follow(&dir);
    }
    if changed {
        let _ = crate::index::team_scan(app);
    }
    announce(app);
}

/// What Settings shows.
pub(crate) fn view_now(app: &AppHandle) -> AreaView {
    let fetched = area_dir(app).and_then(|a| area::read_fetched(&a));
    steps::view_of(fetched, crate::index::stored_enabled(app), &crate::team::connection::now(app))
}
