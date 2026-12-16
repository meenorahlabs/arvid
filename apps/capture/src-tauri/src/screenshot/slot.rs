//! One screenshot at a time, a cancel that reaches only the one that runs, and the panel's epoch (bumped when the
//! meeting ends, so a screenshot that finishes later does not bring the panel back).
#![allow(dead_code)] // the platform flows take the slot

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use tokio::sync::watch;

type Cancel = Arc<watch::Sender<bool>>;

/// Managed app state.
#[derive(Default)]
pub struct ScreenshotState {
    running: Arc<Mutex<Option<Cancel>>>,
    panel_epoch: AtomicU64,
    panel_by_hand: AtomicBool,
}

/// The running screenshot. The slot is free again when this drops, a panic included.
pub struct Running {
    cancel: Cancel,
    slot: Arc<Mutex<Option<Cancel>>>,
}

fn locked(slot: &Mutex<Option<Cancel>>) -> MutexGuard<'_, Option<Cancel>> {
    slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl ScreenshotState {
    /// Takes the slot, or `None` while another screenshot runs.
    pub fn begin(&self) -> Option<Running> {
        let mut slot = locked(&self.running);
        if slot.is_some() {
            return None;
        }
        let cancel: Cancel = Arc::new(watch::channel(false).0);
        *slot = Some(cancel.clone());
        Some(Running { cancel, slot: self.running.clone() })
    }

    /// Signals the running screenshot; `false` when none runs. A later screenshot starts uncancelled.
    pub fn cancel_running(&self) -> bool {
        match locked(&self.running).as_ref() {
            Some(cancel) => {
                cancel.send_replace(true);
                true
            }
            None => false,
        }
    }

    pub fn panel_put_away(&self) {
        self.panel_epoch.fetch_add(1, Ordering::SeqCst);
    }

    /// The person hid the panel (its Hide button or the panel key): a screenshot that finishes later leaves it hidden.
    pub fn set_panel_by_hand(&self, hidden: bool) {
        self.panel_by_hand.store(hidden, Ordering::SeqCst);
    }

    pub fn panel_by_hand(&self) -> bool {
        self.panel_by_hand.load(Ordering::SeqCst)
    }

    pub fn panel_epoch(&self) -> u64 {
        self.panel_epoch.load(Ordering::SeqCst)
    }
}

impl Running {
    /// Resolves when this screenshot is cancelled.
    pub async fn cancelled(&self) {
        let _ = self.cancel.subscribe().wait_for(|cancelled| *cancelled).await;
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        *locked(&self.slot) = None;
    }
}
