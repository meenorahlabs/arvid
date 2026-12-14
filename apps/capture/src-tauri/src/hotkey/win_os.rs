//! The real Win32 calls behind `WinOs`. Compiled on Windows only; `win.rs` holds every rule.

use std::ptr::null_mut;

use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_HOTKEY, WM_QUIT,
};

use super::win::{WinMessage, WinOs};

#[derive(Clone, Copy)]
pub(crate) struct SystemWinOs;

impl WinOs for SystemWinOs {
    fn prepare_queue(&self) {
        // Any peek creates the calling thread's message queue.
        let mut msg = MSG::default();
        unsafe { PeekMessageW(&mut msg, null_mut(), 0, 0, PM_NOREMOVE) };
    }

    fn thread_id(&self) -> u32 {
        unsafe { GetCurrentThreadId() }
    }

    fn register(&self, id: i32, modifiers: u32, vk: u32) -> bool {
        unsafe { RegisterHotKey(null_mut(), id, modifiers, vk) != 0 }
    }

    fn unregister(&self, id: i32) {
        unsafe { UnregisterHotKey(null_mut(), id) };
    }

    fn next_message(&self) -> WinMessage {
        let mut msg = MSG::default();
        match unsafe { GetMessageW(&mut msg, null_mut(), 0, 0) } {
            -1 => WinMessage::Failed,
            0 => WinMessage::Quit,
            _ if msg.message == WM_HOTKEY => WinMessage::Hotkey(msg.wParam as i32),
            _ => WinMessage::Other,
        }
    }

    fn post_quit(&self, thread_id: u32) -> bool {
        unsafe { PostThreadMessageW(thread_id, WM_QUIT, 0, 0) != 0 }
    }
}
