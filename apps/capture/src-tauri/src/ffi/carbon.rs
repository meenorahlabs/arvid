//! Carbon's global hot key calls (Carbon Event Manager): register a key combination with the system and receive its
//! press as an event on the application's event target.

use std::ffi::c_void;

pub(crate) type OSStatus = i32;
pub(crate) type EventTargetRef = *mut c_void;
pub(crate) type EventHotKeyRef = *mut c_void;
pub(crate) type EventHandlerRef = *mut c_void;
pub(crate) type EventHandlerCallRef = *mut c_void;
pub(crate) type EventRef = *mut c_void;
pub(crate) type EventHandlerUPP = Option<unsafe extern "C" fn(EventHandlerCallRef, EventRef, *mut c_void) -> OSStatus>;

/// `EventHotKeyID`: who registered the key (a four-character code) and which of theirs it is.
#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct EventHotKeyID {
    pub signature: u32,
    pub id: u32,
}

/// `EventTypeSpec`: an event class (`keyb`) and a kind in it.
#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct EventTypeSpec {
    pub event_class: u32,
    pub event_kind: u32,
}

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    pub(crate) fn RegisterEventHotKey(
        key_code: u32,
        modifiers: u32,
        hot_key_id: EventHotKeyID,
        target: EventTargetRef,
        options: u32,
        out_ref: *mut EventHotKeyRef,
    ) -> OSStatus;
    pub(crate) fn UnregisterEventHotKey(hot_key: EventHotKeyRef) -> OSStatus;
    pub(crate) fn GetApplicationEventTarget() -> EventTargetRef;
    pub(crate) fn InstallEventHandler(
        target: EventTargetRef,
        handler: EventHandlerUPP,
        item_count: usize,
        list: *const EventTypeSpec,
        user_data: *mut c_void,
        out_ref: *mut EventHandlerRef,
    ) -> OSStatus;
    pub(crate) fn RemoveEventHandler(handler: EventHandlerRef) -> OSStatus;
    pub(crate) fn GetEventParameter(
        event: EventRef,
        name: u32,
        desired_type: u32,
        actual_type: *mut u32,
        buffer_size: usize,
        actual_size: *mut usize,
        data: *mut c_void,
    ) -> OSStatus;
}
