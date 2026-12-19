//! The operating-system calls the screenshot, the shortcut and the check for an installed assistant need, declared by
//! hand: no new crate, no change to `Cargo.lock` (the chain's guard compares the lock with the branch point). These
//! tests pin the one `windows-sys` line, the crates the manifest names, and, on the Mac, that every CoreGraphics,
//! Carbon, AppKit and Objective-C runtime function declared in `ffi/` is linked: each one's address is taken, so the
//! test binary does not link without its
//! library, and the signatures are written out here so a wrong declaration does not compile. None of them is called:
//! nothing here asks for the screen, registers a key, moves a window or shows a dialog. The Windows declarations are
//! compiled and linked by the Windows builds. Wired from `lib.rs` as `#[cfg(test)] mod ffi_tests;`.

/// The manifest of this crate, as the build reads it.
const MANIFEST: &str = include_str!("../Cargo.toml");

/// The table headers that hold dependencies, and the names each one lists.
fn dependency_names() -> Vec<(String, Vec<String>)> {
    let mut tables: Vec<(String, Vec<String>)> = vec![];
    for line in MANIFEST.lines() {
        let t = line.trim();
        if t.starts_with('[') {
            if t.ends_with("dependencies]") {
                tables.push((t.to_string(), vec![]));
            } else {
                tables.push((String::new(), vec![]));
            }
            continue;
        }
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if let Some((table, names)) = tables.last_mut() {
            if !table.is_empty() {
                if let Some((name, _)) = t.split_once('=') {
                    names.push(name.trim().to_string());
                }
            }
        }
    }
    tables.retain(|(t, _)| !t.is_empty());
    tables
}

#[test]
fn the_windows_sys_line_keeps_the_lock_s_version_and_names_exactly_the_features_in_use() {
    let lines: Vec<&str> = MANIFEST.lines().filter(|l| l.trim_start().starts_with("windows-sys")).collect();
    assert_eq!(lines.len(), 1, "one windows-sys line: {lines:?}");
    assert_eq!(
        lines[0].trim(),
        r#"windows-sys = { version = "0.61.2", features = ["Win32_Foundation", "Win32_Security_Cryptography", "Win32_System_DataExchange", "Win32_System_Threading", "Win32_UI_Input_KeyboardAndMouse", "Win32_UI_WindowsAndMessaging"] }"#,
        "a feature is not written to Cargo.lock; another version or a crate would be"
    );
}

/// The crates the manifest names, so that a new one is a decision: a direct dependency changes the root lock, and any
/// change there releases Lytta too. The two link plugins are the team link's (`team/link_open.rs`).
#[test]
fn the_manifest_names_today_s_crates_and_no_other() {
    let want: Vec<(String, Vec<String>)> = [
        ("[build-dependencies]", vec!["tauri-build"]),
        (
            "[dependencies]",
            vec![
                "tauri", "tauri-plugin-opener", "serde", "serde_json", "tauri-plugin-http", "tauri-plugin-store", "tauri-plugin-fs",
                "tauri-plugin-clipboard-manager", "tauri-plugin-updater", "tauri-plugin-deep-link", "tauri-plugin-single-instance",
                "sha2", "base64", "getrandom", "tokio-tungstenite", "rustls",
                "rustls-native-certs", "futures-util", "tokio", "md-5", "chrono", "tokio-util", "reqwest", "image", "capture-core",
            ],
        ),
        ("[target.'cfg(target_os = \"macos\")'.dependencies]", vec!["tauri-nspanel", "security-framework"]),
        ("[target.'cfg(windows)'.dependencies]", vec!["windows-sys"]),
        ("[dev-dependencies]", vec!["tempfile", "tokio"]),
    ]
    .into_iter()
    .map(|(t, n)| (t.to_string(), n.into_iter().map(String::from).collect()))
    .collect();
    assert_eq!(dependency_names(), want);
}

#[cfg(target_os = "macos")]
#[test]
fn coregraphics_s_two_screen_recording_functions_are_linked_and_none_is_called() {
    use crate::ffi::coregraphics;
    let preflight: unsafe extern "C" fn() -> bool = coregraphics::CGPreflightScreenCaptureAccess;
    let request: unsafe extern "C" fn() -> bool = coregraphics::CGRequestScreenCaptureAccess;
    for f in [preflight, request] {
        assert_ne!(std::hint::black_box(f as usize), 0);
    }
    // The safe wrappers the screenshot calls, with the shapes it uses.
    let _: fn() -> bool = coregraphics::preflight;
    let _: fn() -> bool = coregraphics::request;
}

