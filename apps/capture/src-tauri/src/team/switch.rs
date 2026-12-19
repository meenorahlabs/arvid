//! Whether team meetings are on. The build's `TEAM_MEETINGS` line decides first. On a computer whose setup is for its
//! company's own cloud (a vendor other than `arvid`) the setup must also say `"teamMeetings": true`, exactly the
//! boolean, at its top level; for a person on an Arvid account the line alone decides. No setup, a damaged one or one
//! without a vendor is off. Server mode is off before any file is read.

use std::path::PathBuf;

use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::{ai, direct_mode, edition_settings, identity};

/// The on rule over the setup document's text. Pure.
pub(crate) fn team_on(line: bool, setup: Option<&str>) -> bool {
    if !line {
        return false;
    }
    let Some(Value::Object(doc)) = setup.and_then(|s| serde_json::from_str::<Value>(s).ok()) else {
        return false;
    };
    match doc.get("vendor") {
        Some(Value::String(v)) if v == "arvid" => true,
        Some(Value::String(_)) => doc.get("teamMeetings") == Some(&Value::Bool(true)),
        _ => false,
    }
}

/// Off without calling `read` when the app is in server mode.
pub(crate) fn team_on_for(direct: bool, line: bool, read: impl FnOnce() -> Option<String>) -> bool {
    direct && line && team_on(line, read().as_deref())
}

/// The setup document: the per-install file when it is there, even damaged; else the baked one.
pub(crate) fn read_setup(dir: Option<PathBuf>, baked: Option<&str>) -> Option<String> {
    ai::config::read_text(dir, baked).ok()
}

/// The one place the app asks whether team meetings are on.
pub(crate) fn on(app: &AppHandle) -> bool {
    team_on_for(direct_mode::on(), edition_settings::team_meetings(identity::BUILD), || {
        read_setup(app.path().app_data_dir().ok(), ai::config::BAKED_AI_JSON)
    })
}
