//! Arvid's side of the door's local connection for a colleague's photo. A request is one line holding exactly a meeting
//! id and a picture name; each connection gets one answer in a fixed form (one line, then the bytes) and is closed.
//! Every wait is bounded: the request, the fetch and the write.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tauri::{AppHandle, Manager};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use super::{app, listen, Code, Picture};
use crate::identity;

/// The longest request line, without its newline.
pub(crate) const MAX_REQUEST_BYTES: usize = 1024;
/// How long the request line may take to arrive.
pub(crate) const REQUEST_MS: u64 = 2_000;
/// How long the fetch may take before the answer is `timeout`.
pub(crate) const ANSWER_MS: u64 = 25_000;
/// How long the answer may take to be written.
pub(crate) const WRITE_MS: u64 = 10_000;
/// The socket's file name in the door's folder.
#[cfg_attr(not(unix), allow(dead_code))]
pub(crate) const SOCKET: &str = "sock";
/// The file that holds the pipe's name in the door's folder.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) const PIPE_FILE: &str = "pipe";
/// The longest socket path the Mac takes.
#[cfg_attr(not(unix), allow(dead_code))]
const MAX_SOCKET_PATH: usize = 103;

/// `<app local data>/door`, beside the index and the team area; `door-dev` in a debug build.
pub(crate) fn dir(app_local_data: &Path, debug: bool) -> PathBuf {
    app_local_data.join(if debug { "door-dev" } else { "door" })
}

/// The id and the name of a request line: a JSON object with exactly those two keys, both strings, at most
/// `MAX_REQUEST_BYTES` long.
pub(crate) fn request_of(line: &[u8]) -> Option<(String, String)> {
    if line.len() > MAX_REQUEST_BYTES {
        return None;
    }
    let serde_json::Value::Object(map) = serde_json::from_slice(line).ok()? else { return None };
    if map.len() != 2 {
        return None;
    }
    let id = map.get("id")?.as_str()?.to_string();
    let name = map.get("name")?.as_str()?.to_string();
    Some((id, name))
}

/// The answer's first line: the photo's form and size, or one word. No storage code leaves Arvid.
pub(crate) fn head_of(answer: &Result<Picture, Code>) -> Vec<u8> {
    match answer {
        Ok(p) => format!("{{\"ok\":{{\"mime\":\"{}\",\"bytes\":{}}}}}\n", p.mime, p.bytes.len()).into_bytes(),
        Err(Code::Storage(_)) => b"{\"error\":\"storage\"}\n".to_vec(),
        Err(code) => format!("{{\"error\":\"{}\"}}\n", code.word()).into_bytes(),
    }
}

/// The first line of the stream, read within `REQUEST_MS` and never more than `MAX_REQUEST_BYTES + 1` bytes.
async fn read_line<S: AsyncRead + Unpin>(stream: &mut S) -> Option<Vec<u8>> {
    let read = async {
        let mut buf: Vec<u8> = Vec::new();
        loop {
            if let Some(at) = buf.iter().position(|b| *b == b'\n') {
                buf.truncate(at);
                return Some(buf);
            }
            let room = MAX_REQUEST_BYTES + 1 - buf.len();
            if room == 0 {
                return None;
            }
            let mut chunk = vec![0u8; room];
            match stream.read(&mut chunk).await {
                Ok(0) | Err(_) => return None,
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
            }
        }
    };
    tokio::time::timeout(Duration::from_millis(REQUEST_MS), read).await.ok().flatten()
}

/// One connection: one request, one answer, then closed. A request that does not come in time, is too long or is not
/// of the one shape is closed with nothing written.
pub(crate) async fn serve_one<S, F, Fut>(mut stream: S, answer: F)
where
    S: AsyncRead + AsyncWrite + Unpin,
    F: FnOnce(String, String) -> Fut,
    Fut: Future<Output = Result<Picture, Code>>,
{
    let Some(line) = read_line(&mut stream).await else { return };
    let Some((id, name)) = request_of(&line) else { return };
    let result = tokio::time::timeout(Duration::from_millis(ANSWER_MS), answer(id, name)).await.unwrap_or(Err(Code::Timeout));
    let write = async {
        stream.write_all(&head_of(&result)).await?;
        if let Ok(picture) = &result {
            stream.write_all(&picture.bytes).await?;
        }
        stream.shutdown().await
    };
    let _ = tokio::time::timeout(Duration::from_millis(WRITE_MS), write).await;
}

/// Starts listening where team meetings are on at start; nowhere else.
pub fn start(app: &AppHandle) {
    if !crate::team::switch::on(app) {
        return;
    }
    let Some(folder) = app.path().app_local_data_dir().ok().map(|d| dir(&d, identity::DEBUG)) else {
        eprintln!("team: door error=path");
        return;
    };
    #[cfg(unix)]
    if folder.join(SOCKET).as_os_str().len() > MAX_SOCKET_PATH {
        eprintln!("team: door error=path");
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(listen::run(folder, move |id, name| {
        let app = app.clone();
        async move { app::for_app(&app, &id, &name, app::Why::Door).await }
    }));
}
