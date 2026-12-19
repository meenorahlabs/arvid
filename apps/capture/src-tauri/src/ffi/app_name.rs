//! What a process is, for the meeting-detection card: the path of a program from its process id (libproc) and the id
//! and names in an app bundle's Info.plist (Core Foundation), declared by hand like the other `ffi/` files. It decides
//! nothing; `detect/names.rs` does.
//!
//! Safety rules. Every call that can come back empty is checked before its answer is used. A value from the Info.plist
//! is used only when it is text and not empty; any other kind of value reads as `NotText`. Every object a Create call
//! makes is held by one `Owned` and released once, in its drop, on every path; the two Get calls' answers are borrowed
//! and never released (Core Foundation's Get rule). Nothing here can panic: the process id goes through `try_from` and
//! every step is an `Option`. The caller runs this on the poller's own thread with no lock held.

use std::ffi::{c_char, c_void};

use crate::detect::names::{BundleRead, InfoText};

pub(crate) type CFTypeRef = *const c_void;
pub(crate) type CFIndex = isize;
pub(crate) type CFTypeID = usize;
/// `kCFStringEncodingUTF8`.
pub(crate) const UTF8: u32 = 0x0800_0100;
/// `PROC_PIDPATHINFO_MAXSIZE`.
pub(crate) const PATH_MAX_SIZE: usize = 4096;

extern "C" {
    /// libproc, in libSystem.
    pub(crate) fn proc_pidpath(pid: i32, buffer: *mut c_void, buffersize: u32) -> i32;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    pub(crate) fn CFURLCreateFromFileSystemRepresentation(allocator: CFTypeRef, buffer: *const u8, length: CFIndex, is_directory: u8) -> CFTypeRef;
    pub(crate) fn CFBundleCreate(allocator: CFTypeRef, bundle_url: CFTypeRef) -> CFTypeRef;
    pub(crate) fn CFBundleGetIdentifier(bundle: CFTypeRef) -> CFTypeRef;
    pub(crate) fn CFBundleGetValueForInfoDictionaryKey(bundle: CFTypeRef, key: CFTypeRef) -> CFTypeRef;
    pub(crate) fn CFStringCreateWithBytes(allocator: CFTypeRef, bytes: *const u8, num_bytes: CFIndex, encoding: u32, is_external: u8) -> CFTypeRef;
    pub(crate) fn CFStringGetTypeID() -> CFTypeID;
    pub(crate) fn CFGetTypeID(cf: CFTypeRef) -> CFTypeID;
    pub(crate) fn CFStringGetLength(s: CFTypeRef) -> CFIndex;
    pub(crate) fn CFStringGetMaximumSizeForEncoding(length: CFIndex, encoding: u32) -> CFIndex;
    pub(crate) fn CFStringGetCString(s: CFTypeRef, buffer: *mut c_char, buffer_size: CFIndex, encoding: u32) -> u8;
    pub(crate) fn CFRelease(cf: CFTypeRef);
}

/// An object this file created. Its drop is the file's only release.
struct Owned(CFTypeRef);

impl Owned {
    fn new(cf: CFTypeRef) -> Option<Owned> {
        if cf.is_null() {
            None
        } else {
            Some(Owned(cf))
        }
    }
}

impl Drop for Owned {
    fn drop(&mut self) {
        unsafe { CFRelease(self.0) }
    }
}

/// The app folder's bundle; the address made on the way is released once the bundle holds it.
fn open(app: &str) -> Option<Owned> {
    let length = CFIndex::try_from(app.len()).ok()?;
    let url = unsafe { Owned::new(CFURLCreateFromFileSystemRepresentation(std::ptr::null(), app.as_ptr(), length, 1)) }?;
    unsafe { Owned::new(CFBundleCreate(std::ptr::null(), url.0)) }
}

/// A borrowed value as text: none when it is not a string or its text cannot be copied as UTF-8.
fn text_of(value: CFTypeRef) -> Option<String> {
    if value.is_null() || unsafe { CFGetTypeID(value) != CFStringGetTypeID() } {
        return None;
    }
    let length = unsafe { CFStringGetLength(value) };
    let room = unsafe { CFStringGetMaximumSizeForEncoding(length, UTF8) };
    if length < 0 || room < 0 {
        return None;
    }
    let mut buffer = vec![0u8; usize::try_from(room).ok()?.checked_add(1)?];
    let size = CFIndex::try_from(buffer.len()).ok()?;
    if unsafe { CFStringGetCString(value, buffer.as_mut_ptr() as *mut c_char, size, UTF8) } == 0 {
        return None;
    }
    let end = buffer.iter().position(|b| *b == 0).unwrap_or(buffer.len());
    String::from_utf8(buffer[..end].to_vec()).ok()
}

