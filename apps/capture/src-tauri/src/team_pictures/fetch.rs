//! One colleague's photo: from the cache when a kept copy still passes its checks, else fetched once through the
//! uploader's request loop and client, checked against the area's record and the picture's first bytes, and kept only
//! while the record still lists it. It never takes the team area's one-pass lock and traces nothing.

use std::path::Path;

use base64::Engine;
use md5::{Digest, Md5};

use super::ask::{url, wanted};
use super::cache::{keep, read, Caps, Stored};
use super::header::{check, mime_of};
use super::{Code, Picture};
use crate::meeting_storage::put::classify;
use crate::meeting_storage::put::list_headers;
use crate::meeting_storage::request::{self, Tried};
use crate::team::refusal::Answer as Refusal;
use crate::team_area::backup::Runner;
use crate::team_area::fetch::FetchIo;

/// A photo handed over, and whether the storage was asked for it.
#[derive(Debug)]
pub struct Got {
    pub picture: Picture,
    /// False when it came from the cache.
    pub fetched: bool,
}

fn md5_of(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(Md5::digest(bytes))
}

/// The photo `name` of the colleague's meeting `id`.
pub(crate) async fn one(io: &impl FetchIo, runner: &impl Runner, base: &str, area: &Path, id: &str, name: &str, caps: &Caps) -> Result<Got, Code> {
    let w = wanted(area, id, name)?;
    if let Some(bytes) = read(area, &w, io.now_ms()) {
        if md5_of(&bytes) == w.md5 && check(&bytes, name).is_ok() {
            return Ok(Got { picture: Picture { bytes, mime: mime_of(name) }, fetched: false });
        }
    }
    let (mut issued, mut fresh) = request::first_token(io).await.map_err(|_| Code::Storage("token".to_string()))?;
    let address = url(base, &w);
    let headers = list_headers();
    let (u, h, max) = (&address, &headers, caps.picture as usize);
    let send = |token: String| async move { io.get(u, &token, h, max).await };
    let gone: fn(Option<u16>, Option<&str>, bool) -> _ = |s, c, f| if s == Some(404) && c == Some("BlobNotFound") { classify(Some(400), c, f) } else { classify(s, c, f) };
    let tried = request::attempt(io, &mut issued, &mut fresh, send, gone).await;
    let body = match tried {
        Tried::Done(body) => {
            io.record(Refusal::Worked);
            body
        }
        Tried::Failed(c) => {
            io.record(Refusal::Worked);
            return Err(Code::Storage(c));
        }
        Tried::Refused(c) => return Err(Code::Storage(c)),
        Tried::Gave(c) => return Err(Code::Storage(c.unwrap_or_else(|| "network".to_string()))),
        Tried::Denied(_) => return Err(Code::Storage("token".to_string())),
    };
    if body.len() > caps.picture as usize {
        return Err(Code::TooLarge);
    }
    if md5_of(&body) != w.md5 {
        return Err(Code::Md5);
    }
    check(&body, name)?;
    match keep(area, &w, &body, caps, runner, io.now_ms()) {
        Stored::Gone => Err(Code::Gone),
        Stored::Yes | Stored::TooBig => Ok(Got { picture: Picture { bytes: body, mime: mime_of(name) }, fetched: true }),
    }
}
