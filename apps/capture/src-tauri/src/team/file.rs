//! The team file: where the team's meetings are kept and which sign-in app reaches them. It holds no secret. The text
//! comes from the window; every refusal is one line that names at most a known key and never what the file holds.
//! `check` takes no folder, so it cannot save anything. A file for another storage than the saved one is a new
//! connection: `since` starts again and the team state file goes.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{Map, Value};

use crate::ai::storage_config::{account_ok, container_ok};
use crate::meeting_storage::restart_since;
use crate::microsoft::tenant_ok;
use crate::setup_import::write_one;

#[cfg(not(debug_assertions))]
pub(crate) const FILE: &str = "team.json";
#[cfg(debug_assertions)]
pub(crate) const FILE: &str = "team.dev.json";

#[cfg(not(debug_assertions))]
pub(crate) const STATE_FILE: &str = "team-state.json";
#[cfg(debug_assertions)]
pub(crate) const STATE_FILE: &str = "team-state.dev.json";

pub(crate) const MAX_BYTES: usize = 64 * 1024;

/// The refusal while a team sign-in stands in the way of a new connection.
pub(crate) const DISCONNECT_FIRST: &str = "Disconnect team storage first";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum NewMeetings {
    Team,
    Private,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct TeamFile {
    pub account: String,
    pub container: String,
    pub tenant_id: String,
    pub client_id: String,
    pub new_meetings: NewMeetings,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TeamPreview {
    pub storage: String,
    pub new_meetings: NewMeetings,
    pub other_directory: bool,
}

fn refuse<T>(why: &str) -> Result<T, String> {
    Err(format!("team.json: {why}"))
}

/// The string under `key`, which must be present and a string.
fn text_of<'a>(team: &'a Map<String, Value>, key: &str) -> Result<&'a str, String> {
    match team.get(key) {
        Some(Value::String(s)) => Ok(s),
        Some(_) => refuse(&format!("{key} must be text")),
        None => refuse(&format!("{key} is missing")),
    }
}

pub(crate) fn parse(text: &str) -> Result<TeamFile, String> {
    if text.len() > MAX_BYTES {
        return refuse("the file is too large");
    }
    let Ok(Value::Object(top)) = serde_json::from_str::<Value>(text) else { return refuse("not a JSON object") };
    if top.len() != 1 {
        return refuse("it holds one object, team");
    }
    let Some(Value::Object(team)) = top.get("team") else { return refuse("it holds one object, team") };
    const KEYS: [&str; 6] = ["vendor", "account", "container", "tenantId", "clientId", "newMeetings"];
    if team.keys().any(|k| !KEYS.contains(&k.as_str())) {
        return refuse("an unknown key");
    }
    if text_of(team, "vendor")? != "azure" {
        return refuse("vendor is not supported");
    }
    let account = text_of(team, "account")?;
    if !account_ok(account) {
        return refuse("account is not valid");
    }
    let container = text_of(team, "container")?;
    if !container_ok(container) {
        return refuse("container is not valid");
    }
    let tenant_id = text_of(team, "tenantId")?;
    if !tenant_ok(tenant_id) {
        return refuse("tenantId is not valid");
    }
    let client_id = text_of(team, "clientId")?;
    if !tenant_ok(client_id) {
        return refuse("clientId is not valid");
    }
    let new_meetings = match team.get("newMeetings") {
        None => NewMeetings::Private,
        Some(Value::String(s)) if s == "team" => NewMeetings::Team,
        Some(Value::String(s)) if s == "private" => NewMeetings::Private,
        Some(_) => return refuse("newMeetings is not valid"),
    };
    Ok(TeamFile {
        account: account.into(),
        container: container.into(),
        tenant_id: tenant_id.into(),
        client_id: client_id.into(),
        new_meetings,
    })
}

/// The team file's kind and each of its values by the team file's own key, as the file holds them.
pub(crate) fn values(file: &TeamFile) -> (&'static str, Vec<(&'static str, String)>) {
    let new_meetings = match file.new_meetings {
        NewMeetings::Team => "team",
        NewMeetings::Private => "private",
    };
    (
        "azure",
        vec![
            ("account", file.account.clone()),
            ("container", file.container.clone()),
            ("tenantId", file.tenant_id.clone()),
            ("clientId", file.client_id.clone()),
            ("newMeetings", new_meetings.to_string()),
        ],
    )
}

/// What the confirm screen shows. The directory id is never in it.
pub(crate) fn preview(file: &TeamFile, ai_tenant: Option<&str>) -> TeamPreview {
    TeamPreview {
        storage: file.account.clone(),
        new_meetings: file.new_meetings,
        other_directory: ai_tenant.is_some_and(|t| !t.eq_ignore_ascii_case(&file.tenant_id)),
    }
}

pub(crate) fn check(text: &str, ai_tenant: Option<&str>) -> Result<TeamPreview, String> {
    parse(text).map(|f| preview(&f, ai_tenant))
}

/// Refused in this order, before a file is read.
pub(crate) fn admitted(on: bool, busy: bool, team_live: bool) -> Result<(), String> {
    if !on {
        return Err("Team meetings are off".into());
    }
    if busy {
        return Err("Stop the meeting first, then connect team storage".into());
    }
    if team_live {
        return Err(DISCONNECT_FIRST.into());
    }
    Ok(())
}

/// The saved file, if there is one: `None` when there is none, the parse result otherwise.
pub(crate) fn read(dir: Option<PathBuf>) -> Option<Result<TeamFile, String>> {
    let text = std::fs::read_to_string(dir?.join(FILE)).ok()?;
    Some(parse(&text))
}

/// Parses again, writes `text` privately, and starts a new connection when the saved file named another storage or
/// there was none: `since` restarts at `now` (unix seconds) and the team state file goes.
pub(crate) fn save_in(dir: &Path, text: &str, now: i64) -> Result<(), String> {
    let new = parse(text)?;
    let same = matches!(read(Some(dir.to_path_buf())), Some(Ok(old)) if old.account == new.account && old.container == new.container);
    std::fs::create_dir_all(dir).map_err(|_| "team.json: cannot be saved".to_string())?;
    write_one(dir, FILE, text).map_err(|_| "team.json: cannot be saved".to_string())?;
    if !same {
        restart_since(dir, now);
        let _ = std::fs::remove_file(dir.join(STATE_FILE));
    }
    Ok(())
}