#[cfg(target_os = "macos")]
#[test]
fn carbon_s_hotkey_functions_are_linked_with_their_signatures_and_none_is_called() {
    use std::ffi::c_void;

    use crate::ffi::carbon::*;
    let register: unsafe extern "C" fn(u32, u32, EventHotKeyID, EventTargetRef, u32, *mut EventHotKeyRef) -> OSStatus = RegisterEventHotKey;
    let unregister: unsafe extern "C" fn(EventHotKeyRef) -> OSStatus = UnregisterEventHotKey;
    let target: unsafe extern "C" fn() -> EventTargetRef = GetApplicationEventTarget;
    let install: unsafe extern "C" fn(EventTargetRef, EventHandlerUPP, usize, *const EventTypeSpec, *mut c_void, *mut EventHandlerRef) -> OSStatus = InstallEventHandler;
    let remove: unsafe extern "C" fn(EventHandlerRef) -> OSStatus = RemoveEventHandler;
    let parameter: unsafe extern "C" fn(EventRef, u32, u32, *mut u32, usize, *mut usize, *mut c_void) -> OSStatus = GetEventParameter;
    for address in [register as usize, unregister as usize, target as usize, install as usize, remove as usize, parameter as usize] {
        assert_ne!(std::hint::black_box(address), 0);
    }
    // The two plain structs Carbon reads, laid out as C lays them out.
    assert_eq!(std::mem::size_of::<EventHotKeyID>(), 8);
    assert_eq!(std::mem::size_of::<EventTypeSpec>(), 8);
    let _ = EventHotKeyID { signature: u32::from_be_bytes(*b"ARVD"), id: 1 };
    let _ = EventTypeSpec { event_class: u32::from_be_bytes(*b"keyb"), event_kind: 5 };
}

/// The two AppKit messages the screenshot sends to main's window by hand (`ffi/appkit.rs`, the system's `libobjc`).
/// `objc_msgSend` is a trampoline, declared without arguments and only ever called through a pointer of the message's
/// own shape, never as a variadic function (on Apple silicon a variadic call passes its arguments elsewhere):
/// `orderFront:` takes the sender (nil) and answers nothing; `isOnActiveSpace` takes nothing and answers a `BOOL`, which
/// is a C `bool` on Apple silicon and a signed char on Intel. A message can raise an Objective-C exception, so the send
/// and both shapes are `"C-unwind"` (an unwind through a `"C"` pointer is undefined behaviour); `sel_registerName`
/// raises nothing and stays `"C"`. Each shape is pinned here exactly, so another one does not compile.
#[cfg(target_os = "macos")]
#[test]
fn the_objective_c_runtime_s_two_functions_are_linked_and_each_message_has_its_own_shape() {
    use std::ffi::{c_char, c_void};

    use crate::ffi::appkit;
    let register: unsafe extern "C" fn(*const c_char) -> appkit::Sel = appkit::sel_registerName;
    let send: unsafe extern "C-unwind" fn() = appkit::objc_msgSend;
    for address in [register as usize, send as usize] {
        assert_ne!(std::hint::black_box(address), 0);
    }
    // An object and a selector are plain pointers; the window is Tauri's own `ns_window()`.
    let _: appkit::Id = std::ptr::null_mut::<c_void>();
    let _: appkit::Sel = std::ptr::null::<c_void>();
    let _: fn(appkit::OrderFront) -> unsafe extern "C-unwind" fn(*mut c_void, *const c_void, *mut c_void) = |f| f;
    #[cfg(target_arch = "aarch64")]
    let _: fn(appkit::IsOnActiveSpace) -> unsafe extern "C-unwind" fn(*mut c_void, *const c_void) -> bool = |f| f;
    #[cfg(not(target_arch = "aarch64"))]
    let _: fn(appkit::IsOnActiveSpace) -> unsafe extern "C-unwind" fn(*mut c_void, *const c_void) -> i8 = |f| f;
    assert_eq!(appkit::ORDER_FRONT, c"orderFront:");
    assert_eq!(appkit::IS_ON_ACTIVE_SPACE, c"isOnActiveSpace");
    // The two wrappers `panel.rs` calls with main's window, on the main thread.
    let _: unsafe fn(appkit::Id) = appkit::order_front;
    let _: unsafe fn(appkit::Id) -> bool = appkit::is_on_active_space;
}

