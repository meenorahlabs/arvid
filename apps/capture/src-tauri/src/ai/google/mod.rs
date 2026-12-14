//! Google as a vendor: Vertex AI `generateContent` in the `eu` multi-region (data stays in the EU), one model.
//! `rest.rs` is the request, the answer and the error classes. The project that pays is the one in `ai.json`;
//! nothing here names one.

mod live;
mod live_wire;
mod rest;

#[cfg(test)]
pub(crate) use rest::{fakes, Reply};
pub(crate) use live::start as start_live;
pub(crate) use live_wire::languages as live_languages;
pub(crate) use rest::{generate, image_body, screenshot_body, text_body, NetError, ReqwestTransport, TokenSource, Transport, SCOPE_REASON};

/// The model for summaries and photo descriptions.
pub(crate) const MODEL: &str = "gemini-3.5-flash";
/// The model for the live transcriber, named once. It is served in `eu` (`Config::live_model`).
pub(crate) const LIVE_MODEL: &str = "gemini-3.5-transcribe-live";
const HOST: &str = "aiplatform.eu.rep.googleapis.com";
/// The live socket: one bidirectional method, the same `eu` host.
const LIVE_URL: &str = "wss://aiplatform.eu.rep.googleapis.com/ws/google.cloud.aiplatform.v1beta1.LlmBidiService/BidiGenerateContent";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Config {
    pub project: String,
}

impl Config {
    pub(crate) fn url(&self) -> String {
        format!("https://{HOST}/v1/projects/{}/locations/eu/publishers/google/models/{MODEL}:generateContent", self.project)
    }

    pub(crate) fn live_url(&self) -> &'static str {
        LIVE_URL
    }

    /// The full resource name the setup frame carries.
    pub(crate) fn live_model(&self) -> String {
        format!("projects/{}/locations/eu/publishers/google/models/{LIVE_MODEL}", self.project)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_url_names_the_eu_host_the_project_from_ai_json_and_the_model() {
        let c = Config { project: "acme-ai-1".into() };
        assert_eq!(c.url(), "https://aiplatform.eu.rep.googleapis.com/v1/projects/acme-ai-1/locations/eu/publishers/google/models/gemini-3.5-flash:generateContent");
    }

    #[test]
    fn the_live_socket_is_the_eu_host_and_the_model_is_named_with_the_project_from_ai_json() {
        let c = Config { project: "acme-ai-1".into() };
        assert_eq!(c.live_url(), "wss://aiplatform.eu.rep.googleapis.com/ws/google.cloud.aiplatform.v1beta1.LlmBidiService/BidiGenerateContent");
        assert_eq!(c.live_model(), "projects/acme-ai-1/locations/eu/publishers/google/models/gemini-3.5-transcribe-live");
        assert_eq!(LIVE_MODEL, "gemini-3.5-transcribe-live");
    }
}
