//! The app's settings files, one per edition (`apps/capture/settings/`), as Arvid's own Rust reads them. Both are
//! taken in when Arvid is compiled and the build's own is picked by `identity::BUILD`: the closed and the open build
//! read production's file, Arvid Staging reads Staging's. This file never reads the edition value itself; `identity.rs`
//! is the one file that does. The rule is the index helper's: exactly `on` is on, a missing line is off, and any other
//! value, a key written twice or a line of another shape is an error, which at run time reads as off.

use crate::identity;

pub(crate) const STAGING: &str = include_str!("../../settings/staging.settings");
pub(crate) const PRODUCTION: &str = include_str!("../../settings/production.settings");

pub(crate) const ASSISTANT_NOTES: &str = "ASSISTANT_NOTES";
pub(crate) const OPEN_IN_ASSISTANT: &str = "OPEN_IN_ASSISTANT";
pub(crate) const TEAM_MEETINGS: &str = "TEAM_MEETINGS";
pub(crate) const COPY_FROM_ARVID: &str = "COPY_FROM_ARVID";
pub(crate) const MENU_BAR_ICON: &str = "MENU_BAR_ICON";
pub(crate) const PLUGIN_UPDATE_NOTICE: &str = "PLUGIN_UPDATE_NOTICE";

/// The settings text the build reads.
pub(crate) fn settings_for(build: identity::Build) -> &'static str {
    match build {
        identity::Build::Staging => STAGING,
        identity::Build::Closed | identity::Build::Open => PRODUCTION,
    }
}

/// The value of the switch `key` in a settings text. Exactly `on` is on; `off`, or no line with the key, is off. An
/// error for a line that is not blank, a `#` comment or `KEY=value` (`KEY` of `A`-`Z`, `0`-`9`, `_`, starting with a
/// letter), for a second line with the key and for any other value of the key. Other keys' values are not looked at.
pub(crate) fn switch(text: &str, key: &str) -> Result<bool, String> {
    let mut found: Option<bool> = None;
    for raw in text.split('\n') {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((name, value)) = line.split_once('=') else {
            return Err(format!("not a setting: {line:?}"));
        };
        let mut chars = name.chars();
        let shaped = chars.next().is_some_and(|c| c.is_ascii_uppercase())
            && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
        if !shaped {
            return Err(format!("not a setting name: {name:?}"));
        }
        if name != key {
            continue;
        }
        if found.is_some() {
            return Err(format!("{key} is written twice"));
        }
        found = Some(match value {
            "on" => true,
            "off" => false,
            other => return Err(format!("{key} is {other:?}: it must be on or off")),
        });
    }
    Ok(found.unwrap_or(false))
}

/// Whether the build has assistant notes. An error in the file reads as off, never as on.
pub(crate) fn assistant_notes(build: identity::Build) -> bool {
    switch(settings_for(build), ASSISTANT_NOTES) == Ok(true)
}

/// Whether the build has "Open in…". An error in the file reads as off, never as on.
pub(crate) fn open_in_assistant(build: identity::Build) -> bool {
    switch(settings_for(build), OPEN_IN_ASSISTANT) == Ok(true)
}

/// Whether the build has team meetings. An error in the file reads as off, never as on.
pub(crate) fn team_meetings(build: identity::Build) -> bool {
    switch(settings_for(build), TEAM_MEETINGS) == Ok(true)
}

/// Whether the build's settings file switches Copy my meetings from Arvid on. Only Arvid Staging ever copies, whatever
/// a file says (`arvid_copy::copy_on`).
pub(crate) fn copy_from_arvid(build: identity::Build) -> bool {
    switch(settings_for(build), COPY_FROM_ARVID) == Ok(true)
}

/// Whether the build shows the Arvid mark in the Mac menu bar and the Windows tray. An error in the file reads as off,
/// never as on.
pub(crate) fn menu_bar_icon(build: identity::Build) -> bool {
    switch(settings_for(build), MENU_BAR_ICON) == Ok(true)
}

/// Whether Settings may show the plugin update line (the helper's start record says old). An error in the file reads
/// as off, never as on.
pub(crate) fn plugin_update_notice(build: identity::Build) -> bool {
    switch(settings_for(build), PLUGIN_UPDATE_NOTICE) == Ok(true)
}
