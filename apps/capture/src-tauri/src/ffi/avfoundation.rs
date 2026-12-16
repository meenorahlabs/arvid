//! AVFoundation's microphone permission, read by hand through the Objective-C runtime:
//! `[AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio]`. It only reads the system's permission table: it
//! never asks, never shows a dialog and never opens a device. The class method is thread-safe.

use std::ffi::{c_char, CStr};

use super::appkit::{objc_msgSend, sel_registerName, Id, Sel};

/// `+[AVCaptureDevice authorizationStatusForMediaType:]`: the class, the selector, the media type; an `NSInteger`.
pub(crate) type AuthorizationStatus = unsafe extern "C-unwind" fn(Id, Sel, Id) -> isize;

pub(crate) const CAPTURE_DEVICE: &CStr = c"AVCaptureDevice";
pub(crate) const AUTHORIZATION_STATUS: &CStr = c"authorizationStatusForMediaType:";

#[link(name = "AVFoundation", kind = "framework")]
extern "C" {
    /// The `AVMediaType` string constant for sound.
    pub(crate) static AVMediaTypeAudio: Id;
}

#[link(name = "objc", kind = "dylib")]
extern "C" {
    pub(crate) fn objc_getClass(name: *const c_char) -> Id;
}

/// The microphone's `AVAuthorizationStatus` (0 not asked, 1 restricted, 2 denied, 3 allowed), or `None` when the class
/// is not there.
pub(crate) fn microphone_status() -> Option<isize> {
    // SAFETY: `objc_getClass` and `sel_registerName` take C strings that live for the program; the send goes through a
    // pointer of the message's own shape (one object argument, an `NSInteger` back), to a class object that exists, with
    // the framework's own constant as the argument.
    unsafe {
        let class = objc_getClass(CAPTURE_DEVICE.as_ptr());
        if class.is_null() {
            return None;
        }
        let send: AuthorizationStatus = std::mem::transmute(objc_msgSend as unsafe extern "C-unwind" fn());
        Some(send(class, sel_registerName(AUTHORIZATION_STATUS.as_ptr()), AVMediaTypeAudio))
    }
}
