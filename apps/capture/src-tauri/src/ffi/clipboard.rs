//! The system clipboard as the screenshot reads it: a picture through the clipboard plugin already loaded (read in
//! Rust, so the webview needs no clipboard grant), and on Windows the clipboard's change counter and the list of
//! the formats on it (ids and registered names, never their data).
#![allow(dead_code)] // the screenshot's Windows flow calls both

use tauri_plugin_clipboard_manager::ClipboardExt;

/// A picture as RGBA bytes, rows from the top, `width * height * 4` of them.
pub(crate) struct Pixels {
    pub rgba: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// The picture on the clipboard, or the plugin's error as text (the clipboard library's own sentence). Blocks: never
/// call it on the main thread (the plugin's own warning for its image read).
pub(crate) fn image(app: &tauri::AppHandle) -> Result<Pixels, String> {
    let picture = app.clipboard().read_image().map_err(|e| e.to_string())?;
    Ok(Pixels { rgba: picture.rgba().to_vec(), width: picture.width(), height: picture.height() })
}

/// The ids of the formats on the clipboard, in its order, and for a registered one (`0xC000` up) its name. Only the
/// names are read: no format's data is ever taken. `None` when the clipboard cannot be opened (another program holds
/// it). At most 32 entries are listed.
#[cfg(windows)]
pub(crate) fn formats() -> Option<Vec<(u32, Option<String>)>> {
    use windows_sys::Win32::System::DataExchange::{CloseClipboard, EnumClipboardFormats, GetClipboardFormatNameW, OpenClipboard};

    /// The most formats the report lists.
    const LISTED: usize = 32;
    /// The first id of the formats a program registers by name.
    const REGISTERED_FROM: u32 = 0xC000;

    // SAFETY: a null owner opens the clipboard for the calling task.
    if unsafe { OpenClipboard(std::ptr::null_mut()) } == 0 {
        return None;
    }
    let mut listed = Vec::new();
    let mut id = 0u32;
    while listed.len() < LISTED {
        // SAFETY: the clipboard is open; the call only reads the next format id.
        id = unsafe { EnumClipboardFormats(id) };
        if id == 0 {
            break;
        }
        let name = if id >= REGISTERED_FROM {
            let mut buffer = [0u16; 256];
            // SAFETY: the buffer is live for the call and its own length is passed.
            let count = unsafe { GetClipboardFormatNameW(id, buffer.as_mut_ptr(), buffer.len() as i32) };
            (count > 0).then(|| String::from_utf16_lossy(&buffer[..count as usize]))
        } else {
            None
        };
        listed.push((id, name));
    }
    // SAFETY: the clipboard was opened above and is closed once.
    unsafe { CloseClipboard() };
    Some(listed)
}

/// The clipboard's sequence number: it grows each time anything is put on the clipboard, so a picture counts as new
/// only when the number moved past the one read before the tool started.
#[cfg(windows)]
pub(crate) fn sequence() -> u32 {
    // SAFETY: no arguments; the call only reads a counter.
    unsafe { windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber() }
}
