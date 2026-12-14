//! The `meetingStorage` block of `ai.json`: where the open build copies finished meetings.
//! `{ "vendor": "azure", "account": "<storage account>", "container": "<container>", "audio": false }`.
//! Absent means sync is off. The upload address is built here (`https://<account>.blob.core.windows.net/<container>/`),
//! never taken from the file, because the bearer token goes to that host: the account and container names are checked,
//! not trusted, so a full URL, a dot or a path can never be given.

use serde_json::Value;

use super::config::ConfigError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MeetingStorage {
    pub account: String,
    pub container: String,
    /// Whether `audio_*` files go up too. Off unless the file says so.
    pub audio: bool,
}

impl MeetingStorage {
    /// `https://<account>.blob.core.windows.net/<container>/`
    pub(crate) fn base_url(&self) -> String {
        format!("https://{}.blob.core.windows.net/{}/", self.account, self.container)
    }
}

fn account_ok(a: &str) -> bool {
    (3..=24).contains(&a.len()) && a.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
}

fn container_ok(c: &str) -> bool {
    let edge = |ch: Option<char>| ch.is_some_and(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit());
    (3..=63).contains(&c.len())
        && c.chars().all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '-')
        && edge(c.chars().next())
        && edge(c.chars().last())
        && !c.contains("--")
}

fn invalid<T>(why: &str) -> Result<T, ConfigError> {
    Err(ConfigError::Invalid(why.into()))
}

