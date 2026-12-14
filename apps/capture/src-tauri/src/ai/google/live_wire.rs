//! The wire shape of the live transcriber: the frames sent and the messages read. Pure: JSON in, JSON out.
//!
//! - The setup frame names the model, asks for TEXT back, and always carries an explicit `inputAudioTranscription`
//!   with `"mode": "VERBATIM"` (the default measured badly). The language rides along as `languageCodes` when it is
//!   one the table knows; a language that is not in the table sends no field at all, which is the vendor's automatic
//!   detection, and never the raw code (`no` is not valid, `nb-NO` is).
//! - Audio is 16 kHz mono PCM16, sent as `realtimeInput` frames of 100 ms. At 24 kHz the vendor still answers but its
//!   own end-of-speech detection goes quiet, so the rate is part of the contract.
//! - `audioStreamEnd` makes the vendor finish the open segment now; the stream reopens on the next audio frame.
//! - Interims are cumulative (each one grows the same phrase) and are passed on as they come. Finals are phrases.
//!
//! Nothing here logs.

use base64::Engine;
use serde_json::{json, Value};

use crate::ai::live::ServerMsg;
#[cfg(test)]
use crate::ai::live::CHUNK_SAMPLES;

pub(crate) const MIME: &str = "audio/pcm;rate=16000";
/// How long a new session may take to answer `setupComplete`. The transport's connect step waits this long and then
/// reports `connect_failed`.
pub(crate) const SETUP_TIMEOUT_MS: u64 = 10_000;

/// Ours to the vendor's. It is not derived from anything: the vendor wants `nb-NO` where the common code is `no-NO`,
/// and `cmn-CN` where Chirp's is `cmn-Hans-CN`.
const LANGUAGE_CODES: &[(&str, &str)] = &[
    ("no", "nb-NO"),
    ("da", "da-DK"),
    ("sv", "sv-SE"),
    ("en", "en-US"),
    ("de", "de-DE"),
    ("zh", "cmn-CN"),
    ("fi", "fi-FI"),
    ("nl", "nl-NL"),
    ("fr", "fr-FR"),
    ("es", "es-ES"),
    ("pt", "pt-PT"),
    ("it", "it-IT"),
    ("pl", "pl-PL"),
    ("cs", "cs-CZ"),
    ("ro", "ro-RO"),
    ("lt", "lt-LT"),
    ("el", "el-GR"),
    ("uk", "uk-UA"),
    ("ru", "ru-RU"),
    ("tr", "tr-TR"),
    ("ar", "ar-EG"),
    ("hi", "hi-IN"),
    ("ja", "ja-JP"),
    ("ko", "ko-KR"),
];

/// The vendor's code for a language of ours, or none when it is not one the table knows.
pub(crate) fn language_code(lang: &str) -> Option<&'static str> {
    LANGUAGE_CODES.iter().find(|(ours, _)| *ours == lang).map(|(_, theirs)| *theirs)
}

/// Our codes for the languages this service takes, in the table's order.
pub(crate) fn languages() -> Vec<&'static str> {
    LANGUAGE_CODES.iter().map(|(ours, _)| *ours).collect()
}

/// The first frame. `model` is the full resource name (`projects/.../models/...`).
pub(crate) fn setup_frame(model: &str, lang: &str) -> String {
    let mut transcription = json!({"mode": "VERBATIM"});
    if let Some(code) = language_code(lang) {
        transcription["languageCodes"] = json!([code]);
    }
    json!({"setup": {
        "model": model,
        "generationConfig": {"responseModalities": ["TEXT"]},
        "inputAudioTranscription": transcription,
    }})
    .to_string()
}

/// One frame of audio: PCM16 little-endian, base64.
pub(crate) fn audio_frame(pcm: &[i16]) -> String {
    let bytes: Vec<u8> = pcm.iter().flat_map(|s| s.to_le_bytes()).collect();
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    json!({"realtimeInput": {"audio": {"data": data, "mimeType": MIME}}}).to_string()
}

