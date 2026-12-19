//! Ending the helper on purpose: the quit and exit stop, the install step, and the switch's off and on. Every wait
//! is bounded and measured on the supervisor's clock.

use std::sync::Arc;

use super::supervisor::{lock, Supervisor};
use super::types::{
    delete_error, delete_named, IndexError, SupState, GONE_WAIT, OFF, STOP_WAIT, UNAVAILABLE,
};

impl Supervisor {
    /// Quit, exit: the helper's stdin closes, `STOP_WAIT`, a kill, `GONE_WAIT`. Never fails, and the second call
    /// returns at once.
    pub(crate) fn stop(&self) {
        {
            let mut inner = lock(&self.inner);
            if inner.state == SupState::Stopping {
                return;
            }
            inner.state = SupState::Stopping;
        }
        self.halt(IndexError::new(UNAVAILABLE, "unavailable"));
    }

    /// Ends the running helper (if any) after the state was already changed, so nothing starts it again.
    pub(super) fn halt(&self, waiting: IndexError) {
        let child = {
            let mut inner = lock(&self.inner);
            inner.answer_all(waiting);
            lock(&self.child).take()
        };
        let Some(mut child) = child else { return };
        drop(lock(&self.stdin).take());
        let t0 = self.clock.now();
        let mut killed = false;
        if self.wait_gone(&mut *child, STOP_WAIT).is_none() {
            killed = true;
            if child.kill().is_err() {
                self.say("kill_failed");
            }
            if self.wait_gone(&mut *child, GONE_WAIT).is_none() {
                self.say("not_gone");
            }
        }
        self.say(&format!("stopped ms={} killed={killed}", self.since(t0).as_millis()));
    }

    /// Stops the helper, runs the install, and starts the helper again only when the install failed.
    pub(crate) fn around_install<T, E>(self: &Arc<Self>, install: impl FnOnce() -> Result<T, E>) -> Result<T, E> {
        let before = self.state();
        self.stop();
        let result = install();
        if result.is_err() {
            let mut inner = lock(&self.inner);
            if inner.state == SupState::Stopping {
                if matches!(before, SupState::Running | SupState::Restarting) {
                    self.launch(&mut inner);
                    if inner.state == SupState::Running {
                        self.say("resumed");
                    }
                } else {
                    inner.state = before;
                }
            }
        }
        result
    }

    /// Off: stops the helper first, then deletes the index's six files. A second call only deletes again.
    pub(crate) fn switch_off(&self) -> Result<(), IndexError> {
        {
            let mut inner = lock(&self.inner);
            if inner.state == SupState::Stopping {
                return Err(IndexError::new(UNAVAILABLE, "unavailable"));
            }
            inner.state = SupState::Off;
        }
        self.halt(IndexError::new(OFF, "off"));
        self.say("switched_off");
        self.delete_files()
    }

    /// Deletes the index's six files by name and logs the count or the failure's kind. Starts nothing.
    pub(super) fn delete_files(&self) -> Result<(), IndexError> {
        match delete_named(&self.index_folder()) {
            (gone, None) => {
                self.say(&format!("deleted n={gone}"));
                Ok(())
            }
            (_, Some((file, kind))) => {
                self.say(&format!("delete_failed kind={kind:?}"));
                Err(delete_error(file, kind))
            }
        }
    }

    /// On again: from `Off` only, the helper starts as at launch.
    pub(crate) fn switch_on(self: &Arc<Self>) {
        let mut inner = lock(&self.inner);
        if inner.state == SupState::Off {
            inner.state = SupState::NotStarted;
            self.launch(&mut inner);
            self.say("switched_on");
        }
    }
}
