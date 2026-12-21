//! The app's settings files, one per edition, in `apps/capture/settings/`: plain `KEY=value` lines that say what is
//! switched on in that edition. Both are taken in when the helper is compiled (a missing file stops the build) and the
//! helper reads its own edition's, picked by the same `ARVID_EDITION` value its app id comes from. There is no run-time
//! way to change a value: no environment value, no argument.

/// The key of the switch for the assistant's notes.
pub const ASSISTANT_NOTES: &str = "ASSISTANT_NOTES";

/// The key of the switch for team meetings.
pub const TEAM_MEETINGS: &str = "TEAM_MEETINGS";

/// The key of the switch for the plugin update notice.
pub const PLUGIN_UPDATE_NOTICE: &str = "PLUGIN_UPDATE_NOTICE";

/// Arvid Staging's settings.
pub const STAGING: &str = include_str!("../../settings/staging.settings");
/// Production Arvid's settings.
pub const PRODUCTION: &str = include_str!("../../settings/production.settings");

/// The settings of an edition value: unset or empty is production, `staging` is Arvid Staging, any other value stops
/// the build (this runs at compile time for `mcp::SETTINGS`). A byte compare, as `mcp::app_id_for`: `==` on `str` is
/// not `const`.
pub const fn settings_for(edition: Option<&str>) -> &'static str {
    let Some(value) = edition else { return PRODUCTION };
    let v = value.as_bytes();
    if v.is_empty() {
        return PRODUCTION;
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
            return STAGING;
        }
    }
    panic!("ARVID_EDITION must be unset, empty or staging")
}

/// The value of the switch `key` in a settings text. Exactly `on` is on; `off`, or no line with the key, is off. An
/// error for a line that is not blank, a `#` comment or `KEY=value` (`KEY` of `A`-`Z`, `0`-`9`, `_`, starting with a
/// letter), for a second line with the key and for any other value of the key. Other keys' values are not looked at.
pub fn switch(settings: &str, key: &str) -> Result<bool, String> {
    let mut found: Option<bool> = None;
    for raw in settings.split('\n') {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((name, value)) = line.split_once('=') else {
            return Err(format!("not a setting: {line:?}"));
        };
        let mut chars = name.chars();
        let shaped = chars.next().is_some_and(|c| c.is_ascii_uppercase()) && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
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
