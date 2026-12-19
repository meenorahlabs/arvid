//! The Put Blob request and how its answer is read, as pure functions: the address of a blob, its headers, the time
//! a file may take, and what each status means for the pass. No network here; `mod.rs` sends the request.

use std::time::Duration;

use tauri::Url;

/// The storage REST version every request names (2017-11-09 or later is needed for a bearer token).
pub(crate) const X_MS_VERSION: &str = "2021-12-02";

/// `<base><email>/<folder>/<file>`, each of the three one path segment. The segments are percent-encoded one by one, so
/// a guest's sign-in name such as `ola_example.org#EXT#@acme.onmicrosoft.com` can never become a fragment or an extra
/// path level. `base` is `MeetingStorage::base_url()`.
pub(crate) fn blob_url(base: &str, email: &str, folder: &str, file: &str) -> Url {
    let mut url = Url::parse(base).expect("the base address is built from checked names");
    url.path_segments_mut().expect("an https address has path segments").pop_if_empty().push(email).push(folder).push(file);
    url
}

/// The container's own address (no trailing `/`) with the List Blobs query for `prefix`, and `marker` to go on from a
/// page's `NextMarker`. Both values are written byte by byte: every byte but an ASCII letter, a digit and `-._~` is
/// `%XX` in upper case, so a space is `%20`, never `+`.
pub(crate) fn list_url(base: &str, prefix: &str, marker: Option<&str>) -> Url {
    fn enc(s: &str) -> String {
        s.bytes().fold(String::new(), |mut out, b| {
            if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                out.push(b as char);
            } else {
                out.push_str(&format!("%{b:02X}"));
            }
            out
        })
    }
    let mut url = Url::parse(base).expect("the base address is built from checked names");
    url.path_segments_mut().expect("an https address has path segments").pop_if_empty();
    let mut query = format!("restype=container&comp=list&prefix={}", enc(prefix));
    if let Some(m) = marker {
        query.push_str(&format!("&marker={}", enc(m)));
    }
    url.set_query(Some(&query));
    url
}

/// The address of a listed name: each `/`-separated part is one path segment, so it equals `blob_url` for
/// `email/folder/file` and no character of a name can leave its segment.
pub(crate) fn name_url(base: &str, name: &str) -> Url {
    let mut url = Url::parse(base).expect("the base address is built from checked names");
    url.path_segments_mut().expect("an https address has path segments").pop_if_empty().extend(name.split('/'));
    url
}

/// A List Blobs request's headers: the version only; the sender adds the bearer and the date.
pub(crate) fn list_headers() -> Vec<(&'static str, String)> {
    vec![("x-ms-version", X_MS_VERSION.to_string())]
}

/// A Delete Blob request's headers: the version, and the file's snapshots go with it.
pub(crate) fn delete_headers() -> Vec<(&'static str, String)> {
    vec![("x-ms-version", X_MS_VERSION.to_string()), ("x-ms-delete-snapshots", "include".to_string())]
}

/// Everything but `Authorization`, which `mod.rs` adds from the token. `Content-MD5` is the file's md5, base64.
pub(crate) fn headers(md5_b64: &str, len: u64, file: &str, date_rfc1123: &str) -> Vec<(&'static str, String)> {
    vec![
        ("x-ms-blob-type", "BlockBlob".to_string()),
        ("Content-MD5", md5_b64.to_string()),
        ("Content-Type", content_type(file).to_string()),
        ("Content-Length", len.to_string()),
        ("x-ms-version", X_MS_VERSION.to_string()),
        ("x-ms-date", date_rfc1123.to_string()),
    ]
}

/// `x-ms-date`'s format, from unix seconds.
pub(crate) fn http_date(unix: i64) -> String {
    chrono::DateTime::from_timestamp(unix, 0).unwrap_or_default().format("%a, %d %b %Y %H:%M:%S GMT").to_string()
}

pub(crate) fn content_type(file: &str) -> &'static str {
    match file.rsplit_once('.').map(|(_, ext)| ext) {
        Some("txt") => "text/plain; charset=utf-8",
        Some("json") => "application/json",
        Some("jpg") => "image/jpeg",
        Some("png") => "image/png",
        Some("mp3") => "audio/mpeg",
        Some("m4a") => "audio/mp4",
        Some("wav") => "audio/wav",
        Some("ogg") => "audio/ogg",
        Some("webm") => "audio/webm",
        _ => "application/octet-stream",
    }
}

