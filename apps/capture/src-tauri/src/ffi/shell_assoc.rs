//! Whether an app opens a link scheme on Windows: `AssocQueryStringW` in `shlwapi.dll`, declared by hand (the
//! `Win32_UI_Shell` feature is not on the `windows-sys` line) and linked as `raw-dylib`, so no import library is needed.
//!
//! It asks for the app's friendly name or its application id, never for the program path or the command line (a
//! Store-packaged app has neither there), and it never passes a NULL output buffer (a NULL buffer answers `S_FALSE`
//! with a size, which is not a name). The ask is made on the calling thread as it is, without starting COM: nothing
//! documented for the call asks for it.

use windows_sys::core::{HRESULT, PCWSTR, PWSTR};

#[link(name = "shlwapi", kind = "raw-dylib")]
extern "system" {
    pub(crate) fn AssocQueryStringW(flags: u32, str: i32, pszassoc: PCWSTR, pszextra: PCWSTR, pszout: PWSTR, pcchout: *mut u32) -> HRESULT;
}

/// `ASSOCF_IS_PROTOCOL` (shlwapi.h): the string asked about is a URL protocol, not a file extension.
pub(crate) const ASSOCF_IS_PROTOCOL: u32 = 0x1000;
/// `ASSOCSTR_FRIENDLYAPPNAME` (shlwapi.h).
pub(crate) const ASSOCSTR_FRIENDLYAPPNAME: i32 = 4;
/// `ASSOCSTR_APPID` (shlwapi.h).
pub(crate) const ASSOCSTR_APPID: i32 = 21;
/// The output buffer's size in UTF-16 units.
const BUFFER_UNITS: usize = 260;

/// One ask for `what` about the protocol `scheme`: the `HRESULT` and the units before the first 0 (empty when the call
/// failed). No other flag, no retry.
pub(crate) fn query(scheme: &str, what: i32) -> (i32, Vec<u16>) {
    let wide: Vec<u16> = scheme.encode_utf16().chain(std::iter::once(0)).collect();
    let mut buffer = vec![0u16; BUFFER_UNITS];
    let mut units = BUFFER_UNITS as u32;
    // SAFETY: `wide` is NUL-ended and alive for the call; `buffer` holds `units` UTF-16 units and `units` says so (units,
    // never bytes); `pszextra` is NULL, which the call allows; `units` is a valid pointer the call writes through.
    let hr = unsafe { AssocQueryStringW(ASSOCF_IS_PROTOCOL, what, wide.as_ptr(), std::ptr::null(), buffer.as_mut_ptr(), &mut units) };
    if hr != 0 {
        return (hr, Vec::new());
    }
    let end = buffer.iter().position(|&unit| unit == 0).unwrap_or(buffer.len());
    buffer.truncate(end);
    (hr, buffer)
}
