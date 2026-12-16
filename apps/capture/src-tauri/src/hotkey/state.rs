//! What the app asks of the system, and the one place that remembers a key is held.

use std::sync::Mutex;

use serde::Serialize;

use super::Key;

/// What a press does: tells main. Called on whatever thread the system delivers the key on.
pub(crate) type OnPress = Box<dyn Fn() + Send + Sync + 'static>;

/// A key the system holds for Arvid; releasing it gives it back.
pub(crate) trait Held: Send {
    fn release(self: Box<Self>);
}

/// The system said no (another app holds the key, or the call failed).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Refused;

/// Registers one key with the system and hands back what holds it.
pub(crate) trait Registrar {
    fn register(&self, key: Key, on_press: OnPress) -> Result<Box<dyn Held>, Refused>;
}

/// The answer main gets: the key is held, the system refused it, or this computer has no shortcut.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Registration {
    Registered { key: &'static str },
    Refused { key: &'static str },
    Unsupported,
}

/// At most one registration per key id, whatever main asks.
#[derive(Default)]
pub struct HotkeyState {
    held: Mutex<Vec<(i32, Box<dyn Held>)>>,
}

impl HotkeyState {
    fn slot(&self) -> std::sync::MutexGuard<'_, Vec<(i32, Box<dyn Held>)>> {
        self.held.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Registers the key unless that key is held already (then the system is not called and `on_press` is dropped). A
    /// refusal holds nothing, so the next meeting tries again.
    pub(crate) fn register(&self, registrar: Option<&dyn Registrar>, key: Key, on_press: OnPress) -> Registration {
        let Some(registrar) = registrar else {
            return Registration::Unsupported;
        };
        let mut slot = self.slot();
        if slot.iter().any(|(id, _)| *id == key.id) {
            return Registration::Registered { key: key.label };
        }
        match registrar.register(key, on_press) {
            Ok(held) => {
                slot.push((key.id, held));
                Registration::Registered { key: key.label }
            }
            Err(Refused) => Registration::Refused { key: key.label },
        }
    }

    /// Releases the held key with this id; `false` when it was not held.
    pub(crate) fn unregister(&self, id: i32) -> bool {
        let mut slot = self.slot();
        let Some(at) = slot.iter().position(|(held, _)| *held == id) else {
            return false;
        };
        let (_, h) = slot.remove(at);
        drop(slot);
        h.release();
        true
    }

    #[cfg(test)]
    pub(crate) fn is_registered(&self, id: i32) -> bool {
        self.slot().iter().any(|(held, _)| *held == id)
    }
}
