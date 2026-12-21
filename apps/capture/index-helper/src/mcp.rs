//! The door, `arvid-index mcp`: Arvid's meeting index read only, for MCP clients. This part holds the app id, where
//! the one Arvid's index is, and the start: the index is decided once, never created and never opened at start.

use std::ffi::OsString;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;

use serde_json::{json, Map, Value};

use crate::mcp_team::team_mode;
use crate::mcp_tools::{call, instructions_for, is_tool, tools_for, Ctx, Outcome};
use crate::plugin_version::{plugin_name, plugin_start, update_text, VERSION_VAR};
use crate::protocol::{parse, read_line, ErrorCode, Line, Parsed};
use crate::settings::{settings_for, switch, ASSISTANT_NOTES, PLUGIN_UPDATE_NOTICE, TEAM_MEETINGS};

/// The app id for an edition value: unset or empty is open Arvid, `staging` is Arvid Staging, any other value stops the
/// build (this runs at compile time for `APP_ID`). A byte compare, as `identity.rs::same`: `==` on `str` is not `const`.
pub const fn app_id_for(edition: Option<&str>) -> &'static str {
    let Some(value) = edition else { return "com.meenorah.arvid.open" };
    let v = value.as_bytes();
    if v.is_empty() {
        return "com.meenorah.arvid.open";
    }
    let s = b"staging";
    if v.len() == s.len() {
        let mut i = 0;
        let mut equal = true;
        while i < s.len() {
            if v[i] != s[i] {
                equal = false;
            }
            i += 1;
        }
        if equal {
            return "com.meenorah.arvid.staging";
        }
    }
    panic!("ARVID_EDITION must be unset, empty or staging")
}

/// The edition this helper was built for: the one place the build value `ARVID_EDITION` is read.
pub const EDITION: Option<&str> = option_env!("ARVID_EDITION");

/// The app id of the Arvid this helper was built for: `OPEN_APP_ID` or `STAGING_APP_ID` in `src-tauri/src/identity.rs`
/// by edition (tests read that file). Its app data folder holds the index.
pub const APP_ID: &str = app_id_for(EDITION);

/// The settings file of this helper's edition (`apps/capture/settings/`).
pub const SETTINGS: &str = settings_for(EDITION);

/// Whether the door has the assistant's notes: this edition's `ASSISTANT_NOTES` line. An error in the file reads as off.
pub fn assistant_notes() -> bool {
    switch(SETTINGS, ASSISTANT_NOTES) == Ok(true)
}

/// Whether the door has team meetings: this edition's `TEAM_MEETINGS` line. An error in the file reads as off.
pub fn team_meetings() -> bool {
    switch(SETTINGS, TEAM_MEETINGS) == Ok(true)
}

/// Whether the door tells an assistant started by an older plugin to have the person update it, and writes its start
/// record: this edition's `PLUGIN_UPDATE_NOTICE` line. An error in the file reads as off.
pub fn plugin_update_notice() -> bool {
    switch(SETTINGS, PLUGIN_UPDATE_NOTICE) == Ok(true)
}

/// `private` where the build's team line is on, since the list and the instructions then follow this computer's
/// index; `public` where it is off, since they are then the same for every person with this build.
pub fn cache_scope() -> &'static str {
    if team_meetings() { "private" } else { "public" }
}

/// Where Arvid keeps its index: `HOME` (absolute, not empty) on a Mac, `LOCALAPPDATA` (absolute, not empty) on
/// Windows, nothing elsewhere, under the folder of `app_id`. Nothing is checked for existence or touched.
pub fn default_index(app_id: &str, var: &dyn Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    let absolute = |key: &str| var(key).map(PathBuf::from).filter(|p| p.is_absolute());
    if cfg!(target_os = "macos") {
        Some(absolute("HOME")?.join("Library").join("Application Support").join(app_id).join("index").join("meetings.sqlite"))
    } else if cfg!(windows) {
        Some(absolute("LOCALAPPDATA")?.join(app_id).join("index").join("meetings.sqlite"))
    } else {
        None
    }
}

const MODERN: &str = "2026-07-28";
const LEGACY: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const VERSION_KEY: &str = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_KEY: &str = "io.modelcontextprotocol/clientCapabilities";
const SERVER_KEY: &str = "io.modelcontextprotocol/serverInfo";
const LIST_TTL_MS: u64 = 3_600_000;

