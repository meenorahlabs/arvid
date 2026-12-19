//! One browser sign-in at a time. The AI sign-in and the team sign-in each open the browser and wait for its redirect;
//! whoever holds the turn is the one waiting there. The turn is given back when it is dropped, whichever way the
//! sign-in ends.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// The refusal for a second browser sign-in.
pub(crate) const BUSY: &str = "Finish the other sign-in in your browser first";

#[derive(Default)]
pub(crate) struct BrowserSlot {
    taken: Arc<AtomicBool>,
}

/// The turn at the browser. Dropping it gives the slot back.
#[derive(Debug)]
pub(crate) struct BrowserTurn {
    taken: Arc<AtomicBool>,
}

impl BrowserSlot {
    /// The turn, or `None` while another sign-in holds it.
    pub(crate) fn take(&self) -> Option<BrowserTurn> {
        self.taken
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| BrowserTurn { taken: self.taken.clone() })
    }
}

impl Drop for BrowserTurn {
    fn drop(&mut self) {
        self.taken.store(false, Ordering::SeqCst);
    }
}
