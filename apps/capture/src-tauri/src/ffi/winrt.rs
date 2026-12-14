//! The Windows launcher call that answers when the launched app is done: `Launcher.LaunchUriForResultsAsync`,
//! made through the Windows Runtime's COM interfaces declared by hand (windows-sys has no WinRT functions).
//! Every interface here is used through its vtable: slot order is the order in the SDK headers named at each
//! IID, after the six slots of IUnknown and IInspectable. Every interface pointer is released when its guard drops
//! and every created string is deleted with `WindowsDeleteString`.
#![allow(dead_code)] // the screenshot's Windows flow calls `launch_for_results`

use std::ffi::c_void;

use windows_sys::core::{GUID, HRESULT, HSTRING, PCWSTR};

#[link(name = "combase", kind = "raw-dylib")]
extern "system" {
    fn RoInitialize(init_type: i32) -> HRESULT;
    fn RoGetActivationFactory(class_id: HSTRING, iid: *const GUID, factory: *mut *mut c_void) -> HRESULT;
    fn WindowsCreateString(source: PCWSTR, length: u32, string: *mut HSTRING) -> HRESULT;
    fn WindowsDeleteString(string: HSTRING) -> HRESULT;
    fn WindowsGetStringRawBuffer(string: HSTRING, length: *mut u32) -> PCWSTR;
}

/// `RO_INIT_MULTITHREADED` (roapi.h).
const RO_INIT_MULTITHREADED: i32 = 1;
/// A thread that already runs in another apartment mode keeps it; WinRT still works there (winerror.h).
const RPC_E_CHANGED_MODE: HRESULT = 0x8001_0106_u32 as HRESULT;
/// `AsyncStatus::Started` (windows.foundation.h); 1 completed, 2 canceled, 3 error.
const ASYNC_STARTED: i32 = 0;
const ASYNC_CANCELED: i32 = 2;
/// `PropertyType::String` (windows.foundation.h); the number kinds are `launched::slot_for`'s.
const PROPERTY_STRING: i32 = 12;

// IIDs, each written once with the header that declares it.
/// IActivationFactory (activation.h / inspectable.h).
const IID_ACTIVATION_FACTORY: GUID = GUID::from_u128(0x00000035_0000_0000_c000_000000000046);
/// IAsyncInfo (windows.foundation.h).
const IID_ASYNC_INFO: GUID = GUID::from_u128(0x00000036_0000_0000_c000_000000000046);
/// IUriRuntimeClassFactory (windows.foundation.h).
const IID_URI_FACTORY: GUID = GUID::from_u128(0x44a9796f_723e_4fdf_a218_033e75b0c084);
/// IPropertyValue (windows.foundation.h).
const IID_PROPERTY_VALUE: GUID = GUID::from_u128(0x4bd682dd_7554_40e9_9a9b_82654ede7e62);
/// ILauncherStatics2 (windows.system.h).
const IID_LAUNCHER_STATICS2: GUID = GUID::from_u128(0x59ba2fbb_24cb_4c02_a4c4_8294569d54f1);
/// ILauncherOptions (windows.system.h).
const IID_LAUNCHER_OPTIONS: GUID = GUID::from_u128(0xbafa21d8_b071_4cd8_853e_341203e557d3);
/// ILauncherOptions2 (windows.system.h).
const IID_LAUNCHER_OPTIONS2: GUID = GUID::from_u128(0x3ba08eb4_6e40_4dce_a1a3_2f53950afb49);
/// IInitializeWithWindow (shobjidl_core.h).
const IID_INITIALIZE_WITH_WINDOW: GUID = GUID::from_u128(0x3e68d4bd_7135_4d10_8018_9fb6d9f33fa1);
/// IIterable<IKeyValuePair<HSTRING, IInspectable*>>, the interface of a ValueSet's pairs (windows.foundation.collections.h;
/// a parameterised interface's IID is the name-based UUID of its signature).
const IID_PAIR_ITERABLE: GUID = GUID::from_u128(0xfe2f3d47_5d47_5499_8374_430c7cda0204);

type Slot = unsafe extern "system" fn(*mut c_void) -> HRESULT;

