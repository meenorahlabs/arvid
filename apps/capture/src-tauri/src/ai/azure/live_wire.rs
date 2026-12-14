//! The wire shape of the Voice Live transcriber: the frames sent and the messages read. Pure: JSON in, JSON out.
//!
//! - The setup frame is a `session.update` that asks for text only, 16 kHz PCM16, `mai-transcribe-2` with the
//!   language and the phrase list, and `turn_detection: null`. The server's default is its own voice detection with
//!   `create_response: true`, so nothing may be sent until `session.updated` confirms the update (`setup_reply`).
//! - With turn detection off Arvid's rules (`live_machine.rs`) end every segment: `input_audio_buffer.commit` makes
//!   the server transcribe what it holds, and one `...transcription.completed` comes back for each commit.
//!   `input_audio_buffer.clear` throws away the quiet audio it would otherwise keep until the next commit.
//! - `mai-transcribe-2` sends finals only. A `delta` event, should one come, is a piece rather than a growing phrase
//!   and is ignored.
//! - The language rides along as `language` when it is one the table knows; a language that is not in the table sends
//!   no field at all, and never the raw code (`no` is refused, `nb` is accepted).
//!
//! Nothing here logs.

use base64::Engine;
use serde_json::{json, Value};

use super::TRANSCRIBE_MODEL;
use crate::ai::live::ServerMsg;

/// Ours to the vendor's. Only Norwegian differs: the vendor refuses `no` and wants `nb`.
const LANGUAGE_CODES: &[(&str, &str)] = &[
    ("no", "nb"),
    ("da", "da"),
    ("sv", "sv"),
    ("en", "en"),
    ("de", "de"),
    ("zh", "zh"),
    ("fi", "fi"),
    ("nl", "nl"),
    ("fr", "fr"),
    ("es", "es"),
    ("pt", "pt"),
    ("it", "it"),
    ("pl", "pl"),
    ("cs", "cs"),
    ("ro", "ro"),
    ("lt", "lt"),
    ("el", "el"),
    ("uk", "uk"),
    ("ru", "ru"),
    ("tr", "tr"),
    ("ar", "ar"),
    ("hi", "hi"),
    ("ja", "ja"),
    ("ko", "ko"),
];

/// The vendor's code for a language of ours, or none when it is not one the table knows.
pub(crate) fn language_code(lang: &str) -> Option<&'static str> {
    LANGUAGE_CODES.iter().find(|(ours, _)| *ours == lang).map(|(_, theirs)| *theirs)
}

/// Our codes for the languages this service takes, in the table's order.
pub(crate) fn languages() -> Vec<&'static str> {
    LANGUAGE_CODES.iter().map(|(ours, _)| *ours).collect()
}

/// The first frame. The phrase list is left out when empty.
pub(crate) fn session_update(lang: &str, phrases: &[String]) -> String {
    let mut transcription = json!({"model": TRANSCRIBE_MODEL});
    if let Some(code) = language_code(lang) {
        transcription["language"] = json!(code);
    }
    if !phrases.is_empty() {
        transcription["phrase_list"] = json!(phrases);
    }
    json!({"type": "session.update", "session": {
        "modalities": ["text"],
        "input_audio_sampling_rate": 16000,
        "input_audio_format": "pcm16",
        "input_audio_transcription": transcription,
        "turn_detection": null,
    }})
    .to_string()
}

/// One frame of audio: PCM16 little-endian, base64.
pub(crate) fn audio_frame(pcm: &[i16]) -> String {
    let bytes: Vec<u8> = pcm.iter().flat_map(|s| s.to_le_bytes()).collect();
    let audio = base64::engine::general_purpose::STANDARD.encode(bytes);
    json!({"type": "input_audio_buffer.append", "audio": audio}).to_string()
}

/// Makes the vendor transcribe what it holds, now.
pub(crate) fn commit_frame() -> String {
    json!({"type": "input_audio_buffer.commit"}).to_string()
}

/// Throws away what the vendor holds.
pub(crate) fn clear_frame() -> String {
    json!({"type": "input_audio_buffer.clear"}).to_string()
}

const COMPLETED: &str = "conversation.item.input_audio_transcription.completed";
const FAILED: &str = "conversation.item.input_audio_transcription.failed";

