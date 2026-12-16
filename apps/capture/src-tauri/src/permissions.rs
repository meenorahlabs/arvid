//! What Home's checklist may know before the first meeting (`permissions_get`): the microphone's permission on macOS,
//! read from AVFoundation without asking. Call audio has no public state to read (a refused Core Audio tap records
//! silence, it does not fail), so it is not here; on Windows no permission is read (call audio needs none, and a
//! desktop app's microphone has no system prompt). Logs nothing.

use serde::Serialize;

/// The answer: whether anything is read on this computer, and the microphone's state.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PermissionsView {
    pub supported: bool,
    /// `notAsked`, `allowed`, `denied`, `restricted` or `unknown`; `None` where nothing is read.
    pub microphone: Option<&'static str>,
}

/// `AVAuthorizationStatus` in words.
pub fn microphone_word(status: isize) -> &'static str {
    match status {
        0 => "notAsked",
        1 => "restricted",
        2 => "denied",
        3 => "allowed",
        _ => "unknown",
    }
}

/// The command name is a release sentinel (AGENTS.md): in main's chunk, never in the panel's or the card's.
#[tauri::command]
pub fn permissions_get() -> PermissionsView {
    #[cfg(target_os = "macos")]
    {
        let microphone = crate::ffi::avfoundation::microphone_status().map(microphone_word).unwrap_or("unknown");
        PermissionsView { supported: true, microphone: Some(microphone) }
    }
    #[cfg(not(target_os = "macos"))]
    {
        PermissionsView { supported: false, microphone: None }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_status_has_its_word_and_any_other_is_unknown() {
        assert_eq!([0, 1, 2, 3].map(microphone_word), ["notAsked", "restricted", "denied", "allowed"]);
        assert_eq!(microphone_word(4), "unknown");
        assert_eq!(microphone_word(-1), "unknown");
    }

    #[test]
    fn the_answer_is_camel_case_and_reads_a_word_on_the_mac() {
        let v = permissions_get();
        let json = serde_json::to_value(&v).unwrap();
        assert_eq!(json.as_object().unwrap().keys().collect::<Vec<_>>(), ["microphone", "supported"]);
        #[cfg(target_os = "macos")]
        assert!(["notAsked", "allowed", "denied", "restricted", "unknown"].contains(&v.microphone.unwrap()));
        #[cfg(not(target_os = "macos"))]
        assert_eq!(v, PermissionsView { supported: false, microphone: None });
    }
}