pub(crate) fn stream_end_frame() -> String {
    json!({"realtimeInput": {"audioStreamEnd": true}}).to_string()
}

/// Reads one message. It never fails: what cannot be read is `Ignore`.
pub(crate) fn parse(raw: &str) -> ServerMsg {
    let Ok(Value::Object(msg)) = serde_json::from_str::<Value>(raw) else {
        return ServerMsg::Ignore;
    };
    if msg.contains_key("goAway") {
        return ServerMsg::GoAway;
    }
    if let Some(Value::Object(content)) = msg.get("serverContent") {
        return if let Some(interim) = content.get("interimInputTranscription") {
            ServerMsg::Interim(text_of(interim))
        } else if let Some(done) = content.get("inputTranscription") {
            ServerMsg::Final(text_of(done))
        } else {
            ServerMsg::Ignore
        };
    }
    if msg.contains_key("setupComplete") {
        return ServerMsg::SetupComplete;
    }
    ServerMsg::Ignore
}

fn text_of(v: &Value) -> String {
    v.get("text").and_then(Value::as_str).unwrap_or("").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    const MODEL: &str = "projects/acme-ai-1/locations/eu/publishers/google/models/some-live-model";

    fn json_of(s: &str) -> Value {
        serde_json::from_str(s).expect("a frame is JSON")
    }

    #[test]
    fn the_setup_frame_for_norwegian_is_exactly_this() {
        assert_eq!(
            json_of(&setup_frame(MODEL, "no")),
            json!({"setup": {
                "model": MODEL,
                "generationConfig": {"responseModalities": ["TEXT"]},
                "inputAudioTranscription": {"mode": "VERBATIM", "languageCodes": ["nb-NO"]},
            }})
        );
    }

    #[test]
    fn a_language_the_table_does_not_know_sends_no_language_codes_but_keeps_the_explicit_mode() {
        let v = json_of(&setup_frame(MODEL, "is"));
        assert_eq!(v["setup"]["inputAudioTranscription"], json!({"mode": "VERBATIM"}));
        assert_eq!(v["setup"]["generationConfig"]["responseModalities"], json!(["TEXT"]));
    }

    /// What each language of ours is sent as. One that is taken off this service loses its line here and its row above.
    const SENT: &[(&str, &str)] = &[
        ("no", "nb-NO"),
        ("da", "da-DK"),
        ("sv", "sv-SE"),
        ("en", "en-US"),
        ("de", "de-DE"),
        ("zh", "cmn-CN"),
        ("fi", "fi-FI"),
        ("nl", "nl-NL"),
        ("fr", "fr-FR"),
        ("es", "es-ES"),
        ("pt", "pt-PT"),
        ("it", "it-IT"),
        ("pl", "pl-PL"),
        ("cs", "cs-CZ"),
        ("ro", "ro-RO"),
        ("lt", "lt-LT"),
        ("el", "el-GR"),
        ("uk", "uk-UA"),
        ("ru", "ru-RU"),
        ("tr", "tr-TR"),
        ("ar", "ar-EG"),
        ("hi", "hi-IN"),
        ("ja", "ja-JP"),
        ("ko", "ko-KR"),
    ];

    #[test]
    fn each_language_is_sent_as_the_code_the_service_takes() {
        assert_eq!(languages(), SENT.iter().map(|(ours, _)| *ours).collect::<Vec<_>>());
        for (ours, theirs) in SENT {
            assert_eq!(json_of(&setup_frame(MODEL, ours))["setup"]["inputAudioTranscription"], json!({"mode": "VERBATIM", "languageCodes": [theirs]}), "{ours}");
        }
    }

    #[test]
    fn a_code_that_is_not_in_the_table_is_never_passed_through_raw() {
        for raw in ["no-NO", "nb-NO", "nb", "cmn-Hans-CN", "de-DE", "", "NO", "is"] {
            assert_eq!(language_code(raw), None, "{raw:?}");
        }
    }

    #[test]
    fn the_setup_limit_is_ten_seconds() {
        assert_eq!(SETUP_TIMEOUT_MS, 10_000);
    }

    #[test]
    fn the_stream_end_frame_is_exactly_this() {
        assert_eq!(json_of(&stream_end_frame()), json!({"realtimeInput": {"audioStreamEnd": true}}));
    }

    #[test]
    fn an_audio_frame_is_base64_of_little_endian_pcm_at_16k() {
        let v = json_of(&audio_frame(&[1, -2, 258]));
        let bytes = [1u8, 0, 254, 255, 2, 1];
        assert_eq!(
            v,
            json!({"realtimeInput": {"audio": {
                "data": base64::engine::general_purpose::STANDARD.encode(bytes),
                "mimeType": "audio/pcm;rate=16000",
            }}})
        );
        assert_eq!(MIME, "audio/pcm;rate=16000");
    }

    #[test]
    fn a_hundred_ms_of_audio_is_3200_bytes_on_the_wire() {
        let v = json_of(&audio_frame(&[0; CHUNK_SAMPLES]));
        let data = v["realtimeInput"]["audio"]["data"].as_str().unwrap();
        assert_eq!(base64::engine::general_purpose::STANDARD.decode(data).unwrap().len(), 3200);
    }

    #[test]
    fn server_messages_are_read_as_this_table() {
        use ServerMsg::*;
        let t = |s: &str| s.to_string();
        let table: Vec<(&str, ServerMsg)> = vec![
            (r#"{"setupComplete":{}}"#, SetupComplete),
            (r#"{"serverContent":{"interimInputTranscription":{"text":"hei ver"}}}"#, Interim(t("hei ver"))),
            (r#"{"serverContent":{"interimInputTranscription":{"text":"hei verden"}}}"#, Interim(t("hei verden"))),
            (r#"{"serverContent":{"inputTranscription":{"text":"hei verden."}}}"#, Final(t("hei verden."))),
            (r#"{"serverContent":{"interimInputTranscription":{}}}"#, Interim(t(""))),
            (r#"{"serverContent":{"interimInputTranscription":{"text":null}}}"#, Interim(t(""))),
            (r#"{"serverContent":{"interimInputTranscription":null}}"#, Interim(t(""))),
            (r#"{"serverContent":{"inputTranscription":{"text":5}}}"#, Final(t(""))),
            (r#"{"goAway":{"timeLeft":"50s"}}"#, GoAway),
            (r#"{"goAway":{}}"#, GoAway),
            (r#"{"goAway":{"timeLeft":"50s"},"serverContent":{"inputTranscription":{"text":"x"}}}"#, GoAway),
            (r#"{"serverContent":{"interimInputTranscription":{"text":"a"},"inputTranscription":{"text":"b"}}}"#, Interim(t("a"))),
            (r#"{"serverContent":{"turnComplete":true}}"#, Ignore),
            (r#"{"serverContent":{"generationComplete":true}}"#, Ignore),
            (r#"{"serverContent":{}}"#, Ignore),
            (r#"{"serverContent":"x"}"#, Ignore),
            (r#"{"serverContent":null}"#, Ignore),
            (r#"{"serverContent":{"somethingNew":{"a":1}}}"#, Ignore),
            (r#"{"usageMetadata":{"totalTokenCount":3}}"#, Ignore),
            (r#"{}"#, Ignore),
            (r#"[]"#, Ignore),
            (r#"null"#, Ignore),
            (r#"42"#, Ignore),
            (r#""text""#, Ignore),
            ("not json", Ignore),
            ("", Ignore),
            ("{\"serverContent\":{\"interimInputTranscription\":{\"text\":\"cut off", Ignore),
        ];
        for (raw, want) in table {
            assert_eq!(parse(raw), want, "{raw}");
        }
    }

    #[test]
    fn debug_leaves_the_text_out() {
        for m in [ServerMsg::Interim("secret words".into()), ServerMsg::Final("secret words".into())] {
            let shown = format!("{m:?} {:?}", vec![m.clone()]);
            assert!(!shown.contains("secret"), "{shown}");
        }
        assert_eq!(format!("{:?}", ServerMsg::GoAway), "GoAway");
    }
}
