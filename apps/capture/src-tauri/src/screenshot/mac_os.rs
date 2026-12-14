//! The real Screen Recording permission, over CoreGraphics.

use super::mac::Permission;
use crate::ffi::coregraphics;

pub(crate) struct CoreGraphicsPermission;

impl Permission for CoreGraphicsPermission {
    fn preflight(&self) -> bool {
        coregraphics::preflight()
    }
    fn request(&self) -> bool {
        coregraphics::request()
    }
}
