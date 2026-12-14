//! The two switches, on disk in the store (`calendar.json`; `.dev` in debug).
//! No token is ever here.

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_store::StoreExt;

#[cfg(not(debug_assertions))]
const STORE_FILE: &str = "calendar.json";
#[cfg(debug_assertions)]
const STORE_FILE: &str = "calendar.dev.json";
const SETTINGS_KEY: &str = "settings";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CalendarSettings {
    pub prompt_enabled: bool,
    pub attach_attendees: bool,
}

impl Default for CalendarSettings {
    fn default() -> Self {
        // D7: attendees flow to the bucket and the brain only once switched on.
        Self { prompt_enabled: true, attach_attendees: false }
    }
}

pub(crate) fn load(app: &AppHandle) -> CalendarSettings {
    app.store(STORE_FILE).ok().and_then(|s| s.get(SETTINGS_KEY)).and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default()
}

pub(crate) fn save(app: &AppHandle, settings: &CalendarSettings) -> Result<(), String> {
    let store = app.store(STORE_FILE).map_err(|e| e.to_string())?;
    store.set(SETTINGS_KEY, serde_json::to_value(settings).map_err(|e| e.to_string())?);
    store.save().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_default_and_tolerate_missing_fields() {
        let d = CalendarSettings::default();
        assert!(d.prompt_enabled && !d.attach_attendees);
        let s: CalendarSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(s, d);
        let s: CalendarSettings = serde_json::from_str(r#"{"attachAttendees":true}"#).unwrap();
        assert!(s.attach_attendees);
    }
}