fn info(bundle: &Owned, key: &str) -> InfoText {
    let Ok(length) = CFIndex::try_from(key.len()) else { return InfoText::Missing };
    let Some(name) = (unsafe { Owned::new(CFStringCreateWithBytes(std::ptr::null(), key.as_ptr(), length, UTF8, 0)) }) else { return InfoText::Missing };
    let value = unsafe { CFBundleGetValueForInfoDictionaryKey(bundle.0, name.0) };
    if value.is_null() {
        return InfoText::Missing;
    }
    match text_of(value) {
        Some(text) => InfoText::Text(text),
        None => InfoText::NotText,
    }
}

/// The program's path from its process id; none when the id does not fit, the process is gone or the system refuses.
pub(crate) fn program_path(pid: u32) -> Option<String> {
    let pid = i32::try_from(pid).ok()?;
    let mut buffer = vec![0u8; PATH_MAX_SIZE];
    let written = unsafe { proc_pidpath(pid, buffer.as_mut_ptr() as *mut c_void, PATH_MAX_SIZE as u32) };
    let written = usize::try_from(written).ok().filter(|n| *n > 0)?;
    String::from_utf8(buffer.get(..written)?.to_vec()).ok()
}

/// An app folder's bundle id (text, not empty) and its two names; none when there is no bundle or no usable id.
pub(crate) fn read_bundle(app: &str) -> Option<BundleRead> {
    let bundle = open(app)?;
    let id = text_of(unsafe { CFBundleGetIdentifier(bundle.0) }).filter(|id| !id.is_empty())?;
    Some(BundleRead { id, display_name: info(&bundle, "CFBundleDisplayName"), name: info(&bundle, "CFBundleName") })
}