/// A protocol error: its code, its word, and its `data`.
struct Failure(i64, &'static str, Option<Value>);

impl From<ErrorCode> for Failure {
    fn from(c: ErrorCode) -> Failure {
        Failure(c.code(), c.message(), None)
    }
}

/// Which eras have been logged.
#[derive(Default)]
struct Logged {
    legacy: bool,
    modern: bool,
}

fn log(line: &str) {
    let _ = writeln!(io::stderr(), "arvid-index: mcp {line}");
}

fn server_info() -> Value {
    json!({"name": "arvid-index", "version": env!("CARGO_PKG_VERSION")})
}

fn capabilities() -> Value {
    json!({"tools": {"listChanged": false}})
}

/// Whether a request is modern. A modern request names its version (only `MODERN` is served) and its client
/// capabilities (an object); a legacy one names neither.
fn era(params: &Value) -> Result<bool, Failure> {
    let Some(version) = params.get("_meta").and_then(|m| m.get(VERSION_KEY)).and_then(Value::as_str) else {
        return Ok(false);
    };
    if version != MODERN {
        return Err(Failure(-32022, "unsupported_version", Some(json!({"supported": [MODERN], "requested": version}))));
    }
    if params["_meta"].get(CAPABILITIES_KEY).is_some_and(Value::is_object) {
        Ok(true)
    } else {
        Err(ErrorCode::InvalidParams.into())
    }
}

/// The legacy version `initialize` answers: the asked one when the door knows it, else the newest.
fn negotiated(params: &Value) -> &'static str {
    let asked = params.get("protocolVersion").and_then(Value::as_str).unwrap_or_default();
    LEGACY.iter().find(|v| **v == asked).unwrap_or(&LEGACY[0])
}

const CLIENT_INFO_KEY: &str = "io.modelcontextprotocol/clientInfo";

/// The client's name for one request. A modern request names its client itself, and nothing is kept from it. In the
/// older era `initialize` names it once: `kept` holds it for the run, and every other request answers `kept`.
pub fn client_name(method: &str, params: &Value, modern: bool, kept: &mut Option<String>) -> Option<String> {
    let name = |info: Option<&Value>| info.and_then(|i| i.get("name")).and_then(Value::as_str).map(str::to_string);
    if modern {
        return name(params.get("_meta").and_then(|m| m.get(CLIENT_INFO_KEY)));
    }
    if method == "initialize" {
        *kept = name(params.get("clientInfo"));
    }
    kept.clone()
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// A tool's log line: its name, result word, item count and time, and ` folder_moved` when a saved note's folder moved.
pub fn tool_line(name: &str, out: &Outcome, ms: u128) -> String {
    let moved = if out.moved { " folder_moved" } else { "" };
    format!("tool={name} result={} items={} ms={ms}{moved}", out.word, out.items)
}

/// The result of one request, without the keys the modern era adds around it.
fn answer(
    method: &str,
    params: &Value,
    modern: bool,
    index: Option<&Path>,
    client: Option<&str>,
    plugin_update: &mut Option<String>,
) -> Result<Map<String, Value>, Failure> {
    let mut r = Map::new();
    match method {
        "initialize" if !modern => {
            r.insert("protocolVersion".into(), json!(negotiated(params)));
            r.insert("capabilities".into(), capabilities());
            r.insert("serverInfo".into(), server_info());
            r.insert("instructions".into(), json!(instructions_for(assistant_notes(), team_mode(index))));
        }
        "ping" => {}
        "tools/list" => {
            r.extend(tools_for(assistant_notes(), team_mode(index)).as_object().cloned().unwrap_or_default());
            if modern {
                r.insert("ttlMs".into(), json!(LIST_TTL_MS));
                r.insert("cacheScope".into(), json!(cache_scope()));
            }
        }
        "server/discover" => {
            if !modern {
                return Err(ErrorCode::InvalidParams.into());
            }
            r.insert("supportedVersions".into(), json!([MODERN]));
            r.insert("capabilities".into(), capabilities());
            r.insert("instructions".into(), json!(instructions_for(assistant_notes(), team_mode(index))));
            r.insert("ttlMs".into(), json!(LIST_TTL_MS));
            r.insert("cacheScope".into(), json!(cache_scope()));
        }
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).filter(|n| is_tool(n, assistant_notes())).ok_or(ErrorCode::InvalidParams)?;
            let args = match params.get("arguments") {
                None => json!({}),
                Some(a) if a.is_object() => a.clone(),
                Some(_) => return Err(ErrorCode::InvalidParams.into()),
            };
            let started = Instant::now();
            let carries = matches!(name, "list_meetings" | "search_meetings" | "get_meeting");
            let ctx = Ctx { plugin_update: plugin_update.as_deref().filter(|_| carries), ..Ctx::new(assistant_notes(), client, now_ms()) };
            let out = call(name, &args, index, &ctx);
            if carries && out.word == "ok" {
                *plugin_update = None;
            }
            log(&tool_line(name, &out, started.elapsed().as_millis()));
            r.extend(out.result.as_object().cloned().unwrap_or_default());
        }
        _ => return Err(ErrorCode::UnknownMethod.into()),
    }
    Ok(r)
}

