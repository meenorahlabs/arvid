//! Sends the sound of an added file from its meeting folder to the address the platform gave. The window names a
//! folder directly under the meetings folder and never a path: the one regular `audio_source.*` in it is the sound.
//! The body is that file, whole, with the headers the window was given and nothing else, and the answer is a fixed
//! word. Nothing here logs, and no error text leaves it: the address is in reqwest's own.
//!
//! `sound_names` is also what the clearing (`added_sound_clear.rs`) reads the folder's sound through.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::future::ready;
use std::path::Path;
use std::time::Duration;

use futures_util::StreamExt;
use tauri::{Manager, Url};
use tauri_plugin_http::reqwest::{
    self,
    header::{HeaderMap, HeaderName, HeaderValue, CONTENT_LENGTH},
};

use crate::direct_mode;
use crate::identity;
use crate::index::events_dir;
use crate::meeting_storage::resolve_folder;
use crate::panel::MAIN_LABEL;

/// What the window asks for.
pub(crate) struct Ask {
    pub folder: String,
    pub url: String,
    pub headers: BTreeMap<String, String>,
    pub bytes: u64,
    pub limit_s: u64,
}

/// The sound of a meeting: the open file and its size.
pub(crate) struct Sound {
    pub file: File,
    pub size: u64,
}

fn is_sound_name(name: &str) -> bool {
    name.strip_prefix("audio_source.").is_some_and(|e| !e.is_empty() && e.bytes().all(|b| b.is_ascii_alphanumeric()))
}

/// Opens without following a link where the system lets us say so (Windows); the Mac and Linux are checked after.
fn open_plain(path: &Path) -> std::io::Result<File> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_OPEN_REPARSE_POINT: a link is opened as itself, so it shows as one.
        fs::OpenOptions::new().read(true).custom_flags(0x0020_0000).open(path)
    }
    #[cfg(not(windows))]
    {
        File::open(path)
    }
}

/// Whether the opened file is the one that was looked at by name.
fn same_file(named: &fs::Metadata, opened: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        named.dev() == opened.dev() && named.ino() == opened.ino()
    }
    #[cfg(not(unix))]
    {
        let _ = (named, opened);
        true
    }
}

/// The folder's names `audio_source.<letters and digits>`, each with whether it is a regular file (a link is not).
/// None when the folder or one of its entries can't be read.
pub(crate) fn sound_names(dir: &Path) -> Option<Vec<(String, bool)>> {
    let mut found = Vec::new();
    for entry in fs::read_dir(dir).ok()? {
        let entry = entry.ok()?;
        let Ok(name) = entry.file_name().into_string() else { continue };
        if is_sound_name(&name) {
            found.push((name, entry.file_type().ok()?.is_file()));
        }
    }
    Some(found)
}

/// The folder's one regular file `audio_source.<letters and digits>`, opened. Two such names, a link, or a folder that
/// is not a plain name directly under `events` give nothing. A link swapped in between the look and the open is not
/// the file that was looked at, and gives nothing too.
pub(crate) fn sound_in(events: &Path, folder: &str) -> Option<Sound> {
    let dir = resolve_folder(events, folder).ok()?;
    let found = sound_names(&dir)?;
    let [(name, true)] = found.as_slice() else { return None };
    let path = dir.join(name);
    let named = fs::symlink_metadata(&path).ok()?;
    if !named.is_file() {
        return None;
    }
    let file = open_plain(&path).ok()?;
    let opened = file.metadata().ok()?;
    if !opened.is_file() || !same_file(&named, &opened) {
        return None;
    }
    Some(Sound { file, size: opened.len() })
}

/// The refusals before any work: not Direct mode (`off`), or not the main window (`wrong_window`).
pub(crate) fn allowed(label: &str, direct: bool) -> Result<(), String> {
    if !direct {
        return Err("off".into());
    }
    if label != MAIN_LABEL {
        return Err("wrong_window".into());
    }
    Ok(())
}

/// `https://` without a user part; with `dev`, also `http://localhost:<port>/`.
fn address_ok(text: &str, dev: bool) -> Option<Url> {
    let url = Url::parse(text).ok()?;
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let local = dev && url.scheme() == "http" && url.host_str() == Some("localhost") && url.port().is_some();
    (url.scheme() == "https" || local).then_some(url)
}