/// One Info.plist value of an app folder; none when there is no bundle. Only the real-call tests ask for a key.
#[allow(dead_code)]
pub(crate) fn read_info(app: &str, key: &str) -> Option<InfoText> {
    let bundle = open(app)?;
    Some(info(&bundle, key))
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::ffi::{c_char, c_void};
    use std::path::Path;

    use super::*;
    use crate::detect::names::{app_name, app_of, outer_app, BundleRead, InfoText, Lookup};

    const CALCULATOR: &str = "/System/Applications/Calculator.app";
    const NOWHERE: &str = "/Applications/Arvid Test No Such App.app";
    /// A home folder for the lookup; no test here reads anything under it.
    fn home() -> Option<&'static Path> {
        Some(Path::new("/Users/me"))
    }

    /// Each hand-declared call is linked (its address is taken) and has the shape written here, so a wrong declaration
    /// does not compile. Nothing is called.
    #[test]
    fn the_system_calls_are_linked_with_the_shapes_declared_here() {
        let pidpath: unsafe extern "C" fn(i32, *mut c_void, u32) -> i32 = proc_pidpath;
        let url: unsafe extern "C" fn(CFTypeRef, *const u8, CFIndex, u8) -> CFTypeRef = CFURLCreateFromFileSystemRepresentation;
        let bundle: unsafe extern "C" fn(CFTypeRef, CFTypeRef) -> CFTypeRef = CFBundleCreate;
        let id: unsafe extern "C" fn(CFTypeRef) -> CFTypeRef = CFBundleGetIdentifier;
        let value: unsafe extern "C" fn(CFTypeRef, CFTypeRef) -> CFTypeRef = CFBundleGetValueForInfoDictionaryKey;
        let key: unsafe extern "C" fn(CFTypeRef, *const u8, CFIndex, u32, u8) -> CFTypeRef = CFStringCreateWithBytes;
        let string_type: unsafe extern "C" fn() -> CFTypeID = CFStringGetTypeID;
        let type_of: unsafe extern "C" fn(CFTypeRef) -> CFTypeID = CFGetTypeID;
        let length: unsafe extern "C" fn(CFTypeRef) -> CFIndex = CFStringGetLength;
        let room: unsafe extern "C" fn(CFIndex, u32) -> CFIndex = CFStringGetMaximumSizeForEncoding;
        let copy: unsafe extern "C" fn(CFTypeRef, *mut c_char, CFIndex, u32) -> u8 = CFStringGetCString;
        let release: unsafe extern "C" fn(CFTypeRef) = CFRelease;
        for address in [
            pidpath as usize, url as usize, bundle as usize, id as usize, value as usize, key as usize,
            string_type as usize, type_of as usize, length as usize, room as usize, copy as usize, release as usize,
        ] {
            assert_ne!(std::hint::black_box(address), 0);
        }
        assert_eq!(UTF8, 0x0800_0100, "kCFStringEncodingUTF8");
        assert_eq!(PATH_MAX_SIZE, 4096, "PROC_PIDPATHINFO_MAXSIZE");
        let _: fn(u32) -> Option<String> = program_path;
        let _: fn(&str) -> Option<BundleRead> = read_bundle;
        let _: fn(&str, &str) -> Option<InfoText> = read_info;
    }

    #[test]
    fn the_test_program_s_own_process_has_a_path_and_no_app() {
        let own = program_path(std::process::id()).expect("this process's own path");
        assert!(own.starts_with('/'), "{own}");
        assert_eq!(outer_app(&own), None, "a test program is a command-line program: {own}");
        assert_eq!(app_of(std::process::id(), home()), Lookup::NoApp);
    }

    #[test]
    fn a_process_id_that_does_not_exist_is_unreadable_and_nothing_breaks() {
        for pid in [i32::MAX as u32, u32::MAX] {
            assert_eq!(program_path(pid), None, "{pid}");
            assert_eq!(app_of(pid, home()), Lookup::Unreadable, "{pid}");
        }
    }

    #[test]
    fn calculator_gives_its_id_and_a_name() {
        let b = read_bundle(CALCULATOR).expect("Calculator's bundle");
        assert_eq!(b.id, "com.apple.calculator");
        let name = app_name(b.display_name, b.name, CALCULATOR).expect("Calculator's name");
        assert!(!name.trim().is_empty());
        assert_eq!(read_info(CALCULATOR, "CFBundleIdentifier"), Some(InfoText::Text("com.apple.calculator".into())));
    }

    #[test]
    fn a_value_that_is_not_text_reads_as_not_text_and_a_key_that_is_not_there_as_missing() {
        assert_eq!(read_info(CALCULATOR, "CFBundleSupportedPlatforms"), Some(InfoText::NotText), "a list");
        assert_eq!(read_info(CALCULATOR, "ArvidNoSuchKey"), Some(InfoText::Missing));
    }

    #[test]
    fn a_folder_that_is_not_an_app_and_a_path_that_does_not_exist_give_nothing() {
        assert_eq!(read_bundle("/usr/bin"), None, "a folder with no bundle id");
        assert_eq!(read_bundle(NOWHERE), None);
        assert_eq!(read_info(NOWHERE, "CFBundleName"), None);
    }

    /// Core Foundation's rules by the code's shape: what a Create call makes is owned and released once, in the owner's
    /// drop; what a Get call answers is borrowed and never released.
    #[test]
    fn every_object_this_file_makes_is_released_once_by_its_owner_and_nothing_else_is() {
        let own = include_str!("app_name.rs");
        let code = own.split("#[cfg(all(test, target_os = \"macos\"))]").next().unwrap();
        assert_eq!(code.matches("CFRelease(").count(), 2, "declared once, called once");
        let drop = &code[code.find("impl Drop for Owned").expect("the owner's drop")..];
        assert!(drop[..drop.find("\n}\n").expect("the drop's end")].contains("CFRelease("), "the release is in the drop");
        for create in ["CFURLCreateFromFileSystemRepresentation(", "CFBundleCreate(", "CFStringCreateWithBytes("] {
            assert_eq!(code.matches(create).count(), 2, "{create} declared once and called once");
            assert_eq!(code.matches(&format!("Owned::new({create}")).count(), 1, "{create}'s answer goes straight to its owner");
        }
        for get in ["CFBundleGetIdentifier(", "CFBundleGetValueForInfoDictionaryKey("] {
            assert!(!code.contains(&format!("Owned::new({get}")), "{get} answers a borrowed object (the Get rule)");
        }
    }
}
