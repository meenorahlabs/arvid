//! Whether an app opens a link scheme on the Mac: NSWorkspace's `URLForApplicationToOpenURL:` for a `<scheme>://`
//! address, sent by hand through the system's Objective-C runtime (`libobjc`) and AppKit. It only reads the system's
//! table of apps: it opens nothing and never keeps or returns the app's path.
//!
//! The ask is made on a blocking-pool thread, not the main thread. The call reads LaunchServices' table and touches no
//! window or run loop. A thread that is not the main thread has no autorelease pool around the call, and the objects
//! it makes (the string, the address, the answer) are autoreleased, so `app_for` pushes a pool of its own first and pops
//! it before it returns, on every path.
//!
//! `objc_msgSend` is a trampoline, so it is only ever called through a function pointer of the message's own shape
//! (`appkit.rs` explains why each shape is `"C-unwind"`).

use std::ffi::{c_char, c_void, CStr, CString};

use super::appkit::{objc_msgSend, sel_registerName, Id, Sel};
use super::avfoundation::objc_getClass;

/// `+[NSString stringWithUTF8String:]`: the class, the selector, a C string.
pub(crate) type StringWithUtf8 = unsafe extern "C-unwind" fn(Id, Sel, *const c_char) -> Id;
/// `+[NSURL URLWithString:]` and `-[NSWorkspace URLForApplicationToOpenURL:]`: the receiver, the selector, one object.
pub(crate) type WithObject = unsafe extern "C-unwind" fn(Id, Sel, Id) -> Id;
/// `+[NSWorkspace sharedWorkspace]`: the class and the selector.
pub(crate) type NoArgument = unsafe extern "C-unwind" fn(Id, Sel) -> Id;

pub(crate) const NS_STRING: &CStr = c"NSString";
pub(crate) const NS_URL: &CStr = c"NSURL";
pub(crate) const STRING_WITH_UTF8: &CStr = c"stringWithUTF8String:";
pub(crate) const URL_WITH_STRING: &CStr = c"URLWithString:";
pub(crate) const SHARED_WORKSPACE: &CStr = c"sharedWorkspace";
pub(crate) const APP_FOR_URL: &CStr = c"URLForApplicationToOpenURL:";

#[link(name = "AppKit", kind = "framework")]
extern "C" {
    /// The `NSWorkspace` class object; its address is the class.
    #[link_name = "OBJC_CLASS_$_NSWorkspace"]
    pub(crate) static NS_WORKSPACE_CLASS: u8;
}

#[link(name = "objc", kind = "dylib")]
extern "C" {
    pub(crate) fn objc_autoreleasePoolPush() -> *mut c_void;
    pub(crate) fn objc_autoreleasePoolPop(pool: *mut c_void);
}

/// Whether an app opens `<scheme>://` addresses. A nil anywhere is `false`.
pub(crate) fn app_for(scheme: &str) -> bool {
    let Ok(address) = CString::new(format!("{scheme}://")) else {
        return false;
    };
    // SAFETY: the pool is pushed before the first message and popped once, after the only step that makes objects, so
    // nothing made inside outlives it (the answer is a bool). The step holds every pointer only inside itself.
    unsafe {
        let pool = objc_autoreleasePoolPush();
        let found = ask(&address);
        objc_autoreleasePoolPop(pool);
        found
    }
}

/// The messages, between the pool's push and pop.
///
/// # Safety
/// The caller holds an autorelease pool that outlives this call and does not use any object made here after it pops.
unsafe fn ask(address: &CStr) -> bool {
    let (string_class, url_class) = (objc_getClass(NS_STRING.as_ptr()), objc_getClass(NS_URL.as_ptr()));
    let workspace_class = std::ptr::addr_of!(NS_WORKSPACE_CLASS) as Id;
    if string_class.is_null() || url_class.is_null() || workspace_class.is_null() {
        return false;
    }
    // Each pointer has the shape of the message it sends: the class or object, the selector, then its one argument.
    let string_with_utf8: StringWithUtf8 = std::mem::transmute(objc_msgSend as unsafe extern "C-unwind" fn());
    let with_object: WithObject = std::mem::transmute(objc_msgSend as unsafe extern "C-unwind" fn());
    let no_argument: NoArgument = std::mem::transmute(objc_msgSend as unsafe extern "C-unwind" fn());
    let string = string_with_utf8(string_class, sel_registerName(STRING_WITH_UTF8.as_ptr()), address.as_ptr());
    if string.is_null() {
        return false;
    }
    let url = with_object(url_class, sel_registerName(URL_WITH_STRING.as_ptr()), string);
    if url.is_null() {
        return false;
    }
    let workspace = no_argument(workspace_class, sel_registerName(SHARED_WORKSPACE.as_ptr()));
    if workspace.is_null() {
        return false;
    }
    !with_object(workspace, sel_registerName(APP_FOR_URL.as_ptr()), url).is_null()
}
