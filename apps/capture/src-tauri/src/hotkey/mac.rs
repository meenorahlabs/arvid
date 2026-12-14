//! The Mac's registrar over four Carbon calls: install a handler for the key's press, register the key exclusively,
//! and undo both in the reverse order. Compiled in tests on every platform with a fake `Carbon`.

use super::state::{Held, OnPress, Refused, Registrar};
use super::{Key, HOTKEY_ID, MAC_SIGNATURE};

/// `kEventHotKeyExclusive`: a key another app holds exclusively is refused (`eventHotKeyExistsErr`), never shared.
pub(crate) const EXCLUSIVE: u32 = 1;

/// The Carbon calls the registrar makes. Tokens are the system's refs as numbers; the `i32` is an `OSStatus`.
pub(crate) trait Carbon: Clone + Send + 'static {
    fn install_handler(&self, signature: u32, id: u32, on_press: OnPress) -> Result<usize, i32>;
    fn register_hotkey(&self, code: u32, modifiers: u32, signature: u32, id: u32, options: u32) -> Result<usize, i32>;
    fn unregister_hotkey(&self, hotkey: usize) -> i32;
    fn remove_handler(&self, handler: usize) -> i32;
}

pub(crate) struct MacRegistrar<C: Carbon>(pub C);

struct MacHeld<C: Carbon> {
    carbon: C,
    handler: usize,
    hotkey: usize,
}

impl<C: Carbon> Held for MacHeld<C> {
    fn release(self: Box<Self>) {
        self.carbon.unregister_hotkey(self.hotkey);
        self.carbon.remove_handler(self.handler);
    }
}

impl<C: Carbon> Registrar for MacRegistrar<C> {
    fn register(&self, key: Key, on_press: OnPress) -> Result<Box<dyn Held>, Refused> {
        let id = HOTKEY_ID as u32;
        let handler = self.0.install_handler(MAC_SIGNATURE, id, on_press).map_err(|_| Refused)?;
        match self.0.register_hotkey(key.code, key.modifiers, MAC_SIGNATURE, id, EXCLUSIVE) {
            Ok(hotkey) => Ok(Box::new(MacHeld { carbon: self.0.clone(), handler, hotkey })),
            Err(_) => {
                self.0.remove_handler(handler);
                Err(Refused)
            }
        }
    }
}