/// AVFoundation's microphone state (`ffi/avfoundation.rs`): `objc_getClass` and the framework's `AVMediaTypeAudio` are
/// linked, and the class message has its own shape (one object, an `NSInteger` back). Reading the state asks nothing.
#[cfg(target_os = "macos")]
#[test]
fn avfoundation_s_microphone_state_is_linked_with_its_shape() {
    use std::ffi::{c_char, c_void};

    use crate::ffi::avfoundation;
    let class: unsafe extern "C" fn(*const c_char) -> *mut c_void = avfoundation::objc_getClass;
    assert_ne!(std::hint::black_box(class as usize), 0);
    // SAFETY: only the constant's address is taken; it is a framework global.
    let constant = unsafe { std::ptr::addr_of!(avfoundation::AVMediaTypeAudio) };
    assert!(!constant.is_null());
    let _: fn(avfoundation::AuthorizationStatus) -> unsafe extern "C-unwind" fn(*mut c_void, *const c_void, *mut c_void) -> isize = |f| f;
    assert_eq!(avfoundation::CAPTURE_DEVICE, c"AVCaptureDevice");
    assert_eq!(avfoundation::AUTHORIZATION_STATUS, c"authorizationStatusForMediaType:");
    assert!(matches!(avfoundation::microphone_status(), Some(0..=3)));
}

/// The clipboard plugin's image read, from Rust (the webview gets no clipboard-read grant): it compiles with the
/// plugin's features as they are, so the Windows capture needs nothing more from the manifest.
#[test]
fn the_clipboard_image_is_read_through_the_plugin_already_loaded() {
    let _: fn(&tauri::AppHandle) -> Result<crate::ffi::clipboard::Pixels, String> = crate::ffi::clipboard::image;
    let p = crate::ffi::clipboard::Pixels { rgba: vec![0; 8], width: 2, height: 1 };
    assert_eq!((p.rgba.len(), p.width, p.height), (8, 2, 1));
}

/// The installed-assistant check on the Mac (`ffi/link_app.rs`): AppKit linked by its own line, with `NSWorkspace`'s
/// class object taken from it; the autorelease pool's two functions from the Objective-C runtime; each message with its
/// own shape. Nothing is sent here: the real check runs in `assistant_link_tests`.
#[cfg(target_os = "macos")]
#[test]
fn appkit_s_workspace_check_is_linked_with_its_pool_and_each_message_has_its_own_shape() {
    use std::ffi::{c_char, c_void};

    use crate::ffi::link_app;
    let push: unsafe extern "C" fn() -> *mut c_void = link_app::objc_autoreleasePoolPush;
    let pop: unsafe extern "C" fn(*mut c_void) = link_app::objc_autoreleasePoolPop;
    for address in [push as usize, pop as usize] {
        assert_ne!(std::hint::black_box(address), 0);
    }
    let class = std::ptr::addr_of!(link_app::NS_WORKSPACE_CLASS);
    assert!(!std::hint::black_box(class).is_null(), "NSWorkspace's class object comes from AppKit");
    let _: fn(link_app::StringWithUtf8) -> unsafe extern "C-unwind" fn(*mut c_void, *const c_void, *const c_char) -> *mut c_void = |f| f;
    let _: fn(link_app::WithObject) -> unsafe extern "C-unwind" fn(*mut c_void, *const c_void, *mut c_void) -> *mut c_void = |f| f;
    let _: fn(link_app::NoArgument) -> unsafe extern "C-unwind" fn(*mut c_void, *const c_void) -> *mut c_void = |f| f;
    assert_eq!(link_app::NS_STRING, c"NSString");
    assert_eq!(link_app::NS_URL, c"NSURL");
    assert_eq!(link_app::STRING_WITH_UTF8, c"stringWithUTF8String:");
    assert_eq!(link_app::URL_WITH_STRING, c"URLWithString:");
    assert_eq!(link_app::SHARED_WORKSPACE, c"sharedWorkspace");
    assert_eq!(link_app::APP_FOR_URL, c"URLForApplicationToOpenURL:");
    let own = include_str!("ffi/link_app.rs");
    assert_eq!(own.matches("#[link(name = \"AppKit\", kind = \"framework\")]").count(), 1, "AppKit is linked by its own line");
    assert_eq!(own.matches("objc_autoreleasePoolPop(").count(), 2, "the pool is popped in one place: its declaration and one call");
    let push_call = own.find("objc_autoreleasePoolPush();").expect("the push call");
    let pop_call = own.rfind("objc_autoreleasePoolPop(pool);").expect("the pop call");
    let between = &own[push_call..pop_call];
    assert!(!between.contains("return") && !between.contains('?'), "nothing between the pool's push and its pop leaves early: {between:?}");
    let _: fn(&str) -> bool = link_app::app_for;
}
