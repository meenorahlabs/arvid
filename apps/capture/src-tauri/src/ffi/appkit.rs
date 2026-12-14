//! Two AppKit messages sent to main's window by hand, through the system's Objective-C runtime (`libobjc`): `orderFront:`
//! (a window comes back without taking the keyboard) and `isOnActiveSpace` (is it on the Space the user sees).
//!
//! `objc_msgSend` is a trampoline, so it is declared without arguments and only ever called through a function pointer
//! of the message's own shape, never as a variadic function. A message can raise an Objective-C exception, so the send
//! and both shapes are `"C-unwind"`; `sel_registerName` raises nothing and stays `"C"`.

use std::ffi::{c_char, c_void, CStr};

pub(crate) type Id = *mut c_void;
pub(crate) type Sel = *const c_void;

/// `BOOL`: a C `bool` on Apple silicon, a signed char on Intel.
#[cfg(target_arch = "aarch64")]
pub(crate) type Bool = bool;
#[cfg(not(target_arch = "aarch64"))]
pub(crate) type Bool = i8;

pub(crate) type OrderFront = unsafe extern "C-unwind" fn(Id, Sel, Id);
pub(crate) type IsOnActiveSpace = unsafe extern "C-unwind" fn(Id, Sel) -> Bool;

pub(crate) const ORDER_FRONT: &CStr = c"orderFront:";
pub(crate) const IS_ON_ACTIVE_SPACE: &CStr = c"isOnActiveSpace";

#[link(name = "objc", kind = "dylib")]
extern "C" {
    pub(crate) fn sel_registerName(name: *const c_char) -> Sel;
}

#[link(name = "objc", kind = "dylib")]
extern "C-unwind" {
    pub(crate) fn objc_msgSend();
}

/// `[window orderFront:nil]`: the window comes back above its own app's windows and takes no keyboard.
///
/// # Safety
/// `window` is a live `NSWindow` (Tauri's `ns_window()`) and the caller is on the main thread.
pub(crate) unsafe fn order_front(window: Id) {
    let send: OrderFront = std::mem::transmute(objc_msgSend as unsafe extern "C-unwind" fn());
    send(window, sel_registerName(ORDER_FRONT.as_ptr()), std::ptr::null_mut());
}

/// `[window isOnActiveSpace]`.
///
/// # Safety
/// `window` is a live `NSWindow` (Tauri's `ns_window()`) and the caller is on the main thread.
pub(crate) unsafe fn is_on_active_space(window: Id) -> bool {
    let send: IsOnActiveSpace = std::mem::transmute(objc_msgSend as unsafe extern "C-unwind" fn());
    let answer = send(window, sel_registerName(IS_ON_ACTIVE_SPACE.as_ptr()));
    #[cfg(target_arch = "aarch64")]
    {
        answer
    }
    #[cfg(not(target_arch = "aarch64"))]
    {
        answer != 0
    }
}