#[repr(C)]
struct Unknown {
    query_interface: unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
    _add_ref: usize,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
}
#[repr(C)]
struct Inspectable {
    unknown: Unknown,
    _get_iids: usize,
    _get_runtime_class_name: usize,
    _get_trust_level: usize,
}
#[repr(C)]
struct ActivationFactory {
    base: Inspectable,
    activate_instance: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
}
#[repr(C)]
struct UriFactory {
    base: Inspectable,
    create_uri: unsafe extern "system" fn(*mut c_void, HSTRING, *mut *mut c_void) -> HRESULT,
}
#[repr(C)]
struct LauncherStatics2 {
    base: Inspectable,
    launch_uri_for_results_async: unsafe extern "system" fn(*mut c_void, *mut c_void, *mut c_void, *mut *mut c_void) -> HRESULT,
}
#[repr(C)]
struct LauncherOptions2 {
    base: Inspectable,
    _target_application_package_family_name: usize,
    set_target_application_package_family_name: unsafe extern "system" fn(*mut c_void, HSTRING) -> HRESULT,
}
#[repr(C)]
struct InitializeWithWindow {
    unknown: Unknown,
    initialize: unsafe extern "system" fn(*mut c_void, isize) -> HRESULT,
}
#[repr(C)]
struct AsyncInfo {
    base: Inspectable,
    _id: usize,
    status: unsafe extern "system" fn(*mut c_void, *mut i32) -> HRESULT,
    _error_code: usize,
    cancel: Slot,
    _close: usize,
}
#[repr(C)]
struct AsyncOperation {
    base: Inspectable,
    _put_completed: usize,
    _get_completed: usize,
    get_results: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
}
#[repr(C)]
struct LaunchUriResultVtbl {
    base: Inspectable,
    status: unsafe extern "system" fn(*mut c_void, *mut i32) -> HRESULT,
    result: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
}
#[repr(C)]
struct Iterable {
    base: Inspectable,
    first: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
}
#[repr(C)]
struct PairIterator {
    base: Inspectable,
    current: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
    has_current: unsafe extern "system" fn(*mut c_void, *mut u8) -> HRESULT,
    move_next: unsafe extern "system" fn(*mut c_void, *mut u8) -> HRESULT,
}
#[repr(C)]
struct KeyValuePair {
    base: Inspectable,
    key: unsafe extern "system" fn(*mut c_void, *mut HSTRING) -> HRESULT,
    value: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
}
/// Slots 6 to 19 of IPropertyValue in the SDK's order: Type, IsNumericScalar, GetUInt8, GetInt16, GetUInt16, GetInt32,
/// GetUInt32, GetInt64, GetUInt64, GetSingle, GetDouble, GetChar16, GetBoolean, GetString. The three slots never
/// called (IsNumericScalar, GetChar16, GetBoolean) stay place holders.
#[repr(C)]
struct PropertyValue {
    base: Inspectable,
    kind: unsafe extern "system" fn(*mut c_void, *mut i32) -> HRESULT,
    _is_numeric_scalar: usize,
    get_u8: unsafe extern "system" fn(*mut c_void, *mut u8) -> HRESULT,
    get_i16: unsafe extern "system" fn(*mut c_void, *mut i16) -> HRESULT,
    get_u16: unsafe extern "system" fn(*mut c_void, *mut u16) -> HRESULT,
    get_i32: unsafe extern "system" fn(*mut c_void, *mut i32) -> HRESULT,
    get_u32: unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT,
    get_i64: unsafe extern "system" fn(*mut c_void, *mut i64) -> HRESULT,
    get_u64: unsafe extern "system" fn(*mut c_void, *mut u64) -> HRESULT,
    get_single: unsafe extern "system" fn(*mut c_void, *mut f32) -> HRESULT,
    get_double: unsafe extern "system" fn(*mut c_void, *mut f64) -> HRESULT,
    _get_char16: usize,
    _get_boolean: usize,
    get_string: unsafe extern "system" fn(*mut c_void, *mut HSTRING) -> HRESULT,
}

/// The method table behind a COM interface pointer.
unsafe fn vtable<'a, T>(p: *mut c_void) -> &'a T {
    &**(p as *const *const T)
}

fn check(hr: HRESULT) -> Result<(), HRESULT> {
    if hr < 0 {
        Err(hr)
    } else {
        Ok(())
    }
}

/// One owned interface pointer: released when dropped.
struct Iface(*mut c_void);

impl Iface {
    fn is_null(&self) -> bool {
        self.0.is_null()
    }
    fn query(&self, iid: &GUID) -> Result<Iface, HRESULT> {
        let mut out = std::ptr::null_mut();
        // SAFETY: `self.0` is a live interface pointer; `out` receives an owned pointer on success.
        check(unsafe { (vtable::<Unknown>(self.0).query_interface)(self.0, iid, &mut out) })?;
        Ok(Iface(out))
    }
}

impl Drop for Iface {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: the pointer is owned by this guard and released once.
            unsafe { (vtable::<Unknown>(self.0).release)(self.0) };
        }
    }
}

/// One owned HSTRING: deleted when dropped.
struct Hs(HSTRING);

impl Hs {
    fn new(text: &str) -> Result<Hs, HRESULT> {
        let wide: Vec<u16> = text.encode_utf16().collect();
        let mut handle: HSTRING = std::ptr::null_mut();
        // SAFETY: `wide` outlives the call, which copies it.
        check(unsafe { WindowsCreateString(wide.as_ptr(), wide.len() as u32, &mut handle) })?;
        Ok(Hs(handle))
    }
    fn text(&self) -> String {
        let mut len = 0u32;
        // SAFETY: the buffer belongs to the live HSTRING and is read before it is deleted.
        let raw = unsafe { WindowsGetStringRawBuffer(self.0, &mut len) };
        if raw.is_null() || len == 0 {
            return String::new();
        }
        String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(raw, len as usize) })
    }
}

impl Drop for Hs {
    fn drop(&mut self) {
        // SAFETY: the handle is owned here and deleted once (a null handle is the empty string).
        unsafe { WindowsDeleteString(self.0) };
    }
}

/// The activation factory of a runtime class, as the interface `iid`.
fn factory(class: &str, iid: &GUID) -> Result<Iface, HRESULT> {
    let name = Hs::new(class)?;
    let mut out = std::ptr::null_mut();
    // SAFETY: `name` and `iid` outlive the call; `out` receives an owned pointer on success.
    check(unsafe { RoGetActivationFactory(name.0, iid, &mut out) })?;
    Ok(Iface(out))
}

mod launch;
#[allow(unused_imports)] // the screenshot's Windows flow is the caller
pub(crate) use launch::launch_for_results;
