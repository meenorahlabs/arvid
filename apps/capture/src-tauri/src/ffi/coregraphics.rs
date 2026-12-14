//! CoreGraphics' two Screen Recording functions (macOS 10.15 and later).
#![allow(dead_code)] // the screenshot's permission check calls the two wrappers below

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    pub(crate) fn CGPreflightScreenCaptureAccess() -> bool;
    pub(crate) fn CGRequestScreenCaptureAccess() -> bool;
}

/// Whether this app may record the screen right now. Never asks and never shows a dialog.
pub(crate) fn preflight() -> bool {
    // SAFETY: no arguments, no pointers; the function only reads the system's permission table.
    unsafe { CGPreflightScreenCaptureAccess() }
}

/// Asks the system for the permission: it may show its own dialog, or none. The answer is not a grant (the system
/// answers `false` while it waits for the person), so callers check `preflight` for the truth.
pub(crate) fn request() -> bool {
    // SAFETY: no arguments, no pointers.
    unsafe { CGRequestScreenCaptureAccess() }
}