/// The `meetingStorage` block of a whole `ai.json` document: absent (or null) is `None`.
pub(crate) fn parse_value(v: &Value) -> Result<Option<MeetingStorage>, ConfigError> {
    let b = &v["meetingStorage"];
    if b.is_null() {
        return Ok(None);
    }
    if !b.is_object() {
        return invalid("meetingStorage: must be an object");
    }
    if b["vendor"].as_str() != Some("azure") {
        return invalid("meetingStorage: the vendor must be azure");
    }
    let Some(account) = b["account"].as_str().filter(|a| account_ok(a)) else {
        return invalid("meetingStorage: the account must be 3 to 24 lowercase letters and digits");
    };
    let Some(container) = b["container"].as_str().filter(|c| container_ok(c)) else {
        return invalid("meetingStorage: the container must be 3 to 63 lowercase letters, digits and single hyphens, starting and ending with a letter or digit");
    };
    let audio = match &b["audio"] {
        Value::Null if b.get("audio").is_none() => false,
        Value::Bool(a) => *a,
        _ => return invalid("meetingStorage: audio must be true or false"),
    };
    Ok(Some(MeetingStorage { account: account.to_string(), container: container.to_string(), audio }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(json: &str) -> Result<Option<MeetingStorage>, ConfigError> {
        parse_value(&serde_json::from_str(json).unwrap())
    }

    fn bad(why: &str) -> Result<Option<MeetingStorage>, ConfigError> {
        Err(ConfigError::Invalid(why.into()))
    }

    const ACCOUNT_WHY: &str = "meetingStorage: the account must be 3 to 24 lowercase letters and digits";
    const CONTAINER_WHY: &str = "meetingStorage: the container must be 3 to 63 lowercase letters, digits and single hyphens, starting and ending with a letter or digit";
    const VENDOR_WHY: &str = "meetingStorage: the vendor must be azure";
    const AUDIO_WHY: &str = "meetingStorage: audio must be true or false";

    fn block(account: &str, container: &str) -> String {
        format!(r#"{{"meetingStorage":{{"vendor":"azure","account":"{account}","container":"{container}"}}}}"#)
    }

    #[test]
    fn the_meeting_storage_table() {
        let good = |audio| Ok(Some(MeetingStorage { account: "acmearvidmeetings".into(), container: "meetings".into(), audio }));
        assert_eq!(parse("{}"), Ok(None), "absent: sync is off");
        assert_eq!(parse(r#"{"meetingStorage":null}"#), Ok(None), "null is absent");
        assert_eq!(parse(&block("acmearvidmeetings", "meetings")), good(false), "audio defaults to off");
        assert_eq!(parse(r#"{"meetingStorage":{"vendor":"azure","account":"acmearvidmeetings","container":"meetings","audio":true}}"#), good(true));
        let rows: Vec<(String, &str)> = vec![
            (block("Acme", "meetings"), ACCOUNT_WHY),
            (block("ab", "meetings"), ACCOUNT_WHY),
            (block(&"a".repeat(25), "meetings"), ACCOUNT_WHY),
            (block("acme.blob", "meetings"), ACCOUNT_WHY),
            (block("https://acme.blob.core.windows.net", "meetings"), ACCOUNT_WHY),
            (block("acme-store", "meetings"), ACCOUNT_WHY),
            (block("", "meetings"), ACCOUNT_WHY),
            (block("acmestore", "me"), CONTAINER_WHY),
            (block("acmestore", &"a".repeat(64)), CONTAINER_WHY),
            (block("acmestore", "meet_ings"), CONTAINER_WHY),
            (block("acmestore", "Meetings"), CONTAINER_WHY),
            (block("acmestore", "meetings/x"), CONTAINER_WHY),
            (block("acmestore", "-meetings"), CONTAINER_WHY),
            (block("acmestore", "meetings-"), CONTAINER_WHY),
            (block("acmestore", "meet--ings"), CONTAINER_WHY),
            (r#"{"meetingStorage":{"vendor":"gcs","account":"acmestore","container":"meetings"}}"#.into(), VENDOR_WHY),
            (r#"{"meetingStorage":{"account":"acmestore","container":"meetings"}}"#.into(), VENDOR_WHY),
            (r#"{"meetingStorage":{"vendor":"azure","account":"acmestore","container":"meetings","audio":"yes"}}"#.into(), AUDIO_WHY),
            (r#"{"meetingStorage":{"vendor":"azure","account":"acmestore","container":"meetings","audio":null}}"#.into(), AUDIO_WHY),
            (r#"{"meetingStorage":{"vendor":"azure","account":5,"container":"meetings"}}"#.into(), ACCOUNT_WHY),
            (r#"{"meetingStorage":"acmestore"}"#.into(), "meetingStorage: must be an object"),
        ];
        for (json, why) in rows {
            assert_eq!(parse(&json), bad(why), "{json}");
        }
        // A 3-letter account and a 24-letter one are the limits; a 63-character container too.
        assert!(parse(&block("abc", "abc")).unwrap().is_some());
        assert!(parse(&block(&"a".repeat(24), &"a1".repeat(31))).unwrap().is_some());
        assert!(parse(&block("acmestore", &"a".repeat(63))).unwrap().is_some());
    }

    #[test]
    fn the_base_url_is_built_from_the_two_names() {
        let s = MeetingStorage { account: "acmearvidmeetings".into(), container: "meetings".into(), audio: false };
        assert_eq!(s.base_url(), "https://acmearvidmeetings.blob.core.windows.net/meetings/");
    }

    /// The `ai_json` of `infra/azure/resources/outputs.tf`, with placeholder values.
    #[test]
    fn the_new_terraform_output_parses() {
        let json = r#"{
            "vendor": "azure",
            "azure": {
                "endpoint": "https://acme-ai.services.ai.azure.com",
                "region": "swedencentral",
                "scope": "https://cognitiveservices.azure.com/.default",
                "deployments": { "chat": "gpt-chat" },
                "voiceLive": { "endpoint": "wss://acme-ai.services.ai.azure.com/voice-live/realtime", "phraseList": [] }
            },
            "signIn": { "provider": "microsoft", "domain": "example.com" },
            "meetingStorage": { "vendor": "azure", "account": "acmearvidmeetings", "container": "meetings", "audio": false }
        }"#;
        let file = crate::ai::config::parse(json).expect("the whole ai.json parses");
        assert_eq!(file.meeting_storage, Some(MeetingStorage { account: "acmearvidmeetings".into(), container: "meetings".into(), audio: false }));
    }

    #[test]
    fn a_malformed_block_makes_ai_json_invalid_with_a_one_line_reason() {
        let json = r#"{"vendor":"azure","azure":{"endpoint":"https://acme-ai.services.ai.azure.com","region":"swedencentral","scope":"https://cognitiveservices.azure.com/.default"},"meetingStorage":{"vendor":"azure","account":"https://x.y","container":"meetings"}}"#;
        assert_eq!(crate::ai::config::parse(json), Err(ConfigError::Invalid(ACCOUNT_WHY.into())));
    }
}