/// The given headers, with the one `content-length` this request has. None when one is no valid header, one is
/// refused, or a given length is not the file's.
fn headers_ok(given: &BTreeMap<String, String>, bytes: u64) -> Option<HeaderMap> {
    let mut out = HeaderMap::new();
    for (k, v) in given {
        let name = HeaderName::from_bytes(k.as_bytes()).ok()?;
        let value = HeaderValue::from_str(v).ok()?;
        match name.as_str() {
            "authorization" | "cookie" | "host" | "transfer-encoding" => return None,
            "content-length" if v.parse::<u64>().ok()? != bytes => return None,
            "content-length" => {}
            _ => {
                out.append(name, value);
            }
        }
    }
    out.insert(CONTENT_LENGTH, HeaderValue::from(bytes));
    Some(out)
}

/// Sends the sound. Every refusal comes before a connection is made; `on_sent` gets each whole percent of the bytes
/// handed to the connection once, rising. `Ok` is the storage's 200 and nothing else.
pub(crate) async fn put_for(label: &str, direct: bool, dev: bool, events: &Path, ask: Ask, on_sent: impl Fn(u8) + Send + Sync + 'static) -> Result<(), String> {
    allowed(label, direct)?;
    let (dir, name) = (events.to_path_buf(), ask.folder.clone());
    let sound = tauri::async_runtime::spawn_blocking(move || sound_in(&dir, &name)).await.ok().flatten().ok_or("no_sound")?;
    if sound.size != ask.bytes {
        return Err("changed".into());
    }
    let url = address_ok(&ask.url, dev).ok_or("bad_address")?;
    let headers = headers_ok(&ask.headers, ask.bytes).ok_or("bad_address")?;
    let bytes = ask.bytes;
    let body = tokio_util::io::ReaderStream::with_capacity(tokio::fs::File::from_std(sound.file), 256 * 1024).scan((0u64, 0u8), move |(sent, told), chunk| {
        ready(match chunk {
            Ok(mut chunk) => match bytes - *sent {
                0 => None,
                room => {
                    chunk.truncate(room as usize);
                    *sent += chunk.len() as u64;
                    let percent = (*sent * 100 / bytes) as u8;
                    if percent > *told {
                        *told = percent;
                        on_sent(percent);
                    }
                    Some(Ok(chunk))
                }
            },
            Err(e) => Some(Err(e)),
        })
    });
    let mut builder = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(ask.limit_s));
    if url.host_str() == Some("localhost") {
        builder = builder.no_proxy();
    }
    let client = builder.build().map_err(|_| "network")?;
    match client.put(url).headers(headers).body(reqwest::Body::wrap_stream(body)).send().await {
        Ok(r) if r.status().as_u16() == 200 => Ok(()),
        Ok(r) => Err(format!("refused {}", r.status().as_u16())),
        Err(e) if e.is_timeout() => Err("too_slow".into()),
        Err(_) => Err("network".into()),
    }
}

/// Sends the sound of the meeting in `folder` to `url`, for the main window in Direct mode only.
#[tauri::command]
pub async fn added_sound_put(
    window: tauri::Window,
    folder: String,
    url: String,
    headers: BTreeMap<String, String>,
    bytes: u64,
    limit_s: u64,
    on_sent: tauri::ipc::Channel<u8>,
) -> Result<(), String> {
    let docs = window.app_handle().path().document_dir().map_err(|_| "no_sound")?;
    let events = events_dir(&docs, identity::BUILD);
    let ask = Ask { folder, url, headers, bytes, limit_s };
    put_for(window.label(), direct_mode::on(), identity::DEBUG, &events, ask, move |p| {
        let _ = on_sent.send(p);
    })
    .await
}

/// The size of the sound of the meeting in `folder`, with the refusals and words of `put_for`. The sound is never read.
pub(crate) fn size_for(label: &str, direct: bool, events: &Path, folder: &str) -> Result<u64, String> {
    allowed(label, direct)?;
    sound_in(events, folder).map(|s| s.size).ok_or_else(|| "no_sound".to_string())
}

/// The size in bytes of the sound of the meeting in `folder`, for the main window in Direct mode only.
#[tauri::command]
pub async fn added_sound_size(window: tauri::Window, folder: String) -> Result<u64, String> {
    let docs = window.app_handle().path().document_dir().map_err(|_| "no_sound")?;
    let events = events_dir(&docs, identity::BUILD);
    let label = window.label().to_string();
    let direct = direct_mode::on();
    tauri::async_runtime::spawn_blocking(move || size_for(&label, direct, &events, &folder)).await.map_err(|_| "no_sound".to_string())?
}