/// The closed sync's `putTimeoutMs`: 30 s, plus one second per 50 kB.
pub(crate) fn timeout_for(len: u64) -> Duration {
    Duration::from_secs(30 + len.div_ceil(50_000))
}

/// What one answer means for the pass.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Answer {
    /// Stored.
    Done,
    /// Try this file again after a wait (a network error, 408, 429, 5xx).
    RetryLater,
    /// 401 on a token that was not forced: get a fresh token and try once more.
    FreshTokenOnce,
    /// The storage refused this pass. The text is Azure's `x-ms-error-code`, or `HTTP <status>`.
    Refused(String),
    /// This file cannot be stored; the next one may be. The text is the same kind of code.
    FailFile(String),
}

/// `status` is `None` for a network error. `error_code` is Azure's `x-ms-error-code`. `after_fresh_token` says the
/// token for this try was forced fresh already.
pub(crate) fn classify(status: Option<u16>, error_code: Option<&str>, after_fresh_token: bool) -> Answer {
    let Some(status) = status else { return Answer::RetryLater };
    let code = || error_code.filter(|c| !c.is_empty()).map_or_else(|| format!("HTTP {status}"), str::to_string);
    match status {
        200..=299 => Answer::Done,
        401 if !after_fresh_token => Answer::FreshTokenOnce,
        401 | 403 | 404 => Answer::Refused(code()),
        408 | 429 | 500..=599 => Answer::RetryLater,
        _ => Answer::FailFile(code()),
    }
}