/// Reads one message. It never fails: what cannot be read is `Ignore`. A `failed` is a message with no text, so the
/// watchdog sees the stream alive. The `error` events (an empty commit, say) are ignored: the session lives on.
pub(crate) fn parse(raw: &str) -> ServerMsg {
    let Ok(Value::Object(msg)) = serde_json::from_str::<Value>(raw) else {
        return ServerMsg::Ignore;
    };
    match msg.get("type").and_then(Value::as_str) {
        Some(COMPLETED) => ServerMsg::Final(msg.get("transcript").and_then(Value::as_str).unwrap_or("").trim().to_string()),
        Some(FAILED) => ServerMsg::Final(String::new()),
        Some("session.updated") => ServerMsg::SetupComplete,
        _ => ServerMsg::Ignore,
    }
}

/// What a message means while the session is being set up.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Setup {
    /// Not about the setup (`session.created`, anything else): keep waiting.
    Waiting,
    /// `session.updated`, and the session is as asked.
    Ready,
    /// The vendor refused, or the session is not as asked: the word to show (`session` for the second).
    Refused(String),
}

/// Reads a message during setup. A `session.updated` is trusted only if it says turn detection is off (the field
/// present and null), the audio is 16 kHz and the transcription model is ours: a later API version that ignored the
/// update would otherwise answer every turn, or read our audio at the wrong speed.
pub(crate) fn setup_reply(raw: &str) -> Setup {
    let Ok(v) = serde_json::from_str::<Value>(raw) else { return Setup::Waiting };
    match v["type"].as_str() {
        Some("session.updated") => {
            let s = &v["session"];
            let detection_off = s.get("turn_detection").is_some_and(Value::is_null);
            let rate_ok = s["input_audio_sampling_rate"].as_u64() == Some(16_000);
            if detection_off && rate_ok && s["input_audio_transcription"]["model"].as_str() == Some(TRANSCRIBE_MODEL) {
                Setup::Ready
            } else {
                Setup::Refused("session".into())
            }
        }
        Some("error") => Setup::Refused(code_word(&v["error"]["code"])),
        _ => Setup::Waiting,
    }
}

