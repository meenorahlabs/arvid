//! The requests to the storage: the md5 of a file, the client, and one Put Blob.

use std::path::Path;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use md5::{Digest, Md5};
use tauri::Url;
use tauri_plugin_http::reqwest;

use super::put;
use crate::calendar::now_unix;

/// The md5 (base64) and the length of a file, read in chunks.
pub(super) fn md5_and_len(path: &Path) -> std::io::Result<(String, u64)> {
    use std::io::Read;
    let mut f = std::fs::File::open(path)?;
    let (mut h, mut buf, mut len) = (Md5::new(), vec![0u8; 64 * 1024], 0u64);
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        len += n as u64;
    }
    Ok((STANDARD.encode(h.finalize()), len))
}

/// The client for one request: the timeout for a file of `len` bytes, and no redirect ever, so the team token goes only
/// to the address built from the checked team file. A request to this computer (`127.0.0.1`, `localhost`) takes no
/// system proxy, so a test against a local listener is the same on every computer.
pub(super) fn client_for(url: &Url, len: u64) -> reqwest::Client {
    let mut b = reqwest::Client::builder().timeout(put::timeout_for(len)).redirect(reqwest::redirect::Policy::none());
    if matches!(url.host_str(), Some("127.0.0.1" | "localhost")) {
        b = b.no_proxy();
    }
    // Never a default client: it would follow a redirect.
    b.build().expect("the storage client builds")
}

/// One request with the given headers, the bearer and the date, on `client_for`. A body is read only when `max_bytes`
/// is given: whole, but never past one byte over the bound (so the caller sees a body that is too large).
async fn send_with(req: reqwest::RequestBuilder, token: &str, headers: &[(&'static str, String)], max_bytes: Option<usize>) -> (Option<u16>, Option<String>, Vec<u8>) {
    let mut req = req.bearer_auth(token).header("x-ms-date", put::http_date(now_unix()));
    for (k, v) in headers {
        req = req.header(*k, v);
    }
    let Ok(mut r) = req.send().await else { return (None, None, Vec::new()) };
    let status = Some(r.status().as_u16());
    let code = r.headers().get("x-ms-error-code").and_then(|v| v.to_str().ok()).map(String::from);
    let mut body = Vec::new();
    if let Some(max) = max_bytes {
        loop {
            match r.chunk().await {
                Ok(Some(c)) => {
                    let room = (max + 1).saturating_sub(body.len());
                    body.extend_from_slice(&c[..c.len().min(room)]);
                    if body.len() > max {
                        break;
                    }
                }
                Ok(None) => break,
                Err(_) => return (None, None, Vec::new()),
            }
        }
    }
    (status, code, body)
}

/// One GET (a list page): the status, `x-ms-error-code` and the body read up to `max_bytes` plus one byte.
pub(crate) async fn send_get(url: &Url, token: &str, headers: &[(&'static str, String)], max_bytes: usize) -> (Option<u16>, Option<String>, Vec<u8>) {
    let client = client_for(url, 0);
    send_with(client.get(url.clone()), token, headers, Some(max_bytes)).await
}

/// One Delete Blob: only the status and `x-ms-error-code` leave; the body is never read.
pub(super) async fn send_delete(url: &Url, token: &str, headers: &[(&'static str, String)]) -> (Option<u16>, Option<String>) {
    let client = client_for(url, 0);
    let (status, code, _) = send_with(client.delete(url.clone()), token, headers, None).await;
    (status, code)
}

/// One Put Blob: the md5 first (a chunked read on the blocking pool), then the file streamed from disk as the body.
/// `(None, _)` is a network error. An unreadable file answers `(Some(0), FileUnreadable)`, which fails that file only.
/// The service's body is never read: only the status and `x-ms-error-code` leave this function.
pub(super) async fn send_put(url: &Url, file: &Path, token: &str) -> (Option<u16>, Option<String>) {
    let path = file.to_path_buf();
    let Ok(Ok((md5, len))) = tauri::async_runtime::spawn_blocking(move || md5_and_len(&path)).await else {
        return (Some(0), Some("FileUnreadable".into()));
    };
    let Ok(f) = tokio::fs::File::open(file).await else { return (Some(0), Some("FileUnreadable".into())) };
    let name = file.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    let client = client_for(url, len);
    let mut req = client.put(url.clone()).bearer_auth(token).body(reqwest::Body::wrap_stream(tokio_util::io::ReaderStream::new(f)));
    for (k, v) in put::headers(&md5, len, name, &put::http_date(now_unix())) {
        req = req.header(k, v);
    }
    match req.send().await {
        Ok(r) => (Some(r.status().as_u16()), r.headers().get("x-ms-error-code").and_then(|v| v.to_str().ok()).map(String::from)),
        Err(_) => (None, None),
    }
}