/// One request's answer line, and the era line the first time an era serves a request.
fn handle(
    id: Value,
    method: &str,
    params: &Value,
    index: Option<&Path>,
    logged: &mut Logged,
    kept: &mut Option<String>,
    plugin_update: &mut Option<String>,
) -> Value {
    let served = era(params).and_then(|modern| {
        let client = client_name(method, params, modern, kept);
        let mut r = answer(method, params, modern, index, client.as_deref(), plugin_update)?;
        let (seen, version) = if modern {
            (&mut logged.modern, MODERN)
        } else {
            (&mut logged.legacy, if method == "initialize" { negotiated(params) } else { LEGACY[0] })
        };
        if !std::mem::replace(seen, true) {
            log(&format!("era={} version={version}", if modern { "modern" } else { "legacy" }));
        }
        if modern {
            r.insert("resultType".into(), json!("complete"));
            r.insert("_meta".into(), json!({ SERVER_KEY: server_info() }));
        }
        Ok(r)
    });
    match served {
        Ok(r) => json!({"jsonrpc": "2.0", "id": id, "result": r}),
        Err(f) => failure(id, f),
    }
}

fn failure(id: Value, Failure(code, word, data): Failure) -> Value {
    log(&format!("error={word}"));
    let mut error = json!({"code": code, "message": word});
    if let Some(d) = data {
        error["data"] = d;
    }
    json!({"jsonrpc": "2.0", "id": id, "error": error})
}

/// Runs until stdin closes; the exit code. `index` is `--index`, else the default index, decided once here. One
/// thread: each answer is one line, written and flushed before the next request is read.
pub fn run(index: Option<PathBuf>) -> i32 {
    let started = plugin_start(index.is_some(), plugin_update_notice(), &|| std::env::var_os(VERSION_VAR));
    let mut plugin_update = (started == Some(true)).then(|| update_text(plugin_name(EDITION)));
    let index = index.or_else(|| default_index(APP_ID, &|k| std::env::var_os(k)));
    #[cfg(target_os = "macos")]
    let mut record = started.zip(index.as_deref()).and_then(|(old, i)| crate::plugin_seen::record_path(i).map(|p| (p, old)));
    let mut input = io::stdin().lock();
    let mut logged = Logged::default();
    let mut kept = None;
    loop {
        let reply = match read_line(&mut input) {
            Ok(Line::Text(bytes)) => match parse(&bytes) {
                Parsed::Ignore => None,
                Parsed::Bad(id, code) => Some(failure(id, code.into())),
                Parsed::Call(id, method, params) => {
                    #[cfg(target_os = "macos")]
                    if matches!(method.as_str(), "initialize" | "server/discover" | "tools/call") {
                        if let Some((path, old)) = record.take() {
                            if crate::plugin_seen::write(&path, old).is_err() {
                                log("plugin_start=not_written");
                            }
                        }
                    }
                    Some(handle(id, &method, &params, index.as_deref(), &mut logged, &mut kept, &mut plugin_update))
                }
            },
            Ok(Line::TooLong) => Some(failure(Value::Null, Failure(ErrorCode::InvalidRequest.code(), ErrorCode::RequestTooLarge.message(), None))),
            Ok(Line::Eof) | Err(_) => return 0,
        };
        if let Some(reply) = reply {
            let mut out = io::stdout().lock();
            if writeln!(out, "{reply}").and_then(|()| out.flush()).is_err() {
                return 0;
            }
        }
    }
}
