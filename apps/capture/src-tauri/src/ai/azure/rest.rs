//! The Azure chat-completions call: the JSON body, the answer, and what each HTTP status means.
//!
//! - 200: the text of the first choice, trimmed. A content-filtered or refused answer is `Blocked`.
//! - 400 with the code `content_filter`: the prompt was blocked.
//! - 401: the token went stale. One forced refresh, one retry; a second 401 is an error.
//! - 403: the person may not use the resource. The sign-in stays as it is.
//! - 404: the deployment is not on the resource.
//! - 429 and 503: one retry after a short pause.
//!
//! It follows `google/rest.rs`: the same `Transport` and `TokenSource`, and a time budget that every request gets
//! what is left of. Nothing here logs a token, a transcript or a description.

use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::{Config, Error, CHAT_PATH};
use crate::ai::google::{NetError, TokenSource, Transport};
use crate::ai::AiError;
use crate::login::{AccessDenied, Issued};

const RETRY_PAUSE: Duration = Duration::from_millis(800);

fn url(cfg: &Config) -> String {
    format!("https://{}{CHAT_PATH}", cfg.host)
}

/// The cap is generous and thinking is off: a reasoning model counts thinking tokens against the cap. No
/// `temperature`: GPT-5 models refuse any but the default.
fn with_settings(model: &str, messages: Value, max_completion_tokens: u32) -> Value {
    json!({"model": model, "messages": messages, "max_completion_tokens": max_completion_tokens, "reasoning_effort": "none"})
}

/// A text-only request.
pub(crate) fn text_body(model: &str, system: &str, user: &str) -> Value {
    with_settings(model, json!([{"role": "system", "content": system}, {"role": "user", "content": user}]), 2048)
}

fn inline_image_body(model: &str, system: &str, mime: &str, data_base64: &str, user: &str, max_completion_tokens: u32) -> Value {
    with_settings(
        model,
        json!([
            {"role": "system", "content": system},
            {"role": "user", "content": [
                {"type": "image_url", "image_url": {"url": format!("data:{mime};base64,{data_base64}")}},
                {"type": "text", "text": user}
            ]}
        ]),
        max_completion_tokens,
    )
}

/// A request with one image, as a data URL, then the text.
pub(crate) fn image_body(model: &str, system: &str, mime: &str, data_base64: &str, user: &str) -> Value {
    inline_image_body(model, system, mime, data_base64, user, 2048)
}

/// A request with one screenshot, as a data URL, then the text: the same shape with room for a long transcription.
pub(crate) fn screenshot_body(model: &str, system: &str, mime: &str, data_base64: &str, user: &str) -> Value {
    inline_image_body(model, system, mime, data_base64, user, 4096)
}

/// The text of the answer, or why there is none.
pub(crate) fn parse_response(body: &str) -> Result<String, Error> {
    let v: Value = serde_json::from_str(body).map_err(|_| Error::BadAnswer)?;
    let choice = &v["choices"][0];
    if choice["finish_reason"].as_str() == Some("content_filter") {
        return Err(Error::Blocked("content_filter".into()));
    }
    let text = choice["message"]["content"].as_str().unwrap_or_default().trim();
    if !text.is_empty() {
        return Ok(text.to_string());
    }
    if choice["message"]["refusal"].as_str().is_some_and(|r| !r.trim().is_empty()) {
        return Err(Error::Blocked("refusal".into()));
    }
    Err(Error::Empty)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Failure {
    Unauthorized,
    Permission,
    NotFound,
    Retryable,
    ContentFilter,
    Other(u16, String),
}

pub(crate) fn classify(status: u16, body: &str) -> Failure {
    // Azure's own `error.code` only; its message can echo the request.
    let code = || serde_json::from_str::<Value>(body).ok().and_then(|v| v["error"]["code"].as_str().map(String::from)).unwrap_or_default();
    match status {
        401 => Failure::Unauthorized,
        403 => Failure::Permission,
        404 => Failure::NotFound,
        429 | 503 => Failure::Retryable,
        400 if code() == "content_filter" => Failure::ContentFilter,
        s => Failure::Other(s, code()),
    }
}

/// A token for an Azure job. Only the words for "could not be reached" differ from the other vendor's.
pub(crate) async fn token_for_azure<K: TokenSource>(k: &K, force: bool) -> Result<Issued, AiError> {
    k.token(force).await.map_err(|d| match d {
        AccessDenied::Offline(_) => AiError::Azure(Error::Offline),
        d => AiError::Access(d),
    })
}

/// One call: a token, the POST, and the rules above. `model` is the deployment `body` names; `budget` bounds the
/// whole call.
pub(crate) async fn generate<T: Transport, K: TokenSource>(t: &T, k: &K, cfg: &Config, model: &str, body: &Value, budget: Duration) -> Result<String, AiError> {
    let body = body.to_string();
    let url = url(cfg);
    let start = Instant::now();
    let left = || budget.checked_sub(start.elapsed()).filter(|d| !d.is_zero()).ok_or(AiError::Azure(Error::Timeout));
    let mut issued = token_for_azure(k, false).await?;
    let (mut refreshed, mut retried) = (false, false);
    loop {
        let reply = t.post(&url, &issued.token, &body, left()?).await.map_err(|e| {
            AiError::Azure(match e {
                NetError::Timeout => Error::Timeout,
                NetError::Failed => Error::Network,
            })
        })?;
        if reply.status == 200 {
            return parse_response(&reply.body).map_err(AiError::Azure);
        }
        match classify(reply.status, &reply.body) {
            Failure::Unauthorized if !refreshed => {
                refreshed = true;
                issued = token_for_azure(k, true).await?;
            }
            Failure::Unauthorized => return Err(AiError::Azure(Error::Unauthorized)),
            Failure::Permission => return Err(AiError::Azure(Error::NoAccess { host: cfg.host.clone() })),
            Failure::NotFound => return Err(AiError::Azure(Error::NotDeployed { deployment: model.into() })),
            Failure::ContentFilter => return Err(AiError::Azure(Error::Blocked("content_filter".into()))),
            Failure::Retryable if !retried => {
                retried = true;
                t.pause(RETRY_PAUSE).await;
            }
            Failure::Retryable => return Err(AiError::Azure(Error::Http(reply.status, String::new()))),
            Failure::Other(s, code) => return Err(AiError::Azure(Error::Http(s, code))),
        }
    }
}

#[cfg(test)]
mod tests;