/// What a Delete Blob answer means, in the same answer type: only the table; the loop is `request::attempt`'s. 200,
/// 202 and 404 are gone.
pub(crate) fn classify_delete(status: Option<u16>, error_code: Option<&str>, after_fresh_token: bool) -> Answer {
    let Some(status) = status else { return Answer::RetryLater };
    let code = || error_code.filter(|c| !c.is_empty()).map_or_else(|| format!("HTTP {status}"), str::to_string);
    match status {
        200 | 202 | 404 => Answer::Done,
        401 if !after_fresh_token => Answer::FreshTokenOnce,
        401 | 403 => Answer::Refused(code()),
        408 | 429 | 500..=599 => Answer::RetryLater,
        _ => Answer::FailFile(code()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = "https://acmearvidmeetings.blob.core.windows.net/meetings/";

    #[test]
    fn blob_url_encodes_each_segment() {
        let u = blob_url(BASE, "ola_example.org#EXT#@acme.onmicrosoft.com", "hinge-review_2026-11-20_101500", "notes.txt");
        assert_eq!(u.host_str(), Some("acmearvidmeetings.blob.core.windows.net"));
        assert_eq!(u.fragment(), None, "a # in the sign-in name is never a fragment");
        assert_eq!(u.query(), None);
        assert_eq!(u.path(), "/meetings/ola_example.org%23EXT%23@acme.onmicrosoft.com/hinge-review_2026-11-20_101500/notes.txt");
        let segs: Vec<_> = u.path_segments().unwrap().collect();
        assert_eq!(segs.len(), 4, "container, email, folder, file: no extra level");
        // A slash inside a segment is encoded, not a new level.
        let u = blob_url(BASE, "a/b@example.com", "x?y", "meeting.json");
        assert_eq!(u.path(), "/meetings/a%2Fb@example.com/x%3Fy/meeting.json");
        assert_eq!(u.path_segments().unwrap().count(), 4);
        // Case is kept.
        assert_eq!(blob_url(BASE, "Kari@Example.com", "f", "notes.txt").path(), "/meetings/Kari@Example.com/f/notes.txt");
        // A folder with a space or a non-ASCII letter is encoded as UTF-8.
        assert_eq!(blob_url(BASE, "k@example.com", "møte 1", "notes.txt").path(), "/meetings/k@example.com/m%C3%B8te%201/notes.txt");
        // `%` in a name is itself encoded, so a name never decodes into something else.
        assert_eq!(blob_url(BASE, "k@example.com", "50%", "notes.txt").path(), "/meetings/k@example.com/50%25/notes.txt");
    }

    #[test]
    fn the_headers_a_bearer_put_needs() {
        let h = headers("1B2M2Y8AsgTpgAmY7PhCfg==", 5, "notes.txt", "Fri, 20 Nov 2026 10:15:00 GMT");
        let get = |n: &str| h.iter().find(|(k, _)| k.eq_ignore_ascii_case(n)).map(|(_, v)| v.as_str());
        assert_eq!(get("x-ms-blob-type"), Some("BlockBlob"));
        assert_eq!(get("Content-MD5"), Some("1B2M2Y8AsgTpgAmY7PhCfg=="));
        assert_eq!(get("Content-Type"), Some("text/plain; charset=utf-8"));
        assert_eq!(get("Content-Length"), Some("5"));
        assert_eq!(get("x-ms-version"), Some("2021-12-02"));
        assert_eq!(get("x-ms-date"), Some("Fri, 20 Nov 2026 10:15:00 GMT"));
        assert_eq!(get("Authorization"), None, "the token is added where it is sent, never carried here");
        assert_eq!(h.len(), 6);
    }

    #[test]
    fn x_ms_date_is_rfc1123() {
        assert_eq!(http_date(1_795_169_700), "Fri, 20 Nov 2026 10:15:00 GMT");
    }

    #[test]
    fn the_content_types() {
        for (file, want) in [
            ("transcript.txt", "text/plain; charset=utf-8"),
            ("summary_nb.txt", "text/plain; charset=utf-8"),
            ("meeting.json", "application/json"),
            ("storage-sync.json", "application/json"),
            ("photo_01.jpg", "image/jpeg"),
            ("photo_01.png", "image/png"),
            ("audio_you.mp3", "audio/mpeg"),
            ("audio_you.m4a", "audio/mp4"),
            ("audio_you.wav", "audio/wav"),
            ("audio_you.ogg", "audio/ogg"),
            ("audio_you.webm", "audio/webm"),
            ("unknown.bin", "application/octet-stream"),
        ] {
            assert_eq!(content_type(file), want, "{file}");
        }
    }

    #[test]
    fn the_timeout_grows_with_size() {
        assert_eq!(timeout_for(0), Duration::from_secs(30));
        assert_eq!(timeout_for(1), Duration::from_secs(31), "a started 50 kB counts");
        assert_eq!(timeout_for(50_000), Duration::from_secs(31));
        assert_eq!(timeout_for(5_000_000), Duration::from_secs(130));
    }

    #[test]
    fn the_answer_table() {
        use Answer::*;
        let rows: [(Option<u16>, Option<&str>, bool, Answer); 17] = [
            (Some(201), None, false, Done),
            (Some(401), None, false, FreshTokenOnce),
            (Some(401), Some("InvalidAuthenticationInfo"), true, Refused("InvalidAuthenticationInfo".into())),
            (Some(401), None, true, Refused("HTTP 401".into())),
            (Some(403), Some("AuthorizationPermissionMismatch"), false, Refused("AuthorizationPermissionMismatch".into())),
            (Some(403), None, false, Refused("HTTP 403".into())),
            (Some(403), Some(""), false, Refused("HTTP 403".into())),
            (Some(404), Some("ContainerNotFound"), false, Refused("ContainerNotFound".into())),
            (Some(408), None, false, RetryLater),
            (Some(429), Some("ServerBusy"), false, RetryLater),
            (Some(500), None, false, RetryLater),
            (Some(503), Some("ServerBusy"), false, RetryLater),
            (Some(503), None, true, RetryLater),
            (None, None, false, RetryLater),
            (Some(400), Some("Md5Mismatch"), false, FailFile("Md5Mismatch".into())),
            (Some(400), None, false, FailFile("HTTP 400".into())),
            (Some(409), Some("BlobImmutableDueToPolicy"), false, FailFile("BlobImmutableDueToPolicy".into())),
        ];
        for (status, code, fresh, want) in rows {
            assert_eq!(classify(status, code, fresh), want, "{status:?} {code:?} fresh={fresh}");
        }
    }
}
