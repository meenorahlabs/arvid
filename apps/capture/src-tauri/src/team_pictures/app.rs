//! The one way to a colleague's photo: the decision over plain values (`answer`), what fills it from the app
//! (`for_app`), and the one log line a fetch or a refusal writes.

use std::path::Path;
use std::time::Instant;

use tauri::AppHandle;

use super::cache::{Caps, CAPS};
use super::fetch::{self, Got};
use super::{Code, Picture};
use crate::team_area::app_io::AppIo;
use crate::team_area::backup::{Runner, System};
use crate::team_area::fetch::FetchIo;

/// Who asked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Why {
    /// The meeting's page in the window.
    Page,
    /// The door, for an assistant.
    Door,
}

impl Why {
    fn word(self) -> &'static str {
        match self {
            Why::Page => "page",
            Why::Door => "door",
        }
    }
}

/// The log line for one request: none for a photo from the cache.
pub(crate) fn line(why: Why, result: &Result<Got, Code>, ms: u128) -> Option<String> {
    match result {
        Ok(got) if !got.fetched => None,
        Ok(_) => Some(format!("team: picture why={} ok ms={ms}", why.word())),
        Err(code) => Some(format!("team: picture why={} error={} ms={ms}", why.word(), code.word())),
    }
}

/// The decision: nothing is asked, read or made without the team folder the rule gave and a storage connection.
pub(crate) async fn answer(root: Option<&Path>, io: Option<&impl FetchIo>, base: &str, runner: &impl Runner, id: &str, name: &str, caps: &Caps) -> Result<Got, Code> {
    let (Some(root), Some(io)) = (root, io) else { return Err(Code::Off) };
    fetch::one(io, runner, base, root, id, name, caps).await
}

/// A colleague's photo for the window or the door, where the team's meetings show.
pub(crate) async fn for_app(app: &AppHandle, id: &str, name: &str, why: Why) -> Result<Picture, Code> {
    let started = Instant::now();
    let root = crate::index::team_root_for(
        crate::index::stored_enabled(app),
        &crate::team::connection::now(app),
        crate::team::connection::ended(app),
        crate::team_area::app_io::area_dir(app),
    );
    let io = AppIo::of(app);
    let base = io.as_ref().map(|i| i.base()).unwrap_or_default();
    let result = answer(root.as_deref(), io.as_ref(), &base, &System, id, name, &CAPS).await;
    if let Some(l) = line(why, &result, started.elapsed().as_millis()) {
        eprintln!("{l}");
    }
    result.map(|got| got.picture)
}