/// Azure's `error.code` only, and only if it looks like a code: its message can echo the request.
fn code_word(v: &Value) -> String {
    v.as_str().filter(|c| !c.is_empty() && c.len() <= 64 && c.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' || ch == '.')).unwrap_or("").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json_of(s: &str) -> Value {
        serde_json::from_str(s).expect("a frame is JSON")
    }

    #[test]
    fn the_session_update_for_norwegian_is_exactly_this() {
        assert_eq!(
            json_of(&session_update("no", &["Acme".into(), "Arvid".into()])),
            json!({"type": "session.update", "session": {
                "modalities": ["text"],
                "input_audio_sampling_rate": 16000,
                "input_audio_format": "pcm16",
                "input_audio_transcription": {"model": "mai-transcribe-2", "language": "nb", "phrase_list": ["Acme", "Arvid"]},
                "turn_detection": null,
            }})
        );
    }

    #[test]
    fn a_language_the_table_does_not_know_sends_no_language_and_an_empty_phrase_list_is_left_out() {
        let v = json_of(&session_update("is", &[]));
        assert_eq!(v["session"]["input_audio_transcription"], json!({"model": "mai-transcribe-2"}));
        assert!(v["session"]["turn_detection"].is_null() && v["session"].as_object().unwrap().contains_key("turn_detection"));
    }

    /// What each language of ours is sent as. One that is taken off this service loses its line here and its row above.
    const SENT: &[(&str, &str)] = &[
        ("no", "nb"),
        ("da", "da"),
        ("sv", "sv"),
        ("en", "en"),
        ("de", "de"),
        ("zh", "zh"),
        ("fi", "fi"),
        ("nl", "nl"),
        ("fr", "fr"),
        ("es", "es"),
        ("pt", "pt"),
        ("it", "it"),
        ("pl", "pl"),
        ("cs", "cs"),
        ("ro", "ro"),
        ("lt", "lt"),
        ("el", "el"),
        ("uk", "uk"),
        ("ru", "ru"),
        ("tr", "tr"),
        ("ar", "ar"),
        ("hi", "hi"),
        ("ja", "ja"),
        ("ko", "ko"),
    ];

    #[test]
    fn each_language_is_sent_as_the_code_the_service_takes() {
        assert_eq!(languages(), SENT.iter().map(|(ours, _)| *ours).collect::<Vec<_>>());
        for (ours, theirs) in SENT {
            assert_eq!(json_of(&session_update(ours, &[]))["session"]["input_audio_transcription"], json!({"model": "mai-transcribe-2", "language": theirs}), "{ours}");
        }
        for raw in ["nb", "nb-NO", "de-DE", "", "NO", "is"] {
            assert_eq!(language_code(raw), None, "only our own codes are looked up: {raw:?}");
        }
    }

    #[test]
    fn audio_commit_and_clear_frames_are_exactly_this() {
        let pcm = [1i16, -2, 256];
        assert_eq!(json_of(&audio_frame(&pcm)), json!({"type": "input_audio_buffer.append", "audio": "AQD+/wAB"}));
        assert_eq!(json_of(&commit_frame()), json!({"type": "input_audio_buffer.commit"}));
        assert_eq!(json_of(&clear_frame()), json!({"type": "input_audio_buffer.clear"}));
    }

    #[test]
    fn parse_reads_a_completed_as_a_trimmed_final_and_a_failed_as_an_empty_one() {
        let done = json!({"type": COMPLETED, "transcript": " Hei, dette er en test.\n", "item_id": "item_1"}).to_string();
        assert_eq!(parse(&done), ServerMsg::Final("Hei, dette er en test.".into()));
        assert_eq!(parse(&json!({"type": FAILED, "error": {"message": "SECRET words"}}).to_string()), ServerMsg::Final(String::new()));
        assert_eq!(parse(&json!({"type": COMPLETED}).to_string()), ServerMsg::Final(String::new()));
    }

    #[test]
    fn everything_else_is_ignored() {
        for raw in [
            json!({"type": "session.created"}).to_string(),
            json!({"type": "input_audio_buffer.committed", "item_id": "i"}).to_string(),
            json!({"type": "conversation.item.created"}).to_string(),
            json!({"type": "conversation.item.input_audio_transcription.delta", "delta": "he"}).to_string(),
            json!({"type": "error", "error": {"code": "input_audio_buffer_commit_empty", "message": "buffer too small"}}).to_string(),
            json!({"type": "response.created"}).to_string(),
            "not json".to_string(),
            "[1]".to_string(),
            "{}".to_string(),
        ] {
            assert_eq!(parse(&raw), ServerMsg::Ignore, "{raw}");
        }
        assert_eq!(parse(&json!({"type": "session.updated"}).to_string()), ServerMsg::SetupComplete);
    }

    fn updated(turn_detection: Value, model: &str) -> String {
        json!({"type": "session.updated", "session": {"turn_detection": turn_detection, "input_audio_sampling_rate": 16000,
            "input_audio_transcription": {"model": model, "language": "nb"}}})
        .to_string()
    }

    #[test]
    fn setup_is_ready_only_when_turn_detection_is_off_and_the_model_is_ours() {
        assert_eq!(setup_reply(&updated(Value::Null, "mai-transcribe-2")), Setup::Ready);
        assert_eq!(setup_reply(&updated(json!({"type": "server_vad", "create_response": true}), "mai-transcribe-2")), Setup::Refused("session".into()));
        assert_eq!(setup_reply(&updated(Value::Null, "azure-speech")), Setup::Refused("session".into()));
        assert_eq!(setup_reply(&json!({"type": "session.updated"}).to_string()), Setup::Refused("session".into()));
        // A missing turn_detection is not "off", and audio read at another rate gives wrong text with no error.
        let no_key = json!({"type": "session.updated", "session": {"input_audio_sampling_rate": 16000,
            "input_audio_transcription": {"model": "mai-transcribe-2"}}});
        assert_eq!(setup_reply(&no_key.to_string()), Setup::Refused("session".into()));
        let rate_24k = json!({"type": "session.updated", "session": {"turn_detection": null, "input_audio_sampling_rate": 24000,
            "input_audio_transcription": {"model": "mai-transcribe-2"}}});
        assert_eq!(setup_reply(&rate_24k.to_string()), Setup::Refused("session".into()));
    }

    #[test]
    fn setup_waits_through_the_created_event_and_takes_only_the_code_of_an_error() {
        assert_eq!(setup_reply(&json!({"type": "session.created", "session": {"turn_detection": {"type": "server_vad"}}}).to_string()), Setup::Waiting);
        assert_eq!(setup_reply("garbage"), Setup::Waiting);
        let err = json!({"type": "error", "error": {"code": "invalid_input_audio_transcription_language", "message": "SECRETWORDS", "param": "x"}}).to_string();
        assert_eq!(setup_reply(&err), Setup::Refused("invalid_input_audio_transcription_language".into()));
        // A code that is not a plain word is not shown; neither is a missing one.
        assert_eq!(setup_reply(&json!({"type": "error", "error": {"code": "has spaces and SECRET text"}}).to_string()), Setup::Refused(String::new()));
        assert_eq!(setup_reply(&json!({"type": "error", "error": {"message": "SECRETWORDS"}}).to_string()), Setup::Refused(String::new()));
    }
}
