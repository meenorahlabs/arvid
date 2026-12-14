//! The screenshot shortcut: one fixed key, held with the operating system by hand (Carbon on the Mac, `RegisterHotKey`
//! on a message thread of its own on Windows, no crate) only while a meeting runs. Main asks for it when the meeting goes live (`hotkey_register`) and lets it go when the
//! meeting ends (`hotkey_unregister`); `HotkeyState` holds at most one registration, however often it is asked. A press
//! tells main only (`hotkey:screenshot`), and main takes the screenshot through the buttons' own command.
//!
//! The system sits behind small seams (`Registrar` for the state, `Carbon` for the Mac, `WinOs` for Windows), so every
//! rule is a unit test with a fake system. The real calls are in `mac_os.rs` and `win_os.rs`.

mod command;
#[cfg(any(target_os = "macos", test))]
mod mac;
#[cfg(target_os = "macos")]
mod mac_os;
mod state;
#[cfg(any(windows, test))]
mod win;
#[cfg(windows)]
mod win_os;

pub use command::*;
#[cfg(any(target_os = "macos", test))]
#[allow(unused_imports)]
pub(crate) use mac::{Carbon, MacRegistrar, EXCLUSIVE};
#[allow(unused_imports)]
pub(crate) use state::{Held, OnPress, Refused, Registrar, Registration};
pub use state::HotkeyState;
#[cfg(any(windows, test))]
#[allow(unused_imports)]
pub(crate) use win::{WinMessage, WinOs, WinRegistrar, START_LIMIT, STOP_LIMIT};

/// The event a press sends to main's webview.
pub(crate) const PRESS_EVENT: &str = "hotkey:screenshot";

/// A key the system can register: its code, its modifier bits and how it is shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Key {
    pub code: u32,
    pub modifiers: u32,
    pub label: &'static str,
}

/// Shift-Command-2: `kVK_ANSI_2`, `cmdKey | shiftKey`.
pub(crate) const MAC_KEY: Key = Key { code: 0x13, modifiers: 0x0300, label: "⇧⌘2" };
/// Ctrl+Shift+2: `VK_2`, `MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT`. Never a Windows-key combination: Windows keeps
/// those for itself.
pub(crate) const WINDOWS_KEY: Key = Key { code: 0x32, modifiers: 0x4006, label: "Ctrl+Shift+2" };
/// The id of Arvid's one hotkey (Windows takes 0 to 0xBFFF; the Mac's `EventHotKeyID.id` is the same number).
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub(crate) const HOTKEY_ID: i32 = 1;
/// The Mac's four-character code for who registered the key.
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub(crate) const MAC_SIGNATURE: u32 = u32::from_be_bytes(*b"ARVD");

/// The key this computer registers.
pub(crate) fn platform_key() -> Key {
    if cfg!(target_os = "macos") {
        MAC_KEY
    } else {
        WINDOWS_KEY
    }
}
