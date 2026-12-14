//! The real Carbon calls behind `mac::Carbon`. Not testable in-process: every rule that can be tested is tested in
//! `mac.rs` over a fake.
//!
//! The handler's user data is a boxed `Payload`. It is handed to Carbon as a raw pointer and taken back, and freed,
//! only after `RemoveEventHandler` has answered, so the handler never runs on freed data.

use std::ffi::c_void;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::ptr::null_mut;

use crate::ffi::carbon::{
    EventHandlerCallRef, EventHandlerRef, EventHotKeyID, EventHotKeyRef, EventRef, EventTypeSpec, GetApplicationEventTarget,
    GetEventParameter, InstallEventHandler, OSStatus, RegisterEventHotKey, RemoveEventHandler, UnregisterEventHotKey,
};

use super::mac::Carbon;
use super::state::OnPress;

/// `kEventClassKeyboard` 'keyb' and `kEventHotKeyPressed`.
const EVENT_CLASS_KEYBOARD: u32 = u32::from_be_bytes(*b"keyb");
const EVENT_HOTKEY_PRESSED: u32 = 5;
/// `kEventParamDirectObject` '----' and `typeEventHotKeyID` 'hkid'.
const PARAM_DIRECT_OBJECT: u32 = u32::from_be_bytes(*b"----");
const TYPE_HOTKEY_ID: u32 = u32::from_be_bytes(*b"hkid");
const NO_ERR: OSStatus = 0;
/// `eventNotHandledErr`: the key is not ours, so other handlers (other hotkeys) still see it.
const EVENT_NOT_HANDLED: OSStatus = -9874;

struct Payload {
    signature: u32,
    id: u32,
    on_press: OnPress,
}

/// What a handler token stands for: Carbon's ref and the user data to free after it is removed.
struct Installed {
    handler: EventHandlerRef,
    payload: *mut Payload,
}

#[derive(Clone, Copy)]
pub(crate) struct SystemCarbon;

unsafe extern "C" fn on_event(_call: EventHandlerCallRef, event: EventRef, user_data: *mut c_void) -> OSStatus {
    if user_data.is_null() {
        return EVENT_NOT_HANDLED;
    }
    let payload = &*(user_data as *const Payload);
    let mut pressed = EventHotKeyID { signature: 0, id: 0 };
    let status = GetEventParameter(
        event,
        PARAM_DIRECT_OBJECT,
        TYPE_HOTKEY_ID,
        null_mut(),
        std::mem::size_of::<EventHotKeyID>(),
        null_mut(),
        &mut pressed as *mut EventHotKeyID as *mut c_void,
    );
    if status != NO_ERR || pressed.signature != payload.signature || pressed.id != payload.id {
        return EVENT_NOT_HANDLED;
    }
    // An unwind must not cross this `extern "C"` boundary.
    let _ = catch_unwind(AssertUnwindSafe(|| (payload.on_press)()));
    NO_ERR
}

impl Carbon for SystemCarbon {
    fn install_handler(&self, signature: u32, id: u32, on_press: OnPress) -> Result<usize, i32> {
        let payload = Box::into_raw(Box::new(Payload { signature, id, on_press }));
        let spec = EventTypeSpec { event_class: EVENT_CLASS_KEYBOARD, event_kind: EVENT_HOTKEY_PRESSED };
        let mut handler: EventHandlerRef = null_mut();
        // SAFETY: `spec` outlives the call, `payload` stays valid until `remove_handler` frees it.
        let status = unsafe {
            InstallEventHandler(GetApplicationEventTarget(), Some(on_event), 1, &spec, payload as *mut c_void, &mut handler)
        };
        if status != NO_ERR {
            // SAFETY: Carbon refused the handler, so nothing else holds the pointer.
            drop(unsafe { Box::from_raw(payload) });
            return Err(status);
        }
        Ok(Box::into_raw(Box::new(Installed { handler, payload })) as usize)
    }

    fn register_hotkey(&self, code: u32, modifiers: u32, signature: u32, id: u32, options: u32) -> Result<usize, i32> {
        let mut hotkey: EventHotKeyRef = null_mut();
        // SAFETY: `hotkey` is a valid out pointer for the call.
        let status = unsafe {
            RegisterEventHotKey(code, modifiers, EventHotKeyID { signature, id }, GetApplicationEventTarget(), options, &mut hotkey)
        };
        if status == NO_ERR {
            Ok(hotkey as usize)
        } else {
            Err(status)
        }
    }

    fn unregister_hotkey(&self, hotkey: usize) -> i32 {
        // SAFETY: `hotkey` is a ref `register_hotkey` returned and is released once.
        unsafe { UnregisterEventHotKey(hotkey as EventHotKeyRef) }
    }

    fn remove_handler(&self, handler: usize) -> i32 {
        // SAFETY: `handler` is a token `install_handler` returned and is removed once.
        let installed = unsafe { Box::from_raw(handler as *mut Installed) };
        let status = unsafe { RemoveEventHandler(installed.handler) };
        // Carbon no longer calls the handler, so the user data can go.
        drop(unsafe { Box::from_raw(installed.payload) });
        status
    }
}
